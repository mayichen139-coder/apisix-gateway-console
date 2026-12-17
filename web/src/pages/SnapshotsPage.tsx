import { HistoryOutlined, ReloadOutlined, RollbackOutlined } from '@ant-design/icons';
import { Alert, App, Button, Input, Modal, Segmented, Select, Space, Tag, Timeline } from 'antd';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, ApiError, refreshEnvironment, segment, useApi, withQuery } from '../api';
import { Busy, Drift, EmptyState, EnvConfirmation, EnvironmentBadge, PageHeader, Panel, RequestError, ResourceLink, TabCount, TableSkeleton } from '../components/Common';
import { DiffViewer } from '../components/DiffViewer';
import { snapshotsPath, useConsole } from '../context';
import { actionLabels, resourceNames } from '../types';
import type { Items, ResourceType, RollbackPreview, Snapshot } from '../types';
import { displayLogin, formatDate } from '../utils/json';

const statusLabels: Record<string, string> = { success: '已回读', deleted: '已删除', pending_reconcile: '待对账' };
const previewPath = (env: string, id: string) => snapshotsPath(env) + '/' + segment(id) + '/preview-rollback';
function filterOptions(labels: Record<string, string>) { return Object.entries(labels).map(([value, label]) => ({ label, value })); }

function useSnapshotVersions(type?: ResourceType, resourceId?: string, status?: string, q?: string) {
  const { envId } = useConsole();
  return useApi<Items<Snapshot>>(withQuery(snapshotsPath(envId), { resource_type: type, resource_id: resourceId, status, q }), Boolean(envId));
}
export function SnapshotHistoryLabel({ label, type, resourceId }: { label: string; type: ResourceType; resourceId: string }) {
  const history = useSnapshotVersions(type, resourceId);
  return <TabCount label={label} count={history.data ? history.data.items?.length ?? 0 : undefined} />;
}

