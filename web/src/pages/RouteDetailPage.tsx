import { ArrowRightOutlined, BranchesOutlined, CopyOutlined, DeleteOutlined, EditOutlined, ExperimentOutlined, ReloadOutlined } from '@ant-design/icons';
import { Alert, App, Button, Segmented, Space, Table, Tabs, Tag, Tooltip } from 'antd';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ApiError, useResource, useResources, withQuery } from '../api';
import { Drift, EnvironmentBadge, JsonCode, LastOperatorCell, Metric, PageHeader, Panel, PluginChain, PluginPill, ResourceId, ResourceLink, ResourcePageState, SourceBadge, TabCount, UpstreamLink } from '../components/Common';
import { isPrefixUri, methodClass, groupOps, operatorLabels } from '../components/EditorFields';
import type { ResourceChange } from '../components/MutationConfirmModal';
import { MutationConfirmModal } from '../components/MutationConfirmModal';
import { ServicePluginDiffModal } from '../components/ServicePluginDiffModal';
import { useConsole, useRouteContext } from '../context';
import { detailPath, editPath, paths } from '../navigation';
import type { Json, JsonObject, ResourceItem } from '../types';
import { resolveRouteInheritance } from '../utils/inheritance';
import type { EffectivePlugin, ResolvedRoute } from '../utils/inheritance';
import { array, copyText, errorText, label, listOrSingle, mask, num, object, str, strings } from '../utils/json';
import { routeConflicts } from '../utils/routeMatch';
import { SnapshotHistory, SnapshotHistoryLabel } from './SnapshotsPage';

