import { ApiOutlined, ArrowRightOutlined, BranchesOutlined, ClusterOutlined, HistoryOutlined, KeyOutlined, PlusOutlined, RadarChartOutlined, ReloadOutlined, ApartmentOutlined } from '@ant-design/icons';
import { Button, Space, Tag, Timeline } from 'antd';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, envPath, useApi, usePlugins, useResources, withQuery } from '../api';
import { EmptyState, EnvironmentBadge, OverviewSkeleton, PageHeader, Panel, RequestError, ResourceLink, SourceBadge, TableSkeleton } from '../components/Common';
import { ProbeCards, ProbeStatus } from '../components/ProbeCards';
import { useConsole, useRouteContext } from '../context';
import { editPath, historyPath, paths } from '../navigation';
import type { NativeType, Overview, Probe } from '../types';
import { resolveRouteInheritance } from '../utils/inheritance';
import { formatDate, label, str } from '../utils/json';
import { actionLabels } from '../types';

const shortcuts = {
  stream_routes: 'Stream 路由', protos: 'Proto', consumers: '消费者', consumer_groups: '消费者分组',
  plugin_configs: '公共插件配置', global_rules: '全局规则', plugin_metadata: '插件元数据', ssls: 'SSL 证书', secrets: '密钥',
} satisfies Partial<Record<NativeType, string>>;

