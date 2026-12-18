import { DeleteOutlined } from '@ant-design/icons';
import { Alert, Button, Drawer, Input, Segmented, Space, Tag } from 'antd';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { credentialsPath, queryClient, resourceReadPath, useApi, useResource, useResources } from '../api';
import { useConsole } from '../context';
import { canOpenPage, historyPath, paths } from '../navigation';
import type { Items, JsonObject, NativeType, ResourceItem, ResourceType } from '../types';
import { resourceNames } from '../types';
import { formatDate, label, listOrSingle, object, str } from '../utils/json';
import { Busy, Drift, EnvironmentBadge, References, RequestError, ResourceLink, SyncDriftButton } from './Common';
import { ChoiceField, CopyButton, Field, NumberField, ReadOnlyProvider, TagsField, TextField, ToggleField, useReadOnly } from './EditorFields';
import { JsonEditor } from './JsonEditor';
import { MutationConfirmModal } from './MutationConfirmModal';
import type { ResourceChange } from './MutationConfirmModal';
import { useResourceSchema } from './PluginOrchestration';
import { useResourceDraft } from './ResourceDraft';
import { useWorkbenchLock } from './WorkbenchLock';

import type { ResourceDraft } from './ResourceDraft';

const starter: Partial<Record<ResourceType, JsonObject>> = {
  stream_routes: { server_port: 9100 }, consumers: { username: '' }, credentials: { plugins: {} },
  consumer_groups: { plugins: {} }, plugin_configs: { plugins: {} }, plugin_metadata: {},
  global_rules: { plugins: {} }, protos: { content: '' }, ssls: { snis: [], cert: '', key: '' }, secrets: {},
};

export function ResourceJsonDrawer({ type, onClose }: { type: NativeType; onClose: () => void }) {
  const { env, envId, canWrite } = useConsole();
  const [params, setParams] = useSearchParams();
  const [deleteCred, setDeleteCred] = useState<ResourceChange>();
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
            {canWrite && <Space size={4}>
              <Button size="small" onClick={() => select(id, entry.id, true)}>编辑凭证</Button>
              <Button size="small" type="text" danger icon={<DeleteOutlined aria-hidden="true" />}
                onClick={() => setDeleteCred({ type: 'credentials', username: id, id: entry.id, method: 'DELETE', value: entry.value, hash: entry.hash })}>删除</Button>
            </Space>}
          </div>)}
        </div>}
      </ResourceJsonForm> : null}
    <MutationConfirmModal change={deleteCred} onClose={() => setDeleteCred(undefined)} onDone={() => { void credentials.refetch(); }} />
  </Drawer>;
}

function ResourceBadges({ type, id, doc }: { type: ResourceType; id: string; doc: JsonObject }) {
  const active = Object.entries(object(doc.plugins)).filter(([, cfg]) => object(object(cfg)._meta).disable !== true);
  return <>
    {type === 'global_rules' && <Alert showIcon type="warning" message="全局规则影响所有匹配请求" />}
    {type === 'plugin_metadata' && <Alert showIcon type="warning" message="影响同名插件的所有实例" />}
    <div className="toolbar resource-badges">
      <Tag className="mono">ID · {id}</Tag>
      {type === 'ssls' && <Tag>有效期 {formatDate(doc.validity_start ?? doc.not_before)} 至 {formatDate(doc.validity_end ?? doc.not_after)}</Tag>}
      {type === 'stream_routes' && <Tag>端口 {str(doc.server_port, '任意')}{doc.upstream ? ' · 内嵌上游' : ''}</Tag>}
      {type === 'secrets' && <Tag>提供方 {id.split('/')[0]}</Tag>}
      {type === 'protos' && <Tag>{str(doc.content).match(/(?:service|message)\s+\w+/g)?.join('、') || '暂无定义'}</Tag>}
      {type === 'plugin_metadata' && <Tag>配置项 {Object.keys(doc).join('、') || '—'}</Tag>}
      {['credentials', 'consumers', 'consumer_groups', 'plugin_configs', 'global_rules', 'stream_routes'].includes(type) &&
        <Tag color="blue">生效插件 {active.length} {active.map(([name]) => name).join('、')}</Tag>}
    </div>
  </>;
}

const formKinds = new Set<ResourceType>(['stream_routes', 'ssls', 'consumers']);