export function RouteDetailPage() {
  const { id = '' } = useParams();
  const { envId } = useConsole();
  const route = useResource(envId, 'routes', id);
  const context = useRouteContext();
  const routes = useResources(envId, 'routes');
  const missing = route.error instanceof ApiError && route.error.status === 404;
  if (!route.data || missing || context.loading) return <ResourcePageState type="routes" id={id}
    loading={!route.error && (route.isLoading || context.loading)} error={route.error} retry={route.refetch} />;
  return <RouteDetail key={id} item={route.data} context={context} routes={routes} reload={() => { void route.refetch(); void context.retry(); void routes.refetch(); }} />;
}
function RouteDetail({ item, context, routes, reload }: {
  item: ResourceItem; context: ReturnType<typeof useRouteContext>; routes: ReturnType<typeof useResources>; reload: () => void;
}) {
  const { env, canWrite } = useConsole();
  const navigate = useNavigate();
  const [compare, setCompare] = useState<EffectivePlugin>();
  const [mutation, setMutation] = useState<ResourceChange>();
  const [mode, setMode] = useState<'Route 原始存储 JSON' | '合并 Service 后的等效预览'>('Route 原始存储 JSON');
  const value = item.value;
  const effective = resolveRouteInheritance(value, context.services, context.upstreams, context.configs, context.plugins);
  const serviceId = str(value.service_id);
  const serviceName = str(effective.svc?.name, serviceId);
  const indexed = routes.data?.items ?? [];
  const complete = !routes.data || indexed.length >= routes.data.total;
  const conflicts = routes.isSuccess ? routeConflicts({ ...value, id: item.id }, indexed, context.services) : [];
  const configId = str(value.plugin_config_id);
  const statusAction = value.status === 0 ? '启用' : '停用';
  const uris = listOrSingle(value, 'uris', 'uri');
  return <>
    <PageHeader title={label(item)} level={2} back={paths.routes}
      trail={[{ label: '路由管理' }, { label: 'HTTP 路由', to: paths.routes }, { label: label(item) }]}
      description={<Space wrap><ResourceId id={item.id} /><Tag color={value.status === 0 ? 'default' : 'green'}>{value.status === 0 ? '停用' : '启用'}</Tag><EnvironmentBadge env={env} /></Space>}
      actions={<><Button icon={<ReloadOutlined aria-hidden="true"  />} onClick={reload}>刷新</Button>
        <Link className="ant-btn" to={withQuery('/simulator', { route: item.id })}><ExperimentOutlined aria-hidden="true"  /> 本地模拟</Link>
        {canWrite && <><Button danger icon={<DeleteOutlined aria-hidden="true"  />} onClick={() => setMutation({ type: 'routes', id: item.id, value, method: 'DELETE', hash: item.hash })}>删除</Button>
          <Link className="ant-btn" to={editPath('routes', undefined, item.id)}><CopyOutlined aria-hidden="true" /> 克隆</Link>
          <Button onClick={() => setMutation({ type: 'routes', id: item.id, value: { ...value, status: value.status === 0 ? 1 : 0 },
            method: 'PUT', hash: item.hash })}>{statusAction}</Button>
          <Link className="ant-btn ant-btn-primary" to={editPath('routes', item.id)}><EditOutlined aria-hidden="true"  /> 编辑路由</Link></>}</>} />
    <div className="stack">
      <Drift visible={item.external_drift} />
      {context.errors.length > 0 && <Alert type="warning" showIcon message="部分继承数据未读取成功" action={<Button size="small" onClick={reload}>重试</Button>} />}
      <Panel className="hero"><div className="metrics-strip">
        <Metric title="路由优先级"><strong className="mono">{num(value.priority)}</strong></Metric>
        <Metric title="关联 Service">{serviceId ? <ResourceLink type="services" id={serviceId}><span className="pill service-tag">Svc · {serviceName}</span></ResourceLink> : '—'}</Metric>
        <Metric title="最终生效 Upstream"><UpstreamLink upstream={effective.upstream} /></Metric>
        <Metric title="插件配置"><strong>{effective.plugins.length} 项</strong>{configId && <ResourceLink type="plugin_configs" id={configId} />}<small>直挂 {effective.routeOnlyPlugins.length} · 继承 {effective.inheritedPlugins.length} · 覆盖 {effective.overriddenPlugins.length}</small></Metric>
        <Metric title="最后操作"><LastOperatorCell item={item} /></Metric>
      </div></Panel>
      <Tabs destroyOnHidden items={[
        { key: 'overview', label: '总览与服务继承', children: <div className="stack">
          <Panel title={<Space><BranchesOutlined aria-hidden="true"  /> 请求拓扑</Space>}><div className="topology">
            <div className="topology-stage client"><small>客户端匹配</small><strong>{effective.hosts.value.join(', ') || '任意 Host'}</strong><Space wrap><code>{uris[0] || '—'}</code>{uris.length > 1 && <Tag>+{uris.length - 1} 条</Tag>}</Space></div>
            <TopologyArrow label="匹配" />
            <div className="topology-stage"><small>HTTP Route</small><strong>{label(item)}</strong><SourceBadge source="route">P {num(value.priority)}</SourceBadge></div>
            <TopologyArrow label="service_id" unlinked={!serviceId} />
            {serviceId ? <Link className="topology-stage purple" to={detailPath('services', serviceId)}>
              <small>关联 Service</small><strong>{serviceName}</strong>
              <small>继承 {effective.inheritedPlugins.length} · 覆盖 {effective.overriddenPlugins.length}</small>
            </Link> : <div className="topology-stage purple unlinked"><small>关联 Service</small><strong>未绑定</strong></div>}
            <TopologyArrow label="转发" />
            {effective.upstream.id ? <Link className="topology-stage cyan" to={detailPath('upstreams', effective.upstream.id)}>
              <small>最终生效 Upstream</small><strong>{str(effective.upstream.obj?.name, effective.upstream.id)}</strong>
              <SourceBadge source={effective.upstream.sourceType}>{effective.upstream.sourceLabel}</SourceBadge>
            </Link> : <div className="topology-stage cyan"><small>最终生效 Upstream</small><UpstreamLink upstream={effective.upstream} /></div>}
          </div></Panel>
          <div className="columns two route-summary-cards">
            <MatchCard route={value} effective={effective} />
            <ForwardCard configId={configId} effective={effective} />
          </div>
          <Panel title="继承与覆盖矩阵"><ResolutionMatrix route={value} effective={effective} compare={setCompare} /></Panel>
          <Panel title="风险检查"><div className="stack">
            {routes.isLoading ? <span role="status" className="muted">正在加载路由索引以检测冲突…</span> :
              routes.error ? <Alert type="warning" showIcon message="无法加载路由索引，暂时无法检测冲突"
                action={<Button size="small" onClick={() => void routes.refetch()}>重试</Button>} /> :
              routes.isSuccess && (conflicts.length ? <Alert type="warning" showIcon message={`检测到 ${conflicts.length} 条潜在匹配重叠路由`}
                description={<Space wrap>{conflicts.map((conflict) => <ResourceLink key={conflict.id} type="routes" id={conflict.id}>{label(conflict)} · P {num(conflict.value.priority)}</ResourceLink>)}</Space>} /> :
                complete && !context.errors.length ? <Alert type="success" showIcon message="当前索引未发现 Host、URI 与 Method 重叠" /> : null)}
            {routes.isSuccess && !complete && <Alert type="warning" showIcon message="路由索引仅返回部分数据，冲突检查覆盖已加载路由。" />}
            {serviceId && !effective.svc && <Alert type="warning" showIcon message="无法解析关联 Service" />}
            {effective.upstream.id && !effective.upstream.obj && <Alert type="warning" showIcon message="无法解析引用上游" />}
            {configId && !effective.pc && <Alert type="warning" showIcon message="无法解析关联 Plugin Config" />}
          </div></Panel>
        </div> },
        { key: 'plugins', label: <TabCount label="静态生效插件栈" count={effective.plugins.length} />, children: <Panel title="静态生效插件栈">
          <div className="stack"><span className="muted">按优先级降序执行</span>
            <PluginChain plugins={effective.plugins} compare={setCompare} /></div></Panel> },
        { key: 'versions', label: <SnapshotHistoryLabel label="版本历史与回滚" type="routes" resourceId={item.id} />, children: <SnapshotHistory type="routes" resourceId={item.id} /> },
        { key: 'json', label: '原始 / 等效 JSON', children: <Panel><div className="stack">
          <Segmented value={mode} options={['Route 原始存储 JSON', '合并 Service 后的等效预览']} onChange={setMode} />
          <JsonCode copy value={mode === 'Route 原始存储 JSON' ? value : effective.effectiveObject} />
        </div></Panel> },
      ]} />
    </div>
    <ServicePluginDiffModal plugin={compare} serviceId={serviceId} onClose={() => setCompare(undefined)} />
    <MutationConfirmModal change={mutation} onClose={() => setMutation(undefined)} onDone={() => {
      if (mutation?.method === 'DELETE') navigate(paths.routes);
    }} />
  </>;
}
function TopologyArrow({ label, unlinked }: { label: string; unlinked?: boolean }) {
  return <div className={`topology-arrow ${unlinked ? 'unlinked' : ''}`}>
    <span className="pill">{label}</span><span className="topology-arrow-line" aria-hidden="true"><ArrowRightOutlined /></span>
  </div>;
}