export function OverviewPage() {
  const { env, envId, canWrite } = useConsole();
  const overview = useApi<Overview>(envPath(envId) + '/overview');
  const plugins = usePlugins(envId);
  const routes = useResources(envId, 'routes');
  const context = useRouteContext();
  const [probe, setProbe] = useState<Probe>();
  const [probing, setProbing] = useState(false);
  const [error, setError] = useState<unknown>();
  async function runProbe() {
    setProbing(true); setError(undefined);
    try {
      setProbe(await api<Probe>(envPath(envId) + '/probe', { method: 'POST' }));
      void overview.refetch(); void plugins.refetch();
    } catch (cause) { setError(cause); }
    finally { setProbing(false); }
  }
  const overviewData = overview.data;
  const counts = overviewData?.counts ?? {};
  const snapshots = overviewData?.recent_snapshots ?? [];
  const bindings = (plugins.data?.items ?? []).filter((plugin) => (plugin.bound_count ?? 0) > 0)
    .sort((a, b) => (b.bound_count ?? 0) - (a.bound_count ?? 0));
  const max = bindings[0]?.bound_count ?? 1;
  const displayedBindings = bindings.filter((plugin, index) => index < 7 || plugin.custom);
  const bound = (routes.data?.items ?? []).filter((route) => route.value.service_id).map((route) => ({
    route, effective: resolveRouteInheritance(route.value, context.services, context.upstreams, context.configs, context.plugins),
  })).sort((a, b) => b.effective.overriddenPlugins.length - a.effective.overriddenPlugins.length);
  const probeData = probe ?? overviewData?.probe;
  const kpis = [
    { title: 'HTTP 路由', to: paths.routes, icon: <BranchesOutlined />, accent: 'blue', value: counts.routes,
      detail: `${counts.routes_enabled ?? '—'} 启用 · ${counts.routes_service_bound ?? '—'} 关联 Service` },
    { title: '上游 Upstreams', to: paths.upstreams, icon: <ClusterOutlined />, accent: 'cyan', value: counts.upstreams,
      detail: `${counts.upstreams_with_checks ?? '—'} 已配置健康检查` },
    { title: '服务 Services', to: paths.services, icon: <ApartmentOutlined />, accent: 'purple', value: counts.services, detail: '公共继承抽象' },
    { title: '已加载插件', to: '/plugins', icon: <ApiOutlined />, accent: 'green',
      value: <>{overviewData?.loaded_http_plugins ?? '—'} <small>HTTP</small><span className="kpi-divider"> / </span>{overviewData?.loaded_stream_plugins ?? '—'} <small>Stream</small></>,
      detail: '3.15.0 原生生态' },
  ];
  return <>
    <PageHeader title="概览" description={<EnvironmentBadge env={env} />}
      actions={<><Button icon={<ReloadOutlined aria-hidden="true"  />} onClick={() => { void overview.refetch(); void plugins.refetch(); void routes.refetch(); void context.retry(); }}
        loading={overview.isFetching}>刷新</Button>
        {canWrite && <><Link className="ant-btn" to={editPath('upstreams', envId)}><PlusOutlined aria-hidden="true"  /> 新建上游</Link>
          <Link className="ant-btn ant-btn-primary" to={editPath('routes', envId)}><PlusOutlined aria-hidden="true"  /> 新建路由</Link></>}</>} />
    {overview.isLoading && !probe ? <OverviewSkeleton nodes={env?.endpoints.length || 2} /> : <div className="stack overview">
      {overview.error && <RequestError error={overview.error} retry={overview.refetch} />}
      <div className="kpi-grid">{kpis.map(({ title, to, icon, accent, value, detail }) =>
        <Link to={withQuery(to, { env: envId })} className={`kpi-card ${accent}`} key={to}>
          <span className="kpi-heading"><span className="kpi-icon" aria-hidden="true">{icon}</span>{title}<ArrowRightOutlined aria-hidden="true" /></span>
          <strong className="kpi-value mono">{value ?? '—'}</strong>
          <span className="kpi-caption">{detail}</span>
        </Link>)}</div>
      <Panel title={<Space><RadarChartOutlined aria-hidden="true" /> Admin API 节点探测</Space>}
        extra={<Space wrap className="probe-panel-tools"><ProbeStatus data={probeData} />
          <Button size="small" icon={<ReloadOutlined aria-hidden="true" />} loading={probing} onClick={() => void runProbe()}>重新探测</Button>
        </Space>}>
        <div className="stack">
          {error !== undefined && <RequestError error={error} retry={runProbe} />}
          <ProbeCards data={probeData} env={env} showConsistency={false} />
        </div>
      </Panel>
      <div className="overview-grid">
        <div className="stack">
          <Panel title={<Space><ClusterOutlined aria-hidden="true" /> 原生资源快捷入口</Space>}
            extra={<Link className="credentials-shortcut" to={withQuery(paths.credentials, { env: envId })}><KeyOutlined aria-hidden="true" /> 凭证 <span className="count-badge mono">{counts.credentials ?? '—'}</span></Link>}>
            <div className="resource-shortcuts">{(Object.keys(shortcuts) as (keyof typeof shortcuts)[]).map((type) =>
              <Link key={type} to={withQuery(paths[type], { env: envId })} className={`resource-shortcut ${counts[type] > 0 ? 'populated' : ''}`}>
                <span>{shortcuts[type]}</span><strong className="mono">{counts[type] ?? '—'}</strong>
              </Link>)}</div>
          </Panel>
        <Panel title={<Space><BranchesOutlined aria-hidden="true"  /> Route ↔ Service 继承</Space>} extra={<Link to={withQuery('/routes', { env: envId })}>全部路由 <ArrowRightOutlined aria-hidden="true"  /></Link>}>
          {routes.error ? <RequestError error={routes.error} retry={routes.refetch} /> : routes.isLoading || context.loading ? <TableSkeleton rows={4} columns={2} /> :
            !bound.length ? <EmptyState description="当前环境暂无绑定 Service 的 HTTP 路由" /> :
              <div className="stack">{bound.slice(0, 4).map(({ route, effective }) => <div className="showcase-row" key={route.id}>
                <Space wrap><ResourceLink type="routes" id={route.id}>{label(route)}</ResourceLink><ArrowRightOutlined aria-hidden="true"  />
                  <ResourceLink type="services" id={str(route.value.service_id)}>{str(effective.svc?.name, str(route.value.service_id))}</ResourceLink></Space>
                <Space wrap><SourceBadge source="inherited">{effective.inheritedPlugins.length} 继承</SourceBadge>
                  <SourceBadge source="overridden">{effective.overriddenPlugins.length} 覆盖</SourceBadge></Space>
              </div>)}</div>}
        </Panel>
        </div>
        <div className="stack">
          <Panel title={<Space><ApiOutlined aria-hidden="true" /> 插件使用分布</Space>}
            extra={<Link to={withQuery('/plugins', { env: envId })}>插件目录 <ArrowRightOutlined aria-hidden="true" /></Link>}>
            {plugins.isLoading ? <TableSkeleton rows={5} columns={2} /> : plugins.error ? <RequestError error={plugins.error} retry={plugins.refetch} /> :
              displayedBindings.length ? <div className="plugin-distribution">{displayedBindings.map((plugin) => <div key={plugin.subsystem + ':' + plugin.name}>
                <div className="plugin-bar-header">
                  <Link className="mono" to={'/plugins?' + new URLSearchParams({ env: envId, name: plugin.name, subsystem: plugin.subsystem })}>{plugin.name}</Link>
                  {plugin.custom && <span className="pill custom">自定义</span>}
                  <small className="muted">{plugin.subsystem.toUpperCase()}</small><strong className="mono">{plugin.bound_count}</strong>
                </div>
                <div className={`plugin-bar ${plugin.custom ? 'custom' : ''}`} aria-hidden="true">
                  <span style={{ width: `${(plugin.bound_count ?? 0) / max * 100}%` }} />
                </div>
              </div>)}</div> : <EmptyState description="暂无插件绑定统计" />}
          </Panel>
        <Panel title={<Space><HistoryOutlined aria-hidden="true"  /> 最近配置版本</Space>} extra={<Link to={withQuery('/snapshots', { env: envId })}>全部版本 <ArrowRightOutlined aria-hidden="true"  /></Link>}>
          {snapshots.length ? <div className="recent-timeline"><Timeline items={snapshots.slice(0, 6).map((entry) => ({
              color: entry.status === 'deleted' ? 'red' : 'blue',
              children: <><Link to={historyPath(entry.resource_type, entry.resource_id, envId, entry.id)}>
                {entry.resource_name || entry.resource_id} · v{entry.version_no}</Link> <Tag>{actionLabels[entry.action] ?? entry.action}</Tag>
                <small className="table-meta"><time className="mono" dateTime={entry.created_at}>{formatDate(entry.created_at)}</time> · {entry.operator}</small></>,
            }))} /></div> : <EmptyState description="控制台写入后会在此显示最近版本" />}
        </Panel>
        </div>
      </div>
    </div>}
  </>;
}
