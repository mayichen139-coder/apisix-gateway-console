import { Alert, Button, Drawer, Input, Segmented, Space, Tag } from 'antd';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { credentialsPath, queryClient, resourceReadPath, useApi, useResource, useResources } from '../api';
import { useConsole } from '../context';
import { canOpenPage, historyPath, paths } from '../navigation';
import type { Items, JsonObject, NativeType, ResourceItem, ResourceType } from '../types';
import { resourceNames } from '../types';
import { formatDate, label, listOrSingle, object, str } from '../utils/json';
import { Busy, Drift, EnvironmentBadge, JsonCode, References, RequestError, ResourceLink } from './Common';
import { ChoiceField, Field, NumberField, TagsField, TextField, ToggleField } from './EditorFields';
import { JsonEditor } from './JsonEditor';
import { MutationConfirmModal } from './MutationConfirmModal';
import type { ResourceChange } from './MutationConfirmModal';
import { useResourceSchema } from './PluginOrchestration';
import { useResourceDraft } from './ResourceDraft';

import type { ResourceDraft } from './ResourceDraft';

const starter: Partial<Record<ResourceType, JsonObject>> = {
  stream_routes: { server_port: 9100 }, consumers: { username: '' }, credentials: { plugins: {} },
  consumer_groups: { plugins: {} }, plugin_configs: { plugins: {} }, plugin_metadata: {},
  global_rules: { plugins: {} }, protos: { content: '' }, ssls: { snis: [], cert: '', key: '' }, secrets: {},
};

export function ResourceJsonDrawer({ type, onClose }: { type: NativeType; onClose: () => void }) {
  const { env, envId, canWrite } = useConsole();
  const [params, setParams] = useSearchParams();
  const id = params.get('item') ?? '';
  const consumer = type === 'consumers' && !!id;
  const credId = consumer ? params.get('credential') : null;
  const creating = canWrite && (consumer ? params.get('create') === 'credential' : !id && params.get('create') === 'item');
  const kind = credId || (consumer && creating) ? 'credentials' : type;
  const detail = useResource(envId, type, id);
  const path = credentialsPath(envId, id);
  const credentials = useApi<Items<ResourceItem>>(path, consumer);
  const list = credentials.data?.items ?? [];
  const query = kind === 'credentials' ? credentials : detail;
  const item = creating ? undefined : credId ? list.find(entry => entry.id === credId) : detail.data;
  function select(target: string, child?: string, edit = false) {
    const next = new URLSearchParams({ env: envId, item: target });
    if (child) next.set('credential', child);
    if (child === '') next.set('create', 'credential');
    if (edit) next.set('edit', 'all');
    setParams(next, { replace: true });
  }
  function saved(result?: ResourceItem) {
    if (!result) {
      if (kind === 'credentials') select(id);
      else onClose();
      return;
    }
    if (kind === 'credentials') {
      queryClient.setQueryData([path], { items: [...list.filter(entry => entry.id !== result.id), result] });
      select(id, result.id);
    } else {
      queryClient.setQueryData([resourceReadPath(envId, type, result.id)], result);
      select(result.id);
    }
    if (kind === 'credentials' || id) void query.refetch();
    else void queryClient.invalidateQueries({ queryKey: [resourceReadPath(envId, type, result.id)] });
  }
  return <Drawer open={!!id || creating} title={<Space wrap>{resourceNames[kind]}<EnvironmentBadge env={env} /></Space>}
    width={700} onClose={onClose} maskClosable={false} destroyOnHidden
    extra={kind === 'credentials' && <Button onClick={() => select(id)}>返回消费者</Button>}>
    {id || creating ? !creating && !item ? query.isLoading ? <Busy /> :
      <RequestError error={query.error ?? '资源不存在'} retry={query.refetch} /> :
      <ResourceJsonForm key={JSON.stringify([kind, id, credId, creating])} type={kind} live={item} username={consumer ? id : undefined}
        failed={!!query.error} onSaved={saved} onClose={onClose}>
        {consumer && kind === 'consumers' && <div className="stack">
          <div className="toolbar spread"><strong>凭证 · {credentials.isSuccess ? list.length : '—'}</strong>
            {canWrite && <Button size="small" onClick={() => select(id, '', true)}>添加凭证</Button>}</div>
          {credentials.error && <RequestError error={credentials.error} retry={credentials.refetch} />}
          {list.map(entry => <div key={entry.id} className="toolbar spread">
            <Button type="link" onClick={() => select(id, entry.id)}>{entry.id}</Button>
            <span>{Object.keys(object(entry.value.plugins)).join('、')}</span>
            {canWrite && <Button size="small" onClick={() => select(id, entry.id, true)}>编辑凭证</Button>}
          </div>)}
        </div>}
      </ResourceJsonForm> : null}
  </Drawer>;
}

