import { MoreOutlined } from '@ant-design/icons';
import { Alert, Button, Dropdown, Space, Tabs, Tag } from 'antd';
import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { queryClient, resourceReadPath, useResource, useResources, withQuery } from '../api';
import { useConsole } from '../context';
import { detailPath, editPath, paths } from '../navigation';
import { SnapshotHistory } from '../pages/SnapshotsPage';
import type { JsonObject, ResourceItem } from '../types';
import { resourceNames } from '../types';
import { fieldChanges } from '../utils/changes';
import type { ParentType } from '../utils/impact';
import { change, formatDate, label, pretty, str } from '../utils/json';
import { forwardIssues } from '../utils/routeMatch';
import { upstreamIssues } from '../utils/upstream';
import { Drift, EnvironmentBadge, PageHeader, Panel, RequestError, ResourceId, ResourcePageState } from './Common';
import { DraftIssues, focusField, issueSection } from './DraftIssues';
import { KeyValueBuilder, TextField } from './EditorFields';
import { JsonEditor } from './JsonEditor';
import { MutationConfirmModal } from './MutationConfirmModal';
import type { ResourceChange } from './MutationConfirmModal';
import { useResourceSchema } from './PluginOrchestration';
import { useResourceDraft } from './ResourceDraft';
import type { ResourceDraft } from './ResourceDraft';
import { RouteImpact } from './RouteImpact';

export interface SectionProps {
  draft: ResourceDraft; editing: string[]; toggle: (key: string, open: boolean) => void;
  panel: (key: string, title: string, children: ReactNode) => ReactNode;
  upstreams: ResourceItem[];
}
interface Props { type: ParentType; sections: string[]; render: (props: SectionProps) => ReactNode }

export function ResourceWorkbench(props: Props) {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const { envId, canWrite } = useConsole();
  const source = id || params.get('clone') || '';
  const query = useResource(envId, props.type, source);
  if (!id && !canWrite) return <Alert type="warning" message="当前角色仅可查看" />;
  if (source && !query.data) return <ResourcePageState type={props.type} id={source} cloning={!id}
    loading={query.isLoading} error={query.error} retry={query.refetch} />;
  return <Workspace {...props} creating={!id} live={query.data} error={query.error} reload={query.refetch} />;
}

function seed(type: ParentType, creating: boolean, source?: ResourceItem): JsonObject {
  if (!source) return type === 'services' ? { name: '', plugins: {} } : { name: '', type: 'roundrobin', scheme: 'http', nodes: [] };
  if (!creating) return source.value;
  const copy = change(change(change(source.value, 'id', undefined), 'create_time', undefined), 'update_time', undefined);
  return { ...copy, name: label(source) + '-copy' };
}

