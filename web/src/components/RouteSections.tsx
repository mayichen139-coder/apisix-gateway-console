import { CopyOutlined } from '@ant-design/icons';
import { Alert, App, Button, Input, Segmented, Space, Tag } from 'antd';
import { useState } from 'react';
import type { ReactNode } from 'react';
import type { Json, JsonObject, ResourceItem } from '../types';
import { useConsole } from '../context';
import type { useRouteContext } from '../context';
import type { EffectivePlugin, ResolvedRoute } from '../utils/inheritance';
import { array, change, copyText, errorText, label, listOrSingle, num, object, parseObject, pretty, str, strings } from '../utils/json';
import { JsonCode, Panel, ResourceLink, SourceBadge, UpstreamLink } from './Common';
import { ChoiceField, Field, KeyValueBuilder, MethodPicker, NumberField, TagsField, TextField, UriListField, VarsBuilder,
  groupOps, isPrefixUri, methodClass, operatorLabels } from './EditorFields';
import { JsonEditor } from './JsonEditor';
import { PluginOrchestration } from './PluginOrchestration';
import type { ResourceDraft } from './ResourceDraft';

export const sectionNames = { basic: '基本信息', match: '匹配规则', forward: '转发与超时', plugins: '插件编排' };
export type Section = keyof typeof sectionNames;
export const sections = Object.keys(sectionNames) as Section[];
type Context = ReturnType<typeof useRouteContext>;
const matchFields = ['vars', 'remote_addr', 'remote_addrs', 'filter_func'];

function Advanced({ doc, fields, invalid, children }: {
  doc: JsonObject; fields: string[]; invalid?: boolean; children?: ReactNode;
}) {
  const values = fields.filter(key => {
    const value = doc[key];
    return value !== undefined && value !== null && value !== '' &&
      (typeof value !== 'object' || Object.keys(value).length > 0);
  });
  if (!values.length && !children) return null;
  const summary = values.map(key => {
    const value = doc[key];
    return key + (value && typeof value === 'object' ? ' × ' + Object.keys(value).length : ' 已配置');
  });
  return <details className="advanced-fields" open={invalid || undefined}>
    <summary>{summary.join(' · ') || (fields.includes('labels') ? '标签' : '高级匹配')}</summary>
    <div className="stack">{children ?? <JsonCode value={doc.labels} />}</div>
  </details>;
}

