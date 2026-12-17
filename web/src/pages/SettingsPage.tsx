import { ApiOutlined, DeleteOutlined, DownloadOutlined, PlusOutlined, SafetyCertificateOutlined, UploadOutlined } from '@ant-design/icons';
import { Alert, App, Button, Checkbox, Descriptions, Input, Modal, Space, Steps, Table, Tag } from 'antd';
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError, envPath, queryClient, refreshEnvironment, segment, useApi, withQuery } from '../api';
import { EmptyState, EnvConfirmation, EnvironmentBadge, JsonCode, PageHeader, Panel, RequestError } from '../components/Common';
import { DiffViewer } from '../components/DiffViewer';
import { ChoiceField, Field, NumberField, TextField, ToggleField } from '../components/EditorFields';
import { JsonEditor } from '../components/JsonEditor';
import { ProbeCards } from '../components/ProbeCards';
import { useConsole, useDirty } from '../context';
import type { Endpoint, Environment, Items, Json, JsonObject, NativeType, OIDCCheck, OIDCSettings, Probe, Role, User } from '../types';
import { resourceNames } from '../types';
import { canManageAuth, canManageEnvs, hasPerm } from '../utils/perm';
import { array, displayLogin, download, errorText, formatDate, messageText, object, parseObject, str } from '../utils/json';