function MatchCard({ route, effective }: { route: JsonObject; effective: ResolvedRoute }) {
  const { message } = App.useApp();
  const [expanded, setExpanded] = useState(false);
  const uris = listOrSingle(route, 'uris', 'uri');
  const methods = strings(route.methods);
  const addresses = listOrSingle(route, 'remote_addrs', 'remote_addr');
  const labels = Object.entries(object(route.labels));
  const hosts = effective.hosts;
  return <Panel title="匹配规则" extra={<Tag>P {num(route.priority)}</Tag>}><dl className="route-facts">
    <dt>URI</dt><dd>
      <div className="route-chips" id="route-uri-list">
        {(expanded ? uris : uris.slice(0, 8)).map((uri, index) => <button type="button" className="uri-chip" key={uri + ':' + index}
          aria-label={`复制 URI ${uri}`} onClick={async () => {
            try { await copyText(uri); void message.success('URI 已复制'); }
            catch (error) { void message.error(errorText(error)); }
          }}><span className={'pill ' + (isPrefixUri(uri) ? 'route' : '')}>{isPrefixUri(uri) ? '前缀 *' : '精确'}</span>
          <code>{uri}</code><CopyOutlined aria-hidden="true" /></button>)}
        {!uris.length && <span className="muted">—</span>}
      </div>
      {uris.length > 8 && <Button type="link" size="small" aria-expanded={expanded} aria-controls="route-uri-list"
        onClick={() => setExpanded(!expanded)}>{expanded ? '收起 URI' : `展开全部 ${uris.length} 条 URI`}</Button>}
    </dd>
    <dt>Host</dt><dd><Space wrap>
      {hosts.value.length ? hosts.value.map((host) => <Tag key={host} className="mono">{host}</Tag>) : <Tag>任意 Host</Tag>}
      {hosts.value.length > 0 && <SourceBadge source={hosts.sourceType}>{hosts.routeValue.length ? '路由直配' : 'Service 继承'}</SourceBadge>}
    </Space></dd>
    <dt>HTTP 方法</dt><dd><div className="method-picker">{methods.length ?
      methods.map((method, index) => <span className={methodClass(method)} key={method + ':' + index}>{method}</span>) : <Tag>全部方法</Tag>}</div></dd>
    <dt>客户端 CIDR</dt><dd><Space wrap>{addresses.length ? addresses.map((address) => <Tag className="mono" key={address}>{address}</Tag>) : <Tag>任意地址</Tag>}</Space></dd>
    {labels.length > 0 && <><dt>标签</dt><dd><Space wrap>{labels.map(([key, value]) => <Tag key={key}>{key} = {str(value)}</Tag>)}</Space></dd></>}
    {str(route.desc) && <><dt>描述</dt><dd className="route-description">{str(route.desc)}</dd></>}
    {array(route.vars).length > 0 && <><dt>匹配条件</dt><dd><ConditionTree group="AND" entries={array(route.vars)} /></dd></>}
  </dl></Panel>;
}

