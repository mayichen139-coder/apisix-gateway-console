import { SearchOutlined } from '@ant-design/icons';
import { Input, Modal, Tag } from 'antd';
import { useDeferredValue, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApi, usePlugins, useResources, withQuery } from '../api';
import { snapshotsPath, useConsole } from '../context';
import { canOpenPage, detailPath, historyPath } from '../navigation';
import type { Items, Snapshot } from '../types';
import { mergePluginCatalog, resolveRouteInheritance } from '../utils/inheritance';
import { label, listOrSingle, str } from '../utils/json';
import { Busy, EmptyState, RequestError } from './Common';

interface Result { key: string; type: string; title: string; detail: string; to: string; hosts: string[]; plugins: string[] }
export function CommandPalette({ onClose, pages }: { onClose: () => void; pages: { to: string; title: string }[] }) {
  const { envId, user } = useConsole();
  const navigate = useNavigate();
  const [input, setInput] = useState('');
  const [active, setActive] = useState(0);
  const search = useDeferredValue(input.trim().toLowerCase());
  const routes = useResources(envId, 'routes');
  const services = useResources(envId, 'services');
  const upstreams = useResources(envId, 'upstreams');
  const configs = useResources(envId, 'plugin_configs');
  const plugins = usePlugins(envId);
  const history = useApi<Items<Snapshot>>(snapshotsPath(envId));
  const queries = [routes, services, upstreams, configs, plugins, history];
  const list = useMemo(() => {
    const serviceItems = services.data?.items ?? [];
    const upstreamItems = upstreams.data?.items ?? [];
    const configItems = configs.data?.items ?? [];
    const index: Result[] = pages.map((page) => ({ ...page, key: page.to, type: '页面', detail: page.to, hosts: [], plugins: [] }));
    for (const [type, collection] of [['routes', routes.data?.items ?? []], ['services', serviceItems], ['upstreams', upstreamItems]] as const) {
      for (const item of collection) {
        const route = type === 'routes' ? resolveRouteInheritance(item.value, serviceItems, upstreamItems, configItems) : undefined;
        index.push({ key: type + ':' + item.id, type: type.slice(0, -1), title: label(item), to: detailPath(type, item.id, envId),
          detail: [item.id, str(item.value.desc), ...listOrSingle(item.value, 'uris', 'uri')].filter(Boolean).join(' · '),
          hosts: route?.hosts.value ?? listOrSingle(item.value, 'hosts', 'host'),
          plugins: route?.plugins.map((plugin) => plugin.name) ?? Object.keys(item.value.plugins ?? {}),
        });
      }
    }
    for (const plugin of mergePluginCatalog(plugins.data?.items ?? [])) index.push({
      key: 'plugin:' + plugin.subsystem + ':' + plugin.name, type: 'plugin', title: plugin.name,
      detail: plugin.subsystem.toUpperCase() + ' · ' + plugin.category,
      to: withQuery('/plugins', { env: envId, name: plugin.name, subsystem: plugin.subsystem }), hosts: [], plugins: [plugin.name],
    });
    for (const entry of history.data?.items ?? []) index.push({
      key: 'snapshot:' + entry.id, type: 'snapshot', title: `${entry.resource_name || entry.resource_id} · v${entry.version_no}`,
      detail: [entry.id, entry.resource_id, entry.summary].filter(Boolean).join(' · '),
      to: historyPath(entry.resource_type, entry.resource_id, envId, entry.id), hosts: [], plugins: [],
    });
    const terms = search.split(/\s+/).filter(Boolean);
    return index.filter((item) => canOpenPage(user, item.type === '页面' ? item.to.split('?')[0] : '/' + (item.to.split(/[/?]/)[1] ?? '')) && terms.every((term) => {
      const split = term.indexOf(':');
      const prefix = split > 0 ? term.slice(0, split) : '';
      const value = split > 0 ? term.slice(split + 1) : term;
      const contains = (haystack: string) => haystack.toLowerCase().includes(value);
      if (prefix === 'type') return item.type.startsWith(value) || (item.type + 's').startsWith(value);
      if (prefix === 'host') return item.hosts.some(contains);
      if (prefix === 'plugin') return item.plugins.some(contains);
      if (['route', 'service', 'upstream', 'snapshot'].includes(prefix) && item.type !== prefix) return false;
      return [item.title, item.detail, ...item.hosts, ...item.plugins].some(contains);
    }));
  }, [routes.data, services.data, upstreams.data, configs.data, plugins.data, history.data, search, pages, envId, user]);
  const cursor = Math.min(active, Math.max(list.length - 1, 0));
  function open(result?: Result) { if (result) { navigate(result.to); onClose(); } }
  const failed = queries.find((query) => query.error);
  const incomplete = [routes, services, upstreams, configs].some((query) =>
    Boolean(query.data && query.data.total > (query.data.items?.length ?? 0)));
  let last = '';
  return <Modal open title="搜索当前环境" width={690} footer={null} onCancel={onClose} afterOpenChange={(open) => {
    if (open) document.getElementById('command-search')?.focus();
  }}>
    <div className="stack">
      <Input id="command-search" size="large" autoFocus prefix={<SearchOutlined aria-hidden="true"  />} value={input}
        placeholder="名称、ID、Host、URI 或插件名" aria-label="搜索当前环境"
        role="combobox" aria-expanded={list.length > 0} aria-controls="command-results"
        aria-activedescendant={list.length ? 'command-result-' + cursor : undefined}
        onChange={(event) => { setInput(event.target.value); setActive(0); }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!list.length) return;
            const next = (cursor + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
            setActive(next);
            document.getElementById('command-result-' + next)?.scrollIntoView({ block: 'nearest' });
          } else if (event.key === 'Enter') { event.preventDefault(); open(list[cursor]); }
        }} />
      <span className="muted">支持 <code>type:</code>、<code>host:</code>、<code>plugin:</code> · ↑ ↓ 选择 · Enter 打开 · Esc 关闭</span>
      {failed && <RequestError error={failed.error} retry={() => Promise.all(queries.map((query) => query.refetch()))} />}
      {incomplete && <span className="text-warn">索引包含后端目前返回的资源，部分结果可能尚未收录。</span>}
      <div id="command-results" role="listbox" className="command-results">
        {list.map((item, index) => {
          const heading = item.type !== last;
          last = item.type;
          return <div key={item.key}>
            {heading && <div className="command-category">{item.type}</div>}
            <button id={'command-result-' + index} className={'command-result ' + (index === cursor ? 'selected' : '')} type="button"
              role="option" aria-selected={index === cursor} tabIndex={-1} onMouseMove={() => setActive(index)} onClick={() => open(item)}>
              <span><strong>{item.title}</strong><small>{item.detail}</small></span><Tag>{item.type}</Tag></button>
          </div>;
        })}
      </div>
      {queries.some((query) => query.isLoading) ? <Busy /> : !list.length && !failed && !incomplete ? <EmptyState description="没有匹配的资源" /> : null}
    </div>
  </Modal>;
}
