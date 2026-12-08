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
export const detailPath = (type: ResourceType, id: string) => hasDetail(type) ?
  paths[type] + '/detail/' + segment(id) : withQuery(paths[type] ?? '/snapshots', { item: id });
export const editPath = (type: ResourceType, id?: string, clone?: string) => id ?
  paths[type] + '/edit/' + segment(id) : withQuery(paths[type] + '/new', { clone });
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

