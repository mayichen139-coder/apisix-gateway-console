import { AppstoreOutlined, BarsOutlined, CopyOutlined, EditOutlined, EyeOutlined, FileTextOutlined, GlobalOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Collapse, Drawer, Input, Segmented, Select, Space, Table, Tag, Tooltip } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useResource, useResources } from '../api';
import { Busy, Drift, EmptyState, EnvironmentBadge, LastOperatorCell, PageHeader, Panel, PluginChain, RequestError, ResourceLink, SourceBadge, TableSkeleton, UpstreamLink } from '../components/Common';
import { useConsole, useRouteContext } from '../context';
import { methodClass } from '../components/EditorFields';
import { detailPath, editPath, historyPath } from '../navigation';
import type { ResourceItem } from '../types';
import { resolveRouteInheritance } from '../utils/inheritance';
import type { ResolvedRoute } from '../utils/inheritance';
import { formatDate, label, listOrSingle, num, str, strings } from '../utils/json';

type View = 'host' | 'flat';
type RouteStatus = 'all' | 'enabled' | 'disabled' | 'service' | 'drift';
interface Filters { q: string; host?: string; service?: string; plugin?: string; view: View; groups?: string[] }
interface Row { item: ResourceItem; effective: ResolvedRoute }
const statusFilters: { key: RouteStatus; label: string; matches: (item: ResourceItem) => boolean }[] = [
  { key: 'all', label: '全部', matches: () => true },
  { key: 'enabled', label: '已启用', matches: (item) => item.value.status !== 0 },
  { key: 'disabled', label: '已停用', matches: (item) => item.value.status === 0 },
  { key: 'service', label: '关联 Service', matches: (item) => Boolean(item.value.service_id) },
  { key: 'drift', label: '存在外部漂移', matches: (item) => item.external_drift },
];
export function HttpRoutesPage() {
  const { envId, env, canWrite } = useConsole();
  const [params] = useSearchParams();
  const serviceFilter = params.get('service');
  const storage = 'apisix-http-route-filters:' + envId;
  const [filters, setFilters] = useState<Filters>(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storage) ?? '{}') as Partial<Filters>;
      return { q: '', view: 'host', ...saved, ...(serviceFilter ? { service: serviceFilter } : {}) };
    } catch { return { q: '', view: 'host', service: serviceFilter ?? undefined }; }
  });
  const [statusKey, setStatusKey] = useState<RouteStatus>('all');
  const [quick, setQuick] = useState<string>();
  const routes = useResources(envId, 'routes');
  const context = useRouteContext();
  const items = useMemo(() => (routes.data?.items ?? []).map((item) => ({
    item, effective: resolveRouteInheritance(item.value, context.services, context.upstreams, context.configs, context.plugins),
  })), [routes.data, context.services, context.upstreams, context.configs, context.plugins]);
  useEffect(() => { sessionStorage.setItem(storage, JSON.stringify(filters)); }, [filters, storage]);
  const activeService = serviceFilter || filters.service;
  const query = filters.q.trim().toLowerCase();
  const searched = items.filter(({ item, effective }) => {
    const text = [item.id, label(item), str(item.value.desc), item.last_operator_name ?? '', item.last_operator_id ?? '', ...effective.hosts.value, ...listOrSingle(item.value, 'uris', 'uri')].join(' ').toLowerCase();
    return (!query || text.includes(query)) &&
      (!filters.host || (filters.host === '*' ? !effective.hosts.value.length : effective.hosts.value.includes(filters.host))) &&
      (!activeService || (activeService === 'unbound' ? !item.value.service_id : str(item.value.service_id) === activeService)) &&
      (!filters.plugin || effective.plugins.some((plugin) => plugin.name === filters.plugin));
  });
  const status = statusFilters.find(({ key }) => key === statusKey) ?? statusFilters[0];
  const found = searched.filter(({ item }) => status.matches(item));
  const hosts = [...new Set(items.flatMap(({ effective }) => effective.hosts.value.length ? effective.hosts.value : ['*']))].sort();
  const plugins = [...new Set(items.flatMap(({ effective }) => effective.plugins.map((plugin) => plugin.name)))].sort();
  const groups = new Map<string, Row[]>();
  for (const row of found) {
    const keys = filters.host ? [filters.host] : row.effective.hosts.value.length ? row.effective.hosts.value : ['*'];
    for (const host of keys) groups.set(host, [...groups.get(host) ?? [], row]);
  }
  const expandedGroups = filters.groups ?? [...groups.keys()];
  const allExpanded = [...groups.keys()].every((host) => expandedGroups.includes(host));
  const loading = routes.isLoading || context.loading;
  const columns: ColumnsType<Row> = [
    { title: '路由名称 / ID', width: 180, render: (_, { item }) => <><Link className="table-link" to={detailPath('routes', item.id)}>{label(item)}</Link>
      <small className="table-meta mono">{item.id}</small><Space size={4} wrap>
        {item.value.status === 0 ? <Tag>停用</Tag> : <Tag color="success">启用</Tag>}
        {item.external_drift && <Tag color="warning">漂移</Tag>}</Space></> },
    { title: '匹配规则', width: 248, render: (_, { item, effective }) => <div className="route-rules">
      <RouteUris uris={listOrSingle(item.value, 'uris', 'uri')} />
      <small className="table-meta">{effective.hosts.value.join(' / ') || '*'}{effective.hosts.sourceType === 'inherited' && ' · Host 继承'}</small>
      <div className="method-list">{strings(item.value.methods).length ? strings(item.value.methods).map((method, index) =>
        <span key={method + ':' + index} className={methodClass(method)}>{method}</span>) :
        <small className="table-meta">全部方法</small>}</div></div> },
    { title: 'P', width: 48, render: (_, { item }) => <code>{num(item.value.priority)}</code> },
    { title: 'Service', width: 155, render: (_, { item, effective }) => item.value.service_id ?
      <ResourceLink type="services" id={str(item.value.service_id)}><span className="pill service-tag">Svc · {str(effective.svc?.name, str(item.value.service_id))}</span></ResourceLink> : '—' },
    { title: 'Upstream', width: 160, render: (_, { effective }) => <Space wrap size={4}>
      <SourceBadge source={effective.upstream.sourceType}>{effective.upstream.sourceType === 'inherited' ? '继承 Up' :
        effective.upstream.sourceType === 'overridden' ? '覆盖 Up' : effective.upstream.sourceType === 'none' ? '无上游' : 'Up'}</SourceBadge>
      {effective.upstream.id ? <ResourceLink type="upstreams" id={effective.upstream.id}>{str(effective.upstream.obj?.name, effective.upstream.id)}</ResourceLink> :
        effective.upstream.isInline ? '内嵌' : null}</Space> },
    { title: '插件', width: 160, render: (_, { effective }) => <Space size={4} wrap>
      {effective.routeOnlyPlugins.slice(0, 2).map((plugin) => <span className="pill plugin-pill" key={plugin.name}>{plugin.name}</span>)}
      {effective.routeOnlyPlugins.length > 2 && <Tag>+{effective.routeOnlyPlugins.length - 2} 直挂</Tag>}
      {effective.inheritedPlugins.length > 0 && <SourceBadge source="inherited">+{effective.inheritedPlugins.length} 继承</SourceBadge>}
      {effective.overriddenPlugins.length > 0 && <SourceBadge source="overridden">{effective.overriddenPlugins.length} 覆盖</SourceBadge>}
      {effective.plugins.some((plugin) => plugin.sourceType === 'plugin_config') && <SourceBadge source="plugin_config">公共配置</SourceBadge>}
      {!effective.plugins.length && '—'}
    </Space> },
    { title: '最后操作人 / 时间', width: 168, render: (_, { item }) => <LastOperatorCell item={item} /> },
    { title: '操作', width: canWrite ? 140 : 84, render: (_, { item }) => <div className="route-row-actions">
      <Tooltip title="详情"><Link className="route-action" aria-label="详情" to={detailPath('routes', item.id)}><FileTextOutlined aria-hidden="true" /></Link></Tooltip>
      <Tooltip title="速览"><Button className="route-action" type="text" aria-label="速览" icon={<EyeOutlined aria-hidden="true" />} onClick={() => setQuick(item.id)} /></Tooltip>
      {canWrite && <>
        <Tooltip title="编辑"><Link className="route-action" aria-label="编辑" to={editPath('routes', item.id)}><EditOutlined aria-hidden="true" /></Link></Tooltip>
        <Tooltip title="克隆"><Link className="route-action" aria-label="克隆" to={editPath('routes', undefined, item.id)}><CopyOutlined aria-hidden="true" /></Link></Tooltip>
      </>}
    </div> },
  ];
  function table(data: Row[], pagination: boolean) {
    return <Table<Row> size="small" rowKey={(row) => row.item.id} dataSource={data} columns={columns}
      pagination={pagination ? { defaultPageSize: 20, showSizeChanger: true } : false} scroll={{ x: 1228 }} />;
  }
  return <>
    <PageHeader title="HTTP 路由" description="按 Host 检索路由，并追踪关联 Service 与最终生效配置。" trail={[{ label: '路由管理' }, { label: 'HTTP 路由' }]}
      actions={<><Button icon={<ReloadOutlined aria-hidden="true"  />} loading={routes.isFetching} onClick={() => { void routes.refetch(); void context.retry(); }}>刷新</Button>
        {canWrite && <Link className="ant-btn ant-btn-primary" to={editPath('routes')}><PlusOutlined aria-hidden="true"  /> 新建路由</Link>}</>} />
    <div className="stack">
      <Panel className="routes-filter-panel"><div className="stack">
        <div className="route-status-filters" role="group" aria-label="快捷状态筛选">
          {statusFilters.map(({ key, label, matches }) => <button key={key} type="button" className={`status-filter ${status.key === key ? 'selected' : ''}`}
            aria-pressed={status.key === key} onClick={() => setStatusKey(key)}>
            {label}<span className="count-badge mono">{loading || routes.error ? '—' : searched.filter(({ item }) => matches(item)).length}</span>
          </button>)}
        </div>
        <div className="toolbar routes-filters">
        <Input className="filter-search" placeholder="名称、ID、Host 或 URI" aria-label="搜索 HTTP 路由" allowClear value={filters.q}
          onChange={(event) => setFilters({ ...filters, q: event.target.value })} />
        <Select aria-label="Host 筛选" allowClear showSearch className="filter-select" value={filters.host} placeholder="全部 Host"
          onChange={(host) => setFilters({ ...filters, host })} options={hosts.map((value) => ({ value, label: value === '*' ? '* 任意 Host' : value }))} />
        <ServiceFilter filter={activeService} update={(service) => setFilters({ ...filters, service })} services={context.services} />
        <Select aria-label="插件筛选" allowClear showSearch className="filter-select" value={filters.plugin} placeholder="全部插件"
          onChange={(plugin) => setFilters({ ...filters, plugin })} options={plugins.map((value) => ({ value }))} />
        </div>
        <div className="toolbar spread">
          <span className="muted" role="status">{loading ? '正在读取路由…' : `${found.length} / ${routes.data?.total ?? items.length} 条`}</span>
          <div className="toolbar">
            <Segmented<View> aria-label="路由列表视图" value={filters.view} onChange={(view) => setFilters({ ...filters, view })}
              options={[{ label: '按 Host 分组', icon: <AppstoreOutlined aria-hidden="true" />, value: 'host' }, { label: '平铺', icon: <BarsOutlined aria-hidden="true" />, value: 'flat' }]} />
            {filters.view === 'host' && <Button disabled={loading || !groups.size}
              onClick={() => setFilters({ ...filters, groups: allExpanded ? [] : [...groups.keys()] })}>{allExpanded && groups.size ? '折叠全部' : '展开全部'}</Button>}
          </div>
        </div>
      </div></Panel>
      {context.errors.length > 0 && <Alert type="warning" showIcon message="部分继承数据未读取成功"
        action={<Button size="small" onClick={() => void context.retry()}>重试</Button>} />}
      {routes.error ? <RequestError error={routes.error} retry={routes.refetch} /> : loading ? <Panel className="table-panel"><TableSkeleton columns={8} /></Panel> :
        !found.length ? <Panel><EmptyState description="没有匹配的 HTTP 路由" /></Panel> :
          filters.view === 'flat' ? <Panel className="table-panel">{table(found, true)}</Panel> :
            <Collapse className="host-groups" activeKey={expandedGroups} onChange={(keys) => setFilters({ ...filters, groups: keys })}
              items={[...groups].map(([host, group]) => ({ key: host, label: <span className="host-group-label">
                <GlobalOutlined aria-hidden="true" /><code>{host === '*' ? '* 任意 Host' : host}</code><span className="count-badge mono">{group.length} 条</span></span>,
                children: table(group, group.length > 20) }))} />}
    </div>
    <Drawer title={<Space wrap>路由速览<EnvironmentBadge env={env} /></Space>} width={530} open={Boolean(quick)} onClose={() => setQuick(undefined)}
      destroyOnHidden>{quick && <RouteQuick id={quick} context={context} />}</Drawer>
  </>;
}
function RouteUris({ uris }: { uris: string[] }) {
  const extra = uris.slice(2);
  return <div className="uri-list">
    {uris.slice(0, 2).map((uri, index) => {
      const prefix = uri.endsWith('*');
      return <Tooltip key={uri + ':' + index} title={uri}><span className={`uri-chip ${prefix ? 'prefix' : ''}`}>
        <small><span className="status-dot" />{prefix ? '前缀' : '精确'}</small><code>{uri}</code>
      </span></Tooltip>;
    })}
    {extra.length > 0 && <Tooltip trigger={['hover', 'focus', 'click']} title={<ul className="uri-tooltip">
      {extra.map((uri, index) => <li key={uri + ':' + index}><code>{uri}</code></li>)}
    </ul>}><button type="button" className="uri-chip uri-more mono" aria-label={`查看其余 ${extra.length} 个 URI`}>+{extra.length}</button></Tooltip>}
  </div>;
}
function ServiceFilter({ filter, update, services }: { filter?: string; update: (value?: string) => void; services: ResourceItem[] }) {
  const [params, setParams] = useSearchParams();
  return <Select aria-label="Service 绑定筛选" allowClear showSearch optionFilterProp="label" className="service-filter filter-select" value={filter}
    placeholder="全部 Service" options={[{ label: '未绑定', value: 'unbound' }, ...services.map((service) => ({ label: label(service), value: service.id }))]}
    onChange={(value) => {
      if (params.has('service')) {
        const next = new URLSearchParams(params);
        next.delete('service');
        setParams(next, { replace: true });
      }
      update(value);
    }} />;
}
function RouteQuick({ id, context }: { id: string; context: ReturnType<typeof useRouteContext> }) {
  const { envId, canWrite } = useConsole();
  const resource = useResource(envId, 'routes', id);
  if (resource.isLoading) return <Busy />;
  if (!resource.data) return <RequestError error={resource.error} retry={resource.refetch} />;
  const item = resource.data;
  const effective = resolveRouteInheritance(item.value, context.services, context.upstreams, context.configs, context.plugins);
  return <div className="stack">
    <h2>{label(item)}</h2><code>{id}</code><Drift visible={item.external_drift} />
    <div><b>匹配 URI</b> <code>{listOrSingle(item.value, 'uris', 'uri').join(' · ')}</code></div>
    <div><b>Host</b> <code>{effective.hosts.value.join(', ') || '*'}</code></div>
    <div><b>Service</b> <ResourceLink type="services" id={str(item.value.service_id)}>{str(effective.svc?.name, str(item.value.service_id))}</ResourceLink></div>
    <div><b>Upstream</b> <UpstreamLink upstream={effective.upstream} /></div>
    <div><b>最后操作</b> {item.last_operator_name || item.last_operator_id ? <>
      <span>{item.last_operator_name || item.last_operator_id}</span>
      {item.last_operator_id && item.last_operator_id !== item.last_operator_name && <> <code className="last-op-id">#{item.last_operator_id}</code></>}
      {' · '}<span className="mono">{formatDate(item.last_operated_at ?? item.value.update_time)}</span>
    </> : <span className="mono">{formatDate(item.value.update_time)}</span>}</div>
    <PluginChain plugins={effective.plugins} compact />
    <Space wrap><Link className="ant-btn ant-btn-primary" to={detailPath('routes', id)}>打开完整详情</Link>
      {canWrite && <Link to={editPath('routes', id)}>编辑路由</Link>}<Link to={historyPath('routes', id, envId)}>版本历史</Link></Space>
  </div>;
}