type Section = 'environments' | 'transfer' | 'users';
const titles: Record<Section, string> = { environments: '环境管理', transfer: '导入与导出', users: '认证与应急账号' };
const nativeTypes = Object.keys(resourceNames).filter((type): type is NativeType => type !== 'credentials');
const roles: Role[] = ['Admin', 'Operator', 'Viewer'];
export function SettingsPage({ section }: { section: Section }) {
  const { env } = useConsole();
  return <>
    <PageHeader title={titles[section]} trail={[{ label: '环境与设置' }, { label: titles[section] }]}
      description={section === 'transfer' ? <EnvironmentBadge env={env} /> : undefined} />
    {section === 'environments' ? <Environments /> : section === 'transfer' ? <Transfer /> : <Users />}
  </>;
}
function Environments() {
  const { envs, user } = useConsole();
  const { message, modal } = App.useApp();
  const [edit, setEdit] = useState<Environment | 'new'>();
  const [probes, setProbes] = useState<Record<string, Probe>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [probing, setProbing] = useState<string[]>([]);
  const admin = canManageEnvs(user);
  async function probe(id: string) {
    setProbing((ids) => [...ids, id]);
    setErrors((existing) => ({ ...existing, [id]: '' }));
    try {
      const result = await api<Probe>(envPath(id) + '/probe', { method: 'POST' });
      setProbes((items) => ({ ...items, [id]: result }));
      void refreshEnvironment(id);
    } catch (cause) { setErrors((existing) => ({ ...existing, [id]: errorText(cause) })); }
    finally { setProbing((ids) => ids.filter((value) => value !== id)); }
  }
  function remove(item: Environment) {
    modal.confirm({ title: '删除环境 · ' + item.name, content: '此操作将删除控制台中的环境连接配置及该环境的本地版本快照历史。',
      okText: '删除环境', okType: 'danger', cancelText: '取消', autoFocusButton: 'cancel', onOk: async () => {
        try {
          await api(envPath(item.id), { method: 'DELETE' });
          await queryClient.invalidateQueries({ queryKey: ['/envs'] });
          void message.success('环境已删除');
        } catch (cause) { void message.error(errorText(cause)); return Promise.reject(cause); }
      } });
  }
  return <div className="stack">
    <Panel title="连接环境" extra={admin && <Button type="primary" icon={<PlusOutlined aria-hidden="true"  />} onClick={() => setEdit('new')}>新建环境</Button>}>
      <div className="stack">{envs.length ? envs.map((item) => <section className="stack inset" key={item.id}>
        <div className="toolbar spread"><Space wrap><EnvironmentBadge env={item} /><Tag>{item.mode === 'real' ? '真实 Admin API' : 'Mock'}</Tag><code>{item.id}</code></Space>
          <Space wrap><Button icon={<ApiOutlined aria-hidden="true"  />} loading={probing.includes(item.id)} onClick={() => void probe(item.id)}>测试探测</Button>
            {admin && <><Button onClick={() => setEdit(item)}>编辑</Button>
              <Button danger icon={<DeleteOutlined aria-hidden="true"  />} onClick={() => remove(item)}>删除</Button></>}</Space></div>
        <Descriptions size="small" column={{ xs: 1, sm: 2, lg: 3 }} items={[
          { key: 'admin', label: 'Admin Key', children: item.admin_key_mask ? <code>{item.admin_key_mask}</code> : '待配置' },
          { key: 'timeout', label: '超时', children: `${item.timeout_ms} ms` },
          { key: 'ports', label: 'Stream 端口', children: item.stream_ports || '—' },
          { key: 'description', label: '说明', children: item.description || '—' },
        ]} />
        {errors[item.id] && <Alert showIcon type="error" message={errors[item.id]} />}
        <ProbeCards data={probes[item.id]} env={item} />
      </section>) : <EmptyState description="尚未配置环境" />}</div>
    </Panel>
    {edit && <EnvironmentEditor item={edit === 'new' ? undefined : edit} onClose={() => setEdit(undefined)} />}
  </div>;
}
function EnvironmentEditor({ item, onClose }: { item?: Environment; onClose: () => void }) {
  const { message } = App.useApp();
  const [id, setId] = useState(item?.id ?? '');
  const [name, setName] = useState(item?.name ?? '');
  const [type, setType] = useState<Environment['env_type']>(item?.env_type ?? 'test');
  const [mode, setMode] = useState<Environment['mode']>(item?.mode ?? 'mock');
  const [endpoints, setEndpoints] = useState<Endpoint[]>(() => item?.endpoints?.length ? item.endpoints : [{ url: '', alias: '' }]);
  const [password, setPassword] = useState('');
  const [timeout, setTimeoutValue] = useState(item?.timeout_ms ?? 5000);
  const [ports, setPorts] = useState(item?.stream_ports ?? '9100');
  const [desc, setDesc] = useState(item?.description ?? '');
  const [pending, setPending] = useState(false);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState('');
  const requireCheck = item?.env_type === 'prod' || type === 'prod';
  useDirty(Boolean(password || id !== (item?.id ?? '') || name !== (item?.name ?? '') || type !== (item?.env_type ?? 'test') ||
    mode !== (item?.mode ?? 'mock') || timeout !== (item?.timeout_ms ?? 5000) || ports !== (item?.stream_ports ?? '9100') ||
    desc !== (item?.description ?? '') || JSON.stringify(endpoints) !== JSON.stringify(item?.endpoints?.length ? item.endpoints : [{ url: '', alias: '' }])));
  function changeNode(index: number, key: keyof Endpoint, value?: string) {
    setEndpoints((nodes) => nodes.map((node, at) => at === index ? { ...node, [key]: value ?? '' } : node));
  }
  async function save() {
    if (pending) return;
    setPending(true); setError('');
    try {
      if (!id.trim() || !name.trim()) throw new Error('请填写环境 ID 与名称');
      const nodes = endpoints.filter((node) => node.url.trim()).map((node) => {
        const url = new URL(node.url.trim());
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
          throw new Error('Endpoint 必须是 HTTP(S) URL，且不包含凭证、查询或片段。');
        }
        return { url: node.url.trim(), alias: node.alias.trim() };
      });
      if (mode === 'real' && !nodes.length) throw new Error('真实环境至少需要一个 Admin API Endpoint');
      if (!(timeout > 0)) throw new Error('超时必须大于 0 毫秒');
      await api(item ? envPath(item.id) : '/envs', { method: item ? 'PUT' : 'POST', body: {
        id: id.trim(), name: name.trim(), env_type: type, mode, endpoints: nodes, admin_key: password,
        timeout_ms: timeout, stream_ports: ports.trim(), description: desc.trim(),
      } });
      await queryClient.invalidateQueries({ queryKey: ['/envs'] });
      void refreshEnvironment(id.trim());
      void message.success('环境配置已保存'); onClose();
    } catch (cause) { setError(errorText(cause)); }
    finally { setPending(false); }
  }
  return <Modal open width={800} title={item ? '编辑环境 · ' + item.id : '新建网关环境'} onCancel={pending ? undefined : onClose} maskClosable={false}
    confirmLoading={pending} okText="保存环境" cancelText="取消" okButtonProps={{ disabled: !id.trim() || !name.trim() || requireCheck && !checked }}
    onOk={() => void save()}>
    <div className="stack">
      {error && <Alert type="error" showIcon message={error} />}
      <div className="columns two">
        {item ? <div className="field"><strong>环境 ID</strong><code>{id}</code></div> : <TextField label="环境 ID" value={id} onChange={(value) => setId(value ?? '')} />}
        <TextField label="显示名称" value={name} onChange={(value) => setName(value ?? '')} />
        <ChoiceField label="环境类型" value={type} required options={[{ value: 'test', label: 'TEST 测试环境' }, { value: 'prod', label: 'PROD 生产环境' }]}
          onChange={(value) => { setType(value as Environment['env_type']); setChecked(false); }} />
        <ChoiceField label="连接模式" value={mode} required options={[{ value: 'mock', label: 'Mock 演示环境' }, { value: 'real', label: '真实 Admin API' }]}
          onChange={(value) => setMode(value as Environment['mode'])} />
        <NumberField label="请求超时（毫秒）" value={timeout} min={1} onChange={(value) => setTimeoutValue(value ?? 0)} />
        <TextField label="Stream 监听端口" value={ports} onChange={(value) => setPorts(value ?? '')} />
      </div>
      <Field label="Admin API Key" hint={item?.admin_key_mask ? '留空保留当前存储的 Admin Key。' : undefined}>{(inputId) =>
        <Input.Password id={inputId} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" />}</Field>
      <div className="stack"><h3>Admin API Endpoints · 按顺序探测</h3>
        {endpoints.map((node, index) => <div className="env-node-row" key={index}>
          <TextField label={`节点 ${index + 1} URL`} value={node.url} onChange={(value) => changeNode(index, 'url', value)} placeholder="http://gateway.example.com:9180" />
          <TextField label="别名" value={node.alias} onChange={(value) => changeNode(index, 'alias', value)} />
          <Button size="small" icon={<DeleteOutlined aria-hidden="true"  />} danger onClick={() => setEndpoints((nodes) => nodes.filter((_, at) => at !== index))}>移除</Button>
        </div>)}
        <Button icon={<PlusOutlined aria-hidden="true"  />} onClick={() => setEndpoints((nodes) => [...nodes, { url: '', alias: '' }])}>添加 Endpoint</Button>
      </div>
      <TextField label="环境说明" multiline value={desc} onChange={(value) => setDesc(value ?? '')} />
      {requireCheck && <label className="risk-checkbox"><input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} />
        我已核对生产环境的节点地址、连接模式和密钥变更。</label>}
    </div>
  </Modal>;
}
interface ImportReview { bundle: JsonObject; response: JsonObject }
function hasFailure(value: Json | undefined) {
  return typeof value === 'object' && value !== null ? Object.keys(value).length > 0 : Boolean(value);
}
function importIssues(preview: JsonObject) {
  const errors = array(preview.errors);
  const records = [...array(preview.items), ...array(preview.plan), ...array(preview.results), ...array(preview.entries),
    ...array(preview.order ?? preview.execution_order)];
  const failed = records.filter((item) => {
    const row = object(item);
    const validation = object(row.validation);
    return validation.valid === false || array(validation.errors).length > 0 || row.valid === false || row.can_write === false || ['error', 'blocked', 'invalid', 'failed', 'conflict', 'missing_dependency'].includes(str(row.status)) || array(row.errors).length > 0;
  });
  return errors.length > 0 || failed.length > 0 || hasFailure(preview.failed) || preview.valid === false || preview.ok === false ||
    preview.can_execute === false || preview.can_import === false;
}
function Transfer() {
  const { env, envId, canWrite, user } = useConsole();
  const canImport = canWrite && hasPerm(user, 'apisix:transfer:import');
  const canExport = hasPerm(user, 'apisix:transfer:export');
  const { message } = App.useApp();
  const [types, setTypes] = useState<NativeType[]>(['upstreams', 'services', 'routes']);
  const [text, setText] = useState('');
  const [review, setReview] = useState<ImportReview>();
  const [execution, setExecution] = useState<JsonObject>();
  const [confirm, setConfirm] = useState(false);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState('');
  const [exportError, setExportError] = useState('');
  useDirty(Boolean(text.trim() && !execution));
  async function exportBundle() {
    if (!canExport) return;
    setBusy('export'); setExportError('');
    try {
      const bundle = await api<JsonObject>(envPath(envId) + '/export', { method: 'POST', body: { types, mask_secrets: false } });
      download(`apisix-${envId}-export.json`, bundle);
      void message.success('已导出配置');
    } catch (cause) { setExportError(errorText(cause)); }
    finally { setBusy(''); }
  }
  async function preview() {
    if (!canImport) return;
    setBusy('preview'); setError(''); setReview(undefined); setExecution(undefined);
    try {
      const bundle = parseObject(text);
      const response = await api<JsonObject>(envPath(envId) + '/import/preview', { method: 'POST', body: { bundle } });
      setReview({ bundle, response });
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(''); }
  }
  async function execute() {
    if (!review || !canImport || !checked || uncertain || importIssues(review.response)) return;
    setBusy('execute'); setError('');
    try {
      const response = await api<JsonObject>(envPath(envId) + '/import/execute', { method: 'POST', body: { bundle: review.bundle } });
      setExecution(response); setConfirm(false); setReview(undefined);
      void refreshEnvironment(envId);
    } catch (cause) {
      setError(errorText(cause)); setConfirm(false); setReview(undefined);
      if (!(cause instanceof ApiError) || cause.status >= 500 || cause.status === 408) {
        setUncertain(true); void refreshEnvironment(envId);
      }
    } finally { setBusy(''); }
  }
  const failed = hasFailure(execution?.failed);
  const blocked = review ? importIssues(review.response) : false;
  function setBundle(value: string) {
    setText(value); setReview(undefined); setExecution(undefined); setChecked(false);
  }
  return <div className="stack">
    {canExport && <Panel title="导出配置" extra={<EnvironmentBadge env={env} />}><div className="stack">
      <Checkbox.Group options={nativeTypes.map((type) => ({ value: type, label: resourceNames[type] }))} value={types} onChange={setTypes} />
      {exportError && <Alert showIcon type="error" message={exportError} />}
      <Button icon={<DownloadOutlined aria-hidden="true"  />} loading={busy === 'export'} disabled={!types.length || Boolean(busy && busy !== 'export')} onClick={() => void exportBundle()}>下载 JSON</Button>
    </div></Panel>}
    {canImport && <Panel title="导入配置包" extra={<EnvironmentBadge env={env} />}><div className="stack">
      <Steps size="small" current={execution ? 3 : review ? 2 : text ? 1 : 0}
        items={[{ title: '提供配置包' }, { title: '解析并预检' }, { title: '检查差异与顺序' }, { title: '写入结果' }]} />
      <div className="toolbar"><UploadOutlined aria-hidden="true"  /><label htmlFor="import-bundle-file">加载 JSON 文件</label>
        <input id="import-bundle-file" type="file" className="file-input" accept=".json,application/json" disabled={Boolean(busy)}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void file.text().then(setBundle).catch((cause: unknown) => setError(errorText(cause)));
            event.target.value = '';
          }} /></div>
      <JsonEditor value={text} onChange={busy ? undefined : setBundle} height={270} label="导入配置包 JSON" />
      <div className="toolbar">
        <Button type="primary" icon={<SafetyCertificateOutlined aria-hidden="true"  />} loading={busy === 'preview'} disabled={!text || Boolean(busy && busy !== 'preview')}
          onClick={() => void preview()}>后端 Dry-Run 预检</Button>
        {review && <Button danger disabled={blocked || uncertain || Boolean(busy)} onClick={() => { setChecked(false); setConfirm(true); }}>确认导入</Button>}
      </div>
      {error && <Alert showIcon type="error" message={error} />}
      {uncertain && <Alert showIcon type="warning" message="导入结果待核" description={<Space wrap><Link to={withQuery('/snapshots', { env: envId })}>查看线上变更版本</Link>
        <Button size="small" onClick={() => { setUncertain(false); setReview(undefined); }}>已核对线上，重新预检</Button></Space>} />}
      {review && <ImportPreview review={review.response} blocked={blocked} />}
      {execution && <>
        <Alert showIcon type={failed ? 'warning' : 'success'} message={failed ? '导入在首个失败项停止' : '导入执行完成'}
          description={`已完成 ${array(execution.succeeded).length} 项 · 跳过 ${array(execution.skipped).length} 项`} />
        <JsonCode value={execution} copy /><Link to={withQuery('/snapshots', { env: envId })}>查看写入生成的版本</Link>
      </>}
    </div></Panel>}
    {!canExport && !canImport && <Alert showIcon type="info" message="当前账号在此环境没有导入或导出权限" />}
    {canImport && confirm && review && <Modal open width={820} title={<Space wrap>确认导入<EnvironmentBadge env={env} /></Space>}
      onCancel={busy === 'execute' ? undefined : () => setConfirm(false)} maskClosable={false} confirmLoading={busy === 'execute'}
      cancelText="取消" okText="按预检顺序写入" okButtonProps={{ danger: true, disabled: !checked || blocked }} onOk={() => void execute()}>
      <div className="stack"><ImportPreview review={review.response} blocked={blocked} /><EnvConfirmation highRisk checked={checked} onChange={setChecked} /></div>
    </Modal>}
  </div>;
}
function ImportPreview({ review, blocked }: { review: JsonObject; blocked: boolean }) {
  const order = array(review.order ?? review.execution_order);
  const rows = [...array(review.items), ...array(review.plan), ...array(review.results), ...array(review.entries), ...order];
  return <div className="stack">
    <Alert type={blocked ? 'error' : 'success'} showIcon message={blocked ? '预检报告包含阻塞项' : '预检通过'} />
    {array(review.errors).map((item, index) => <Alert key={index} type="error" showIcon message={messageText(item)} />)}
    {order.length > 0 && <div><strong>拓扑执行顺序（共 {order.length} 项）</strong><ol>{order.map((item, index) => {
      if (typeof item === 'string') return <li key={index}>{item}</li>;
      const row = object(item);
      const val = object(row.validation);
      const rowErrors = array(val.errors);
      return <li key={index}><code>{str(row.type)}/{str(row.id)}</code> {row.action && <Tag>{str(row.action)}</Tag>} {val.valid === false && <Tag color="error">校验未通过</Tag>}
        {rowErrors.length > 0 && <div className="muted" style={{ color: 'var(--danger)' }}>{rowErrors.map(messageText).join('；')}</div>}</li>;
    })}</ol></div>}
    {rows.map((item, index) => {
      const row = object(item);
      const val = object(row.validation);
      const before = val.current_masked ?? row.current_masked ?? row.live_masked ?? row.before;
      const after = val.candidate_masked ?? row.candidate_masked ?? row.after;
      return (before !== undefined || after !== undefined) && <details className="inset" key={index}><summary>
        {str(row.resource_type || row.type)} · {str(row.resource_id || row.id, String(index + 1))} {row.action ? `(${str(row.action)})` : ''}</summary>
        <DiffViewer before={before} after={after} /></details>;
    })}
    <details><summary>完整预检结果</summary><JsonCode value={review} /></details>
  </div>;
}
function Users() {
  const { user } = useConsole();
  const admin = canManageAuth(user);
  const accounts = useApi<Items<User>>('/users', admin);
  const settings = useApi<OIDCSettings>('/settings/oidc', admin);
  const [edit, setEdit] = useState<User | 'new'>();
  if (!admin) return <Panel title="当前账号"><Descriptions items={[
    { key: 'user', label: '账号', children: displayLogin(user.login) },
    { key: 'roles', label: '角色', children: (user.roles ?? []).join('、') },
    { key: 'source', label: '来源', children: user.auth_source === 'oidc' ? '统一认证' : '本地应急' },
  ]} /></Panel>;
  const synced = (accounts.data?.items ?? []).filter((item) => item.auth_source === 'oidc');
  const local = (accounts.data?.items ?? []).filter((item) => item.auth_source === 'local');
  const commonColumns = [
    { title: '登录名 / 显示名', render: (_: unknown, item: User) => <><code>{displayLogin(item.login)}</code><small className="table-meta">{displayLogin(item.display_name)}</small></> },
    { title: '最近登录', render: (_: unknown, item: User) => formatDate(item.last_login_at) },
  ];
  const authAdminURL = settings.data?.auth_admin_url;
  return <div className="stack">
    <Panel title="统一认证（OIDC + 权限中心）配置">
      {settings.error ? <RequestError error={settings.error} retry={settings.refetch} /> :
        settings.data ? <OIDCSettingsForm settings={settings.data} /> : <div role="status">正在读取认证配置…</div>}
    </Panel>
    {accounts.error && <RequestError error={accounts.error} retry={accounts.refetch} />}
    <Panel title="统一认证用户（只读同步视图）" extra={authAdminURL &&
      <Button type="primary" onClick={() => window.open(authAdminURL, '_blank', 'noopener,noreferrer')}>
        前往统一认证管理用户与角色
      </Button>}>
      <div className="stack">
        <p className="muted">用户、角色与权限由统一认证平台集中管理。</p>
        <Table<User> rowKey="id" size="small" dataSource={synced} loading={accounts.isLoading} scroll={{ x: 560 }} columns={[
          ...commonColumns, { title: '邮箱', dataIndex: 'email', render: (value?: string) => value || '—' },
          { title: '最近同步', render: (_, item) => formatDate(item.synced_at) },
        ]} />
      </div>
    </Panel>
    <Panel title="本地应急账号（Break-Glass）" extra={<Button type="primary" icon={<PlusOutlined aria-hidden="true" />}
      onClick={() => setEdit('new')}>新建应急账号</Button>}>
      <div className="stack">
        <Alert showIcon type="warning" message="仅用于认证平台异常时应急登录。" />
        <Table<User> rowKey="id" size="small" dataSource={local} loading={accounts.isLoading} scroll={{ x: 780 }} columns={[
          ...commonColumns,
          { title: '全局角色', render: (_, item) => <Tag color={item.global_role === 'Admin' ? 'purple' : 'default'}>{item.global_role}</Tag> },
          { title: '环境角色', render: (_, item) => <Space size={4} wrap>{Object.entries(item.env_roles ?? {}).map(([env, role]) => <Tag key={env}>{env} · {role}</Tag>)}</Space> },
          { title: '状态', render: (_, item) => <Tag color={item.status === 'active' ? 'success' : 'default'}>{item.status === 'active' ? '启用' : '停用'}</Tag> },
          { title: '操作', render: (_, item) => <Button size="small" onClick={() => setEdit(item)}>编辑</Button> },
        ]} />
      </div>
    </Panel>
    {edit && <UserEditor item={edit === 'new' ? undefined : edit} onClose={() => setEdit(undefined)} />}
  </div>;
}

