import { DeleteOutlined, ExperimentOutlined, MoreOutlined } from '@ant-design/icons';
import { Alert, Button, Dropdown, Space, Table, Tabs, Tag, Tooltip } from 'antd';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { queryClient, resourceReadPath, useResource, useResources, withQuery } from '../api';
import { EnvironmentBadge, JsonCode, PageHeader, Panel, PluginPill, References, RequestError, ResourceId, ResourceLink, ResourcePageState, SourceBadge, SyncDriftButton, UpstreamLink } from '../components/Common';
import { DraftIssues, focusField, issueSection } from '../components/DraftIssues';
import { JsonEditor } from '../components/JsonEditor';
import { MutationConfirmModal } from '../components/MutationConfirmModal';
import type { ResourceChange } from '../components/MutationConfirmModal';
import { useResourceSchema } from '../components/PluginOrchestration';
import { useResourceDraft } from '../components/ResourceDraft';
import { RouteId, RouteSections } from '../components/RouteSections';
import { ReadOnlyProvider } from '../components/EditorFields';
import { useWorkbenchLock } from '../components/WorkbenchLock';
import { ServicePluginDiffModal } from '../components/ServicePluginDiffModal';
import { useConsole, useRouteContext } from '../context';
import { detailPath, editPath, paths } from '../navigation';
import type { Json, JsonObject, ResourceItem } from '../types';
import { fieldChanges } from '../utils/changes';
import { resolveRouteInheritance } from '../utils/inheritance';
import type { EffectivePlugin, ResolvedRoute } from '../utils/inheritance';
import { change, displayLogin, formatDate, label, pretty, str } from '../utils/json';
import { localRouteIssues, routeConflicts } from '../utils/routeMatch';
import { SimulationDrawer } from './SimulatorPage';
import { SnapshotHistory } from './SnapshotsPage';

export function LegacyRouteEditor() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const { envId } = useConsole();
  const next = new URLSearchParams(params);
  next.set('env', envId);
  next.set('edit', 'all');
  return <Navigate replace to={paths.routes + '/detail/' + encodeURIComponent(id) + '?' + next} />;
}

export function RouteDetailPage() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const clone = id ? '' : params.get('clone') ?? '';
  const { envId, canWrite } = useConsole();
  const route = useResource(envId, 'routes', id || clone);
  if (!id && !canWrite) return <Alert showIcon type="warning" message="当前角色仅可查看 HTTP 路由" />;
  if ((id || clone) && !route.data) return <ResourcePageState type="routes" id={id || clone} cloning={Boolean(clone)}
    loading={route.isLoading} error={route.error} retry={route.refetch} />;
  return <Workspace live={route.data} creating={!id} failed={Boolean(route.error)} reload={route.refetch} />;
}

function initialRoute(source?: ResourceItem, creating = false): JsonObject {
  if (!source) return { name: '', uri: '/', status: 1, priority: 0 };
  if (!creating) return source.value;
  const copy = change(change(change(source.value, 'id', undefined), 'create_time', undefined), 'update_time', undefined);
  return { ...copy, name: label(source) + '-copy', status: 0 };
}

