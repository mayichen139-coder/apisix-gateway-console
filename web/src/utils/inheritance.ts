import catalog from '../data/plugins-3.15.json' with { type: 'json' };
import type { Json, JsonObject, Plugin, ResourceItem } from '../types';
import { listOrSingle, object, str, num, pretty } from './json.ts';

export const basePlugins: Plugin[] = catalog;
const httpDefaults = new Map(basePlugins.filter((plugin) => plugin.subsystem === 'http').map((plugin) => [plugin.name, plugin]));
export const pluginKey = (plugin: Plugin) => plugin.subsystem.toLowerCase() + ':' + plugin.name;
export function mergePluginCatalog(plugins: Plugin[]) {
  const merged = new Map(basePlugins.map((plugin) => [pluginKey(plugin), plugin]));
  for (const plugin of plugins) {
    const key = pluginKey(plugin);
    const base = merged.get(key);
    merged.set(key, { ...base, ...plugin, category: plugin.category || base?.category || '其他',
      desc: plugin.desc || base?.desc || '', phases: plugin.phases?.length ? plugin.phases : base?.phases ?? [],
      custom: plugin.custom || base?.custom || false });
  }
  return [...merged.values()];
}

type ResourceInput = ResourceItem | JsonObject;
type Source = 'none' | 'inherited' | 'overridden' | 'route';
export type PluginSource = 'inherited' | 'overridden' | 'plugin_config' | 'route';
export interface EffectivePlugin {
  name: string; priority: number; phases: string[]; sourceType: PluginSource; sourceLabel: string;
  baseline?: { type: 'services' | 'plugin_configs'; id: string; name: string; config: Json };
  serviceCfg?: Json; pcCfg?: Json; routeCfg?: Json; effectiveCfg: Json;
  disabled: boolean; loaded?: boolean; isCustom: boolean;
}
function valueFor(items: readonly ResourceInput[], id: string): JsonObject | undefined {
  if (!id) return;
  const found = items.find((item) => str(item.id) === id);
  if (found) {
    if ('hash' in found && 'value' in found) return { ...object(found.value), id };
    return found as JsonObject;
  }
}

export function resolveRouteInheritance(
  route: JsonObject, services: readonly ResourceInput[], upstreams: readonly ResourceInput[],
  pluginConfigs: readonly ResourceInput[], metadata?: readonly Plugin[],
) {
  const svc = valueFor(services, str(route.service_id));
  const pc = valueFor(pluginConfigs, str(route.plugin_config_id));
  const svcId = str(svc?.upstream_id);
  const routeId = str(route.upstream_id);
  const svcInline = svc?.upstream && object(svc.upstream);
  const routeInline = route.upstream && object(route.upstream);
  const hasServiceUp = Boolean(svcId || svcInline);
  const ownUp = Boolean(routeId || routeInline);
  const id = ownUp ? routeId : svcId;
  const inlineObj = id ? undefined : (ownUp ? routeInline : svcInline) || undefined;
  const upSource: Source = ownUp ? hasServiceUp && (!id || id !== svcId) ? 'overridden' : 'route' : hasServiceUp ? 'inherited' : 'none';
  const upstream = {
    id, obj: valueFor(upstreams, id), isInline: Boolean(inlineObj), inlineObj, svcId,
    svcObj: valueFor(upstreams, svcId), sourceType: upSource,
    sourceLabel: upSource === 'overridden' ? 'Route 覆盖 Service' : upSource === 'inherited' ? '继承自 Service' :
      routeInline ? 'Route 内嵌' : id ? 'Route 直绑' : '无上游',
  };

  const routeHosts = listOrSingle(route, 'hosts', 'host');
  const serviceHosts = svc ? listOrSingle(svc, 'hosts', 'host') : [];
  const hasRouteHosts = routeHosts.length > 0;
  const hostSource: Source = hasRouteHosts ? serviceHosts.length ? 'overridden' : 'route' : serviceHosts.length ? 'inherited' : 'none';
  const hosts = { value: hasRouteHosts ? routeHosts : serviceHosts, routeValue: routeHosts, svcValue: serviceHosts,
    sourceType: hostSource, sourceLabel: { none: '任意 Host', inherited: '继承自 Service', overridden: 'Route 覆盖 Service', route: 'Route 配置' }[hostSource] };
  const routeWs = typeof route.enable_websocket === 'boolean' ? route.enable_websocket : undefined;
  const svcWs = typeof svc?.enable_websocket === 'boolean' ? svc.enable_websocket : undefined;
  const wsSource: Source = routeWs !== undefined ? svcWs !== undefined && svcWs !== routeWs ? 'overridden' : 'route' : svcWs !== undefined ? 'inherited' : 'none';
  const websocket = { value: routeWs ?? svcWs ?? false, routeValue: routeWs, svcValue: svcWs,
    sourceType: wsSource, sourceLabel: { none: '默认关闭', inherited: '继承自 Service', overridden: 'Route 覆盖 Service', route: 'Route 配置' }[wsSource] };

  const servicePlugins = object(svc?.plugins);
  const configPlugins = object(pc?.plugins);
  const routePlugins = object(route.plugins);
  const names = Object.keys({ ...servicePlugins, ...configPlugins, ...routePlugins });
  const plugins = names.flatMap((name): EffectivePlugin[] => {
    const serviceCfg = Object.hasOwn(servicePlugins, name) ? servicePlugins[name] : undefined;
    const pcCfg = Object.hasOwn(configPlugins, name) ? configPlugins[name] : undefined;
    const routeCfg = Object.hasOwn(routePlugins, name) ? routePlugins[name] : undefined;
    const origin = pcCfg !== undefined ? pc : svc;
    const config = pcCfg !== undefined ? pcCfg : serviceCfg;
    const baseline: EffectivePlugin['baseline'] = config !== undefined && origin ? {
      type: pcCfg !== undefined ? 'plugin_configs' : 'services', id: str(origin.id),
      name: str(origin.name) || str(origin.id), config,
    } : undefined;
    const effectiveCfg = routeCfg !== undefined ? routeCfg : baseline?.config;
    if (effectiveCfg === undefined) return [];
    const sourceType: PluginSource = routeCfg !== undefined ? baseline ? 'overridden' : 'route' : pcCfg !== undefined ? 'plugin_config' : 'inherited';
    const info = metadata?.find((plugin) => plugin.subsystem.toLowerCase() === 'http' && plugin.name === name);
    const defaults = httpDefaults.get(name);
    const meta = object(object(effectiveCfg)._meta);
    return [{
      name, serviceCfg, pcCfg, routeCfg, effectiveCfg, baseline, sourceType,
      sourceLabel: { inherited: '继承自 Service', overridden: pcCfg !== undefined ? 'Route 整块覆盖 Plugin Config' : 'Route 整块覆盖 Service',
        plugin_config: '来自 Plugin Config', route: 'Route 直挂' }[sourceType],
      priority: num(meta.priority, info?.priority ?? defaults?.priority ?? 0),
      phases: info?.phases?.length ? info.phases : defaults?.phases ?? [],
      disabled: meta.disable === true, loaded: info?.loaded, isCustom: info?.custom ?? defaults?.custom ?? false,
    }];
  }).sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name));

  const effectiveObject = structuredClone(route);
  delete effectiveObject.upstream;
  delete effectiveObject.upstream_id;
  if (id) effectiveObject.upstream_id = ownUp ? route.upstream_id : svc?.upstream_id;
  if (inlineObj) effectiveObject.upstream = structuredClone(inlineObj);
  if (!hasRouteHosts && hosts.value.length) effectiveObject.hosts = [...hosts.value];
  effectiveObject.enable_websocket = websocket.value;
  if (route.timeout === undefined && svc?.timeout !== undefined) effectiveObject.timeout = structuredClone(svc.timeout);
  effectiveObject.plugins = Object.fromEntries(plugins.map((plugin) => [plugin.name, structuredClone(plugin.effectiveCfg)]));

  return {
    svc, pc, upstream, hosts, websocket, plugins, effectiveObject,
    activePlugins: plugins.filter((plugin) => !plugin.disabled && plugin.loaded !== false),
    inheritedPlugins: plugins.filter((plugin) => plugin.sourceType === 'inherited'),
    overriddenPlugins: plugins.filter((plugin) => plugin.sourceType === 'overridden'),
    routeOnlyPlugins: plugins.filter((plugin) => plugin.sourceType === 'route'),
  };
}
export type ResolvedRoute = ReturnType<typeof resolveRouteInheritance>;

