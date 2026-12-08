import { CheckCircleOutlined, SaveOutlined } from '@ant-design/icons';
import { Alert, Button, Input, Segmented, Space, Tag } from 'antd';
import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useResource, useResources } from '../api';
import { CheckResult, Drift, EditorActions, EnvironmentBadge, PageHeader, Panel, PluginChain, RequestError, ResourceLink, ResourcePageState, SourceBadge, StepTitle, UpstreamLink, ValidationPill } from '../components/Common';
import { ChoiceField, Field, KeyValueBuilder, MethodPicker, NumberField, TagsField, TextField, UriListField, VarsBuilder } from '../components/EditorFields';
import { JsonEditor } from '../components/JsonEditor';
import { MutationConfirmModal } from '../components/MutationConfirmModal';
import type { ResourceChange } from '../components/MutationConfirmModal';
import { PluginOrchestration, useResourceSchema } from '../components/PluginOrchestration';
import { DraftErrors, DraftMode, useResourceDraft } from '../components/ResourceDraft';
import { ServicePluginDiffModal } from '../components/ServicePluginDiffModal';
import { useConsole, useRouteContext } from '../context';
import { detailPath, paths } from '../navigation';
import type { JsonObject, ResourceItem } from '../types';
import { resolveRouteInheritance } from '../utils/inheritance';
import type { EffectivePlugin } from '../utils/inheritance';
import { change, errorText, hasRedaction, label, listOrSingle, num, object, parseObject, pretty, str, strings, stripRedactions } from '../utils/json';
import { localRouteIssues, routeConflicts } from '../utils/routeMatch';

