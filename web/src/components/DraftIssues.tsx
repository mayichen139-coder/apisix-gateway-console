import { Button } from 'antd';
import type { ResourceDraft } from './ResourceDraft';

export interface Issue { path: string; message: string }

export function DraftIssues({ draft, issues, locate }: {
  draft: ResourceDraft; issues: Issue[]; locate: (path: string) => void;
}) {
  const entries = draft.parseError ? [{ path: 'json', message: 'JSON 语法错误' }] :
    draft.invalidFields.length ? draft.invalidFields.map(path => ({ path, message: path + ' 无效' })) : issues;
  return entries.length ? <div role="alert" className="draft-issues">
    {entries.map(({ path, message }, index) => <Button type="link" size="small" danger key={index}
      onClick={() => locate(path)}>{message}</Button>)}
  </div> : null;
}

export function issueSection(path: string) {
  const key = path.split('.')[0];
  if (['id', 'name', 'desc', 'labels', 'status', 'priority', 'type', 'scheme'].includes(key)) return 'basic';
  if (['uri', 'uris', 'host', 'hosts', 'vars', 'methods', 'filter_func', 'remote_addr', 'remote_addrs'].includes(key)) return 'match';
  if (['target', 'service_id', 'upstream', 'upstream_id', 'timeout', 'enable_websocket'].includes(key)) return 'forward';
  if (['nodes', 'discovery_type', 'discovery_args', 'service_name'].includes(key)) return 'nodes';
  if (['checks', 'plugins'].includes(key)) return key;
  if (key === 'plugin_config_id') return 'plugins';
  if (['tls', 'keepalive_pool', 'hash_on', 'key', 'pass_host', 'upstream_host', 'retries'].includes(key)) return 'advanced';
  return 'json';
}

// Tabs and the lazy Monaco editor can mount after the section enters edit mode.
export function focusField(path: string) {
  const start = performance.now();
  function find() {
    const root = document.querySelector('.ant-tabs-tabpane-active');
    const [, plugin, field] = path.split('.');
    const editor = path.startsWith('plugins.') ? root?.querySelector('[data-plugin-editor="' + CSS.escape(plugin) + '"]') : undefined;
    const scope = editor !== undefined ? editor?.querySelector('[data-field="' + CSS.escape(field ?? '') + '"]') ?? editor :
      path === 'json' ? root?.querySelector('.monaco-frame') :
      root?.querySelector('[data-field="' + CSS.escape(path) + '"]');
    if (scope) {
      for (let node = scope.parentElement; node; node = node.parentElement)
        if (node instanceof HTMLDetailsElement) node.open = true;
      const target = scope.querySelector<HTMLElement>('[aria-invalid="true"], .ant-input-status-error, .monaco-editor textarea') ??
        scope.querySelector<HTMLElement>('textarea, input:not([type="radio"])') ??
        scope.querySelector<HTMLElement>('button, [tabindex="0"], input');
      if (target && !(editor && target.classList.contains('ant-segmented-item-input'))) {
        target.scrollIntoView({ block: 'center' });
        target.focus({ preventScroll: true });
        return;
      }
    }
    if (performance.now() - start < 3000) requestAnimationFrame(find);
  }
  requestAnimationFrame(find);
}