function sorted(value: Json): Json {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort()
    .map((key) => [key, value[key] === undefined ? undefined : sorted(value[key])]));
  return value;
}
export interface DiffLine { type: 'ctx' | 'add' | 'del'; text: string; before?: number; after?: number }
export function computeLineDiff(before?: Json, after?: Json): DiffLine[] {
  const lines = (value: Json | undefined) => value === undefined || value === null ? [] :
    (typeof value === 'string' ? value : pretty(sorted(value))).split('\n');
  const a = lines(before);
  const b = lines(after);
  const matches: [number, number][] = [];

  function lengths(start: number, end: number, left: number, right: number, reverse = false) {
    const result = new Uint32Array(right - left + 1);
    for (let i = 0; i < end - start; i++) {
      let diagonal = 0;
      for (let j = 1; j < result.length; j++) {
        const previous = result[j];
        result[j] = a[reverse ? end - 1 - i : start + i] === b[reverse ? right - j : left + j - 1]
          ? diagonal + 1 : Math.max(previous, result[j - 1]);
        diagonal = previous;
      }
    }
    return result;
  }
  function lcs(start: number, end: number, left: number, right: number) {
    while (start < end && left < right && a[start] === b[left]) matches.push([start++, left++]);
    let suffix = 0;
    while (start < end - suffix && left < right - suffix && a[end - 1 - suffix] === b[right - 1 - suffix]) suffix++;
    const ae = end - suffix;
    const be = right - suffix;
    if (ae - start === 1) {
      const found = b.indexOf(a[start], left);
      if (found >= 0 && found < be) matches.push([start, found]);
    } else if (start < ae && left < be) {
      const middle = Math.floor((start + ae) / 2);
      const forward = lengths(start, middle, left, be);
      const backward = lengths(middle, ae, left, be, true);
      let split = 0;
      let score = -1;
      for (let j = 0; j <= be - left; j++) {
        const next = forward[j] + backward[be - left - j];
        if (next > score) { split = j; score = next; }
      }
      if (score > 0) {
        lcs(start, middle, left, left + split);
        lcs(middle, ae, left + split, be);
      }
    }
    for (let offset = suffix; offset > 0; offset--) matches.push([end - offset, right - offset]);
  }
  lcs(0, a.length, 0, b.length);
  const result: DiffLine[] = [];
  let i = 0;
  let j = 0;
  for (const [ai, bi] of [...matches, [a.length, b.length] as [number, number]]) {
    while (i < ai) { result.push({ type: 'del', text: a[i], before: i + 1 }); i++; }
    while (j < bi) { result.push({ type: 'add', text: b[j], after: j + 1 }); j++; }
    if (ai < a.length) { result.push({ type: 'ctx', text: a[i], before: i + 1, after: j + 1 }); i++; j++; }
  }
  return result;
}