function OIDCSettingsForm({ settings }: { settings: OIDCSettings }) {
  const { message } = App.useApp();
  const [draft, setDraft] = useState(settings);
  const [userSecret, setUserSecret] = useState('');
  const [machineSecret, setMachineSecret] = useState('');
  const [testUserID, setTestUserID] = useState('');
  const [checks, setChecks] = useState<OIDCCheck[]>([]);
  const [busy, setBusy] = useState<'save' | 'test'>();
  const [error, setError] = useState('');
  const dirty = JSON.stringify(draft) !== JSON.stringify(settings) || Boolean(userSecret || machineSecret);
  useDirty(dirty);
  function update<K extends keyof OIDCSettings>(key: K, value: OIDCSettings[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
    setChecks([]);
  }
  async function submit(action: 'save' | 'test') {
    setBusy(action); setError(''); setChecks([]);
    const body = { ...draft, user_client_secret: userSecret, machine_client_secret: machineSecret, runtime_user_id: testUserID };
    try {
      if (action === 'test') {
        const result = await api<{ checks: OIDCCheck[] }>('/settings/oidc/test', { method: 'POST', body });
        setChecks(result.checks);
      } else {
        const result = await api<OIDCSettings>('/settings/oidc', { method: 'PUT', body });
        setDraft(result); setUserSecret(''); setMachineSecret('');
        queryClient.setQueryData(['/settings/oidc'], result);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['/auth/info'], refetchType: 'none' }),
          queryClient.invalidateQueries({ queryKey: ['/auth/me'] }),
        ]);
        void message.success('统一认证配置已保存');
      }
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(undefined); }
  }
  async function copyURL(url: string, input: HTMLInputElement | null) {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(url);
      else {
        input?.select();
        if (!document.execCommand('copy')) throw new Error();
      }
      void message.success('地址已复制');
    } catch { input?.select(); void message.info('地址已选中，可手动复制'); }
  }
  function readOnlyURL(label: string, value: string) {
    return <Field label={label}>{(id) => <div className="toolbar auth-url">
      <Input id={id} value={value} placeholder="请配置 CONSOLE_PUBLIC_URL" readOnly />
      <Button disabled={!value} onClick={() => void copyURL(value, document.getElementById(id) as HTMLInputElement | null)}>复制</Button>
    </div>}</Field>;
  }
  return <div className="stack">
    {error && <Alert showIcon type="error" message={error} />}
    <div className="oidc-form-grid">
      <ToggleField label="启用 OIDC 单点登录" value={draft.enabled} onChange={(enabled) => update('enabled', enabled)} />
      <TextField label="显示名称" value={draft.display_name} onChange={(value) => update('display_name', value ?? '')} />
      <TextField label="Issuer" value={draft.issuer} onChange={(value) => update('issuer', value ?? '')} />
      <TextField label="外部权限同步地址（可选）" value={draft.integration_base_url} onChange={(value) => update('integration_base_url', value ?? '')} />
      <TextField label="认证中心跳转地址（可选）" value={draft.auth_admin_url} onChange={(value) => update('auth_admin_url', value ?? '')} />
      <ToggleField label="健康时显示本地登录入口" value={draft.local_login_enabled} onChange={(enabled) => update('local_login_enabled', enabled)} />
      <TextField label="Client ID" value={draft.user_client_id} onChange={(value) => update('user_client_id', value ?? '')} />
      <Field label="Client Secret">{(id) => <Input.Password id={id} value={userSecret} autoComplete="new-password"
        placeholder={settings.user_client_secret_mask || '输入客户端密钥'}
        onChange={(event) => { setUserSecret(event.target.value); setChecks([]); }} />}</Field>
      <TextField label="Machine Client ID（可选）" value={draft.machine_client_id} onChange={(value) => update('machine_client_id', value ?? '')} />
      <Field label="Machine Client Secret（可选）">{(id) => <Input.Password id={id} value={machineSecret} autoComplete="new-password"
        placeholder={settings.machine_client_secret_mask || '外部权限同步密钥（可选）'}
        onChange={(event) => { setMachineSecret(event.target.value); setChecks([]); }} />}</Field>
      {readOnlyURL('Callback URL', settings.callback_url)}
      {readOnlyURL('Post-Logout URL', settings.post_logout_url)}
      <ToggleField label="退出控制台时退出统一认证" value={draft.rp_logout_enabled} onChange={(enabled) => update('rp_logout_enabled', enabled)} />
      <TextField label="连通性测试用户 ID（可选）" value={testUserID} onChange={(value) => { setTestUserID(value ?? ''); setChecks([]); }} />
    </div>
    <div className="toolbar">
      <Button type="primary" disabled={!dirty || Boolean(busy && busy !== 'save')} loading={busy === 'save'} onClick={() => void submit('save')}>保存认证配置</Button>
      <Button disabled={busy === 'save'} loading={busy === 'test'} onClick={() => void submit('test')}>测试全链路连通性</Button>
    </div>
    {checks.map((check) => <Alert key={check.name} showIcon
      type={check.status === 'ok' ? 'success' : check.status === 'error' ? 'error' : 'info'}
      message={check.name} description={check.detail} />)}
  </div>;
}
function UserEditor({ item, onClose }: { item?: User; onClose: () => void }) {
  const { user, envs } = useConsole();
  const { message } = App.useApp();
  const [login, setLogin] = useState(item?.login ?? '');
  const [name, setName] = useState(item?.display_name ?? '');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>(item?.global_role ?? 'Viewer');
  const [envRoles, setEnvRoles] = useState<Record<string, Role>>(item?.env_roles ?? {});
  const [status, setStatus] = useState(item?.status ?? 'active');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  useDirty(Boolean(password || login !== (item?.login ?? '') || name !== (item?.display_name ?? '') ||
    role !== (item?.global_role ?? 'Viewer') || status !== (item?.status ?? 'active') ||
    JSON.stringify(envRoles) !== JSON.stringify(item?.env_roles ?? {})));
  async function save() {
    if (submitting.current) return;
    submitting.current = true; setBusy(true); setError('');
    try {
      await api(item ? '/users/' + segment(item.id) : '/users', { method: item ? 'PUT' : 'POST', body: {
        ...(item ? { status } : { login: login.trim() }), display_name: name.trim(), global_role: role,
        env_roles: envRoles, ...(password || !item ? { password } : {}),
      } });
      await queryClient.invalidateQueries({ queryKey: ['/users'] });
      if (item?.id === user.id) await queryClient.invalidateQueries({ queryKey: ['/auth/me'] });
      void message.success('用户已保存'); onClose();
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); submitting.current = false; }
  }
  return <Modal open title={item ? '编辑本地用户 · ' + item.login : '新建本地用户'} onCancel={busy ? undefined : onClose}
    maskClosable={false} okText="保存用户" cancelText="取消" confirmLoading={busy} onOk={() => void save()}
    okButtonProps={{ disabled: !login.trim() || !item && !password }}>
    <div className="stack">
      {error && <Alert showIcon type="error" message={error} />}
      {!item && <TextField label="登录名" value={login} onChange={(value) => setLogin(value ?? '')} />}
      <TextField label="显示名称" value={name} onChange={(value) => setName(value ?? '')} />
      <Field label={item ? '更新密码（留空保留）' : '密码'}>{(id) => <Input.Password id={id} autoComplete="new-password" value={password}
        onChange={(event) => setPassword(event.target.value)} />}</Field>
      <ChoiceField label="全局角色" options={roles} value={role} required onChange={(value) => setRole(value as Role)} />
      {item && <ChoiceField label="状态" options={[{ value: 'active', label: '启用' }, { value: 'disabled', label: '停用' }]} value={status} required
        onChange={(value) => setStatus(value ?? 'active')} />}
      <div className="stack"><h3>环境角色覆盖</h3>{envs.map((env) => <ChoiceField key={env.id} label={env.name}
        options={roles} value={envRoles[env.id]} placeholder={'继承全局角色 · ' + role} onChange={(value) => {
          const next = { ...envRoles };
          if (value) next[env.id] = value as Role; else delete next[env.id];
          setEnvRoles(next);
        }} />)}</div>
    </div>
  </Modal>;
}
