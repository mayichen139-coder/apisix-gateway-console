import { App, Alert, Button, Input, Modal, Space, Tag } from 'antd';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError, credentialsPath, refreshEnvironment, resourcePath, withQuery } from '../api';
import { useConsole } from '../context';
import { historyPath } from '../navigation';
import type { Items, Json, JsonObject, NativeType, ResourceItem, Snapshot, Validation } from '../types';
import { resourceNames } from '../types';
import { computeLineDiff } from '../utils/inheritance';
import { mask, messageText, object, str } from '../utils/json';
import { Busy, Drift, EnvConfirmation, EnvironmentBadge, References, RequestError } from './Common';
import { DiffViewer } from './DiffViewer';

export interface ResourceChange {
  type: NativeType | 'credentials'; id: string; value: JsonObject; method: 'PUT' | 'DELETE'; hash?: string;
  create?: boolean; highRisk?: boolean; username?: string;
}
function stripServerTimestamps(value: Json | null | undefined, id?: string): Json | null | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const out: JsonObject = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'create_time' || key === 'update_time') continue;
    if (key === 'id' && id && str(entry) === id) continue;
    out[key] = entry;
  }
  return out;
}
type WriteResult = { snapshot: Snapshot; item?: ResourceItem; deleted?: boolean };

