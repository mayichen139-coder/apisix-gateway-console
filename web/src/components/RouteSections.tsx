import { Alert, Button, Input, Segmented, Space } from 'antd';
import { useState } from 'react';
import type { ReactNode } from 'react';
import type { JsonObject, ResourceItem } from '../types';
import type { useRouteContext } from '../context';
import type { EffectivePlugin, ResolvedRoute } from '../utils/inheritance';
import { change, errorText, label, listOrSingle, num, object, parseObject, pretty, str, strings } from '../utils/json';
import { JsonCode, Panel, ResourceLink, SourceBadge, UpstreamLink } from './Common';
import { ChoiceField, Field, KeyValueBuilder, MethodPicker, NumberField, TagsField, TextField, UriListField, VarsBuilder,
  useReadOnly, WriteActions } from './EditorFields';
import { JsonEditor } from './JsonEditor';
import { PluginOrchestration } from './PluginOrchestration';
import type { ResourceDraft } from './ResourceDraft';

const sectionNames = { basic: '基本信息', match: '匹配规则', forward: '转发与超时', plugins: '插件编排' };
type Section = keyof typeof sectionNames;
type Context = ReturnType<typeof useRouteContext>;
const matchFields = ['vars', 'remote_addr', 'remote_addrs', 'filter_func'];

function Advanced({ doc, fields, invalid, children }: {
  doc: JsonObject; fields: string[]; invalid?: boolean; children: ReactNode;
}) {
  const values = fields.filter(key => {
    const value = doc[key];
    return value !== undefined && value !== null && value !== '' &&
      (typeof value !== 'object' || Object.keys(value).length > 0);
  });
  const summary = values.map(key => {
    const value = doc[key];
    return key + (value && typeof value === 'object' ? ' × ' + Object.keys(value).length : ' 已配置');
  });
  return <details className="advanced-fields" open={invalid || undefined}>
    <summary>{summary.join(' · ') || (fields.includes('labels') ? '标签' : '高级匹配')}</summary>
    <div className="stack">{children}</div>
  </details>;
}