function Workspace({ live, creating, failed, reload }: {
  live?: ResourceItem; creating: boolean; failed: boolean; reload: () => unknown;
}) {
  const { env, envId, canWrite } = useConsole();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const context = useRouteContext();
  const routes = useResources(envId, 'routes');
  const items = routes.data?.items ?? [];
  const schema = useResourceSchema('routes');
  const [base, setBase] = useState(live);
  const initial = useMemo(() => initialRoute(base, creating), [base, creating]);
  const draft = useResourceDraft(initial, creating ? '' : base?.id ?? '');
  const doc = draft.doc;
  const id = draft.id.trim() || str(doc.id).trim();
  const [mutation, setMutation] = useState<ResourceChange>();
  const [compare, setCompare] = useState<EffectivePlugin>();
  const [simulate, setSimulate] = useState(false);
  const [reset, setReset] = useState(0);
  const [tried, setTried] = useState(false);
  const focus = params.get('plugin') || undefined;
  const section = focus ? 'plugins' : params.get('section');
  const state = useLocation().state as { createdRoute: string; y: number } | null;
  const [restored] = useState(() => !creating && state?.createdRoute === live?.id ? state : undefined);
  useEffect(() => {
    if (!restored) return;
    const frame = requestAnimationFrame(() => window.scrollTo(0, restored.y));
    return () => cancelAnimationFrame(frame);
  }, [restored]);
  const { readOnly, lockButton, selectTab } = useWorkbenchLock(creating, draft);
  const effective = useMemo(() => resolveRouteInheritance(doc, context.services, context.upstreams, context.configs, context.plugins),
    [doc, context.services, context.upstreams, context.configs, context.plugins]);
  const linked = !creating || Boolean(doc.service_id || doc.plugin_config_id);
  const requested = params.get('tab') === 'history' ? 'versions' : params.get('tab');
  const tab = draft.parseError ? 'json' : draft.invalidFields.length ? 'config' :
    requested === 'json' || (requested === 'versions' && !creating) || (requested === 'inheritance' && linked) ? requested : 'config';
  const refs = useResource(envId, 'routes', live?.id ?? '', !creating && tab === 'inheritance', true);
  const located = useRef('');
  useEffect(() => {
    if (tab !== 'config' || !section || context.loading) return;
    const target = focus ? 'plugin-' + focus : 'route-' + section;
    if (located.current === target) return;
    const frame = requestAnimationFrame(() => {
      const node = document.getElementById(target) ?? document.getElementById('route-' + section);
      if (node) { node.scrollIntoView({ block: 'start' }); located.current = target; }
    });
    return () => cancelAnimationFrame(frame);
  }, [tab, focus, section, context.loading]);

  function rebase(item?: ResourceItem) {
    setBase(item);
    draft.reset(initialRoute(item, creating), creating ? '' : item?.id);
    setTried(false);
  }
  useEffect(() => {
    if (!creating && !draft.dirty && live && live.hash !== base?.hash) {
      rebase(live);
      setReset(old => old + 1);
    }
  }, [live, base, creating, draft.dirty]);

  const invalid = Boolean(draft.parseError || draft.invalidFields.length);
  const changed = useMemo(() => fieldChanges(initial, doc).length, [initial, doc]) + Number(creating && !!draft.id);
  const unavailable = context.loading || context.errors.length > 0;
  const missing = unavailable ? [] : [
    doc.service_id && !effective.svc && 'Service ' + str(doc.service_id),
    doc.plugin_config_id && !effective.pc && 'Plugin Config ' + str(doc.plugin_config_id),
    effective.upstream.id && !effective.upstream.obj && 'Upstream ' + effective.upstream.id,
  ].filter(Boolean);
  const unknown = unavailable || missing.length > 0;
  const conflicts = useMemo(() => !routes.isSuccess || unknown ? [] :
    routeConflicts({ ...doc, id }, routes.data?.items ?? [], context.services),
    [doc, id, routes.data, routes.isSuccess, context.services, unknown]);
  const stale = !creating && live?.hash !== base?.hash;
  const errors = [
    ...(!id ? [{ path: 'id', message: '请填写路由 ID' }] : []),
    ...(creating && items.some(item => item.id === id) ? [{ path: 'id', message: '路由 ID 已存在' }] : []),
    ...(doc.id !== undefined && str(doc.id) !== id ? [{ path: 'json', message: 'JSON 中的 id 与目标路由 ID 不一致' }] : []),
    ...(!unavailable ? localRouteIssues(doc, context.services, context.upstreams, context.configs) : []),
  ];
  const back = withQuery(paths.routes, { env: envId });
  const title = creating ? live ? '克隆 HTTP 路由' : '新建 HTTP 路由' : str(doc.name) || id;
  function locate(path: string) {
    if (path.startsWith('plugins.')) draft.setFocusPlugin({ name: path.split('.')[1] });
    selectTab(issueSection(path) === 'json' ? 'json' : 'config', true);
    focusField(path);
  }
  function submit() {
    setTried(true);
    if (!canWrite || invalid || errors.length || unknown || failed || !routes.isSuccess) return;
    setMutation({ type: 'routes', id, method: 'PUT', value: doc, create: creating, hash: creating ? undefined : base?.hash });
  }
  const simulation = useMemo<ResourceItem>(() => ({
    id: id || '未命名草稿', value: doc, hash: base?.hash ?? '', external_drift: false,
  }), [id, doc, base]);
  return <>
    <PageHeader title={title} back={back}
      trail={[{ label: '路由管理' }, { label: 'HTTP 路由', to: back }, { label: title }]}
      description={<Space wrap>
        {id && <ResourceId id={id} />}
        <Tag color={doc.status === 0 ? 'default' : 'green'}>{doc.status === 0 ? '停用' : '启用'}</Tag>
        <EnvironmentBadge env={env} />
        {live && (creating ? <span>来源 · {label(live)}</span> : <span className="route-operator">
          {displayLogin(live.last_operator_name || live.last_operator_id) || '—'} · {formatDate(live.last_operated_at ?? live.value.update_time)}
        </span>)}
      </Space>}
      actions={<>
        <Button icon={<ExperimentOutlined aria-hidden="true" />} disabled={invalid} onClick={() => setSimulate(true)}>模拟</Button>
        {canWrite && !readOnly && <>
          {draft.dirty && <Button onClick={() => { rebase(creating ? base : live); setReset(old => old + 1); }}>放弃修改</Button>}
          <Button type="primary" disabled={(!creating && !draft.dirty) || invalid || unknown || failed || routes.isLoading || Boolean(routes.error)}
            onClick={submit}>{changed > 0 ? `检查并保存 (${changed})` : '检查并保存'}</Button>
        </>}
        {lockButton}
        {canWrite && !creating && base && <Button danger icon={<DeleteOutlined aria-hidden="true" />} disabled={draft.dirty || failed}
          onClick={() => setMutation({ type: 'routes', id, value: doc, method: 'DELETE', hash: base.hash })}>删除</Button>}
        {!creating && base && <Dropdown trigger={['click']} menu={{ items: [
          { key: 'reload', label: '刷新', onClick: () => { void reload(); void context.retry(); void routes.refetch(); } },
          ...(canWrite ? [
            { key: 'status', label: doc.status === 0 ? '启用' : '停用', disabled: draft.dirty || failed,
              onClick: () => setMutation({ type: 'routes', id, value: { ...doc, status: doc.status === 0 ? 1 : 0 }, method: 'PUT', hash: base.hash }) },
            { key: 'clone', label: <Link to={editPath('routes', envId, undefined, id)}>克隆</Link> },
          ] : []),
        ] }}><Button>更多 <MoreOutlined aria-hidden="true" /></Button></Dropdown>}
      </>} />
    <div className="stack">
      {!creating && live?.external_drift && <Alert showIcon type="warning" message="线上配置存在外部变更"
        action={<Space size={6}>
          <SyncDriftButton resourceType="routes" resourceId={id} disabled={draft.dirty} onSynced={() => { void reload(); }} />
          <Button size="small" disabled={invalid} onClick={() => selectTab('versions')}>查看版本</Button>
        </Space>} />}
      {stale && <Alert showIcon type="warning" message="线上版本已变化，已保留本地草稿" action={<Button disabled={invalid || unknown || failed} onClick={submit}>审查冲突</Button>} />}
      {failed && <Alert showIcon type="error" message="线上配置加载失败" action={<Button size="small" onClick={() => void reload()}>重试</Button>} />}
      {context.errors.length > 0 && <Alert type="warning" showIcon message="关联资源加载失败，继承状态未知"
        action={<Button size="small" onClick={() => void context.retry()}>重试</Button>} />}
      {routes.error && <Alert type="warning" showIcon message="路由索引加载失败，冲突状态未知"
        action={<Button size="small" onClick={() => void routes.refetch()}>重试</Button>} />}
      {missing.length > 0 && <Alert showIcon type="error" message={'引用未找到 · ' + missing.join('、')}
        action={<Button size="small" disabled={invalid} onClick={() => locate(errors.find(e => e.path.endsWith('_id'))?.path ?? 'service_id')}>定位</Button>} />}
      {conflicts.length > 0 && <Alert type="warning" showIcon message={<Space wrap>匹配可能重叠
        {conflicts.map(item => <ResourceLink key={item.id} type="routes" id={item.id}>{label(item)}</ResourceLink>)}</Space>} />}
      <ReadOnlyProvider readOnly={readOnly}>
      <Tabs activeKey={tab} onChange={selectTab} items={[
        { key: 'config', label: '配置', disabled: invalid && tab !== 'config', children: tab === 'config' &&
          <RouteSections key={reset} draft={draft} creating={creating} items={items} context={context} effective={effective}
            compare={setCompare} unknown={unknown} conflicts={!!conflicts.length} /> },
        ...(linked ? [{ key: 'inheritance', label: '继承与引用', disabled: invalid, children: tab === 'inheritance' &&
          <div className="stack">
            <Panel title="引用关系"><div className="stack"><Space wrap>
              <strong>{title}</strong>
              {str(doc.service_id) && <>→ <ResourceLink type="services" id={str(doc.service_id)}>{str(effective.svc?.name, str(doc.service_id))}</ResourceLink></>}
              {!unknown && <>→ <UpstreamLink upstream={effective.upstream} /></>}
            </Space>
            {str(doc.plugin_config_id) && <Space>Plugin Config →
              <ResourceLink type="plugin_configs" id={str(doc.plugin_config_id)}>{str(effective.pc?.name, str(doc.plugin_config_id))}</ResourceLink>
            </Space>}
            {refs.error && <RequestError error={refs.error} retry={refs.refetch} />}
            {!creating && refs.isLoading && <span className="muted">正在加载引用…</span>}
            {refs.isSuccess && <References refs={refs.data.references} />}</div></Panel>
            {unknown ? <span className="muted">继承状态未知</span> : <>
              {Boolean(doc.service_id || doc.plugin_config_id) && <Panel title="配置来源与覆盖"><ResolutionMatrix route={doc} effective={effective} compare={setCompare} /></Panel>}
              <details><summary>等效 JSON</summary><JsonCode copy value={effective.effectiveObject} /></details>
            </>}
          </div> }] : []),
        ...(!creating ? [{ key: 'versions', label: '版本历史', disabled: invalid, children: tab === 'versions' &&
          <SnapshotHistory type="routes" resourceId={id} disableRollback={draft.dirty} /> }] : []),
        { key: 'json', label: 'JSON', disabled: invalid && tab !== 'json', children: tab === 'json' && <Panel><div className="stack">
          {creating && <RouteId draft={draft} items={items} />}
          {draft.parseError && <Alert type="error" showIcon message={draft.parseError}
            action={<Button size="small" onClick={() => draft.updateText(pretty(doc))}>撤销无效修改</Button>} />}
          <JsonEditor value={draft.text} onChange={draft.updateText} schema={schema.data}
            label="HTTP 路由 JSON" height="min(67vh, 750px)" />
        </div></Panel> },
      ]} />
      </ReadOnlyProvider>
    </div>
    {canWrite && (creating || draft.dirty) ? <div className="editor-actions">
      <EnvironmentBadge env={env} /><strong>{changed} 项改动</strong>
      <DraftIssues draft={draft} issues={tried || missing.length ? errors : []} locate={locate} />
      <div className="editor-action-controls">
        <Button onClick={() => { rebase(creating ? base : live); setReset(old => old + 1); }}>放弃修改</Button>
        <Button type="primary" disabled={invalid || unknown || failed || routes.isLoading || Boolean(routes.error)} onClick={submit}>检查并保存</Button>
      </div>
    </div> : <div className="draft-bar-space" />}
    {simulate && <SimulationDrawer compare={creating || draft.dirty} item={simulation} onClose={() => setSimulate(false)} />}
    <ServicePluginDiffModal plugin={compare} onClose={() => setCompare(undefined)} />
    <MutationConfirmModal change={mutation} onLocate={locate} onRebase={latest => {
      if (!mutation) return;
      queryClient.setQueryData([resourceReadPath(envId, 'routes', latest.id)], latest);
      setBase(latest);
      if (mutation.value !== doc) draft.updateText(pretty(mutation.value));
      setMutation({ ...mutation, hash: latest.hash });
    }} onClose={() => setMutation(undefined)} onDone={({ item, deleted }) => {
      if (deleted) { navigate(back, { replace: true }); return; }
      if (!item) { void reload(); return; }
      queryClient.setQueryData([resourceReadPath(envId, 'routes', item.id)], item);
      if (creating) {
        draft.clearDirty();
        navigate(detailPath('routes', item.id, envId, { tab, edit: 'all' }), {
          replace: true, state: { createdRoute: item.id, y: window.scrollY },
        });
      } else {
        rebase(item);
      }
    }} />
  </>;
}

