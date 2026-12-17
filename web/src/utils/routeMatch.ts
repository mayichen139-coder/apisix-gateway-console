import ipaddr from 'ipaddr.js';
import type { Json, JsonObject, Plugin, ResourceItem } from '../types';
import { array, listOrSingle, num, object, str, strings } from './json.ts';
import { resolveRouteInheritance } from './inheritance.ts';
import { runRegex } from './regex.ts';

export interface MatchRequest {
  host: string; uri: string; method: string; ip: string; port: string; headers: string; query: string; cookies: string;
}
export const matchPath = (pattern: string, path: string) => pattern === path || (pattern.endsWith('*') && path.startsWith(pattern.slice(0, -1)));
export function matchHost(pattern: string, input: string) {
  const a = pattern.toLowerCase();
  const b = input.toLowerCase().replace(/:\d+$/, '');
  return a === b || a === '*' || a.startsWith('*.') && b.endsWith(a.slice(1)) || a.endsWith('.*') && b.startsWith(a.slice(0, -1));
}
const overlap = (a: string, b: string) => matchPath(a, b) || matchPath(b, a);
const hostOverlap = (a: string, b: string) => matchHost(a, b) || matchHost(b, a) ||
  a.startsWith('*.') && b.endsWith('.*') || b.startsWith('*.') && a.endsWith('.*');
