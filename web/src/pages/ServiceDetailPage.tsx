import { DeleteOutlined, EditOutlined, ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Space, Table, Tabs, Tag } from 'antd';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ApiError, useResource, useResources, withQuery } from '../api';
import { Drift, EmptyState, EnvironmentBadge, JsonCode, LastOperatorCell, Metric, PageHeader, Panel, PluginChain, PluginPill, RequestError, ResourceId, ResourceLink, ResourcePageState, TabCount, TableSkeleton, UpstreamLink } from '../components/Common';
import { MutationConfirmModal } from '../components/MutationConfirmModal';
import type { ResourceChange } from '../components/MutationConfirmModal';
import { ResourceJsonDrawer } from '../components/ResourceJsonDrawer';
import { ServicePluginDiffModal } from '../components/ServicePluginDiffModal';
import { useConsole, useRouteContext } from '../context';
import { paths } from '../navigation';
import { resolveRouteInheritance } from '../utils/inheritance';
import type { EffectivePlugin } from '../utils/inheritance';
import { label, str } from '../utils/json';
import { SnapshotHistory, SnapshotHistoryLabel } from './SnapshotsPage';

export function ServiceDetailPage() {
  const { id = '' } = useParams();
  const { envId, env, canWrite } = useConsole();
  const service = useResource(envId, 'services', id);
  const routes = useResources(envId, 'routes');
  const context = useRouteContext();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [edit, setEdit] = useState(canWrite && params.get('edit') === 'all');
  const [change, setChange] = useState<ResourceChange>();
  const [compare, setCompare] = useState<EffectivePlugin>();
  if (!service.data || (service.error instanceof ApiError && service.error.status === 404)) return <ResourcePageState
    type="services" id={id} loading={service.isLoading} error={service.error} retry={service.refetch} />;
  const item = service.data;
  const value = item.value;
  const effective = resolveRouteInheritance({ service_id: id }, [item], context.upstreams, context.configs, context.plugins);
  const bound = (routes.data?.items ?? []).filter((route) => str(route.value.service_id) === id);
  return <>
    <PageHeader title={label(item)} back={withQuery(paths.services, { env: envId })}
      trail={[{ label: '服务与上游' }, { label: '服务管理', to: withQuery(paths.services, { env: envId }) }, { label: label(item) }]}
      description={<Space wrap><ResourceId id={id} /><Tag color="purple">Service</Tag><EnvironmentBadge env={env} /></Space>}
      actions={<><Button icon={<ReloadOutlined aria-hidden="true"  />} onClick={() => { void service.refetch(); void routes.refetch(); void context.retry(); }}>刷新</Button>
        {canWrite && <><Button danger icon={<DeleteOutlined aria-hidden="true"  />} onClick={() => setChange({ type: 'services', id, value, method: 'DELETE', hash: item.hash })}>删除</Button>
          <Button type="primary" icon={<EditOutlined aria-hidden="true"  />} onClick={() => setEdit(true)}>编辑配置</Button></>}</>} />
    <div className="stack">
      <Drift visible={item.external_drift} />
      {context.errors.length > 0 && <RequestError error={context.errors[0]} retry={context.retry} />}
      <Panel className="hero"><div className="metrics-strip">
        <Metric title="默认上游"><UpstreamLink upstream={effective.upstream} /></Metric>
        <Metric title="Host"><code>{effective.hosts.value.join(', ') || '*'}</code></Metric>
        <Metric title="公共插件">{effective.plugins.length} 项</Metric>
        <Metric title="关联 HTTP 路由">{routes.isLoading ? '读取中' : routes.error ? '读取失败' : bound.length + ' 条'}</Metric>
        <Metric title="最后操作"><LastOperatorCell item={item} /></Metric>
      </div></Panel>
      <Tabs key={id} destroyOnHidden items={[
        { key: 'config', label: '服务配置与公共插件', children: <div className="columns two">
          <Panel title="Service 配置"><div className="stack"><p>{str(value.desc, '暂无描述')}</p>
            <div>Host <code>{effective.hosts.value.join(', ') || '*'}</code></div>
            <div>WebSocket <code>{String(effective.websocket.value)}</code></div>
            <div>Upstream <UpstreamLink upstream={effective.upstream} /></div>
            {value.timeout && <JsonCode value={value.timeout} />}</div></Panel>
          <Panel title="公共插件"><PluginChain plugins={effective.plugins} /></Panel>
        </div> },
        { key: 'reverse', label: <TabCount label="关联 HTTP 路由" count={routes.data ? bound.length : undefined} />, children: <Panel title="从当前 Service 解析关联路由"
          extra={<Link to={withQuery('/routes', { env: envId, service: id })}>查看筛选列表</Link>}>
          {routes.error ? <RequestError error={routes.error} retry={routes.refetch} /> : routes.isLoading ? <TableSkeleton columns={3} /> :
            <Table className="reference-table" rowKey="id" size="small" dataSource={bound} scroll={{ x: 660 }}
              locale={{ emptyText: <EmptyState description="当前没有 HTTP 路由引用此 Service" /> }} columns={[
              { title: 'HTTP 路由', render: (_, route) => <><ResourceLink type="routes" id={route.id}>{label(route)}</ResourceLink>
                <small className="table-meta mono">{route.id}</small></> },
              { title: '生效上游', render: (_, route) => <UpstreamLink upstream={resolveRouteInheritance(route.value, [item], context.upstreams, context.configs, context.plugins).upstream} /> },
              { title: '继承与覆盖', render: (_, route) => {
                if (context.loading || context.errors.length) return '未知';
                const resolution = resolveRouteInheritance(route.value, [item], context.upstreams, context.configs, context.plugins);
                if (route.value.plugin_config_id && !resolution.pc) return 'Plugin Config 引用未找到';
                return <Space wrap>{resolution.plugins.filter((plugin) => plugin.serviceCfg !== undefined).map((plugin) =>
                  plugin.sourceType === 'overridden' ? <Button size="small" type="text" key={plugin.name} onClick={() => setCompare(plugin)}>
                    <PluginPill plugin={plugin} /> 对比</Button> : <PluginPill key={plugin.name} plugin={plugin} />)}
                  {!resolution.plugins.some((plugin) => plugin.serviceCfg !== undefined) && '—'}</Space>;
              } },
            ]} />}
        </Panel> },
        { key: 'history', label: <SnapshotHistoryLabel label="版本历史" type="services" resourceId={id} />, children: <SnapshotHistory type="services" resourceId={id} /> },
        { key: 'json', label: '原始 JSON', children: <Panel><JsonCode value={value} copy /></Panel> },
      ]} />
      {bound.length === 0 && !routes.isLoading && !routes.error && <Alert type="info" showIcon message="当前没有 HTTP 路由引用此 Service。" />}
    </div>
    <ServicePluginDiffModal plugin={compare} onClose={() => setCompare(undefined)} />
    <ResourceJsonDrawer open={edit} type="services" item={item} onClose={() => setEdit(false)} onRequest={setChange} />
    <MutationConfirmModal change={change} onClose={() => setChange(undefined)} onDone={() => {
      setEdit(false);
      if (change?.method === 'DELETE') navigate(withQuery(paths.services, { env: envId }));
    }} />
  </>;
}