export function MutationConfirmModal({ change, onClose, onDone }: {
  change?: ResourceChange; onClose: () => void; onDone?: (result: WriteResult) => void;
}) {
  return change ? <Confirm key={change.type + ':' + change.id + ':' + change.method} change={change} onClose={onClose} onDone={onDone} /> : null;
}
function Confirm({ change, onClose, onDone }: {
  change: ResourceChange; onClose: () => void; onDone?: (result: WriteResult) => void;
}) {
  const { env, envId, canWrite } = useConsole();
  const { message } = App.useApp();
  const [preview, setPreview] = useState<Validation>();
  const [error, setError] = useState<unknown>();
  const [validating, setValidating] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState('');
  const [checked, setChecked] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [writeError, setWriteError] = useState<unknown>();
  const credential = change.type === 'credentials';
  const deleting = change.method === 'DELETE';
  const highRisk = credential || deleting || change.highRisk || preview?.external_drift || ['global_rules', 'plugin_metadata', 'secrets', 'ssls'].includes(change.type);
  const needCheck = env?.env_type === 'prod' || highRisk;
  const endpoint = change.type === 'credentials' ? credentialsPath(envId, change.username ?? '', change.id) : resourcePath(envId, change.type, change.id);

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    async function validate(): Promise<Validation> {
      if (change.type === 'credentials') {
        const { items } = await api<Items<ResourceItem>>(credentialsPath(envId, change.username ?? ''), { signal });
        const current = (items ?? []).find((item) => item.id === change.id);
        return {
          valid: !deleting || Boolean(current), errors: [], warnings: ['凭证由写入接口执行服务端校验。'],
          current_masked: current?.value ?? null, candidate_masked: change.value, current_hash: current?.hash,
          external_drift: current?.external_drift ?? false, impacted_refs: [],
        };
      }
      if (deleting) {
        const current = await api<ResourceItem>(endpoint, { signal });
        return {
          valid: true, errors: [], warnings: [],
          current_masked: current.value, candidate_masked: {}, current_hash: current.hash,
          external_drift: current.external_drift, impacted_refs: current.references ?? [],
        };
      }
      return api<Validation>(resourcePath(envId, change.type) + '/validate', {
        method: 'POST', body: { id: change.id, value: change.value }, signal,
      });
    }
    void validate().then((result) => { if (!signal.aborted) setPreview(result); })
      .catch((cause) => { if (!signal.aborted) setError(cause); })
      .finally(() => { if (!signal.aborted) setValidating(false); });
    return () => controller.abort();
  }, [attempt, change, deleting, endpoint, envId]);

  const diffBefore = useMemo(() => stripServerTimestamps(preview?.current_masked, change.id), [preview?.current_masked, change.id]);
  const diffAfter = useMemo(() => deleting ? null : stripServerTimestamps(preview?.candidate_masked, change.id), [deleting, preview?.candidate_masked, change.id]);
  const hasEffectiveChange = useMemo(() => {
    if (!preview) return true;
    if (deleting || change.create) return true;
    return computeLineDiff(mask(diffBefore, true), mask(diffAfter, true)).some((line) => line.type !== 'ctx');
  }, [preview, deleting, change.create, diffBefore, diffAfter]);
  const noEffectiveChange = Boolean(preview && !deleting && !change.create && !hasEffectiveChange);
  const stale = Boolean(preview && (change.create && preview.current_masked !== null ||
    change.hash && preview.current_hash !== change.hash));
  const blocked = !preview?.valid || stale || noEffectiveChange || (deleting && Boolean(preview?.impacted_refs?.length));
  function revalidate() {
    setValidating(true); setPreview(undefined); setError(undefined); setWriteError(undefined); setChecked(false); setAttempt(attempt + 1);
  }
  async function execute() {
    if (!canWrite || blocked || !preview || !summary.trim() || needCheck && !checked || busy || uncertain) return;
    setBusy(true);
    setWriteError(undefined);
    let submitted = false;
    try {
      if (deleting || change.create) {
        const current = credential
          ? ((await api<Items<ResourceItem>>(credentialsPath(envId, change.username ?? ''))).items ?? []).find((item) => item.id === change.id)
          : await api<ResourceItem>(endpoint).catch((cause: unknown) => {
            if (cause instanceof ApiError && cause.status === 404) return undefined;
            throw cause;
          });
        if (change.create ? Boolean(current) : (!current || current.hash !== preview.current_hash)) {
          throw new ApiError(409, '资源已发生变化，请关闭确认窗口，重新加载资源后重试。', {});
        }
      }
      submitted = true;
      const result = await api<WriteResult>(deleting ? withDeleteSummary(endpoint, summary.trim()) : endpoint, {
        method: change.method,
        body: deleting ? undefined : { value: change.value, summary: summary.trim(), expected_hash: preview.current_hash ?? '' },
      });
      void refreshEnvironment(envId);
      const snapshot = result.snapshot;
      void message.success(snapshot ? <Space>{deleting ? '已删除并留存快照' : '已保存并回读'}
        <Link to={historyPath(snapshot.resource_type, snapshot.resource_id, envId, snapshot.id)}>查看版本</Link></Space> : '操作成功');
      onDone?.(result);
      onClose();
    } catch (cause) {
      setWriteError(cause);
      if (submitted && (!(cause instanceof ApiError) || cause.status >= 500 || cause.status === 408)) {
        setUncertain(true);
        void refreshEnvironment(envId);
      }
    } finally { setBusy(false); }
  }
  return <Modal open width={840} title={<Space wrap>{deleting ? '校验并删除' : 'Dry-Run 校验并保存'}<EnvironmentBadge env={env} /></Space>}
    onCancel={busy ? undefined : onClose} maskClosable={false} keyboard={!busy} closable={!busy}
    footer={<Space wrap><Button onClick={onClose} disabled={busy} autoFocus>取消</Button>
      <Button type="primary" danger={deleting} loading={busy} onClick={() => void execute()}
        disabled={blocked || validating || !canWrite || !summary.trim() || Boolean(needCheck && !checked) || uncertain || writeError instanceof ApiError && writeError.status === 409}>
        {deleting ? '确认删除' : '确认保存'}</Button></Space>}>
    <div className="stack">
      <div><Tag>{resourceNames[change.type]}</Tag><code>{change.id}</code></div>
      {validating && <Busy />}
      {error !== undefined && <RequestError error={error} retry={revalidate} />}
      {preview && <>
        <Alert showIcon type={preview.valid ? credential ? 'info' : 'success' : 'error'}
          message={credential ? '凭证线上预读' : preview.valid ? 'Dry-Run 校验通过' : 'Dry-Run 校验失败'} />
        {(preview.errors ?? []).map((entry, index) => <Alert key={index} type="error" showIcon message={messageText(entry)} />)}
        {(preview.warnings ?? []).map((entry, index) => <Alert key={index} type="warning" showIcon message={messageText(entry)} />)}
        <Drift visible={preview.external_drift} />
        {stale && <Alert showIcon type="error" message={change.create ? '该 ID 已存在，请选择其他 ID。' : '编辑底稿已过期，请重新加载线上配置。'} />}
        <section><h3>影响引用</h3><References refs={preview.impacted_refs} /></section>
        {deleting && Boolean(preview.impacted_refs?.length) && <Alert showIcon type="error" message="资源仍被引用，解除引用后可删除。" />}
        {noEffectiveChange && <Alert showIcon type="info" message="配置无变更" />}
        <DiffViewer before={diffBefore} after={diffAfter}
          afterTitle={deleting ? '删除后' : '拟保存'} />
      </>}
      {writeError !== undefined && <RequestError error={writeError} />}
      {writeError instanceof ApiError && Array.isArray(writeError.payload.references) && <References refs={writeError.payload.references.map((ref) => {
        const value = object(ref);
        return { id: str(value.id), type: str(value.type) as NativeType, name: str(value.name) };
      })} />}
      {uncertain && <Alert showIcon type="warning" message="写入结果待核"
        description={<Link to={historyPath(change.type, change.id, envId)}>查看资源版本与线上状态</Link>} />}
      <label className="field">变更摘要<Input.TextArea value={summary} maxLength={500} showCount onChange={(event) => setSummary(event.target.value)} rows={2} placeholder="填写本次操作原因" /></label>
      <EnvConfirmation highRisk={highRisk} checked={checked} onChange={setChecked} />
    </div>
  </Modal>;
}
function withDeleteSummary(path: string, summary: string) {
  if (!path.includes('?')) return withQuery(path, { summary });
  const [base, query] = path.split('?', 2);
  const params = new URLSearchParams(query);
  params.set('summary', summary);
  return base + '?' + params.toString();
}
