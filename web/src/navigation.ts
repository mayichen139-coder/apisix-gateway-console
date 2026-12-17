import { segment, withQuery } from './api';
import { hasPerm } from './utils/perm';
import type { ResourceType, User } from './types';

export const paths: Record<ResourceType, string> = {
  routes: '/routes', stream_routes: '/stream-routes', services: '/services', upstreams: '/upstreams',
  protos: '/protos', consumers: '/consumers', credentials: '/consumers', consumer_groups: '/consumer-groups',
  plugin_configs: '/plugin-configs', global_rules: '/global-rules', plugin_metadata: '/plugin-metadata',
  ssls: '/ssls', secrets: '/secrets',
};
export const hasDetail = (type: ResourceType) => ['routes', 'services', 'upstreams'].includes(type);
type DeepLink = { tab?: string; section?: string; plugin?: string; edit?: string };
export const detailPath = (type: ResourceType, id: string, env: string, options: DeepLink = {}) =>
  type === 'credentials' && id.includes('/') ? withQuery(paths.consumers, {
    env, item: id.split('/')[0], credential: id.split('/')[1], ...options,
  }) : hasDetail(type) ? withQuery(paths[type] + '/detail/' + segment(id), { env, ...options }) :
    withQuery(paths[type] ?? '/snapshots', { env, item: id, ...options });
export const editPath = (type: ResourceType, env: string, id?: string, clone?: string) => {
  if (!id) return withQuery(paths[type] + '/new', { env, clone });
  return detailPath(type, id, env, { edit: 'all' });
};

export function resourceKey(location: { pathname: string; search: string }, fallbackEnv: string) {
  const params = new URLSearchParams(location.search);
  const target = location.pathname.endsWith('/new') ? params.get('clone') : params.get('item');
  return JSON.stringify([params.get('env') ?? fallbackEnv, location.pathname, target, params.get('credential'), params.get('create')]);
}
export const historyPath = (type?: ResourceType, id?: string, envId?: string, version?: string) =>
  withQuery('/snapshots', { resource_type: type, resource_id: id, env: envId, version });

const pagePermissions: Record<string, string> = {
  '/': 'overview', '/routes': 'routes', '/stream-routes': 'stream_routes', '/simulator': 'routes',
  '/services': 'services', '/upstreams': 'upstreams', '/protos': 'security',
  '/consumers': 'consumers', '/consumer-groups': 'consumers', '/plugins': 'plugin_catalog',
  '/plugin-configs': 'plugin_catalog', '/global-rules': 'plugin_catalog', '/plugin-metadata': 'plugin_catalog',
  '/templates': 'plugin_catalog', '/ssls': 'security', '/secrets': 'security',
  '/snapshots': 'snapshots', '/audit': 'logs', '/settings/environments': 'environments',
  '/settings/transfer': 'transfer', '/settings/users': 'auth_settings',
};

export function canOpenPage(user: User, path: string) {
  const name = pagePermissions[path];
  return !name || hasPerm(user, 'apisix:menu:' + name);
}