function ConditionTree({ group, entries }: { group: string; entries: Json[] }) {
  return <div className="condition-tree">
    <Tag color={group.endsWith('OR') ? 'purple' : 'blue'}>{group}</Tag>
    <ul>{entries.map((entry, index) => {
      const [name, op, value, operand] = array(entry);
      const variable = str(name);
      if (groupOps.includes(variable)) return <li key={index}><ConditionTree group={variable} entries={array(entry).slice(1)} /></li>;
      const negated = op === '!';
      const operator = negated ? str(value) : str(op);
      const expected = negated ? operand : value;
      if (!variable || !operator || expected === undefined) return <li key={index}><code>{JSON.stringify(entry)}</code></li>;
      return <li className="condition-leaf" key={index}>
        <code>{variable}</code><Tag>{negated ? '非 · ' : ''}{operator} {operatorLabels[operator]}</Tag>
        {Array.isArray(expected) ? <Space wrap size={4}>{expected.map((part, i) => <code key={i}>{JSON.stringify(part)}</code>)}</Space> :
          <code>{typeof expected === 'string' && expected !== '' ? expected : JSON.stringify(expected)}</code>}
      </li>;
    })}</ul>
  </div>;
}

function ForwardCard({ configId, effective }: { configId: string; effective: ResolvedRoute }) {
  const ws = effective.websocket;
  const timeout = object(effective.effectiveObject.timeout ?? effective.upstream.inlineObj?.timeout ?? effective.upstream.obj?.timeout);
  const plugin = effective.plugins.find((entry) => entry.name === 'proxy-rewrite');
  const rewrite = object(plugin?.effectiveCfg);
  const regex = strings(rewrite.regex_uri);
  const fields = [['connect', '连接'], ['send', '发送'], ['read', '读取']];
  return <Panel title="转发与运行时"><dl className="route-facts">
    <dt>生效 Upstream</dt><dd><UpstreamLink upstream={effective.upstream} /></dd>
    <dt>WebSocket</dt><dd><Space wrap><Tag color={ws.value ? 'green' : 'default'}>{ws.value ? '启用' : '关闭'}</Tag>
      <SourceBadge source={ws.sourceType}>{ws.sourceLabel}</SourceBadge></Space></dd>
    <dt>超时</dt><dd><div className="route-timeouts">{fields.map(([key, name]) => <div key={key}>
      <span className="muted">{name}</span><strong className="mono">{typeof timeout[key] === 'number' ? `${timeout[key]}s` : '默认 60s'}</strong>
    </div>)}</div></dd>
    {configId && <><dt>Plugin Config</dt><dd><ResourceLink type="plugin_configs" id={configId} /></dd></>}
    <dt>proxy-rewrite</dt><dd>{plugin ? <div className="stack rewrite-summary">
      <Space wrap><SourceBadge source={plugin.sourceType}>{plugin.sourceLabel}</SourceBadge>
        {plugin.disabled ? <Tag>停用</Tag> : plugin.loaded === false ? <Tag>未加载</Tag> : null}</Space>
      {str(rewrite.uri) && <div>固定 URI <code>{str(rewrite.uri)}</code></div>}
      {regex.filter((_, index) => index % 2 === 0 && index + 1 < regex.length).map((pattern, index) => (
        <div className="rewrite-pair" key={index}><code>{pattern}</code><span aria-label="替换为">→</span><code>{regex[index * 2 + 1] || '""'}</code></div>
      ))}
      {str(rewrite.host) && <div>Host 改写 <code>{str(rewrite.host)}</code></div>}
    </div> : <span className="muted">未配置</span>}</dd>
  </dl></Panel>;
}

