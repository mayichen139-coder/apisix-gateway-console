import type { JsonObject } from '../types';
import { object } from './json.ts';

// The server returns JSON pointers for schema errors and short messages for plugin rules.
export function validationPath(message: string, doc: JsonObject, type: string) {
  const schema = /schema check failed at (\/\S*)/.exec(message);
  const parts = schema?.[1].slice(1).split('/').map(part => part.replaceAll('~1', '/').replaceAll('~0', '~')) ?? [];
  const first = message.replace(/^plugin /, '').split(/[:\s]/)[0];
  if (Object.hasOwn(object(doc.plugins), first) && !message.startsWith('schema ')) {
    const field = schema ? parts[0] : message.split(' ')[1];
    return ['plugins', first, field && Object.hasOwn(object(object(doc.plugins)[first]), field) ? field : ''].filter(Boolean).join('.');
  }
  if (message.includes('requires an upstream or service')) return 'target';
  if (/Missing dependency/.test(message)) {
    for (const key of ['service_id', 'plugin_config_id', 'upstream_id']) if (message.includes(key) && doc[key]) return key;
  }
  const [key, child, leaf] = parts;
  if (!key) return 'json';
  if (key === 'plugins' && child) return parts.slice(0, 3).join('.');
  if (['name', 'desc', 'labels'].includes(key)) return key;
  if (type === 'upstreams') {
    if (key === 'nodes') {
      if (Array.isArray(doc.nodes) && child && ['host', 'port', 'weight', 'priority'].includes(leaf)) return parts.slice(0, 3).join('.');
      return 'nodes';
    }
    if (key === 'checks' && ['active', 'passive'].includes(child)) return 'checks.' + child;
    if (['scheme', 'type', 'key', 'hash_on', 'timeout', 'tls', 'keepalive_pool', 'retries', 'upstream_host',
      'pass_host', 'service_name', 'discovery_args', 'discovery_type'].includes(key)) return key;
  } else {
    if (key === 'timeout') return 'timeout.' + (['connect', 'send', 'read'].includes(child) ? child : 'connect');
    if (key === 'host') return 'hosts';
    if (key === 'uris') return 'uri';
    if (key === 'remote_addr') return 'remote_addrs';
    if (['hosts', 'enable_websocket', 'upstream_id', 'upstream'].includes(key)) return key;
    if (type === 'routes' && ['priority', 'status', 'vars', 'uri', 'methods', 'remote_addrs', 'filter_func', 'service_id', 'plugin_config_id'].includes(key)) return key;
  }
  return 'json';
}
