import type { Json, JsonObject } from '../types';
import { array, num, object, str } from './json.ts';

export interface NodeWeight {
  key: string; host: string; port?: number; weight?: number; priority: number;
  data: JsonObject;
}
export function address(host: string, port?: number) {
  return port === undefined ? host : (host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host) + ':' + port;
}
export function nodesOf(nodes: Json | undefined): NodeWeight[] {
  if (Array.isArray(nodes)) return array(nodes).map((value, index) => {
    const data = object(value);
    return { key: String(index), host: str(data.host), port: typeof data.port === 'number' ? data.port : undefined,
      weight: typeof data.weight === 'number' ? data.weight : undefined, priority: num(data.priority), data };
  });
  return Object.entries(object(nodes)).map(([key, value]) => {
    const match = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(key);
    const host = match?.[1] ?? key;
    const port = match ? Number(match[2]) : undefined;
    return { key, host, port, weight: typeof value === 'number' ? value : undefined, priority: 0, data: {} };
  });
}
export function weightPercentages(nodes: NodeWeight[]) {
  const totals = new Map<number, number>();
  for (const node of nodes) totals.set(node.priority, (totals.get(node.priority) ?? 0) + (node.weight ?? 1));
  return nodes.map((node) => {
    const total = totals.get(node.priority) ?? 0;
    return { ...node, percent: total > 0 ? Math.round((node.weight ?? 1) / total * 1000) / 10 : 0 };
  });
}
export const discovery = (doc: JsonObject) => ['discovery_type', 'service_name', 'discovery_args'].some(k => doc[k] !== undefined);

export function upstreamIssues(value: JsonObject) {
  const nodes = nodesOf(value.nodes);
  const problems: { path: string; message: string }[] = [];
  const add = (path: string, message: string) => problems.push({ path, message });
  if (discovery(value)) {
    if (value.nodes !== undefined) add('json', '服务发现与静态节点互斥');
    if (!str(value.discovery_type).trim()) add('discovery_type', '请填写发现类型');
    if (!str(value.service_name).trim()) add('service_name', '请填写服务名');
  } else if (!nodes.length) add('nodes', '请添加节点或配置服务发现');
  if (value.type === 'chash' && !value.key && value.hash_on !== 'consumer') add('key', '请填写哈希键或选择 Consumer');
  if (value.pass_host === 'rewrite' && !value.upstream_host) add('upstream_host', '请填写改写 Host');
  const checks = object(value.checks);
  for (const [key, entry] of Object.entries({ 'checks.active': checks.active, 'checks.passive': checks.passive,
    timeout: value.timeout, discovery_args: value.discovery_args })) {
    if (entry !== undefined && object(entry) !== entry) add(key, key + ' 须为对象');
  }
  if (value.checks !== undefined && checks !== value.checks) add('json', 'checks 须为对象');
  if (value.timeout && Object.values(object(value.timeout)).some(v => typeof v !== 'number' || v <= 0)) add('timeout', '超时须为正数');
  const groups = new Map<number, number>();
  if (!discovery(value)) nodes.forEach((node, i) => {
    const path = 'nodes.' + i + '.';
    if (!node.host.trim()) add(path + 'host', '节点 ' + (i + 1) + ' 缺少主机');
    if (node.port !== undefined && (!Number.isInteger(node.port) || node.port < 1 || node.port > 65535))
      add(path + (Array.isArray(value.nodes) ? 'port' : 'host'), '节点 ' + (i + 1) + ' 端口无效');
    if (node.weight === undefined || node.weight < 0) add(path + 'weight', '节点 ' + (i + 1) + ' 权重无效');
    groups.set(node.priority, (groups.get(node.priority) ?? 0) + (node.weight ?? 0));
  });
  for (const [priority, total] of groups) if (total <= 0)
    add('nodes.' + nodes.findIndex(n => n.priority === priority) + '.weight', '优先级 ' + priority + ' 组至少需要一个正权重');
  return problems;
}
