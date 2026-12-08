import type { Json, JsonObject } from '../types';
import { array, num, object, str } from './json';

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
export function upstreamIssues(value: JsonObject) {
  const nodes = nodesOf(value.nodes);
  const problems: string[] = [];
  if (value.discovery_type && nodes.length) problems.push('服务发现与固定节点不能同时配置。');
  if (!nodes.length && !value.discovery_type) problems.push('请添加上游节点或配置服务发现。');
  if (value.discovery_type && !value.service_name) problems.push('服务发现需要 service_name。');
  if (value.type === 'chash' && !value.key && value.hash_on !== 'consumer') problems.push('一致性哈希需要配置 key 或使用 Consumer 策略。');
  if (nodes.some((node) => !node.host || node.weight === undefined || node.weight < 0 ||
    node.port !== undefined && (!Number.isInteger(node.port) || node.port < 1 || node.port > 65535))) problems.push('节点必须指定主机、有效端口和非负权重。');
  const groups = new Map<number, number>();
  for (const node of nodes) groups.set(node.priority, (groups.get(node.priority) ?? 0) + (node.weight ?? 0));
  for (const [priority, total] of groups) if (total <= 0) problems.push(`优先级 ${priority} 组至少需要一个正权重节点。`);
  return problems;
}
