import type { Json, JsonObject, ResourceItem } from '../types';

export const object = (value: unknown): JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
export const array = (value: unknown): Json[] => Array.isArray(value) ? value : [];
export const strings = (value: unknown): string[] => array(value).filter((item): item is string => typeof item === 'string');
export const str = (value: unknown, fallback = '') => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : fallback;
export const num = (value: unknown, fallback = 0) => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
export const pretty = (value: unknown) => JSON.stringify(value ?? null, null, 2);
export const label = (item: ResourceItem) => str(item.value.name || item.value.username || item.value.desc || item.id);
export const named = (value: JsonObject | undefined, fallback = '—') => str(value?.name || value?.id, fallback);
export const listOrSingle = (doc: JsonObject, plural: string, single: string) =>
  Array.isArray(doc[plural]) ? strings(doc[plural]) : str(doc[single]) ? [str(doc[single])] : [];
export function parseObject(text: string): JsonObject {
  const parsed: unknown = JSON.parse(text);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('请输入 JSON 对象');
  return parsed as JsonObject;
}
export function change(doc: JsonObject, key: string, value: Json | undefined) {
  const updated = { ...doc };
  if (value === undefined) delete updated[key];
  else updated[key] = value;
  return updated;
}
export const isRedacted = (value: unknown) => typeof value === 'string' &&
  (/^\*{3,}/.test(value) || /^(?:\[|<)?(?:redacted|masked|脱敏|已配置)(?:\]|>)?$/i.test(value));
const sensitive = /(?:password|secret|token|authorization|api[_-]?key|^pass$|^cookie$|^keys?$|_(?:key|passwd|passphrase)$)/i;
const limitPlugins = new Set(['limit-count', 'limit-req', 'limit-conn']);
export function mask(value: Json | undefined, preserveStatus = false, parent = ''): Json | undefined {
  if (Array.isArray(value)) return value.map((item) => mask(item, preserveStatus, parent) ?? null);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => {
      const limitKey = key.toLowerCase() === 'key' && limitPlugins.has(parent.toLowerCase());
      const protectedKey = limitKey ? typeof item === 'string' && item.trimStart().startsWith('-----BEGIN') : sensitive.test(key);
      return [key, protectedKey && typeof item === 'string' && item && !item.startsWith('$secret://') && !item.startsWith('env://')
        ? (preserveStatus && !isRedacted(item) ? '•••• 已填写' : '•••• 已配置') : mask(item, preserveStatus, key)];
    }));
  }
  return value;
}
export function hasRedaction(value: Json | undefined): boolean {
  if (isRedacted(value)) return true;
  return value !== null && typeof value === 'object' && Object.values(value).some(hasRedaction);
}
export function stripRedactions(value: Json): Json {
  if (Array.isArray(value)) return value.map(stripRedactions);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .filter(([, item]) => !isRedacted(item)).map(([key, item]) => [key, item === undefined ? undefined : stripRedactions(item)]));
  return value;
}
export const formatDate = (value?: Json) => {
  if (value === undefined || value === null || value === '' || value === 0) return '—';
  const date = new Date(typeof value === 'number' && value < 1e12 ? value * 1000 : str(value));
  if (typeof value === 'number' && value >= 1e12) date.setTime(value);
  return Number.isNaN(date.getTime()) ? str(value, '—') : date.toLocaleString('zh-CN', { hour12: false });
};
export const errorText = (error: unknown) => error instanceof Error ? error.message : String(error || '请求失败');
export const displayLogin = (value?: string) => (value ?? '').replace(/@oidc(?:-[0-9a-f-]+)?$/i, '');
export async function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return; } catch { /* Try the intranet HTTP fallback. */ }
  }
  const active = document.activeElement;
  const input = document.createElement('textarea');
  input.value = text;
  input.readOnly = true;
  input.style.cssText = 'position:fixed;left:-10000px;top:0';
  (active?.closest('[role="dialog"]') ?? document.body).append(input);
  try {
    input.select();
    if (!document.execCommand('copy')) throw new Error('无法复制，请手动选择文本复制');
  } finally {
    input.remove();
    if (active instanceof HTMLElement) active.focus({ preventScroll: true });
  }
}
export const messageText = (payload: Json) => typeof payload === 'string' ? payload : str(object(payload).message || object(payload).error, pretty(payload));
export function download(name: string, value: unknown) {
  const url = URL.createObjectURL(new Blob([pretty(value)], { type: 'application/json' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