export function routeConflicts(route: JsonObject, items: ResourceItem[], services: ResourceItem[]) {
  if (route.status === 0) return [];
  const hosts = resolveRouteInheritance(route, services, [], []).hosts.value;
  const paths = listOrSingle(route, 'uris', 'uri');
  const methods = strings(route.methods);
  return items.filter((item) => {
    const dto = item.value;
    if (str(route.id) === item.id || dto.status === 0) return false;
    const otherMethods = strings(dto.methods);
    const otherHosts = resolveRouteInheritance(dto, services, [], []).hosts.value;
    return (!hosts.length || !otherHosts.length || hosts.some((host) => otherHosts.some((other) => hostOverlap(host, other)))) &&
      (!methods.length || !otherMethods.length || methods.some((method) => otherMethods.includes(method))) &&
      paths.some((path) => listOrSingle(dto, 'uris', 'uri').some((other) => overlap(path, other)));
  });
}
export function localRouteIssues(route: JsonObject, services: ResourceItem[], upstreams: ResourceItem[], configs: ResourceItem[]) {
  const issues = forwardIssues(route);
  const paths = listOrSingle(route, 'uris', 'uri');
  if (!paths.length || paths.some(path => !path.startsWith('/'))) issues.push({ path: 'uri', message: '至少填写一个以 / 开头的 URI' });
  if (new Set(paths).size !== paths.length) issues.push({ path: 'uri', message: '匹配 URI 不能重复' });
  if (route.uri !== undefined && route.uris !== undefined) issues.push({ path: 'uri', message: 'uri 与 uris 互斥' });
  if (route.host !== undefined && route.hosts !== undefined) issues.push({ path: 'hosts', message: 'host 与 hosts 互斥' });
  for (const [key, items] of [['service_id', services], ['upstream_id', upstreams], ['plugin_config_id', configs]] as const) {
    if (route[key] && !items.some((item) => item.id === str(route[key]))) issues.push({ path: key, message: `${key} 引用未找到 · ${str(route[key])}` });
  }
  return issues;
}
export function forwardIssues(doc: JsonObject) {
  const issues: { path: string; message: string }[] = [];
  if (doc.timeout !== undefined) {
    for (const key of ['connect', 'send', 'read']) {
      if (num(object(doc.timeout)[key]) <= 0) issues.push({ path: 'timeout.' + key, message: key + ' 超时须为正数' });
    }
  }
  if (doc.upstream && doc.upstream_id) issues.push({ path: 'upstream_id', message: '引用与内嵌上游互斥' });
  return issues;
}
function ipMatch(address: string, candidate: string) {
  try {
    const ip = ipaddr.parse(address);
    if (candidate.includes('/')) {
      const [network, bits] = ipaddr.parseCIDR(candidate);
      return ip.kind() === network.kind() && ip.match(network, bits);
    }
    return ip.toNormalizedString() === ipaddr.parse(candidate).toNormalizedString();
  } catch { return false; }
}
function variables(request: MatchRequest) {
  const values = new Map<string, string>([['host', request.host], ['http_host', request.host], ['uri', request.uri.split('?')[0]],
    ['request_uri', request.uri], ['request_method', request.method], ['remote_addr', request.ip], ['server_port', request.port]]);
  for (const line of request.headers.split('\n')) {
    const index = line.indexOf(':');
    if (index > 0) values.set('http_' + line.slice(0, index).trim().toLowerCase().replaceAll('-', '_'), line.slice(index + 1).trim());
  }
  const query = request.query || request.uri.split('?')[1] || '';
  for (const [key, value] of new URLSearchParams(query)) if (!values.has('arg_' + key)) values.set('arg_' + key, value);
  for (const pair of (request.cookies || values.get('http_cookie') || '').split(';')) {
    const index = pair.indexOf('=');
    if (index > 0) values.set('cookie_' + pair.slice(0, index).trim(), pair.slice(index + 1).trim());
  }
  return values;
}
interface ExpressionResult { ok: boolean; reason?: string; unsupported?: boolean }
async function evaluate(expression: Json, values: Map<string, string>): Promise<ExpressionResult> {
  const [name, op, expected] = array(expression);
  if (['AND', 'OR', '!AND', '!OR'].includes(str(name))) {
    const results: ExpressionResult[] = [];
    for (const entry of array(expression).slice(1)) results.push(await evaluate(entry, values));
    const or = str(name).endsWith('OR');
    if (or && results.some((result) => result.ok)) return { ok: !str(name).startsWith('!'), unsupported: results.some(r => r.unsupported) };
    const unsupported = results.find((result) => result.unsupported);
    if (unsupported) return unsupported;
    const ok = or ? results.some((result) => result.ok) : results.every((result) => result.ok);
    return { ok: str(name).startsWith('!') ? !ok : ok, reason: 'vars 分组未匹配' };
  }
  if (typeof name !== 'string' || typeof op !== 'string' || expected === undefined) return { ok: false, unsupported: true, reason: '无法解析 vars 条件' };
  if (!values.has(name) && !/^(http|arg|cookie)_/.test(name)) return { ok: false, unsupported: true, reason: `本地模拟不支持变量 ${name}` };
  const actual = values.get(name);
  const equal = () => expected === null ? actual === undefined : typeof expected === 'number' ?
    actual !== undefined && Number(actual) === expected : String(expected) === actual;
  let ok: boolean;
  switch (op) {
    case '==': ok = equal(); break;
    case '~=': ok = !equal(); break;
    case 'in': ok = array(expected).some((item) => String(item) === actual); break;
    case 'has': ok = actual?.includes(str(expected)) ?? false; break;
    case 'ipmatch': ok = (Array.isArray(expected) ? strings(expected) : [str(expected)]).some((item) => ipMatch(actual ?? '', item)); break;
    case '>': case '<': case '>=': case '<=': {
      const a = actual === undefined ? NaN : Number(actual);
      const b = Number(expected);
      ok = op === '>' ? a > b : op === '<' ? a < b : op === '>=' ? a >= b : a <= b;
      break;
    }
    case '~~': case '~*': {
      const result = await runRegex(str(expected), actual ?? '', undefined, op === '~*' ? 'i' : undefined);
      if (result.error) return { ok: false, unsupported: true, reason: `${name} 正则无法模拟：${result.error}` };
      ok = actual !== undefined && result.matched;
      break;
    }
    default: return { ok: false, unsupported: true, reason: `本地模拟不支持运算符 ${op}` };
  }
  return { ok, reason: ok ? undefined : `vars 条件未命中：${name} ${op}` };
}
export async function simulate(request: MatchRequest, routes: ResourceItem[], services: ResourceItem[], upstreams: ResourceItem[], configs: ResourceItem[], plugins?: Plugin[]) {
  const path = request.uri.split('?')[0] || '/';
  const values = variables(request);
  let uncertain = false;
  const rejected: { route: ResourceItem; reason: string }[] = [];
  const eligible: { route: ResourceItem; effective: ReturnType<typeof resolveRouteInheritance>; uri: string; priority: number; hostRank: number }[] = [];
  for (const route of routes) {
    const doc = route.value;
    const effective = resolveRouteInheritance(doc, services, upstreams, configs, plugins);
    const hosts = effective.hosts.value;
    const uris = listOrSingle(doc, 'uris', 'uri').filter((uri) => matchPath(uri, path))
      .sort((a, b) => Number(b === path) - Number(a === path) || b.length - a.length);
    const methods = strings(doc.methods);
    const addresses = listOrSingle(doc, 'remote_addrs', 'remote_addr');
    let reason = '';
    if (doc.status === 0) reason = '路由已停用';
    else if (hosts.length && !hosts.some((host) => matchHost(host, request.host))) reason = 'Host 不匹配 · ' + hosts.join(', ') + ' · ' + effective.hosts.sourceLabel;
    else if (!uris.length) reason = 'URI 未命中 · ' + listOrSingle(doc, 'uris', 'uri').join(', ');
    else if (methods.length && !methods.includes(request.method)) reason = 'Method 不允许 · ' + methods.join(', ');
    else if (addresses.length && !addresses.some((candidate) => ipMatch(request.ip, candidate))) reason = '客户端 IP 不在配置的地址范围内';
    else if (doc.filter_func) { uncertain = true; reason = 'Lua filter_func 需网关验证'; }
    else if (doc.service_id && !effective.svc) reason = '关联 Service 不存在';
    else if (doc.plugin_config_id && !effective.pc) reason = '关联 Plugin Config 不存在';
    else {
      for (const expression of array(doc.vars)) {
        const result = await evaluate(expression, values);
        if (result.unsupported) uncertain = true;
        if (!result.ok) { reason = result.reason ?? 'vars 条件未命中'; break; }
      }
    }
    if (reason) rejected.push({ route, reason });
    else {
      const matchedHosts = hosts.filter((host) => host !== '*' && matchHost(host, request.host));
      const hostRank = matchedHosts.some((host) => !host.includes('*')) ? 2 : Number(matchedHosts.length > 0);
      eligible.push({ route, effective, uri: uris[0], priority: num(doc.priority), hostRank });
    }
  }
  eligible.sort((a, b) => b.hostRank - a.hostRank || b.priority - a.priority ||
    Number(b.uri === path) - Number(a.uri === path) || b.uri.length - a.uri.length || a.route.id.localeCompare(b.route.id));
  const winner = eligible[0];
  const rewrite = object(winner?.effective.activePlugins.find((plugin) => plugin.name === 'proxy-rewrite')?.effectiveCfg);
  let rewritten = str(rewrite.uri, path);
  let rewriteWarning: string | undefined;
  const regexes = strings(rewrite.regex_uri);
  if (!rewrite.uri && regexes.length >= 2) {
    for (let i = 0; i + 1 < regexes.length; i += 2) {
      const result = await runRegex(regexes[i], path, regexes[i + 1]);
      if (result.error) { rewriteWarning = result.error; break; }
      if (result.matched) { rewritten = result.output; break; }
    }
  }
  return { uncertain: uncertain || Boolean(winner?.route.value.script || rewriteWarning || /\$[a-z_{]/i.test(rewritten)), winner, runners: eligible.slice(1), rejected, rewritten, rewriteWarning };
}

type Simulation = Awaited<ReturnType<typeof simulate>>;
export async function compareSimulation(request: MatchRequest, live: ResourceItem[], draft: ResourceItem,
  services: ResourceItem[], upstreams: ResourceItem[], configs: ResourceItem[], plugins?: Plugin[]) {
  const run = (items: ResourceItem[]) => simulate(request, items, services, upstreams, configs, plugins);
  const [online, candidate] = await Promise.all([run(live), run([draft, ...live.filter(item => item.id !== draft.id)])]);
  return { online, candidate };
}

export function simulationRows(online: Simulation, candidate: Simulation) {
  function values(result: Simulation) {
    const hit = result.winner;
    if (!hit) return ['未命中', '—', '—', '—', '—'];
    const up = hit.effective.upstream;
    return [
      [str(hit.route.value.name), hit.route.id].filter(Boolean).join(' · '),
      String(hit.priority), up.id || (up.inlineObj ? JSON.stringify(up.inlineObj) : '—'), result.rewritten,
      hit.effective.activePlugins.map(p => p.name + ' · P ' + p.priority).join(' → ') || '—',
    ];
  }
  const left = values(online);
  const right = values(candidate);
  const plugins = (result: Simulation) => result.winner?.effective.activePlugins ?? [];
  const changedPlugins = plugins(candidate).filter(p => {
    const previous = plugins(online).find(other => other.name === p.name);
    return previous && JSON.stringify(previous.effectiveCfg) !== JSON.stringify(p.effectiveCfg);
  }).map(p => p.name);
  if (changedPlugins.length) right[4] += ' · 参数变化 ' + changedPlugins.join('、');
  return ['命中路由', '优先级', '转发 Upstream', '改写后 URI', '生效插件栈'].map((field, i) => ({
    field, online: left[i], candidate: right[i], changed: left[i] !== right[i],
  }));
}