function NativeFields({ type, draft, existing, openJson }: {
  type: ResourceType; draft: ResourceDraft; existing: boolean; openJson: () => void;
}) {
  const readOnly = useReadOnly();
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
      {id => <Input.TextArea id={id} readOnly={readOnly} className="mono" rows={6} value={str(doc[field])}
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
      readOnly={existing || readOnly} onChange={event => set('username', event.target.value)} />}</Field>}
    <ChoiceField label={upstreams ? '上游 upstream_id' : '消费者分组 group_id'} value={doc[pickerField]}
      labelExtra={str(doc[pickerField]) && <ResourceLink type={pickerType} id={str(doc[pickerField])}>查看 {upstreams ? 'Upstream' : '分组'} ↗</ResourceLink>}
      options={options} placeholder={picker.isFetching ? '正在加载…' : '选择资源'} onChange={value => set(pickerField, value)} />
    {picker.error && <RequestError error={picker.error} retry={picker.refetch} />}
    {desc}
    {type === 'consumers' && <div><Button size="small" type="link" onClick={openJson}>插件 JSON</Button></div>}
  </>;
}

function ResourceJsonForm({ type, live, username, failed, onSaved, onClose, children }: {
  type: ResourceType; live?: ResourceItem; username?: string; failed: boolean; onSaved: (item?: ResourceItem) => void;
  onClose: () => void; children: React.ReactNode;
}) {
  const { canWrite, envId } = useConsole();
  const supportsForm = formKinds.has(type);
  const [mode, setMode] = useState<'form' | 'json'>(supportsForm ? 'form' : 'json');
  const creds = type === 'credentials';
  const references = useResource(envId, creds ? 'consumers' : type, live?.id ?? '', !!live && !creds, true);
  const [base, setBase] = useState(live);
  const [mutation, setMutation] = useState<ResourceChange>();
  const [error, setError] = useState('');
  const schema = useResourceSchema(type);
  const draft = useResourceDraft(base?.value ?? starter[type] ?? {}, base?.id ?? '');
  const { readOnly, lockButton } = useWorkbenchLock(!live, draft);
  const key = type === 'consumers' ? 'username' : 'id';
  useEffect(() => {
    if (!draft.dirty && !mutation && live && base?.hash !== live.hash) {
      setBase(live);
      draft.reset(live.value, live.id);
    }
  }, [live, base, draft.dirty, mutation]);
  function submit() {
    if (readOnly || failed || draft.parseError) return;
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
        <Link to={historyPath(type, creds ? username + '/' + live.id : live.id, envId)}>历史</Link>
        <CopyButton label="复制配置 JSON" text={draft.text} />
        {lockButton}
        {canWrite && <Button danger icon={<DeleteOutlined aria-hidden="true" />} disabled={draft.dirty || failed}
          onClick={() => setMutation({ type, username, id: live.id, method: 'DELETE', value: live.value, hash: live.hash })}>删除</Button>}
      </Space></div>}
    <Drift visible={live?.external_drift}
      action={live && !creds ? <SyncDriftButton resourceType={type} resourceId={live.id} disabled={draft.dirty} /> : undefined} />
    {failed && <Alert showIcon type="error" message="线上配置读取失败" />}
    {draft.dirty && <Tag color="orange">未保存草稿</Tag>}
    {creds && <strong>Consumer · {username}</strong>}
    {live && <ResourceBadges type={type} id={live.id} doc={draft.doc} />}
    <ReadOnlyProvider readOnly={readOnly}>
      <div className="stack">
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
          <JsonEditor value={draft.text} label={resourceNames[type] + ' JSON 配置'} schema={schema.data} onChange={draft.updateText} />}
        {(draft.parseError || error) && <Alert type="error" showIcon message={draft.parseError || error} />}
      </div>
    </ReadOnlyProvider>
    {!readOnly && <div className="editor-actions">
      <Space wrap>
        {live ? <Button disabled={!draft.dirty} onClick={() => { draft.reset(); setError(''); }}>放弃修改</Button> : <Button onClick={onClose}>取消</Button>}
        <Button type="primary" onClick={submit} disabled={(!!live && !draft.dirty) || failed || !!draft.parseError}>
          {creds ? '预览并保存凭证' : 'Dry-Run 校验并保存'}</Button>
      </Space>
    </div>}
    {references.error && <RequestError error={references.error} retry={references.refetch} />}
    {live && !creds && references.isLoading && <span className="muted">正在加载引用…</span>}
    {live && references.data?.references && <div className="stack"><strong>引用关系</strong>
      <References refs={references.data.references} /></div>}
    {children}
    <MutationConfirmModal change={mutation} onClose={() => setMutation(undefined)} onRebase={latest => {
      if (type === 'credentials') return;
      queryClient.setQueryData([resourceReadPath(envId, type, latest.id)], latest);
      setBase(latest);
      if (mutation) setMutation({ ...mutation, hash: latest.hash });
    }} onDone={({ item, deleted }) => {
      if (deleted) { onSaved(); return; }
      if (!item) return;
      setBase(item);
      draft.reset(item.value, item.id);
      onSaved(item);
    }} />
  </div>;
}
