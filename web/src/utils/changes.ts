import type { Json, JsonObject } from '../types';

export interface FieldChange { keys: string[]; path: string; before?: Json; after?: Json }
const record = (v?: Json): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);

export function fieldChanges(before?: Json, after?: Json, keys: string[] = []): FieldChange[] {
  if (before === after) return [];
  if ((record(before) || before === undefined) && (record(after) || after === undefined)) {
    const names = Object.keys({ ...before, ...after }).sort();
    if (names.length) return names.flatMap(key => fieldChanges(
      before && Object.hasOwn(before, key) ? before[key] : undefined,
      after && Object.hasOwn(after, key) ? after[key] : undefined, [...keys, key]));
  }
  if (Array.isArray(before) && Array.isArray(after) && JSON.stringify(before) === JSON.stringify(after)) return [];
  const path = keys.map(key => /^[\w-]+$/.test(key) ? key : JSON.stringify(key)).join('.');
  return [{ keys, path, before, after }];
}

const safe = new Set(['status', 'priority', 'name', 'desc', 'methods', 'uri', 'uris', 'host', 'hosts',
  'timeout', 'weight', 'count', 'time_window', 'rejected_code', 'retries', 'type', 'scheme']);
const sensitive = /key|secret|password|token|cert|priv|auth|cookie|credential/i;
const simple = (value?: Json) => value === null || typeof value !== 'object' ||
  (Array.isArray(value) && value.every(item => typeof item === 'string'));
export const displayValue = (value?: Json) => value === undefined ? '—' : JSON.stringify(value);

export function summaryFor(changes: FieldChange[]) {
  const parts = changes.map(({ keys, path, before, after }) => {
    const field = keys[keys.length - 1];
    const parent = keys.slice(0, -1).join('.');
    const known = keys.length === 1 || (keys.length === 3 && keys[0] === 'plugins') ||
      (keys.length === 2 && parent === 'upstream');
    const timeout = ((keys.length === 2 && parent === 'timeout') ||
      (keys.length === 3 && parent === 'upstream.timeout')) && ['connect', 'send', 'read'].includes(field);
    if (sensitive.test(path) || !(known && safe.has(field) || timeout) || !simple(before) || !simple(after)) return path;
    return path + ' ' + displayValue(before) + ' → ' + displayValue(after);
  });
  if (!parts.length) return '';
  const summary = '更新 ' + parts.join('，');
  if (summary.length <= 500) return summary;
  const compact: string[] = [];
  for (const [index, part] of parts.entries()) {
    const next = part.length > 100 ? changes[index].path : part;
    if ([...compact, next].join('，').length > 470) break;
    compact.push(next);
  }
  return '更新 ' + (compact.length ? compact.join('，') + '，' : '') + '共 ' + parts.length + ' 项';
}
