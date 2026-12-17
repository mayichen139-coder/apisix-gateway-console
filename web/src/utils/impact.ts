import type { JsonObject, ResourceItem } from '../types';
import { fieldChanges } from './changes.ts';
import { resolveRouteInheritance } from './inheritance.ts';
import { listOrSingle, object, str } from './json.ts';

export type ParentType = 'services' | 'upstreams';
export type Relation = '直接引用' | '继承生效' | '本地覆写' | '公共配置覆写' | '来源未知';
export interface ImpactField { name: string; plugin?: string; relation: Relation; changed: boolean }
export interface ImpactRow { route: ResourceItem; fields: ImpactField[] }

const defaults = (doc: JsonObject) => ({
  hosts: listOrSingle(doc, 'hosts', 'host'),
  upstream: doc.upstream_id ?? doc.upstream,
  enable_websocket: doc.enable_websocket, timeout: doc.timeout, plugins: object(doc.plugins),
});

export function analyzeImpact(type: ParentType, id: string, before: JsonObject, after: JsonObject,
  routes: ResourceItem[], services: ResourceItem[], configs: ResourceItem[]): ImpactRow[] {
  const parents = type === 'services' ? [{ ...after, id }] : services;
  const old = defaults(before);
  const next = defaults(after);
  const upstreamChanged = fieldChanges(before, after).some(({ keys }) =>
    !['id', 'name', 'desc', 'labels', 'create_time', 'update_time'].includes(keys[0]));
  const linked = new Set(services.filter(s => str(s.value.upstream_id) === id).map(s => s.id));
  const names = Object.keys({ ...old.plugins, ...next.plugins });
  const rows: ImpactRow[] = [];
  for (const route of routes) {
    const doc = route.value;
    const serviceId = str(doc.service_id);
    if (type === 'services' ? serviceId !== id : !linked.has(serviceId) && str(doc.upstream_id) !== id) continue;
    const effective = resolveRouteInheritance(doc, parents, [], configs);
    const fields: ImpactField[] = [];
    if (type === 'upstreams') {
      const relation = effective.upstream.id !== id ? '本地覆写' :
        effective.upstream.sourceType === 'inherited' ? '继承生效' : '直接引用';
      fields.push({ name: 'Upstream', relation, changed: upstreamChanged });
    } else {
      fields.push({ name: 'Service', relation: '直接引用', changed: false });
      for (const key of ['hosts', 'upstream', 'enable_websocket', 'timeout'] as const) {
        if (key === 'hosts' ? !old.hosts.length && !next.hosts.length : old[key] === undefined && next[key] === undefined) continue;
        const own = key === 'hosts' ? effective.hosts.routeValue.length > 0 :
          key === 'upstream' ? Boolean(doc.upstream || str(doc.upstream_id)) : doc[key] !== undefined;
        fields.push({ name: key, relation: own ? '本地覆写' : '继承生效', changed: !!fieldChanges(old[key], next[key]).length });
      }
      for (const name of names) {
        const plugin = effective.plugins.find(p => p.name === name);
        const relation = plugin?.routeCfg !== undefined ? '本地覆写' : doc.plugin_config_id && !effective.pc ? '来源未知' :
          plugin?.pcCfg !== undefined ? '公共配置覆写' : '继承生效';
        fields.push({ name, plugin: name, relation, changed: !!fieldChanges(old.plugins[name], next.plugins[name]).length });
      }
    }
    rows.push({ route, fields });
  }
  return rows;
}