export function RouteSections({ draft, creating, items, context, effective, compare, unknown, conflicts }: {
  draft: ResourceDraft; creating: boolean; items: ResourceItem[]; context: Context; effective: ResolvedRoute;
  compare: (plugin: EffectivePlugin) => void;
  unknown: boolean; conflicts: boolean;
}) {
  const readOnly = useReadOnly();
  const { hosts } = effective;
  const doc = draft.doc;
  const id = draft.id;
  const malformed = (doc.vars !== undefined && !Array.isArray(doc.vars)) ||
    Boolean(doc.remote_addr && doc.remote_addrs) || (doc.remote_addrs !== undefined && !Array.isArray(doc.remote_addrs)) ||
    (doc.filter_func !== undefined && typeof doc.filter_func !== 'string');
  function panel(key: Section, body: ReactNode) {
    return <section id={'route-' + key} aria-label={sectionNames[key]}>
      <Panel title={sectionNames[key]}>{body}</Panel>
    </section>;
  }
  return <div className="stack route-sections">
    {panel('basic',
      <div className="stack">
        <div className="columns two">
          {creating ? <RouteId draft={draft} items={items} /> :
            <Field path="id" label="路由 ID">{inputId => <Input id={inputId} className="mono" readOnly value={id} />}</Field>}
          <TextField path="name" label="名称 name" value={doc.name} onChange={(value) => draft.set('name', value)} />
          <NumberField path="priority" label="优先级 priority" value={doc.priority} placeholder="默认 0"
            onChange={(value) => draft.set('priority', value)}
            labelExtra={<WriteActions><Space size={4} aria-label="优先级预设">{[0, 10, 50, 100].map((priority) => <Button size="small" key={priority}
              aria-pressed={num(doc.priority) === priority} type={num(doc.priority) === priority ? 'primary' : 'default'}
              onClick={() => draft.set('priority', priority)}>{priority}</Button>)}</Space></WriteActions>} />
          <Field path="status" label="路由状态">{(id) => <Segmented disabled={readOnly} id={id} aria-label="路由状态" value={doc.status === 0 ? 0 : 1}
            options={[{ value: 1, label: '启用' }, { value: 0, label: '停用' }]} onChange={(value) => draft.set('status', value)} />}</Field>
        </div>
        <TextField path="desc" label="描述 desc" value={doc.desc} multiline onChange={(value) => draft.set('desc', value)} />
        <Advanced doc={doc} fields={['labels']} invalid={draft.invalidFields.includes('labels')}>
          <KeyValueBuilder value={doc.labels} onChange={(value) => draft.set('labels', value)} onInvalid={(invalid) => draft.markInvalid('labels', invalid)} />
        </Advanced>
      </div>)}
    {panel('match',
      <div className="stack">
        <UriListField values={Array.isArray(doc.uris) ? strings(doc.uris) : typeof doc.uri === 'string' ? [doc.uri] : []}
          onChange={(values) => {
            const single = values.length === 1 && !Array.isArray(doc.uris);
            draft.set('uri', single ? values[0] : undefined);
            draft.set('uris', !single && values.length ? values : undefined);
          }} />
        <TagsField path="hosts" label="Host / Hosts" value={hosts.routeValue}
          labelExtra={hosts.sourceType !== 'none' && <SourceBadge source={hosts.sourceType}>{hosts.sourceLabel}</SourceBadge>}
          placeholder={unknown && doc.service_id && !hosts.routeValue.length ? '继承状态未知' : hosts.svcValue.join('、') || '任意 Host'}
          onChange={(value) => {
            const single = typeof doc.host === 'string' && value?.length === 1;
            draft.set('host', single ? value[0] : undefined); draft.set('hosts', single ? undefined : value);
          }} />
        <MethodPicker value={doc.methods} onChange={(value) => draft.set('methods', value)} />
        <Advanced doc={doc} fields={matchFields} invalid={malformed || conflicts}>
          {malformed && <JsonCode value={Object.fromEntries(matchFields.map(key => [key, doc[key]]))} />}
          <TagsField path="remote_addrs" label="客户端 IP / CIDR" value={listOrSingle(doc, 'remote_addrs', 'remote_addr')} onChange={(value) => {
            const single = typeof doc.remote_addr === 'string' && value?.length === 1;
            draft.set('remote_addr', single ? value[0] : undefined); draft.set('remote_addrs', single ? undefined : value);
          }} />
          <TextField path="filter_func" label="filter_func" multiline value={doc.filter_func} onChange={value => draft.set('filter_func', value)} />
          <VarsBuilder value={doc.vars} onChange={(value) => draft.set('vars', value)} />
        </Advanced>
      </div>)}
    {panel('forward', <ForwardEditor draft={draft} context={context} effective={effective} unknown={unknown} />)}
    {panel('plugins', <PluginOrchestration draft={draft} effective={effective.plugins} compare={compare} unknown={unknown} />)}
  </div>;
}