export function SnapshotsPage() {
  const [params, setParams] = useSearchParams();
  const type = params.get('resource_type') || undefined;
  const id = params.get('resource_id') || undefined;
  const selected = params.get('version') ?? undefined;
  return <>
    <PageHeader title="版本快照与回滚" trail={[{ label: '配置历史与回滚' }, { label: '版本快照与回滚' }]} />
    <SnapshotHistory key={type + ':' + id} type={type as ResourceType | undefined} resourceId={id} initial={selected}
      filters onSelect={(version) => {
        setParams((current) => {
          const next = new URLSearchParams(current);
          if (version) next.set('version', version); else next.delete('version');
          return next;
        }, { replace: true });
      }}
      onFilter={(resourceType, resourceId) => {
        setParams((current) => {
          const next = new URLSearchParams(current);
          if (resourceType) next.set('resource_type', resourceType); else next.delete('resource_type');
          if (resourceId) next.set('resource_id', resourceId); else next.delete('resource_id');
          next.delete('version');
          return next;
        }, { replace: true });
      }} />
  </>;
}
export function SnapshotHistory({ type, resourceId, initial, filters = false, disableRollback, onSelect, onFilter }: {
  type?: ResourceType; resourceId?: string; initial?: string; filters?: boolean; disableRollback?: boolean;
  onSelect?: (id?: string) => void; onFilter?: (type?: string, id?: string) => void;
}) {
  const { envId, env, canWrite } = useConsole();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<string>();
  const [chosenA, setChosenA] = useState<string>();
  const [chosenB, setChosenB] = useState<string>();
  const [mode, setMode] = useState<'线上 vs 历史' | '版本 A vs B'>('线上 vs 历史');
  const [rollback, setRollback] = useState<string>();
  const query = useSnapshotVersions(type, resourceId, status, q);
  const versions = [...query.data?.items ?? []].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.version_no - a.version_no);
  const target = onSelect ? initial : chosenA ?? initial;
  const versionA = target === undefined ? versions[0] : versions.find((snapshot) => snapshot.id === target);
  const missingVersion = query.isSuccess && target !== undefined && !versionA;
  const comparable = versions.filter((snapshot) => snapshot.resource_id === versionA?.resource_id &&
    snapshot.resource_type === versionA.resource_type && snapshot.id !== versionA.id);
  const versionB = comparable.find((snapshot) => snapshot.id === chosenB) ?? comparable[0];
  const preview = useApi<RollbackPreview>(previewPath(envId, versionA?.id ?? ''), Boolean(versionA && mode === '线上 vs 历史'));
  const pickA = (id?: string) => { setRollback(undefined); setChosenA(id); setChosenB(undefined); onSelect?.(id); };
  return <div className="stack">
    <Panel><div className="toolbar spread">
      <Space wrap>
        {filters && <>
          <Select placeholder="资源类型" aria-label="资源类型" allowClear value={type} onChange={(value) => onFilter?.(value, resourceId)}
            options={filterOptions(resourceNames)} className="filter-select" />
          <Input.Search key={resourceId ?? ''} aria-label="资源 ID" placeholder="按完整资源 ID 筛选" defaultValue={resourceId}
            allowClear onSearch={(value) => onFilter?.(type, value.trim() || undefined)} />
        </>}
        <Input.Search aria-label="搜索快照" placeholder="摘要、资源或执行人" allowClear onSearch={(value) => setQ(value.trim())} />
        <Select className="filter-select" aria-label="版本状态" placeholder="版本状态" allowClear value={status} onChange={setStatus} options={filterOptions(statusLabels)} />
      </Space>
      <Button icon={<ReloadOutlined aria-hidden="true"  />} loading={query.isFetching} onClick={() => void query.refetch()}>刷新</Button>
    </div></Panel>
    {missingVersion && <Alert type="warning" showIcon message="未在当前环境找到指定版本，可能属于其他环境或已被清理" />}
    {query.isLoading ? <div className="history-layout">
      <Panel title="版本时间线"><TableSkeleton rows={4} columns={1} /></Panel>
      <Panel title="配置差异"><Busy /></Panel>
    </div> : query.error ? <RequestError error={query.error} retry={query.refetch} /> : !versions.length ? <Panel><EmptyState description="暂无匹配快照。控制台写入后会留存版本。" /></Panel> :
      <div className="history-layout">
        <Panel title={<Space><HistoryOutlined aria-hidden="true"  /> 版本时间线</Space>} extra={<Tag>{versions.length} 条</Tag>}>
          <div className="timeline-scroll"><Timeline items={versions.map((snapshot) => ({
            color: snapshot.status === 'deleted' ? 'red' : snapshot.id === versionA?.id ? 'blue' : 'gray',
            children: <button className={'version-item ' + (snapshot.id === versionA?.id ? 'selected' : '')} type="button"
              aria-pressed={snapshot.id === versionA?.id} onClick={() => pickA(snapshot.id)}>
              <span><b className="mono">v{snapshot.version_no}</b> <Tag>{actionLabels[snapshot.action] ?? snapshot.action}</Tag>
                <Tag color={snapshot.status === 'deleted' ? 'red' : snapshot.status === 'pending_reconcile' ? 'orange' : 'default'}>{statusLabels[snapshot.status] ?? snapshot.status}</Tag></span>
              <strong>{snapshot.resource_name || snapshot.resource_id}</strong>
              <small className="muted">{formatDate(snapshot.created_at)} · {displayLogin(snapshot.operator)}</small>
              {snapshot.summary && <small>{snapshot.summary}</small>}
            </button>,
          }))} /></div>
        </Panel>
        <Panel title="配置差异" extra={<EnvironmentBadge env={env} />}>
          <div className="stack">
            <div className="toolbar spread">
              <Segmented value={mode} onChange={setMode} options={['线上 vs 历史', '版本 A vs B']} />
              {canWrite && versionA && <Button disabled={disableRollback} type="primary" icon={<RollbackOutlined aria-hidden="true"  />} onClick={() => {
                setMode('线上 vs 历史'); setRollback(versionA.id);
              }}>{preview.data?.is_deleted_resource ? '恢复已删除资源' : `恢复到 v${versionA.version_no}`}</Button>}
            </div>
            {versionA && <div><Tag>{resourceNames[versionA.resource_type] ?? versionA.resource_type}</Tag>
              <ResourceLink type={versionA.resource_type} id={versionA.resource_id} />
              {versionA.source_snapshot_id && <Button size="small" type="link" onClick={() => pickA(versionA.source_snapshot_id)}>查看源快照</Button>}
            </div>}
            {mode === '版本 A vs B' ? <>
              <div className="columns two">
                <Select aria-label="版本 A" value={versionA?.id} onChange={pickA} options={versions.map((snapshot) => ({ value: snapshot.id, label: `v${snapshot.version_no} · ${snapshot.resource_name || snapshot.resource_id}` }))} />
                <Select aria-label="版本 B" placeholder="选择同资源版本 B" value={versionB?.id} onChange={setChosenB}
                  options={comparable.map((snapshot) => ({ value: snapshot.id, label: `v${snapshot.version_no} · ${formatDate(snapshot.created_at)}` }))} />
              </div>
              {versionB ? <DiffViewer before={versionA?.payload_masked} after={versionB.payload_masked}
                beforeTitle={`版本 A · v${versionA?.version_no}`} afterTitle={`版本 B · v${versionB.version_no}`} /> :
                versionA ? <EmptyState description="该资源只有一个可比较版本" /> : null}
            </> : preview.isLoading ? <Busy /> : preview.error ? <RequestError error={preview.error} retry={preview.refetch} /> : preview.data && <>
              <Drift visible={preview.data.external_drift} />
              {preview.data.is_deleted_resource && <Alert type="info" showIcon message="当前资源已删除，校验通过后可按原 ID 恢复。" />}
              <DiffViewer before={preview.data.live_masked} after={versionA?.payload_masked}
                beforeTitle="当前线上" afterTitle={`历史 v${versionA?.version_no}`} />
              <PreRollbackChecks preview={preview.data} extra={<Button size="small" onClick={() => void preview.refetch()} loading={preview.isFetching}>重新检查</Button>} />
            </>}
          </div>
        </Panel>
      </div>}
    {versionA && rollback === versionA.id && <RollbackModal key={versionA.id} snapshot={versionA}
      onClose={() => setRollback(undefined)} onRestore={(snapshot) => pickA(snapshot.id)} />}
  </div>;
}
function PreRollbackChecks({ preview, extra }: { preview: RollbackPreview; extra?: React.ReactNode }) {
  return <section className="stack"><div className="toolbar spread"><h3>回滚前四项检查</h3>{extra}</div>
    {(preview.checks ?? []).map((check) => <Alert key={check.key} showIcon
      type={check.status === 'ok' ? 'success' : check.status === 'warn' ? 'warning' : 'error'}
      message={check.title} description={check.message} />)}
  </section>;
}
function RollbackModal({ snapshot, onClose, onRestore }: { snapshot: Snapshot; onClose: () => void; onRestore: (snapshot: Snapshot) => void }) {
  const { envId, env, canWrite } = useConsole();
  const { message } = App.useApp();
  const [summary, setSummary] = useState('');
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState<unknown>();
  const [review, setReview] = useState<RollbackPreview>();
  const endpoint = previewPath(envId, snapshot.id);
  const query = useApi<RollbackPreview>(endpoint);
  const preview = review ?? query.data;
  async function restore() {
    if (!preview?.can_restore || !summary.trim() || !checked || busy || !canWrite || uncertain) return;
    setBusy(true); setError(undefined);
    let submitted = false;
    try {
      const current = await api<RollbackPreview>(endpoint);
      if (!current.can_restore || preview.live_hash !== current.live_hash || preview.is_deleted_resource !== current.is_deleted_resource ||
        preview.external_drift !== current.external_drift || preview.snapshot.payload_hash !== current.snapshot.payload_hash) {
        setReview(current); setChecked(false); return;
      }
      submitted = true;
      const result = await api<{ restored: boolean; snapshot: Snapshot }>(snapshotsPath(envId) + '/' + segment(snapshot.id) + '/rollback',
        { method: 'POST', body: { summary: summary.trim(), expected_hash: current.live_hash ?? '' } });
      await refreshEnvironment(envId);
      void message.success(`恢复成功，已生成 v${result.snapshot.version_no}`);
      onRestore(result.snapshot); onClose();
    } catch (cause) {
      setError(cause);
      if (submitted && (!(cause instanceof ApiError) || cause.status >= 500 || cause.status === 408)) {
        setUncertain(true); void refreshEnvironment(envId);
      }
    } finally { setBusy(false); }
  }
  return <Modal open title={<Space wrap>恢复资源 · v{snapshot.version_no}<EnvironmentBadge env={env} /></Space>} width={820}
    onCancel={busy ? undefined : onClose} closable={!busy} keyboard={!busy} maskClosable={false}
    footer={<Space><Button onClick={onClose} autoFocus disabled={busy}>取消</Button><Button danger type="primary" loading={busy}
      disabled={!canWrite || !preview?.can_restore || !summary.trim() || !checked || uncertain} onClick={() => void restore()}>
      {preview?.is_deleted_resource ? '确认恢复已删除资源' : '确认回滚'}</Button></Space>}>
    <div className="stack">
      {query.isLoading && <Busy />}{query.error && <RequestError error={query.error} retry={query.refetch} />}
      {error !== undefined && <RequestError error={error} />}
      {uncertain && <Alert type="warning" showIcon message="回滚结果待核，请重新检查线上与版本时间线。" />}
      {review && <Alert type="warning" showIcon message="线上状态已更新，请重新核对差异与检查结果。" />}
      {preview && <><Drift visible={preview.external_drift} />
        <PreRollbackChecks preview={preview} />
        <DiffViewer before={preview.live_masked} after={preview.snapshot.payload_masked} afterTitle={`历史 v${snapshot.version_no}`} />
      </>}
      <label className="field">回滚原因<Input.TextArea value={summary} onChange={(event) => setSummary(event.target.value)} rows={2} maxLength={500} /></label>
      <EnvConfirmation highRisk checked={checked} onChange={setChecked} />
    </div>
  </Modal>;
}
