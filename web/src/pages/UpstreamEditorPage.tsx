import { DeleteOutlined, PlusOutlined, SaveOutlined } from '@ant-design/icons';
import { Alert, Button, Input, InputNumber, Space, Tag } from 'antd';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useResource, useResources, withQuery } from '../api';
import { CheckResult, Drift, EditorActions, EnvironmentBadge, PageHeader, Panel, ResourcePageState, StepTitle, ValidationPill } from '../components/Common';
import { ChoiceField, Field, JsonField, NumberField, TextField } from '../components/EditorFields';
import { JsonEditor } from '../components/JsonEditor';
import { MutationConfirmModal } from '../components/MutationConfirmModal';
import type { ResourceChange } from '../components/MutationConfirmModal';
import { NodeWeights } from '../components/NodeWeights';
import { useResourceSchema } from '../components/PluginOrchestration';
import { DraftErrors, DraftMode, useResourceDraft } from '../components/ResourceDraft';
import { useConsole } from '../context';
import { detailPath, paths } from '../navigation';
import type { Json, JsonObject, ResourceItem } from '../types';
import { array, change, label, object, str } from '../utils/json';
import { nodesOf, upstreamIssues } from '../utils/upstream';

export function UpstreamEditorPage() {
  const { id = '' } = useParams();
  const { envId, canWrite } = useConsole();
  const current = useResource(envId, 'upstreams', id);
  if (!canWrite) return <Alert showIcon type="warning" message="当前角色仅可查看上游。" />;
  if (id && !current.data) return <ResourcePageState type="upstreams" id={id} editor
    loading={current.isLoading} error={current.error} retry={current.refetch} />;
  return <Editor key={id} item={current.data} />;
}
function Editor({ item: live }: { item?: ResourceItem }) {
  const [item] = useState(live);
  const { env, envId } = useConsole();
  const navigate = useNavigate();
  const schema = useResourceSchema('upstreams');
  const candidates = useResources(envId, 'upstreams');
  const [initial] = useState<JsonObject>(() => item?.value ?? { name: '', type: 'roundrobin', scheme: 'http', nodes: [] });
  const draft = useResourceDraft(initial, item?.id ?? '');
  const [confirmation, setConfirmation] = useState<ResourceChange>();
  const [tried, setTried] = useState(false);
  const doc = draft.doc;
  const id = draft.id.trim() || str(doc.id).trim();
  const back = item ? detailPath('upstreams', item.id, envId) : withQuery(paths.upstreams, { env: envId });
  const issues = [
    ...(!id ? ['请输入 Upstream ID。'] : []),
    ...(!item && candidates.data?.items?.some((entry) => entry.id === id) ? ['Upstream ID 已存在。'] : []),
    ...(doc.id !== undefined && str(doc.id) !== id ? ['JSON 中的 id 必须与目标 Upstream ID 一致。'] : []),
    ...upstreamIssues(doc),
  ];
  const preflightIssues = issues.length + draft.invalidFields.length + Number(Boolean(draft.parseError));
  const checks = object(doc.checks);
  function save() {
    setTried(true);
    if (!issues.length && !draft.parseError && !draft.invalidFields.length)
      setConfirmation({ type: 'upstreams', id, value: doc, method: 'PUT', hash: item?.hash, create: !item });
  }
  function jsonField(key: string, title: string) {
    return <JsonField label={title} value={doc[key]} onChange={(value) => draft.set(key, value)} onInvalid={(value) => draft.markInvalid(key, value)} />;
  }
  return <>
    <PageHeader title={item ? '编辑 ' + label(item) : '新建上游'} back={back}
      trail={[{ label: '服务与上游' }, { label: '上游管理', to: withQuery(paths.upstreams, { env: envId }) }, ...(item ? [{ label: label(item), to: back }] : []),
        { label: item ? '编辑' : '新建' }]} description={<EnvironmentBadge env={env} />} actions={<DraftMode draft={draft} />} />
    <div className="editor-layout">
      <div className="stack"><Drift visible={item?.external_drift} /><DraftErrors draft={draft} />
        {draft.mode === 'JSON 模式' ? <Panel title="上游配置 JSON"><div className="stack">
          {!item && <TextField label="目标 Upstream ID" value={draft.id} placeholder={str(doc.id, '例如 orders-upstream')} onChange={(value) => draft.setId(value ?? '')} />}
          <JsonEditor value={draft.text} onChange={draft.updateText} schema={schema.data} label="上游 JSON" height="min(67vh, 750px)" />
        </div></Panel> : <>
          <Panel title={<StepTitle step={1}>基本信息与负载均衡</StepTitle>}><div className="stack">
            <div className="columns two">
              {item ? <div className="field"><strong>Upstream ID</strong><code>{id}</code></div> :
                <TextField label="Upstream ID" value={draft.id} placeholder={str(doc.id, '例如 orders-upstream')} onChange={(value) => draft.setId(value ?? '')} />}
              <TextField label="名称 name" value={doc.name} onChange={(value) => draft.set('name', value)} />
              <ChoiceField label="负载均衡算法 type" value={doc.type} options={['roundrobin', 'chash', 'ewma', 'least_conn']}
                onChange={(value) => draft.set('type', value)} />
              <ChoiceField label="协议 scheme" value={doc.scheme} options={['http', 'https', 'grpc', 'grpcs', 'tcp', 'tls', 'udp', 'kafka']}
                onChange={(value) => draft.set('scheme', value)} />
              {doc.type === 'chash' && <><ChoiceField label="哈希源 hash_on" value={doc.hash_on}
                options={['vars', 'header', 'cookie', 'consumer', 'vars_combinations']} onChange={(value) => draft.set('hash_on', value)} />
                <TextField label="哈希键 key" value={doc.key} onChange={(value) => draft.set('key', value)} /></>}
              <ChoiceField label="上游 Host 策略 pass_host" options={['pass', 'node', 'rewrite']} value={doc.pass_host} onChange={(value) => draft.set('pass_host', value)} />
              {doc.pass_host === 'rewrite' && <TextField label="改写 Host upstream_host" value={doc.upstream_host} onChange={(value) => draft.set('upstream_host', value)} />}
              <NumberField label="重试次数" value={doc.retries} min={0} onChange={(value) => draft.set('retries', value)} />
            </div>
            <TextField label="描述 desc" multiline value={doc.desc} onChange={(value) => draft.set('desc', value)} />
            {jsonField('timeout', '连接、发送与读取超时 timeout（秒，JSON）')}
          </div></Panel>
          <Panel title={<StepTitle step={2}>静态节点与权重</StepTitle>}><NodesEditor value={doc.nodes} onChange={(value) => draft.set('nodes', value)} /></Panel>
          <Panel title={<StepTitle step={3}>服务发现</StepTitle>}><div className="columns two">
            <TextField label="发现类型 discovery_type" value={doc.discovery_type} onChange={(value) => draft.set('discovery_type', value)} placeholder="例如 nacos" />
            <TextField label="服务名称 service_name" value={doc.service_name} onChange={(value) => draft.set('service_name', value)} />
            {jsonField('discovery_args', '发现参数 discovery_args（JSON）')}
          </div></Panel>
          <Panel title={<StepTitle step={4}>健康检查</StepTitle>}><div className="stack">
            <div className="columns two">
              {['active', 'passive'].map((key) => <JsonField key={key} label={key === 'active' ? '主动检查 checks.active（JSON）' : '被动检查 checks.passive（JSON）'}
                value={checks[key]} onInvalid={(value) => draft.markInvalid('checks.' + key, value)}
                onChange={(value) => {
                  const next = change(checks, key, value);
                  draft.set('checks', Object.keys(next).length ? next : undefined);
                }} />)}
            </div>
          </div></Panel>
        </>}
      </div>
      <aside className="editor-rail stack" aria-label="上游实时预览">
        <div className="editor-rail-heading"><h2>实时预览</h2><ValidationPill issues={preflightIssues} pending={!item && candidates.isLoading} /></div>
        <Panel title="节点权重预览"><div className="stack">
          <Space wrap><Tag>{str(doc.type, 'roundrobin')}</Tag><Tag>{str(doc.scheme, 'http')}</Tag>
            {doc.discovery_type && <Tag color="blue">{str(doc.discovery_type)} · {str(doc.service_name)}</Tag>}</Space>
          <NodeWeights value={doc.nodes} />
        </div></Panel>
        <Panel title="本地校验"><div className="stack">{issues.length ? issues.map((issue) => <CheckResult verified={false} key={issue}>{issue}</CheckResult>) :
          <CheckResult verified>上游结构通过本地检查</CheckResult>}</div></Panel>
      </aside>
    </div>
    {tried && issues.length > 0 && <Alert showIcon type="error" message="请修复本地校验问题后继续。" />}
    <EditorActions dirty={draft.dirty} env={env} back={back}>
      <Button type="primary" icon={<SaveOutlined aria-hidden="true"  />} onClick={save} disabled={Boolean(draft.parseError || draft.invalidFields.length)}>Dry-Run 校验并保存</Button>
    </EditorActions>
    <MutationConfirmModal change={confirmation} onClose={() => setConfirmation(undefined)}
      onDone={() => { draft.clearDirty(); navigate(detailPath('upstreams', id, envId), { replace: true }); }} />
  </>;
}
function NodesEditor({ value, onChange }: { value?: Json; onChange: (value?: Json) => void }) {
  const [addressError, setAddressError] = useState('');
  const map = value !== undefined && value !== null && !Array.isArray(value) && typeof value === 'object';
  const list = nodesOf(value);
  const source = map ? object(value) : undefined;
  const original = array(value);
  function editNode(index: number, field: string, next?: Json) {
    onChange(original.map((entry, at) => at === index ? change(object(entry), field, next) : entry));
  }
  function append() {
    if (!map) { onChange([...original, { host: '', port: 80, weight: 1 }]); return; }
    let key = '127.0.0.1:80';
    let port = 81;
    while (source && Object.hasOwn(source, key)) key = '127.0.0.1:' + port++;
    onChange({ ...source, [key]: 1 });
  }
  return <div className="stack">
    <div className="toolbar spread"><Space wrap><Tag>{map ? '地址映射对象' : '节点对象数组'}</Tag><small className="muted">{list.length} 个节点</small></Space>
      {map && <Button size="small" onClick={() => onChange(list.map((node) => ({ host: node.host.replace(/^\[|\]$/g, ''), port: node.port, weight: node.weight })))}>转换为节点数组</Button>}</div>
    {addressError && <Alert showIcon type="error" message={addressError} />}
    {list.map((node, index) => <div key={node.key} className={'node-row ' + (map ? 'node-map-row' : '')}>
      {map ? <Field label="节点地址">{(id) => <Input id={id} key={node.key} defaultValue={node.key} onBlur={(event) => {
        const next = event.target.value.trim();
        if (!next || next === node.key) { event.target.value = node.key; return; }
        if (source && Object.hasOwn(source, next)) { setAddressError('节点地址已存在'); event.target.value = node.key; return; }
        setAddressError('');
        onChange(Object.fromEntries(Object.entries(source ?? {}).map(([key, weight]) => [key === node.key ? next : key, weight])));
      }} onPressEnter={(event) => event.currentTarget.blur()} />}</Field> :
        <><TextField label="主机" value={node.host} onChange={(host) => editNode(index, 'host', host)} />
          <NumberField label="端口" value={node.port} min={1} max={65535} onChange={(port) => editNode(index, 'port', port)} /></>}
      <Field label="权重">{(id) => <InputNumber id={id} min={0} value={node.weight ?? null} onChange={(weight) =>
        map ? onChange({ ...source, [node.key]: weight ?? 0 }) : editNode(index, 'weight', weight ?? undefined)} />}</Field>
      {!map && <NumberField label="优先级" value={node.data.priority} onChange={(priority) => editNode(index, 'priority', priority)} />}
      <Button type="text" danger icon={<DeleteOutlined aria-hidden="true"  />} aria-label="移除节点" onClick={() =>
        onChange(map ? change(source ?? {}, node.key, undefined) : original.filter((_, at) => at !== index))} />
    </div>)}
    <Button icon={<PlusOutlined aria-hidden="true"  />} onClick={append}>添加节点</Button>
  </div>;
}