function Summary({ type, item }: { type: ResourceType; item: ResourceItem }) {
  const v = item.value;
  const plugins = Object.entries(object(v.plugins)).filter(([, cfg]) => object(object(cfg)._meta).disable !== true);
  return <>
    {type === 'global_rules' && <Alert showIcon type="warning" message="全局规则影响所有匹配请求" />}
    {type === 'plugin_metadata' && <Alert showIcon type="warning" message="影响同名插件的所有实例" />}
    <dl className="route-facts">
      <dt>ID</dt><dd><code>{item.id}</code></dd>
      {type === 'ssls' && <>
        <dt>SNI</dt><dd>{listOrSingle(v, 'snis', 'sni').join('、') || '—'}</dd>
        <dt>有效期</dt><dd>{formatDate(v.validity_start ?? v.not_before)} 至 {formatDate(v.validity_end ?? v.not_after)}</dd>
      </>}
      {type === 'stream_routes' && <><dt>监听端口</dt><dd>{str(v.server_port, '任意')}</dd>
        <dt>上游</dt><dd>{v.upstream_id ? <ResourceLink type="upstreams" id={str(v.upstream_id)} /> : v.upstream ? '内嵌上游' : '—'}</dd></>}
      {type === 'secrets' && <><dt>提供方</dt><dd>{item.id.split('/')[0]}</dd></>}
      {type === 'protos' && <><dt>Proto 定义</dt><dd>{str(v.content).match(/(?:service|message)\s+\w+/g)?.join('、') || '—'}</dd></>}
      {type === 'plugin_metadata' && <><dt>配置项</dt><dd>{Object.keys(v).join('、')}</dd></>}
      {v.group_id != null && <><dt>消费者分组</dt><dd><ResourceLink type="consumer_groups" id={str(v.group_id)} /></dd></>}
      {['credentials', 'consumers', 'consumer_groups', 'plugin_configs', 'global_rules', 'stream_routes'].includes(type) &&
        <><dt>生效插件</dt><dd>{plugins.length ? plugins.map(([name]) => <Tag key={name}>{name}</Tag>) : '—'}</dd></>}
      {(item.references || type === 'credentials') && <><dt>引用关系</dt><dd><References refs={item.references} /></dd></>}
    </dl>
  </>;
}

const formKinds = new Set<ResourceType>(['stream_routes', 'ssls', 'consumers']);

function NativeFields({ type, draft, existing, openJson }: {
  type: ResourceType; draft: ResourceDraft; existing: boolean; openJson: () => void;
}) {
  const { envId, user } = useConsole();
  const upstreams = type === 'stream_routes';
  const pickerType = upstreams ? 'upstreams' : 'consumer_groups';
  const picker = useResources(envId, pickerType,
    (upstreams || type === 'consumers') && canOpenPage(user, paths[pickerType]));
  const options = (picker.data?.items ?? []).map(item => ({ label: label(item), value: item.id }));
  const { doc, set } = draft;
  const desc = <TextField label="描述 desc" value={doc.desc} multiline onChange={value => set('desc', value)} />;
  if (type === 'ssls') return <>
    <TagsField label="SNI 域名 snis" value={listOrSingle(doc, 'snis', 'sni')} onChange={value => {
      set('snis', value ?? []);
      set('sni', undefined);
    }} />
    <ToggleField label="启用 status" value={doc.status !== 0} onChange={enabled => set('status', enabled ? 1 : 0)} />
    {(['cert', 'key'] as const).map(field => <Field key={field} label={field === 'cert' ? '证书 cert' : '私钥 key'}>
      {id => <Input.TextArea id={id} className="mono" rows={6} value={str(doc[field])}
        spellCheck={false} onChange={event => set(field, event.target.value)} />}
    </Field>)}
  </>;
  const pickerField = upstreams ? 'upstream_id' : 'group_id';
  return <>
    {upstreams ? <>
      <NumberField label="监听端口 server_port" value={doc.server_port} min={1} max={65535}
        onChange={value => set('server_port', value)} />
      <TextField label="来源地址 remote_addr" value={doc.remote_addr} onChange={value => set('remote_addr', value)} />
      <TextField label="SNI sni" value={doc.sni} onChange={value => set('sni', value)} />
    </> : <Field label="消费者用户名 username">{id => <Input id={id} value={str(doc.username)}
      readOnly={existing} onChange={event => set('username', event.target.value)} />}</Field>}
    <ChoiceField label={upstreams ? '上游 upstream_id' : '消费者分组 group_id'} value={doc[pickerField]}
      options={options} placeholder={picker.isFetching ? '正在加载…' : '选择资源'} onChange={value => set(pickerField, value)} />
    {picker.error && <RequestError error={picker.error} retry={picker.refetch} />}
    {desc}
    {type === 'consumers' && <Space size={4} wrap>
      <span className="muted">关联插件</span>
      {Object.keys(object(doc.plugins)).map(name => <Tag key={name}>{name}</Tag>)}
      <Button size="small" type="link" onClick={openJson}>在 JSON 中配置插件</Button>
    </Space>}
  </>;
}