export function RouteSections({ draft, creating, items, context, effective, editing, toggle, compare, focus, unknown, conflicts }: {
  draft: ResourceDraft; creating: boolean; items: ResourceItem[]; context: Context; effective: ResolvedRoute;
  editing: Section[]; toggle: (key: Section, open: boolean) => void; compare: (plugin: EffectivePlugin) => void;
  focus?: string; unknown: boolean; conflicts: boolean;
}) {
  const { canWrite } = useConsole();
  const doc = draft.doc;
  const id = draft.id;
  const invalid = conflicts || (doc.vars !== undefined && !Array.isArray(doc.vars)) ||
    Boolean(doc.remote_addr && doc.remote_addrs) || (doc.remote_addrs !== undefined && !Array.isArray(doc.remote_addrs)) ||
    (doc.filter_func !== undefined && typeof doc.filter_func !== 'string');
  function panel(key: Section, body: ReactNode) {
    const open = editing.includes(key);
    return <section id={'route-' + key} aria-label={sectionNames[key]}>
      <Panel title={sectionNames[key]} extra={canWrite && <Button size="small"
        disabled={open && draft.invalidFields.length > 0} onClick={() => toggle(key, !open)}>{open ? '预览' : '编辑'}</Button>}>
        {body}
      </Panel>
    </section>;
  }
  return <div className="stack route-sections">
    {panel('basic', editing.includes('basic') ?
      <div className="stack">
        <div className="columns two">
          {creating ? <RouteId draft={draft} items={items} /> :
            <div className="field"><strong>路由 ID</strong><code>{id}</code></div>}
          <TextField path="name" label="名称 name" value={doc.name} onChange={(value) => draft.set('name', value)} />
          <div className="stack priority-field">
            <NumberField path="priority" label="优先级 priority" value={doc.priority} onChange={(value) => draft.set('priority', value)} />
            <Space wrap aria-label="优先级预设">{[0, 10, 50, 100].map((priority) => <Button size="small" key={priority}
              aria-pressed={num(doc.priority) === priority} type={num(doc.priority) === priority ? 'primary' : 'default'}
              onClick={() => draft.set('priority', priority)}>{priority}</Button>)}</Space>
          </div>
          <Field path="status" label="路由状态">{(id) => <Segmented id={id} aria-label="路由状态" value={doc.status === 0 ? 0 : 1}
            options={[{ value: 1, label: '启用' }, { value: 0, label: '停用' }]} onChange={(value) => draft.set('status', value)} />}</Field>
        </div>
        <TextField path="desc" label="描述 desc" value={doc.desc} multiline onChange={(value) => draft.set('desc', value)} />
        <Advanced doc={doc} fields={['labels']} invalid={draft.invalidFields.includes('labels')}>
          <KeyValueBuilder value={doc.labels} onChange={(value) => draft.set('labels', value)} onInvalid={(invalid) => draft.markInvalid('labels', invalid)} />
        </Advanced>
      </div> :
      <>
        <dl className="route-facts"><dt>优先级</dt><dd>{num(doc.priority)}</dd>
          {str(doc.desc) && <><dt>描述</dt><dd className="route-description">{str(doc.desc)}</dd></>}
        </dl>
        <Advanced doc={doc} fields={['labels']} />
      </>)}
    {panel('match', editing.includes('match') ?
      <div className="stack">
        <UriListField values={Array.isArray(doc.uris) ? strings(doc.uris) : typeof doc.uri === 'string' ? [doc.uri] : []}
          onChange={(values) => {
            const single = values.length === 1 && !Array.isArray(doc.uris);
            draft.set('uri', single ? values[0] : undefined);
            draft.set('uris', !single && values.length ? values : undefined);
          }} />
        <div className="columns two">
          <TagsField path="hosts" label="Host / Hosts（留空继承）" value={listOrSingle(doc, 'hosts', 'host')} onChange={(value) => {
            const single = typeof doc.host === 'string' && value?.length === 1;
            draft.set('host', single ? value[0] : undefined); draft.set('hosts', single ? undefined : value);
          }} />
        </div>
        <MethodPicker value={doc.methods} onChange={(value) => draft.set('methods', value)} />
        <Advanced doc={doc} fields={matchFields} invalid={invalid}>
          <TagsField path="remote_addrs" label="客户端 IP / CIDR" value={listOrSingle(doc, 'remote_addrs', 'remote_addr')} onChange={(value) => {
            const single = typeof doc.remote_addr === 'string' && value?.length === 1;
            draft.set('remote_addr', single ? value[0] : undefined); draft.set('remote_addrs', single ? undefined : value);
          }} />
          <TextField path="filter_func" label="filter_func" multiline value={doc.filter_func} onChange={value => draft.set('filter_func', value)} />
          <VarsBuilder value={doc.vars} onChange={(value) => draft.set('vars', value)} />
        </Advanced>
      </div> :
      <MatchFacts route={doc} effective={effective} unknown={unknown && Boolean(doc.service_id)} invalid={invalid} />)}
    {panel('forward', editing.includes('forward') ? <ForwardEditor draft={draft} context={context} /> :
      <ForwardFacts doc={doc} effective={effective} unknown={unknown} />)}
    {panel('plugins', <PluginOrchestration draft={draft} effective={effective.plugins} compare={compare}
      editing={editing.includes('plugins')} startEdit={() => toggle('plugins', true)} focus={focus} unknown={unknown} />)}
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

export function ForwardEditor({ draft, context, service }: { draft: ResourceDraft; context: Pick<Context, 'services' | 'upstreams' | 'configs'>; service?: boolean }) {
  const doc = draft.doc;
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
      {!service && <ChoiceField path="service_id" label="Service 引用 service_id" value={doc.service_id} options={optionsFor(context.services)}
        onChange={(value) => draft.set('service_id', value)} placeholder="选择公共 Service" />}
      <ChoiceField path="enable_websocket" label="WebSocket" value={doc.enable_websocket === undefined ? 'inherit' : String(doc.enable_websocket)}
        options={[{ value: 'inherit', label: service ? '默认关闭' : '继承 Service 或默认关闭' }, { value: 'true', label: '显式启用' }, { value: 'false', label: '显式关闭' }]}
        required onChange={(value) => draft.set('enable_websocket', value === 'inherit' ? undefined : value === 'true')} />
      {!service && <ChoiceField path="plugin_config_id" label="公共插件配置 plugin_config_id" value={doc.plugin_config_id} options={optionsFor(context.configs)}
        onChange={(value) => draft.set('plugin_config_id', value)} placeholder="选择公共插件配置" />}
    </div>
    <Field path="target" label="上游目标模式">{(id) => <Segmented id={id} aria-label="上游目标模式" className="upstream-mode"
      value={upstreamMode} onChange={selectUpstreamMode} options={[
        { value: 'inherit', label: service ? '无上游' : '继承 Service / 无上游' }, { value: 'reference', label: '引用已有 Upstream' },
        { value: 'inline', label: '内嵌 Upstream' },
      ]} />}</Field>
    {upstreamMode === 'reference' && <ChoiceField path="upstream_id" label="Upstream 引用 upstream_id" value={doc.upstream_id}
      options={optionsFor(context.upstreams)} required placeholder="选择已配置的 Upstream"
      onChange={(value) => {
        setAwaitingUpstream(!value);
        draft.set('upstream_id', value);
        draft.set('upstream', undefined);
        draft.markInvalid('upstream_id', !value);
      }} />}
    {upstreamMode === 'inline' && <div className="stack" data-field="upstream">
      <div className="toolbar spread"><strong>内嵌 Upstream JSON</strong>
        <Button size="small" onClick={() => updateInline(pretty({ type: 'roundrobin', scheme: 'http', nodes: { '127.0.0.1:8080': 1 } }))}>填入标准 RoundRobin 模板</Button></div>
      <JsonEditor value={inlineDraft?.text ?? pretty(doc.upstream)} onChange={updateInline} height={280} label="内嵌 Upstream JSON" />
      {inlineDraft?.error && <Alert type="error" showIcon message={inlineDraft.error} />}
    </div>}
    <div className="field" role="group" aria-label="上游超时">
      <strong>超时配置（秒）</strong>
      <div className="timeout-fields">{[['connect', '连接 connect'], ['send', '发送 send'], ['read', '读取 read']].map(([key, label]) => (
        <NumberField key={key} path={'timeout.' + key} label={label} value={timeout[key]} onChange={(value) => {
          const next = change(timeout, key, value);
          draft.set('timeout', Object.keys(next).length ? next : undefined);
        }} />
      ))}</div>
    </div>
  </div>;
}

function MatchFacts({ route, effective, unknown, invalid }: { route: JsonObject; effective: ResolvedRoute; unknown: boolean; invalid: boolean }) {
  const { message } = App.useApp();
  const [expanded, setExpanded] = useState(false);
  const uris = listOrSingle(route, 'uris', 'uri');
  const methods = strings(route.methods);
  const addresses = listOrSingle(route, 'remote_addrs', 'remote_addr');
  const hasAdvanced = matchFields.some(key => {
    const value = route[key];
    return Array.isArray(value) ? !!value.length : !!value;
  });
  const hosts = effective.hosts;
  return <><dl className="route-facts">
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
    <dt>Host</dt><dd>{unknown && !hosts.routeValue.length ? '未知' : <Space wrap>
      {hosts.value.length ? hosts.value.map((host) => <Tag key={host} className="mono">{host}</Tag>) : <Tag>任意 Host</Tag>}
      {hosts.value.length > 0 && <SourceBadge source={hosts.sourceType}>{hosts.routeValue.length ? '路由直配' : 'Service 继承'}</SourceBadge>}
    </Space>}</dd>
    <dt>HTTP 方法</dt><dd><div className="method-picker">{methods.length ?
      methods.map((method, index) => <span className={methodClass(method)} key={method + ':' + index}>{method}</span>) : <Tag>全部方法</Tag>}</div></dd>
  </dl>
  {hasAdvanced &&
    <Advanced doc={route} fields={matchFields} invalid={invalid}>
    {invalid && !addresses.length && !array(route.vars).length && !route.filter_func &&
      <JsonCode value={Object.fromEntries(matchFields.map(key => [key, route[key]]))} />}
    {addresses.length > 0 && <div>客户端 CIDR · {addresses.join('、')}</div>}
    {array(route.vars).length > 0 && <ConditionTree group="AND" entries={array(route.vars)} />}
    {route.filter_func !== undefined && <JsonCode value={route.filter_func} />}
  </Advanced>}</>;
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

function ForwardFacts({ doc, effective, unknown }: { doc: JsonObject; effective: ResolvedRoute; unknown: boolean }) {
  const configId = str(doc.plugin_config_id);
  const serviceId = str(doc.service_id);
  const ws = effective.websocket;
  const timeout = object(effective.effectiveObject.timeout ?? effective.upstream.inlineObj?.timeout ?? effective.upstream.obj?.timeout);
  const plugin = effective.plugins.find((entry) => entry.name === 'proxy-rewrite');
  const rewrite = object(plugin?.effectiveCfg);
  const regex = strings(rewrite.regex_uri);
  const fields = [['connect', '连接'], ['send', '发送'], ['read', '读取']];
  return <dl className="route-facts">
    {serviceId && <><dt>Service</dt><dd><ResourceLink type="services" id={serviceId}>{str(effective.svc?.name, serviceId)}</ResourceLink></dd></>}
    {configId && <><dt>Plugin Config</dt><dd><ResourceLink type="plugin_configs" id={configId}>{str(effective.pc?.name, configId)}</ResourceLink></dd></>}
    {unknown ? <><dt>生效配置</dt><dd>未知</dd></> : <>
    <dt>生效 Upstream</dt><dd><UpstreamLink upstream={effective.upstream} /></dd>
    <dt>WebSocket</dt><dd><Space wrap><Tag color={ws.value ? 'green' : 'default'}>{ws.value ? '启用' : '关闭'}</Tag>
      {ws.sourceType !== 'none' && <SourceBadge source={ws.sourceType}>{ws.sourceLabel}</SourceBadge>}</Space></dd>
    <dt>超时</dt><dd><div className="route-timeouts">{fields.map(([key, name]) => <div key={key}>
      <span className="muted">{name}</span><strong className="mono">{typeof timeout[key] === 'number' ? `${timeout[key]}s` : '默认 60s'}</strong>
    </div>)}</div></dd>
    {plugin && <><dt>proxy-rewrite</dt><dd> <div className="stack rewrite-summary">
      <Space wrap><SourceBadge source={plugin.sourceType}>{plugin.sourceLabel}</SourceBadge>
        {plugin.disabled ? <Tag>停用</Tag> : plugin.loaded === false ? <Tag>未加载</Tag> : null}</Space>
      {str(rewrite.uri) && <div>固定 URI <code>{str(rewrite.uri)}</code></div>}
      {regex.filter((_, index) => index % 2 === 0 && index + 1 < regex.length).map((pattern, index) => (
        <div className="rewrite-pair" key={index}><code>{pattern}</code><span aria-label="替换为">→</span><code>{regex[index * 2 + 1] || '""'}</code></div>
      ))}
      {str(rewrite.host) && <div>Host 改写 <code>{str(rewrite.host)}</code></div>}
    </div></dd></>}
    </>}
  </dl>;
}