function MatrixValue({ value }: { value?: Json }) {
  if (value === undefined) return <span className="muted">—</span>;
  const json = JSON.stringify(mask(value));
  return <Tooltip title={<code>{json.length > 400 ? json.slice(0, 400) + '…' : json}</code>}>
    <code className="matrix-value">{json}</code>
  </Tooltip>;
}
function ResolutionMatrix({ route, effective, compare }: { route: JsonObject; effective: ResolvedRoute; compare: (plugin: EffectivePlugin) => void }) {
  const configId = str(route.plugin_config_id);
  const standalone = !route.service_id && !configId;
  const rows = [
    { key: 'plugin_config_id', sourceType: configId ? 'plugin_config' : 'none', route: route.plugin_config_id,
      config: effective.pc?.name ?? effective.pc?.id,
      effective: <ResourceLink type="plugin_configs" id={configId} /> },
    { key: 'upstream_id', sourceType: effective.upstream.sourceType, service: effective.svc?.upstream_id ?? effective.svc?.upstream,
      route: route.upstream_id ?? route.upstream, effective: <UpstreamLink upstream={effective.upstream} /> },
    { key: 'hosts', sourceType: effective.hosts.sourceType, service: effective.hosts.svcValue, route: effective.hosts.routeValue,
      effective: <Space wrap><code>{effective.hosts.value.join(', ') || '*'}</code><SourceBadge source={effective.hosts.sourceType}>{effective.hosts.sourceLabel}</SourceBadge></Space> },
    { key: 'enable_websocket', sourceType: effective.websocket.sourceType, service: effective.websocket.svcValue, route: effective.websocket.routeValue,
      effective: <Space wrap><code>{String(effective.websocket.value)}</code><SourceBadge source={effective.websocket.sourceType}>{effective.websocket.sourceLabel}</SourceBadge></Space> },
    ...effective.plugins.map((plugin) => ({ key: plugin.name, sourceType: plugin.sourceType, service: plugin.serviceCfg,
      config: plugin.pcCfg, route: plugin.routeCfg, effective: <Space wrap><PluginPill plugin={plugin} />
        <SourceBadge source={plugin.sourceType}>{plugin.sourceLabel}</SourceBadge>
        {plugin.sourceType === 'overridden' && <Button className="warning-outline" size="small" onClick={() => compare(plugin)}>{plugin.serviceCfg !== undefined ? '对比 Service Diff' : '对比 Plugin Config Diff'}</Button>}</Space> })),
  ];
  return <div className="stack">{standalone && <div className="inset muted">独立路由 · 未绑定 Service 或 Plugin Config，直接使用路由本地配置。</div>}
    <Table className="resolution-matrix" rowKey="key" size="small" dataSource={rows} pagination={false} scroll={{ x: 830 }}
    rowClassName={(row) => `row-${row.sourceType}`} columns={[
    { title: '配置字段', dataIndex: 'key', width: 155, render: (key) => <code>{key}</code> },
    { title: 'Service 基线', dataIndex: 'service', width: 170, render: (value) => <MatrixValue value={value} /> },
    { title: 'Plugin Config', dataIndex: 'config', width: 155, render: (value) => <MatrixValue value={value} /> },
    { title: 'Route 本地值', dataIndex: 'route', width: 170, render: (value) => <MatrixValue value={value} /> },
    { title: '最终生效与来源', dataIndex: 'effective' },
  ]} /></div>;
}
