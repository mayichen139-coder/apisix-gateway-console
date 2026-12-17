import { SearchOutlined } from '@ant-design/icons';
import { App, Input, Modal, Tag } from 'antd';
import { useDeferredValue, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, envPath, refreshEnvironment, useApi, usePlugins, useResources, withQuery } from '../api';
import { snapshotsPath, useConsole } from '../context';
import { canOpenPage, detailPath, editPath, historyPath, paths } from '../navigation';
import type { Items, Probe, Snapshot } from '../types';
import { mergePluginCatalog, resolveRouteInheritance } from '../utils/inheritance';
import { errorText, label, listOrSingle, str } from '../utils/json';
import { Busy, EmptyState, RequestError } from './Common';

interface Result { key: string; type: string; title: string; detail: string; to: string; hosts: string[]; plugins: string[] }
interface Action { key: string; type: '快捷操作'; title: string; detail: string; run: () => void }
const createActions = [
  ['routes', '新建 HTTP 路由', 'create route'],
  ['services', '新建服务', 'create service'],
  ['upstreams', '新建上游', 'create upstream'],
] as const;
const pageActions = [
  ['/simulator', '打开本地匹配模拟', 'simulate route'],
  ['/snapshots', '查看版本快照与回滚', 'snapshot rollback'],
] as const;
export function CommandPalette({ onClose, pages, switchEnv }: {
  onClose: () => void; pages: { to: string; title: string }[]; switchEnv: (id: string) => void;
}) {
  const { envId, envs, user, canWrite } = useConsole();
  const { message } = App.useApp();
  const navigate = useNavigate();
  const [input, setInput] = useState('');
  const [active, setActive] = useState(0);
  const term = input.trim().toLowerCase();
  const search = useDeferredValue(term);
  const onlyActions = term.startsWith('>');
  const resultsCurrent = search === term;
  const canSearch = (path: string) => !onlyActions && canOpenPage(user, path);
  const routes = useResources(envId, 'routes', canSearch(paths.routes));
  const services = useResources(envId, 'services', canSearch(paths.services) || canSearch(paths.routes));
  const upstreams = useResources(envId, 'upstreams', canSearch(paths.upstreams) || canSearch(paths.routes));
  const configs = useResources(envId, 'plugin_configs', canSearch(paths.routes));
  const plugins = usePlugins(envId, canSearch('/plugins'));
  const history = useApi<Items<Snapshot>>(snapshotsPath(envId), canSearch('/snapshots'));
  const queries = onlyActions ? [] : [
    ...(canSearch(paths.routes) ? [routes, configs] : []),
    ...(canSearch(paths.services) || canSearch(paths.routes) ? [services] : []),
    ...(canSearch(paths.upstreams) || canSearch(paths.routes) ? [upstreams] : []),
    ...(canSearch('/plugins') ? [plugins] : []),
    ...(canSearch('/snapshots') ? [history] : []),
  ];
  async function probe() {
    const key = 'command-probe:' + envId;
    void message.loading({ key, content: '正在探测节点…', duration: 0 });
    try {
      const result = await api<Probe>(envPath(envId) + '/probe', { method: 'POST' });
      const nodes = result.endpoints ?? [];
      const ok = nodes.filter(node => node.status === 'ok');
      const latency = ok.map(node => node.latency_ms);
      const range = latency.length ? Math.min(...latency) === Math.max(...latency) ? `${latency[0]} ms`
        : `${Math.min(...latency)}–${Math.max(...latency)} ms` : '';
      const content = [`${ok.length}/${nodes.length} 节点可达`, range,
        ok.length > 0 && !result.consistent ? '节点状态或插件存在差异' : ''].filter(Boolean).join(' · ');
      if (!ok.length) void message.error({ key, content });
      else if (ok.length !== nodes.length || !result.consistent) void message.warning({ key, content });
      else void message.success({ key, content });
      void refreshEnvironment(envId);
    } catch (error) {
      void message.error({ key, content: errorText(error) });
    }
  }
  const action = (key: string, title: string, detail: string, run: () => void): Action =>
    ({ key, type: '快捷操作', title, detail, run });
  const actions = [
    ...envs.filter(env => env.id !== envId).map(env => action(
      'env:' + env.id, `切换到 ${env.env_type.toUpperCase()} · ${env.name}`, `切换环境 · ${env.id}`, () => switchEnv(env.id))),
    ...createActions.filter(([type]) => canWrite && canOpenPage(user, paths[type])).map(([type, title, detail]) =>
      action('create:' + type, title, detail, () => navigate(editPath(type, envId)))),
    ...pageActions.filter(([path]) => canOpenPage(user, path)).map(([path, title, detail]) =>
      action('open:' + path, title, detail, () => navigate(withQuery(path, { env: envId })))),
    ...(canOpenPage(user, '/settings/environments') ? [
      action('probe', '立即探测当前环境节点', '连通性与延迟 · probe', () => void probe()),
    ] : []),
  ].filter(item => term.replace(/^>\s*/, '').split(/\s+/).filter(Boolean).every(term => {
    if (term.startsWith('type:')) return ['快捷操作', 'action'].some(type => type.startsWith(term.slice(5)));
    return (item.title + ' ' + item.detail).toLowerCase().includes(term);
  }));
  const results = useMemo(() => {
    if (onlyActions) return [];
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
  }, [routes.data, services.data, upstreams.data, configs.data, plugins.data, history.data, search, onlyActions, pages, envId, user]);
  const list = [...actions, ...(resultsCurrent ? results : [])];
  const cursor = Math.min(active, Math.max(list.length - 1, 0));
  function open(result?: Result | Action) {
    if (!result) return;
    if ('run' in result) result.run();
    else navigate(result.to);
    onClose();
  }
  const failed = queries.find((query) => query.error);
  const incomplete = !onlyActions && [routes, services, upstreams, configs].some((query) =>
    Boolean(query.data && query.data.total > (query.data.items?.length ?? 0)));
  let last = '';
  return <Modal open title="搜索与快捷操作" width={690} footer={null} focusTriggerAfterClose={false} onCancel={onClose} afterOpenChange={(open) => {
    if (open) document.getElementById('command-search')?.focus();
  }}>
    <div className="stack">
      <Input id="command-search" size="large" autoFocus prefix={<SearchOutlined aria-hidden="true"  />} value={input}
        placeholder="搜索资源，或输入 > 筛选快捷操作" aria-label="搜索与快捷操作"
        role="combobox" aria-expanded={list.length > 0} aria-controls="command-results"
        aria-activedescendant={list.length ? 'command-result-' + cursor : undefined}
        onChange={(event) => { setInput(event.target.value); setActive(0); }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!list.length) return;
            const next = (cursor + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
            setActive(next);
            document.getElementById('command-result-' + next)?.scrollIntoView({ block: 'nearest' });
          } else if (event.key === 'Enter') { event.preventDefault(); open(list[cursor]); }
        }} />
      <span className="muted"><code>&gt;</code> 快捷操作 · <code>type:</code>、<code>host:</code>、<code>plugin:</code> · ↑ ↓ 选择 · Enter 打开 · Esc 关闭</span>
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
      {(!resultsCurrent || queries.some((query) => query.isLoading)) ? <Busy /> : !list.length && !failed && !incomplete ? <EmptyState description="没有匹配结果" /> : null}
    </div>
  </Modal>;
}