function MatrixValue({ value }: { value?: Json }) {
  if (value === undefined) return <span className="muted">—</span>;
  const json = JSON.stringify(value);
  return <Tooltip title={<code>{json}</code>}>
    <code className="matrix-value">{json}</code>
  </Tooltip>;
}
function ResolutionMatrix({ route, effective, compare }: { route: JsonObject; effective: ResolvedRoute; compare: (plugin: EffectivePlugin) => void }) {
  const configId = str(route.plugin_config_id);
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
        {plugin.sourceType === 'overridden' && <Button className="warning-outline" size="small" onClick={() => compare(plugin)}>对比基线</Button>}</Space> })),
  ];
  return <div className="stack">
    <Table className="resolution-matrix" rowKey="key" size="small" dataSource={rows} pagination={false} scroll={{ x: 830 }}
    rowClassName={(row) => `row-${row.sourceType}`} columns={[
    { title: '配置字段', dataIndex: 'key', width: 155, render: (key) => <code>{key}</code> },
    { title: 'Service', dataIndex: 'service', width: 170, render: (value) => <MatrixValue value={value} /> },
    { title: 'Plugin Config', dataIndex: 'config', width: 155, render: (value) => <MatrixValue value={value} /> },
    { title: 'Route 本地值', dataIndex: 'route', width: 170, render: (value) => <MatrixValue value={value} /> },
    { title: '最终生效与来源', dataIndex: 'effective' },
  ]} /></div>;
}
