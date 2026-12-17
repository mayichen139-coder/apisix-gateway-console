import { DeleteOutlined, EditOutlined, ReloadOutlined } from '@ant-design/icons';
import { Button, Space, Table, Tabs, Tag } from 'antd';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ApiError, useResource, useResources, withQuery } from '../api';
import { Drift, EmptyState, EnvironmentBadge, JsonCode, LastOperatorCell, Metric, PageHeader, Panel, RequestError, ResourceId, ResourceLink, ResourcePageState, TabCount, TableSkeleton } from '../components/Common';
import { MutationConfirmModal } from '../components/MutationConfirmModal';
import { NodeWeights } from '../components/NodeWeights';
import { useConsole } from '../context';
import { editPath, paths } from '../navigation';
import type { Reference } from '../types';
import { resourceNames } from '../types';
import { label, object, str } from '../utils/json';
import { nodesOf } from '../utils/upstream';
import { SnapshotHistory, SnapshotHistoryLabel } from './SnapshotsPage';

export function UpstreamDetailPage() {
  const { id = '' } = useParams();
  const { envId, env, canWrite } = useConsole();
  const navigate = useNavigate();
  const query = useResource(envId, 'upstreams', id);
  const routes = useResources(envId, 'routes');
  const services = useResources(envId, 'services');
  const [remove, setRemove] = useState(false);
  if (!query.data || (query.error instanceof ApiError && query.error.status === 404)) return <ResourcePageState
    type="upstreams" id={id} loading={query.isLoading} error={query.error} retry={query.refetch} />;
  const item = query.data;
  const value = item.value;
  const checks = object(value.checks);
  const map = new Map<string, Reference>();
  const add = (ref: Reference) => { map.set(ref.type + ':' + ref.id, ref); };
  for (const ref of item.references ?? []) add(ref);
  const serviceIds = new Set<string>();
  for (const service of services.data?.items ?? []) if (str(service.value.upstream_id) === id) {
    serviceIds.add(service.id);
    if (!map.has('services:' + service.id)) add({ type: 'services', id: service.id, name: label(service), note: '显式引用' });
  }
  for (const route of routes.data?.items ?? []) if (!map.has('routes:' + route.id)) {
    if (str(route.value.upstream_id) === id) add({ type: 'routes', id: route.id, name: label(route), note: 'Route 直绑' });
    else if (!route.value.upstream_id && !route.value.upstream && serviceIds.has(str(route.value.service_id)))
      add({ type: 'routes', id: route.id, name: label(route), note: '经 Service 继承' });
  }
  return <>
    <PageHeader title={label(item)} back={withQuery(paths.upstreams, { env: envId })}
      trail={[{ label: '服务与上游' }, { label: '上游管理', to: withQuery(paths.upstreams, { env: envId }) }, { label: label(item) }]}
      description={<Space wrap><ResourceId id={id} /><Tag color="cyan">Upstream</Tag><EnvironmentBadge env={env} /></Space>}
      actions={<><Button icon={<ReloadOutlined aria-hidden="true"  />} onClick={() => { void query.refetch(); void routes.refetch(); void services.refetch(); }}>刷新</Button>
        {canWrite && <><Button danger icon={<DeleteOutlined aria-hidden="true"  />} onClick={() => setRemove(true)}>删除</Button>
          <Link className="ant-btn ant-btn-primary" to={editPath('upstreams', envId, id)}><EditOutlined aria-hidden="true"  /> 编辑</Link></>}</>} />
    <div className="stack">
      <Drift visible={item.external_drift} />
      <Panel className="hero"><div className="metrics-strip">
        <Metric title="负载均衡"><code>{str(value.type, 'roundrobin')}</code></Metric><Metric title="协议"><code>{str(value.scheme, 'http')}</code></Metric>
        <Metric title="静态节点 / 服务发现">{value.discovery_type ? <code>{str(value.discovery_type)} · {str(value.service_name)}</code> : nodesOf(value.nodes).length + ' 个节点'}</Metric>
        <Metric title="反向引用">{map.size} 项</Metric><Metric title="最后操作"><LastOperatorCell item={item} /></Metric>
      </div></Panel>
      <Tabs key={id} destroyOnHidden items={[
        { key: 'nodes', label: '节点与权重', children: <div className="columns two">
          <Panel title="同优先级组权重比例"><NodeWeights value={value.nodes} /></Panel>
          <Panel title="负载均衡配置"><JsonCode value={{ type: value.type, scheme: value.scheme, retries: value.retries, timeout: value.timeout,
            discovery_type: value.discovery_type, service_name: value.service_name, hash_on: value.hash_on, key: value.key, pass_host: value.pass_host }} /></Panel>
        </div> },
        { key: 'checks', label: '健康检查', children: <div className="stack">
          <div className="columns two"><Panel title="主动检查">{checks.active ? <JsonCode value={checks.active} /> : '未配置'}</Panel>
            <Panel title="被动检查">{checks.passive ? <JsonCode value={checks.passive} /> : '未配置'}</Panel></div></div> },
        { key: 'refs', label: <TabCount label="反向引用" count={map.size} />, children: <Panel title="引用此上游的资源">
          <div className="stack">{routes.error && <RequestError error={routes.error} retry={routes.refetch} />}
            {services.error && <RequestError error={services.error} retry={services.refetch} />}
            {!map.size && (routes.isLoading || services.isLoading) ? <TableSkeleton columns={3} /> :
              <Table className="reference-table" size="small" rowKey={(ref) => ref.type + ':' + ref.id} dataSource={[...map.values()]}
                pagination={false} scroll={{ x: 480 }} locale={{ emptyText: <EmptyState description="暂无关联引用" /> }} columns={[
                  { title: '引用资源', render: (_, ref) => <><ResourceLink type={ref.type} id={ref.id}>{ref.name || ref.id}</ResourceLink>
                    <small className="table-meta mono">{ref.id}</small></> },
                  { title: '类型', width: 150, render: (_, ref) => <Tag>{resourceNames[ref.type] ?? ref.type}</Tag> },
                  { title: '引用关系', width: 150, render: (_, ref) => ref.note || '—' },
                ]} />}
          </div>
        </Panel> },
        { key: 'history', label: <SnapshotHistoryLabel label="版本历史" type="upstreams" resourceId={id} />, children: <SnapshotHistory type="upstreams" resourceId={id} /> },
        { key: 'json', label: '原始 JSON', children: <Panel><JsonCode value={value} copy /></Panel> },
      ]} />
    </div>
    <MutationConfirmModal change={remove ? { type: 'upstreams', id, value, method: 'DELETE', hash: item.hash } : undefined}
      onClose={() => setRemove(false)} onDone={() => navigate(withQuery(paths.upstreams, { env: envId }))} />
  </>;
}