export function RouteEditorPage() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const clone = !id ? params.get('clone') ?? '' : '';
  const { envId, canWrite } = useConsole();
  const fetched = useResource(envId, 'routes', id || clone);
  if (!canWrite) return <Alert showIcon type="warning" message="当前角色仅可查看 HTTP 路由。" />;
  if ((id || clone) && !fetched.data) return <ResourcePageState type="routes" id={id || clone} editor cloning={Boolean(clone)}
    loading={fetched.isLoading} error={fetched.error} retry={fetched.refetch} />;
  return <Editor key={id || 'new:' + clone} source={fetched.data} clone={Boolean(clone)} />;
}
function initialRoute(source?: ResourceItem, clone = false): JsonObject {
  if (!source) return { name: '', uri: '/', status: 1, priority: 0 };
  if (!clone) return source.value;
  const copied = object(stripRedactions(source.value));
  return { ...change(change(change(copied, 'id', undefined), 'create_time', undefined), 'update_time', undefined), name: label(source) + '-copy', status: 0 };
}
function Editor({ source: live, clone }: { source?: ResourceItem; clone: boolean }) {
  const [source] = useState(live);
  const { envId, env } = useConsole();
  const context = useRouteContext();
  const routes = useResources(envId, 'routes');
  const schema = useResourceSchema('routes');
  const initial = useState(() => initialRoute(source, clone))[0];
  const creating = !source || clone;
  const draft = useResourceDraft(initial, creating ? '' : source.id);
  const navigate = useNavigate();
  const [confirmation, setConfirmation] = useState<ResourceChange>();
  const [compare, setCompare] = useState<EffectivePlugin>();
  const [tried, setTried] = useState(false);
  const doc = draft.doc;
  const [awaitingUpstream, setAwaitingUpstream] = useState(false);
  const [inlineDraft, setInlineDraft] = useState<{ text: string; error?: string }>();
  const upstreamMode = doc.upstream_id || awaitingUpstream ? 'reference' : doc.upstream !== undefined ? 'inline' : 'inherit';
  const timeout = object(doc.timeout);
  const effective = resolveRouteInheritance(doc, context.services, context.upstreams, context.configs, context.plugins);
  const local = localRouteIssues(doc, context.services, context.upstreams, context.configs);
  const id = draft.id.trim() || (creating ? str(doc.id).trim() : '');
  const errors = [...(!id ? ['请填写路由 ID。'] : []),
    ...(creating && routes.data?.items?.some((item) => item.id === id) ? ['路由 ID 已存在。'] : []),
    ...(doc.id !== undefined && str(doc.id) !== id ? ['JSON 中的 id 必须与目标路由 ID 一致。'] : []), ...local];
  const back = source && !clone ? detailPath('routes', source.id) : paths.routes;
  const preflightIssues = errors.length + draft.invalidFields.length + Number(Boolean(draft.parseError)) + context.errors.length;
  const conflicts = routes.isSuccess ? routeConflicts({ ...doc, id }, routes.data?.items ?? [], context.services) : [];
  const serviceId = str(doc.service_id);
  const name = clone ? '克隆 HTTP 路由' : creating ? '新建 HTTP 路由' : '编辑 ' + label(source);
  const useSelect = (items: ResourceItem[]) => items.map((item) => ({ label: label(item) + ' · ' + item.id, value: item.id }));
  function generateId() {
    const slug = str(doc.name).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '');
    const shortId = Array.from(crypto.getRandomValues(new Uint8Array(4)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    const resolved = slug && !routes.data?.items?.some((item) => item.id === slug) ? slug :
      (slug ? slug.slice(0, 55).replace(/-+$/, '') + '-' : 'route-') + shortId;
    draft.setId(resolved);
    if (doc.id !== undefined) draft.set('id', resolved);
    if (draft.mode === 'JSON 模式' && doc.id !== undefined) draft.updateText(pretty({ ...doc, id: resolved }));
  }
  const routeId = <Field label="目标路由 ID">{(inputId) => <div className="toolbar">
    <Input id={inputId} className="grow mono" value={draft.id} placeholder={str(doc.id) || '例如 orders-v1'}
      onChange={(event) => draft.setId(event.target.value)} />
    <Button onClick={generateId} disabled={Boolean(draft.parseError)}>自动生成</Button>
  </div>}</Field>;
  function updateInline(text: string) {
    try {
      draft.set('upstream', parseObject(text));
      setInlineDraft({ text });
      draft.markInvalid('upstream', false);
    } catch (cause) {
      setInlineDraft({ text, error: errorText(cause) });
      draft.markInvalid('upstream', true);
    }
  }
  function selectUpstreamMode(next: 'inherit' | 'reference' | 'inline') {
    if (next === upstreamMode) return;
    if (upstreamMode === 'inline' && !inlineDraft) setInlineDraft({ text: pretty(doc.upstream ?? {}) });
    setAwaitingUpstream(next === 'reference');
    draft.set('upstream_id', undefined);
    draft.markInvalid('upstream_id', next === 'reference');
    if (next === 'inline') {
      draft.set('upstream', {});
      updateInline(inlineDraft?.text ?? '{}');
    } else {
      draft.set('upstream', undefined);
      draft.markInvalid('upstream', false);
    }
  }
  function save() {
    setTried(true);
    if (errors.length || draft.parseError || draft.invalidFields.length || context.loading || context.errors.length) return;
    setConfirmation({ type: 'routes', id, value: doc, hash: creating ? undefined : source.hash, method: 'PUT', create: creating,
      highRisk: Boolean(doc.script || doc.filter_func || Object.values(object(doc.plugins)).some((plugin) => object(object(plugin)._meta).pre_function)) });
  }
  return <>
    <PageHeader title={name} level={3} back={back} trail={[{ label: '路由管理' }, { label: 'HTTP 路由', to: paths.routes },
      ...(source && !clone ? [{ label: label(source), to: back }] : []), { label: creating ? '新建' : '编辑' }]}
      description={<EnvironmentBadge env={env} />} actions={<DraftMode draft={draft} />} />
    <div className="editor-layout">
      <div className="stack">
        {!clone && <Drift visible={source?.external_drift} />}
        {clone && source && <Alert showIcon type="info" message={'来源 · ' + label(source)} description={hasRedaction(source.value) ?
          '克隆草稿默认停用。源资源的脱敏凭证占位已移除，请为新路由填写所需凭证。' : '克隆草稿默认停用，请核对匹配条件和优先级。'} />}
        <DraftErrors draft={draft} />
        {draft.mode === 'JSON 模式' ? <Panel title="路由配置 JSON"><div className="stack">
          {creating && routeId}
          <JsonEditor value={draft.text} onChange={(text) => {
            draft.updateText(text);
            setAwaitingUpstream(false);
            try { if (parseObject(text).upstream !== undefined) setInlineDraft(undefined); } catch { /* The draft tracks JSON errors. */ }
          }} schema={schema.data} label="HTTP 路由 JSON" height="min(67vh, 750px)" />
        </div></Panel> : <>
          <Panel title={<StepTitle step={1}>基本信息</StepTitle>}><div className="stack">
            <div className="columns two">
              {creating ? routeId :
                <div className="field"><strong>路由 ID</strong><code>{id}</code></div>}
              <TextField label="名称 name" value={doc.name} onChange={(value) => draft.set('name', value)} />
              <div className="stack priority-field">
                <NumberField label="优先级 priority" value={doc.priority} onChange={(value) => draft.set('priority', value)} />
                <Space wrap aria-label="优先级预设">{[0, 10, 50, 100].map((priority) => <Button size="small" key={priority}
                  aria-pressed={num(doc.priority) === priority} type={num(doc.priority) === priority ? 'primary' : 'default'}
                  onClick={() => draft.set('priority', priority)}>{priority}</Button>)}</Space>
              </div>
              <Field label="路由状态">{(id) => <Segmented id={id} aria-label="路由状态" value={doc.status === 0 ? 0 : 1}
                options={[{ value: 1, label: '启用' }, { value: 0, label: '停用' }]} onChange={(value) => draft.set('status', value)} />}</Field>
            </div>
            <TextField label="描述 desc" value={doc.desc} multiline onChange={(value) => draft.set('desc', value)} />
            <KeyValueBuilder value={doc.labels} onChange={(value) => draft.set('labels', value)} onInvalid={(invalid) => draft.markInvalid('labels', invalid)} />
          </div></Panel>
          <Panel title={<StepTitle step={2}>请求匹配</StepTitle>}><div className="stack">
            <UriListField values={Array.isArray(doc.uris) ? strings(doc.uris) : typeof doc.uri === 'string' ? [doc.uri] : []}
              onChange={(values) => {
                const single = values.length === 1 && !Array.isArray(doc.uris);
                draft.set('uri', single ? values[0] : undefined);
                draft.set('uris', !single && values.length ? values : undefined);
              }} />
            <div className="columns two">
              <TagsField label="Host / Hosts（留空继承）" value={listOrSingle(doc, 'hosts', 'host')} onChange={(value) => {
                const single = typeof doc.host === 'string' && value?.length === 1;
                draft.set('host', single ? value[0] : undefined); draft.set('hosts', single ? undefined : value);
              }} />
              <TagsField label="客户端 IP / CIDR" value={listOrSingle(doc, 'remote_addrs', 'remote_addr')} onChange={(value) => {
                const single = typeof doc.remote_addr === 'string' && value?.length === 1;
                draft.set('remote_addr', single ? value[0] : undefined); draft.set('remote_addrs', single ? undefined : value);
              }} />
            </div>
            <MethodPicker value={doc.methods} onChange={(value) => draft.set('methods', value)} />
            <VarsBuilder value={doc.vars} onChange={(value) => draft.set('vars', value)} />
          </div></Panel>
          <Panel title={<StepTitle step={3}>Service、Upstream 与转发控制</StepTitle>}><div className="stack">
            <div className="columns two">
              <ChoiceField label="Service 引用 service_id" value={doc.service_id} options={useSelect(context.services)}
                onChange={(value) => draft.set('service_id', value)} placeholder="选择公共 Service" />
              <ChoiceField label="WebSocket" value={doc.enable_websocket === undefined ? 'inherit' : String(doc.enable_websocket)}
                options={[{ value: 'inherit', label: '继承 Service 或默认关闭' }, { value: 'true', label: '显式启用' }, { value: 'false', label: '显式关闭' }]}
                required onChange={(value) => draft.set('enable_websocket', value === 'inherit' ? undefined : value === 'true')} />
              <ChoiceField label="公共插件配置 plugin_config_id" value={doc.plugin_config_id} options={useSelect(context.configs)}
                onChange={(value) => draft.set('plugin_config_id', value)} placeholder="选择公共插件配置" />
            </div>
            {effective.svc && <Alert type="info" showIcon message={<>已关联 <ResourceLink type="services" id={serviceId}>{str(effective.svc.name, serviceId)}</ResourceLink></>}
              description={`Service 默认上游：${effective.upstream.svcId || (effective.svc.upstream ? '内嵌上游' : '无')} · Host：${effective.hosts.svcValue.join(', ') || '*'} · 公共插件：${Object.keys(object(effective.svc.plugins)).join(', ') || '无'}`} />}
            <Field label="上游目标模式">{(id) => <Segmented id={id} aria-label="上游目标模式" className="upstream-mode"
              value={upstreamMode} onChange={selectUpstreamMode} options={[
                { value: 'inherit', label: '继承 Service / 无上游' }, { value: 'reference', label: '引用已有 Upstream' },
                { value: 'inline', label: '内嵌 Upstream' },
              ]} />}</Field>
            {upstreamMode === 'reference' && <ChoiceField label="Upstream 引用 upstream_id" value={doc.upstream_id}
              options={useSelect(context.upstreams)} required placeholder="选择已配置的 Upstream"
              onChange={(value) => {
                setAwaitingUpstream(!value);
                draft.set('upstream_id', value);
                draft.set('upstream', undefined);
                draft.markInvalid('upstream_id', !value);
              }} />}
            {upstreamMode === 'inline' && <div className="stack">
              <div className="toolbar spread"><strong>内嵌 Upstream JSON</strong>
                <Button size="small" onClick={() => updateInline(pretty({ type: 'roundrobin', scheme: 'http', nodes: { '127.0.0.1:8080': 1 } }))}>填入标准 RoundRobin 模板</Button></div>
              <JsonEditor value={inlineDraft?.text ?? pretty(doc.upstream)} onChange={updateInline} height={280} label="内嵌 Upstream JSON" />
              {inlineDraft?.error && <Alert type="error" showIcon message={inlineDraft.error} />}
            </div>}
            <div className="field" role="group" aria-label="上游超时">
              <strong>超时配置（秒）</strong>
              <div className="timeout-fields">{[['connect', '连接 connect'], ['send', '发送 send'], ['read', '读取 read']].map(([key, label]) => (
                <NumberField key={key} label={label} value={timeout[key]} onChange={(value) => {
                  const next = change(timeout, key, value);
                  draft.set('timeout', Object.keys(next).length ? next : undefined);
                }} />
              ))}</div>
              <small className="muted">单位：秒，留空使用默认超时</small>
            </div>
          </div></Panel>
          <Panel title={<StepTitle step={4}>插件编排</StepTitle>}><PluginOrchestration value={doc.plugins === undefined ? undefined : object(doc.plugins)}
            onChange={(value) => draft.set('plugins', value ??
              (doc.plugin_config_id && !doc.service_id && !doc.upstream_id && !doc.upstream && !doc.script ? {} : undefined))}
            effective={effective.plugins} compare={setCompare} /></Panel>
        </>}
      </div>
      <aside className="editor-rail stack" aria-label="实时继承预览">
        <div className="editor-rail-heading"><h2>实时预览</h2><ValidationPill issues={preflightIssues} pending={context.loading || routes.isLoading} /></div>
        <Panel title="生效配置预览"><div className="stack">
          <div className="toolbar"><b>Service</b><ResourceLink type="services" id={serviceId}>{str(effective.svc?.name, serviceId)}</ResourceLink></div>
          <div className="stack"><b>Upstream</b><UpstreamLink upstream={effective.upstream} /></div>
          <div className="toolbar"><b>Host</b><code>{effective.hosts.value.join(', ') || '*'}</code><SourceBadge source={effective.hosts.sourceType}>{effective.hosts.sourceLabel}</SourceBadge></div>
          <div className="toolbar"><b>WebSocket</b><code>{String(effective.websocket.value)}</code><SourceBadge source={effective.websocket.sourceType}>{effective.websocket.sourceLabel}</SourceBadge></div>
          <div className="toolbar spread"><b>静态生效插件栈</b><Tag>{effective.activePlugins.length} 项可运行</Tag></div>
          <PluginChain compact plugins={effective.plugins} />
        </div></Panel>
        <Panel title="本地校验与冲突"><div className="stack">
          {context.loading && <span className="muted">正在读取关联配置…</span>}
          {context.errors.length > 0 && <RequestError error={context.errors[0]} retry={context.retry} />}
          {errors.length > 0 ? errors.map((error) => <CheckResult key={error} verified={false}>{error}</CheckResult>) :
            <CheckResult verified>匹配与引用结构通过本地检查</CheckResult>}
          {routes.isLoading && <span className="muted">正在加载路由索引以检测冲突…</span>}
          {routes.error && <RequestError error={routes.error} retry={routes.refetch} />}
          {routes.isSuccess && (conflicts.length ? <Alert type="warning" showIcon message={`${conflicts.length} 条潜在匹配重叠`} description={<Space wrap>
            {conflicts.map((item) => <ResourceLink type="routes" id={item.id} key={item.id}>{label(item)}</ResourceLink>)}</Space>} /> :
            <span className="muted"><CheckCircleOutlined aria-hidden="true"  /> 当前索引未发现匹配重叠</span>)}
        </div></Panel>
      </aside>
    </div>
    {tried && errors.length > 0 && <Alert showIcon type="error" message="请修复本地校验问题后继续。" />}
    <EditorActions dirty={draft.dirty} env={env} back={back}>
      <Button icon={<SaveOutlined aria-hidden="true"  />} type="primary" onClick={save} disabled={Boolean(draft.parseError || draft.invalidFields.length)}>Dry-Run 校验并保存</Button>
    </EditorActions>
    <ServicePluginDiffModal plugin={compare} serviceId={serviceId} onClose={() => setCompare(undefined)} />
    <MutationConfirmModal change={confirmation} onClose={() => setConfirmation(undefined)} onDone={() => { draft.clearDirty(); navigate(detailPath('routes', id), { replace: true }); }} />
  </>;
}