function ResourceJsonForm({ type, live, username, failed, onSaved, onClose, children }: {
  type: ResourceType; live?: ResourceItem; username?: string; failed: boolean; onSaved: (item?: ResourceItem) => void;
  onClose: () => void; children: React.ReactNode;
}) {
  const { canWrite, envId } = useConsole();
  const [params] = useSearchParams();
  const [editing, setEditing] = useState(!live || canWrite && params.has('edit'));
  const supportsForm = formKinds.has(type);
  const [mode, setMode] = useState<'form' | 'json'>(supportsForm ? 'form' : 'json');
  const creds = type === 'credentials';
  const references = useResource(envId, creds ? 'consumers' : type, live?.id ?? '', !editing && !creds, true);
  const [base, setBase] = useState(live);
  const [mutation, setMutation] = useState<ResourceChange>();
  const [error, setError] = useState('');
  const schema = useResourceSchema(type);
  const draft = useResourceDraft(base?.value ?? starter[type] ?? {}, base?.id ?? '');
  const key = type === 'consumers' ? 'username' : 'id';
  const credential = creds;
  useEffect(() => {
    if (!draft.dirty && !mutation && live && base?.hash !== live.hash) {
      setBase(live);
      draft.reset(live.value, live.id);
    }
  }, [live, base, draft.dirty, mutation]);
  function submit() {
    if (!canWrite || failed || draft.parseError) return;
    const value = { ...draft.doc };
    const target = draft.id.trim() || str(value[key]).trim();
    if (!target) return setError('请输入' + (type === 'consumers' ? '消费者用户名' : '资源 ID'));
    if (value[key] !== undefined && value[key] !== '' && str(value[key]) !== target) return setError('JSON 中的 ' + key + ' 与目标 ID 不一致');
    if (type === 'consumers') value.username = target;
    setError('');
    setMutation({ type, id: target, value, method: 'PUT', hash: base?.hash, create: !base, username });
  }
  return <div className="stack">
    {live && <div className="toolbar spread"><strong>{label(live)}</strong>
      <Space wrap>
        <Link to={historyPath(type, credential ? username + '/' + live.id : live.id, envId)}>历史</Link>
        {canWrite && <Button onClick={() => setEditing(!editing)}>{editing ? '查看摘要' : '编辑配置'}</Button>}
        {canWrite && !editing && <Button danger disabled={draft.dirty || failed}
          onClick={() => setMutation({ type, username, id: live.id, method: 'DELETE', value: live.value, hash: live.hash })}>删除</Button>}
      </Space></div>}
    <Drift visible={live?.external_drift} />
    {failed && <Alert showIcon type="error" message="线上配置读取失败" />}
    {draft.dirty && <Tag color="orange">未保存草稿</Tag>}
    {credential && <strong>Consumer · {username}</strong>}
    {live && !editing ? <>
      {references.error && <RequestError error={references.error} retry={references.refetch} />}
      {!credential && references.isLoading && <span className="muted">正在加载引用…</span>}
      <Summary type={type} item={{ ...live, references: references.data?.references }} />{children}
      <JsonCode copy value={live.value} />
    </> : <>
      {!live && type !== 'consumers' && <TextField label={type === 'secrets' ? '资源 ID（例如 vault/my-secret）' : '资源 ID'}
        value={draft.id} onChange={v => draft.setId(v ?? '')} placeholder={str(draft.doc[key])} />}
      {supportsForm && <div className="toolbar">
        <Segmented aria-label="配置编辑模式" value={mode} options={[
          { label: '表单', value: 'form', disabled: !!draft.parseError },
          { label: 'JSON', value: 'json' },
        ]} onChange={value => { if (value === 'json' || value === 'form' && !draft.parseError) setMode(value); }} />
        {draft.parseError && <span className="muted">修正 JSON 后可切回表单</span>}
      </div>}
      {mode === 'form' ? <NativeFields type={type} draft={draft} existing={!!live} openJson={() => setMode('json')} /> :
        <JsonEditor value={draft.text} label={resourceNames[type] + ' JSON 配置'} schema={schema.data} onChange={canWrite ? draft.updateText : undefined} />}
      {(draft.parseError || error) && <Alert type="error" showIcon message={draft.parseError || error} />}
      <Space wrap><Button onClick={onClose}>取消</Button>
        <Button type="primary" onClick={submit} disabled={!canWrite || failed || !!draft.parseError}>
          {credential ? '预览并保存凭证' : 'Dry-Run 校验并保存'}</Button></Space>
    </>}
    <MutationConfirmModal change={mutation} onClose={() => setMutation(undefined)} onDone={({ item, deleted }) => {
      if (deleted) { onSaved(); return; }
      if (!item) return;
      setBase(item);
      draft.reset(item.value, item.id);
      setEditing(false);
      onSaved(item);
    }} />
  </div>;
}