export function RouteId({ draft, items }: { draft: ResourceDraft; items: ResourceItem[] }) {
  const doc = draft.doc;
  function generateId() {
    const slug = str(doc.name).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '');
    const shortId = Array.from(crypto.getRandomValues(new Uint8Array(4)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    const resolved = slug && !items.some((item) => item.id === slug) ? slug :
      (slug ? slug.slice(0, 55).replace(/-+$/, '') + '-' : 'route-') + shortId;
    draft.setId(resolved);
    if (doc.id !== undefined) draft.set('id', resolved);
  }
  return <Field path="id" label="目标路由 ID">{(inputId) => <div className="toolbar">
    <Input id={inputId} className="grow mono" value={draft.id} placeholder={str(doc.id) || '例如 orders-v1'}
      onChange={(event) => draft.setId(event.target.value)} />
    <Button onClick={generateId} disabled={Boolean(draft.parseError)}>自动生成</Button>
  </div>}</Field>;
}

export function ForwardEditor({ draft, context, service, effective, unknown }: {
  draft: ResourceDraft; context: Pick<Context, 'services' | 'upstreams' | 'configs'>;
  service?: boolean; effective?: ResolvedRoute; unknown?: boolean;
}) {
  const readOnly = useReadOnly();
  const doc = draft.doc;
  const ws = effective?.websocket;
  const upstream = effective?.upstream;
  const upstreamTimeout = service ? object(doc.upstream).timeout ??
    context.upstreams.find(item => item.id === str(doc.upstream_id))?.value.timeout :
    upstream?.inlineObj?.timeout ?? upstream?.obj?.timeout;
  const inheritedTimeout = object(effective?.svc?.timeout ?? upstreamTimeout);
  const inheritWs = service ? '默认关闭' : unknown && doc.service_id ? '继承状态未知' :
    ws?.svcValue === undefined ? '默认关闭' : ws.svcValue ? '继承启用' : '继承关闭';
  const [awaitingUpstream, setAwaitingUpstream] = useState(false);
  const [inlineDraft, setInlineDraft] = useState<{ text: string; error?: string }>();
  const upstreamMode = doc.upstream_id || awaitingUpstream ? 'reference' : doc.upstream !== undefined ? 'inline' : 'inherit';
  const timeout = object(doc.timeout);
  const optionsFor = (items: ResourceItem[]) => items.map((item) => ({ label: label(item) + ' · ' + item.id, value: item.id }));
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
  return <div className="stack">
    <div className="columns two">
      {!service && <ChoiceField path="service_id" label="Service 引用 service_id"
        labelExtra={str(doc.service_id) && <ResourceLink type="services" id={str(doc.service_id)}>查看 Service ↗</ResourceLink>}
        value={doc.service_id} options={optionsFor(context.services)}
        onChange={(value) => draft.set('service_id', value)} placeholder="选择公共 Service" />}
      <ChoiceField path="enable_websocket" label="WebSocket"
        labelExtra={ws && ws.sourceType !== 'none' && <SourceBadge source={ws.sourceType}>{ws.sourceLabel}</SourceBadge>}
        value={doc.enable_websocket === undefined ? 'inherit' : String(doc.enable_websocket)}
        options={[{ value: 'inherit', label: inheritWs }, { value: 'true', label: '显式启用' }, { value: 'false', label: '显式关闭' }]}
        required onChange={(value) => draft.set('enable_websocket', value === 'inherit' ? undefined : value === 'true')} />
      {!service && <ChoiceField path="plugin_config_id" label="Plugin Config"
        labelExtra={str(doc.plugin_config_id) && <ResourceLink type="plugin_configs" id={str(doc.plugin_config_id)}>查看 Plugin Config ↗</ResourceLink>}
        value={doc.plugin_config_id} options={optionsFor(context.configs)}
        onChange={(value) => draft.set('plugin_config_id', value)} placeholder="选择公共插件配置" />}
    </div>
    <Field path="target" label="上游目标模式"
      extra={upstreamMode === 'inherit' && upstream?.sourceType === 'inherited' && <UpstreamLink upstream={upstream} />}>
      {(id) => <Segmented disabled={readOnly} id={id} aria-label="上游目标模式" className="upstream-mode"
      value={upstreamMode} onChange={selectUpstreamMode} options={[
        { value: 'inherit', label: service ? '无上游' : '继承 Service / 无上游' }, { value: 'reference', label: '引用已有 Upstream' },
        { value: 'inline', label: '内嵌 Upstream' },
      ]} />}</Field>
    {upstreamMode === 'reference' && <ChoiceField path="upstream_id" label="Upstream 引用 upstream_id"
      labelExtra={str(doc.upstream_id) && <ResourceLink type="upstreams" id={str(doc.upstream_id)}>查看 Upstream ↗</ResourceLink>}
      value={doc.upstream_id}
      options={optionsFor(context.upstreams)} required placeholder="选择已配置的 Upstream"
      onChange={(value) => {
        setAwaitingUpstream(!value);
        draft.set('upstream_id', value);
        draft.set('upstream', undefined);
        draft.markInvalid('upstream_id', !value);
      }} />}
    {upstreamMode === 'inline' && <div className="stack" data-field="upstream">
      <div className="toolbar spread"><strong>内嵌 Upstream JSON</strong>
        <WriteActions><Button size="small" onClick={() => updateInline(pretty({ type: 'roundrobin', scheme: 'http', nodes: { '127.0.0.1:8080': 1 } }))}>填入标准 RoundRobin 模板</Button></WriteActions></div>
      <JsonEditor value={inlineDraft?.text ?? pretty(doc.upstream)} onChange={updateInline} height={280} label="内嵌 Upstream JSON" />
      {inlineDraft?.error && <Alert type="error" showIcon message={inlineDraft.error} />}
    </div>}
    <div className="field" role="group" aria-label="上游超时">
      <strong>超时配置（秒）</strong>
      <div className="timeout-fields">{[['connect', '连接 connect'], ['send', '发送 send'], ['read', '读取 read']].map(([key, label]) => (
        <NumberField key={key} path={'timeout.' + key} label={label} value={timeout[key]}
          placeholder={typeof inheritedTimeout[key] === 'number' ? '继承 ' + inheritedTimeout[key] + 's' : '默认 60s'}
          onChange={(value) => {
            const next = change(timeout, key, value);
            draft.set('timeout', Object.keys(next).length ? next : undefined);
          }} />
      ))}</div>
    </div>
  </div>;
}