function Workspace({ type, sections, render, creating, live, error, reload }: Props & {
  creating: boolean; live?: ResourceItem; error: unknown; reload: () => unknown;
}) {
  const { env, envId, canWrite } = useConsole();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const service = type === 'services';
  const noun = service ? '服务' : '上游';
  const [base, setBase] = useState(live);
  const initial = useMemo(() => seed(type, creating, base), [type, creating, base]);
  const draft = useResourceDraft(initial, creating ? '' : base?.id ?? '');
  const { doc } = draft;
  const id = draft.id.trim() || str(doc.id).trim();
  const [openSections, setEditing] = useState(canWrite && (creating || params.has('edit')) ? sections : []);
  const editing = canWrite ? openSections : [];
  const [mutation, setMutation] = useState<ResourceChange>();
  const [tried, setTried] = useState(false);
  const [revision, setRevision] = useState(0);
  const invalid = Boolean(draft.parseError || draft.invalidFields.length);
  const requested = params.get('tab');
  const tab = draft.parseError ? 'json' : draft.invalidFields.length ? 'config' : requested === 'json' ? 'json' :
    !creating && ['versions', 'history'].includes(requested ?? '') ? 'versions' :
    !creating && ['refs', 'routes'].includes(requested ?? '') ? 'refs' : 'config';
  const refs = useResource(envId, type, live?.id ?? '', !creating && tab === 'refs', true);
  const schema = useResourceSchema(type);
  const index = useResources(envId, type, creating);
  const upstreams = useResources(envId, 'upstreams', service);
  const back = withQuery(paths[type], { env: envId });
  const title = creating ? (live ? '克隆' : '新建') + noun : str(doc.name) || id;
  const stale = !creating && live?.hash !== base?.hash;
  const issues = [
    ...(!id ? [{ path: 'id', message: '请填写' + noun + ' ID' }] : []),
    ...(creating && index.data?.items?.some(i => i.id === id) ? [{ path: 'id', message: 'ID 已存在' }] : []),
    ...(doc.id !== undefined && str(doc.id) !== id ? [{ path: 'json', message: 'JSON id 与目标 ID 不一致' }] : []),
    ...(service ? forwardIssues(doc) : upstreamIssues(doc)),
    ...(service && doc.upstream_id && upstreams.isSuccess && !upstreams.data.items?.some(u => u.id === str(doc.upstream_id))
      ? [{ path: 'upstream_id', message: '引用上游不存在' }] : []),
  ];
  function reset(item?: ResourceItem) {
    setBase(item);
    draft.reset(seed(type, creating, item), creating ? '' : item?.id);
    setRevision(n => n + 1);
    setTried(false);
  }
  useEffect(() => {
    if (stale && live && !draft.dirty && !mutation) reset(live);
  }, [stale, live, draft.dirty, mutation]);
  function select(key: string) {
    if (invalid) return;
    const next = new URLSearchParams(params);
    next.set('env', envId);
    next.set('tab', key);
    setParams(next, { replace: true });
  }
  function toggle(key: string, open: boolean) {
    setEditing(old => open ? [...new Set([...old, key])] : old.filter(k => k !== key));
  }
  function locate(path: string) {
    if (path.startsWith('plugins.')) draft.setFocusPlugin({ name: path.split('.')[1] });
    let key = issueSection(path);
    if (service && key === 'match') key = 'forward';
    if (!service && key === 'forward') key = 'advanced';
    if (!service && (path === 'type' || path === 'scheme')) key = 'nodes';
    select(key === 'json' ? 'json' : 'config');
    if (key !== 'json') toggle(key, true);
    focusField(path);
  }
  function submit() {
    setTried(true);
    if (invalid || issues.length || error || !canWrite) return;
    setMutation({ type, id, value: doc, method: 'PUT', hash: creating ? undefined : base?.hash, create: creating });
  }
  function panel(key: string, title: string, body: ReactNode) {
    const open = editing.includes(key);
    return <section aria-label={title}><Panel title={title} extra={canWrite &&
      <Button size="small" disabled={open && !!draft.invalidFields.length} onClick={() => toggle(key, !open)}>{open ? '预览' : '编辑'}</Button>}>
      {body}
    </Panel></section>;
  }
  const idField = creating && <TextField path="id" label={noun + ' ID'} value={draft.id} placeholder={str(doc.id)} onChange={v => draft.setId(v ?? '')} />;
  return <>
    <PageHeader title={title} back={back} trail={[{ label: '服务与上游' }, { label: resourceNames[type], to: back }, { label: title }]}
      description={<Space wrap>
        {id && <ResourceId id={id} />}
        {!service && <><Tag>{str(doc.scheme, 'http')}</Tag><Tag color="blue">{str(doc.type, 'roundrobin')}</Tag></>}
        <EnvironmentBadge env={env} />
        {live && <span className="route-operator">{creating ? '来源 · ' + label(live) :
          (live.last_operator_name || live.last_operator_id || '—') + ' · ' + formatDate(live.last_operated_at ?? live.value.update_time)}</span>}
      </Space>}
      actions={<>
        {canWrite && <Button type="primary" disabled={invalid} onClick={() => { select('config'); setEditing(sections); }}>编辑全部</Button>}
        {!creating && base && <Dropdown trigger={['click']} menu={{ items: [
          { key: 'reload', label: '刷新', onClick: () => { void reload(); if (service) void upstreams.refetch(); } },
          ...(canWrite ? [
            { key: 'clone', label: <Link to={editPath(type, envId, undefined, id)}>克隆</Link> },
            { key: 'delete', danger: true, label: '删除', disabled: draft.dirty || Boolean(error) || stale,
              onClick: () => setMutation({ type, id, method: 'DELETE', value: doc, hash: base.hash }) },
          ] : []),
        ] }}><Button>更多 <MoreOutlined aria-hidden /></Button></Dropdown>}
      </>} />
    <div className="stack">
      {!!error && <RequestError error={error} retry={reload} />}
      {service && upstreams.error && <RequestError error={upstreams.error} retry={upstreams.refetch} />}
      {creating && index.error && <RequestError error={index.error} retry={index.refetch} />}
      {!creating && <Drift visible={live?.external_drift} />}
      {stale && <Alert type="warning" showIcon message="线上版本已变化，已保留本地草稿"
        action={<Button disabled={invalid || !!error} onClick={submit}>审查冲突</Button>} />}
      <Tabs activeKey={tab} onChange={select} items={[
        { key: 'config', label: '配置', disabled: !!draft.parseError, children: tab === 'config' &&
          <div key={revision} className="stack route-sections">
            {panel('basic', '基本信息', editing.includes('basic') ? <div className="stack">
              {idField}
              <TextField path="name" label="名称 name" value={doc.name} onChange={v => draft.set('name', v)} />
              <TextField path="desc" label="描述 desc" value={doc.desc} multiline onChange={v => draft.set('desc', v)} />
              <KeyValueBuilder value={doc.labels} onInvalid={v => draft.markInvalid('labels', v)} onChange={v => draft.set('labels', v)} />
            </div> : <dl className="route-facts">
              <dt>名称</dt><dd>{str(doc.name) || '—'}</dd><dt>描述</dt><dd>{str(doc.desc) || '—'}</dd>
              {doc.labels != null && <><dt>标签</dt><dd><code>{JSON.stringify(doc.labels)}</code></dd></>}
            </dl>)}
            {render({ draft, editing, toggle, panel, upstreams: upstreams.data?.items ?? [] })}
          </div> },
        ...(!creating ? [
          { key: 'refs', label: service ? '关联路由与覆盖' : '引用关系', disabled: invalid, children: tab === 'refs' &&
            <Panel><div className="stack">
              {refs.error && <RequestError error={refs.error} retry={refs.refetch} />}
              <RouteImpact type={type} id={id} before={initial} after={doc} refs={refs.data?.references} />
            </div></Panel> },
          { key: 'versions', label: '版本历史', disabled: invalid, children: tab === 'versions' &&
            <SnapshotHistory type={type} resourceId={id} disableRollback={draft.dirty} /> },
        ] : []),
        { key: 'json', label: 'JSON', disabled: !!draft.invalidFields.length, children: tab === 'json' && <Panel><div className="stack">
          {idField}
          {draft.parseError && <Alert type="error" message={draft.parseError}
            action={<Button size="small" onClick={() => draft.updateText(pretty(doc))}>撤销无效修改</Button>} />}
          <JsonEditor label={noun + ' JSON'} height="min(67vh, 750px)" value={draft.text} schema={schema.data} onChange={canWrite ? draft.updateText : undefined} />
        </div></Panel> },
      ]} />
    </div>
    {canWrite && (creating || draft.dirty) ? <div className="editor-actions">
      <EnvironmentBadge env={env} /><strong>{fieldChanges(initial, doc).length + Number(creating && !!draft.id)} 项改动</strong>
      <DraftIssues draft={draft} issues={tried ? issues : []} locate={locate} />
      <div className="editor-action-controls">
        <Button onClick={() => reset(creating ? base : live)}>放弃修改</Button>
        <Button type="primary" disabled={invalid || !!error || creating && !index.isSuccess || service && !!doc.upstream_id && !upstreams.isSuccess}
          onClick={submit}>检查并保存</Button>
      </div>
    </div> : <div className="draft-bar-space" />}
    <MutationConfirmModal change={mutation} onClose={() => setMutation(undefined)} onLocate={locate}
      onRebase={latest => {
        queryClient.setQueryData([resourceReadPath(envId, type, id)], latest);
        setBase(latest);
        if (mutation) setMutation({ ...mutation, hash: latest.hash });
      }}
      onDone={({ item, deleted }) => {
        if (deleted) { navigate(back, { replace: true }); return; }
        if (!item) { void reload(); return; }
        queryClient.setQueryData([resourceReadPath(envId, type, item.id)], item);
        if (creating) {
          draft.clearDirty();
          navigate(detailPath(type, item.id, envId, { tab, edit: 'all' }), { replace: true });
        } else reset(item);
      }} />
  </>;
}
