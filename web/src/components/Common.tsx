import { ArrowLeftOutlined, CheckCircleOutlined, CopyOutlined, ReloadOutlined, SyncOutlined, WarningOutlined } from '@ant-design/icons';
import { Alert, App, Button, Card, Empty, Result, Skeleton, Space, Tag, Tooltip } from 'antd';
import { useId, useState } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError, envPath, refreshEnvironment, withQuery } from '../api';
import { BreadcrumbBar } from './BreadcrumbBar';
import type { Crumb } from './BreadcrumbBar';
import { useConsole } from '../context';
import { detailPath, paths } from '../navigation';
import type { Environment, Json, Reference, ResourceItem, ResourceType } from '../types';
import { resourceNames } from '../types';
import { errorText, formatDate, pretty } from '../utils/json';
import type { EffectivePlugin, ResolvedRoute } from '../utils/inheritance';

export function GatewayLogo({ size = 31 }: { size?: number }) {
  const gradId = useId();
  return <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id={gradId} x1="2" y1="2" x2="30" y2="30" gradientUnits="userSpaceOnUse">
        <stop stopColor="#3B82F6" />
        <stop offset="1" stopColor="#1D4ED8" />
      </linearGradient>
    </defs>
    <rect width="32" height="32" rx="8" fill={`url(#${gradId})`} />
    <rect x="0.6" y="0.6" width="30.8" height="30.8" rx="7.4" stroke="#FFFFFF" strokeOpacity="0.18" strokeWidth="1.2" />
    <path d="M8.5 11.4L16 6.2L23.5 11.4" stroke="#FFFFFF" strokeOpacity="0.9" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M8.5 20.6L16 25.8L23.5 20.6" stroke="#FFFFFF" strokeOpacity="0.9" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M6.2 16H14.2M14.2 16L19.8 12H24.2M14.2 16L19.8 20H24.2" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    <circle cx="14.2" cy="16" r="2.6" fill="#38BDF8" stroke="#FFFFFF" strokeWidth="1.5" />
    <circle cx="24.4" cy="12" r="1.7" fill="#7DD3FC" />
    <circle cx="24.4" cy="20" r="1.7" fill="#FFFFFF" />
  </svg>;
}
export function Brand() {
  return <span className="brand"><span className="brand-mark"><GatewayLogo size={31} /></span>
    <span className="brand-name">APISIX Gateway Console</span><span className="brand-version mono">3.15.0</span></span>;
}
export function EnvironmentBadge({ env }: { env?: Environment }) {
  return env ? <span className={'pill env-pill ' + env.env_type}><span className="status-dot" />{env.name}</span> : null;
}
export function PageHeader({ title, description, actions, trail, back }: {
  title: string; description?: ReactNode; actions?: ReactNode; trail?: Crumb[]; back?: string;
}) {
  return <>
    <BreadcrumbBar trail={trail ?? [{ label: title }]} back={back} />
    <div className="page-heading"><div><h1>{title}</h1>{description && <div className="muted">{description}</div>}</div>
      {actions && <Space wrap className="heading-actions">{actions}</Space>}</div>
  </>;
}
export function Panel({ className = '', children, ...props }: ComponentProps<typeof Card>) {
  return <Card size="small" className={'panel ' + className} {...props}>{children}</Card>;
}
export function Busy() {
  return <div className="skeleton-content" role="status" aria-label="加载中"><Skeleton active paragraph={{ rows: 3 }} /></div>;
}
export function TableSkeleton({ rows = 6, columns = 4 }: { rows?: number; columns?: number }) {
  return <div className="skeleton-table" role="status" aria-label="正在加载表格">
    {Array.from({ length: rows + 1 }, (_, row) => <div className="skeleton-table-row" key={row}
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
      {Array.from({ length: columns }, (_, column) => <Skeleton.Input key={column} active size="small" />)}
    </div>)}
  </div>;
}
export function OverviewSkeleton() {
  return <div className="stack overview" role="status" aria-label="正在加载概览">
    <Panel><Skeleton.Input size="small" active /></Panel>
    <div className="overview-grid">
      <div className="stack">
        <Panel><Skeleton active paragraph={{ rows: 2 }} /></Panel>
        <Panel><Skeleton.Input size="small" active /></Panel>
      </div>
      <Panel><Skeleton active paragraph={{ rows: 5 }} /></Panel>
    </div>
  </div>;
}
export function DetailSkeleton({ editor = false }: { editor?: boolean }) {
  return editor ? <div className="editor-layout" role="status" aria-label="正在加载编辑器">
    <div className="stack"><Panel><Skeleton active paragraph={{ rows: 5 }} /></Panel><Panel><Skeleton active paragraph={{ rows: 4 }} /></Panel></div>
    <aside className="editor-rail stack"><Panel><Skeleton active paragraph={{ rows: 5 }} /></Panel></aside>
  </div> : <div className="stack" role="status" aria-label="正在加载详情">
    <Panel className="hero"><div className="metrics-strip">
      {Array.from({ length: 5 }, (_, i) => <div className="metric" key={i}><Skeleton active paragraph={{ rows: 1 }} /></div>)}
    </div></Panel>
    <div className="skeleton-tabs">{Array.from({ length: 4 }, (_, i) => <Skeleton.Input key={i} size="small" active />)}</div>
    <Panel><div className="columns three">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} active paragraph={{ rows: 2 }} />)}</div></Panel>
    <Panel><Skeleton active paragraph={{ rows: 4 }} /></Panel>
  </div>;
}
export function ResourcePageState({ type, id, editor = false, cloning = false, loading, error, retry }: {
  type: 'routes' | 'services' | 'upstreams'; id: string; editor?: boolean; cloning?: boolean;
  loading?: boolean; error?: unknown; retry: () => unknown;
}) {
  const { env, envId } = useConsole();
  const name = resourceNames[type];
  const back = withQuery(paths[type], { env: envId });
  const missing = error instanceof ApiError && error.status === 404;
  const title = editor ? `${cloning ? '克隆' : '编辑'} ${type === 'upstreams' ? '上游' : name}` : `${name}详情`;
  return <>
    <PageHeader title={title} back={loading ? back : undefined}
      trail={[{ label: type === 'routes' ? '路由管理' : '服务与上游' }, { label: name, to: back }, { label: id },
        ...(editor ? [{ label: cloning ? '克隆' : '编辑' }] : [])]}
      description={<Space wrap>{id && <ResourceId id={id} />}<EnvironmentBadge env={env} /></Space>} />
    {loading ? <DetailSkeleton editor={editor} /> : <Panel className="resource-result">
      <Result status={missing ? '404' : 'error'} title={missing ? '资源未找到' : '暂时无法读取资源'}
        subTitle={missing ? '当前环境中找不到此资源。请核对资源 ID 或切换环境后重试。' : errorText(error)}
        extra={<Space wrap>
          <Link className="ant-btn" to={back}><ArrowLeftOutlined aria-hidden="true" /> 返回列表</Link>
          <Button type="primary" icon={<ReloadOutlined aria-hidden="true" />} onClick={() => void retry()}>重试</Button>
        </Space>} />
    </Panel>}
  </>;
}
export function ResourceId({ id }: { id: string }) {
  const { message } = App.useApp();
  return <Tooltip title="复制资源 ID"><button type="button" className="resource-id" aria-label={`复制资源 ID ${id}`}
    onClick={async () => {
      try { await navigator.clipboard.writeText(id); void message.success('已复制资源 ID'); }
      catch (error) { void message.error(errorText(error)); }
    }}><span className="id-label">ID</span><code>{id}</code><CopyOutlined aria-hidden="true" /></button></Tooltip>;
}
export function TabCount({ label, count }: { label: string; count?: number }) {
  return <span className="tab-label">{label}{count !== undefined && <span className="count-badge mono">{count}</span>}</span>;
}
export function StepTitle({ step, children }: { step: number; children: ReactNode }) {
  return <span className="step-title"><span className="step-number mono">{String(step).padStart(2, '0')}</span>{children}</span>;
}
export function ValidationPill({ issues, pending = false }: { issues: number; pending?: boolean }) {
  return <span role="status" className={`pill validation-pill ${issues ? 'error' : pending ? '' : 'ok'}`}>
    <span className="status-dot" />{issues ? `${issues} 项待修复` : pending ? '预检中' : '预检通过'}
  </span>;
}
export function EditorActions({ dirty, env, back, children }: { dirty: boolean; env?: Environment; back: string; children: ReactNode }) {
  return <div className="editor-actions">
    <div className="editor-action-state"><EnvironmentBadge env={env} />
      {dirty && <span className="dirty-indicator" role="status"><span className="status-dot" />有未保存修改</span>}
    </div>
    <div className="editor-action-controls"><Link className="ant-btn" to={back}>取消返回</Link>{children}</div>
  </div>;
}
export function RequestError({ error, retry }: { error: unknown; retry?: () => unknown }) {
  return <Alert showIcon type="error" message={errorText(error)}
    action={retry && <Button size="small" onClick={() => void retry()}>重试</Button>} />;
}
export function Drift({ visible, action }: { visible?: boolean; action?: ReactNode }) {
  return visible ? <Alert showIcon type="warning" message="线上配置存在外部变更，请核对后再操作" action={action} /> : null;
}
export function SyncDriftButton({ resourceType, resourceId, types, disabled, label = '同步为当前基线', onSynced }: {
  resourceType?: ResourceType; resourceId?: string; types?: ResourceType[]; disabled?: boolean; label?: string; onSynced?: () => void;
}) {
  const { envId, canWrite } = useConsole();
  const { message } = App.useApp();
  const [busy, setBusy] = useState(false);
  if (!canWrite || !envId) return null;
  async function sync() {
    setBusy(true);
    try {
      const res = await api<{ synced: { resource_id: string; version_no: number }[]; skipped: number }>(envPath(envId) + '/sync-drift', {
        method: 'POST',
        body: { resource_type: resourceType, resource_id: resourceId, types },
      });
      await refreshEnvironment(envId);
      const count = res.synced?.length ?? 0;
      if (count > 0) void message.success(resourceId ? `已同步线上配置为新基线 v${res.synced[0].version_no}` : `已同步 ${count} 项漂移配置为新基线`);
      else void message.info('当前线上配置与最新基线已一致');
      onSynced?.();
    } catch (error) {
      void message.error(errorText(error));
    } finally {
      setBusy(false);
    }
  }
  return <Button size="small" icon={<SyncOutlined aria-hidden="true" />} loading={busy} disabled={disabled} onClick={() => void sync()}>{label}</Button>;
}
export function EmptyState({ description = '暂无数据' }: { description?: string }) {
  return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={description} />;
}
export function JsonCode({ value, copy = false }: { value?: Json; copy?: boolean; redact?: boolean }) {
  const { message } = App.useApp();
  const content = pretty(value);
  return <div className="code-wrap">{copy && <Button size="small" className="copy-code" icon={<CopyOutlined aria-hidden="true"  />} onClick={async () => {
    try { await navigator.clipboard.writeText(content); void message.success('已复制'); }
    catch (error) { void message.error(errorText(error)); }
  }}>复制</Button>}<pre className="code-block"><code>{content}</code></pre></div>;
}
export function ResourceLink({ type, id, children }: { type: ResourceType; id?: string; children?: ReactNode }) {
  const { envId } = useConsole();
  return id ? <Link to={detailPath(type, id, envId)}>{children ?? id}</Link> : <span className="muted">—</span>;
}
export function References({ refs }: { refs?: Reference[] | null }) {
  return refs?.length ? <div className="ref-list">{refs.map((ref, index) => <div key={ref.type + ':' + ref.id + ':' + index}>
    <Tag>{resourceNames[ref.type] ?? ref.type}</Tag><ResourceLink type={ref.type} id={ref.id}>{ref.name || ref.id}</ResourceLink>
    {ref.note && <small className="muted"> {ref.note}</small>}
  </div>)}</div> : <span className="muted">暂无关联引用</span>;
}
export function SourceBadge({ source, children }: { source: string; children: ReactNode }) {
  return <span className={'pill source ' + source}>{children}</span>;
}
export function UpstreamLink({ upstream }: { upstream: ResolvedRoute['upstream'] }) {
  return <Space size={6} wrap>
    {upstream.id ? <ResourceLink type="upstreams" id={upstream.id}>{upstream.obj?.name as string || upstream.id}</ResourceLink>
      : upstream.isInline ? <span className="mono">内嵌 Upstream</span> : <span className="muted">—</span>}
    <SourceBadge source={upstream.sourceType}>{upstream.sourceLabel}</SourceBadge>
  </Space>;
}
export function PluginPill({ plugin }: { plugin: EffectivePlugin }) {
  return <span className={'pill plugin-pill ' + plugin.sourceType + (plugin.isCustom ? ' custom' : '')} title={plugin.sourceLabel}>
    {plugin.name}{plugin.disabled ? ' · 停用' : plugin.loaded === false ? ' · 未加载' : ''}
  </span>;
}
export function PluginChain({ plugins, compact = false, compare }: {
  plugins: EffectivePlugin[]; compact?: boolean; compare?: (plugin: EffectivePlugin) => void;
}) {
  if (!plugins.length) return <EmptyState description="暂无插件配置" />;
  return <div className="plugin-chain">{plugins.map((plugin, index) => {
    const head = <><span className="chain-index mono">{index + 1}</span><PluginPill plugin={plugin} />
      <SourceBadge source={plugin.sourceType}>{plugin.sourceLabel}</SourceBadge><span className="chain-priority mono">P {plugin.priority}</span></>;
    return compact ? <div className="chain-row" key={plugin.name}>{head}</div> :
      <details className="chain-card" key={plugin.name} open={index === 0}>
        <summary className="chain-row">{head}</summary>
        <div className="stack"><Space wrap>{(plugin.phases ?? []).map((phase) => <Tag key={phase}>{phase}</Tag>)}
          {compare && plugin.sourceType === 'overridden' && <Button className="warning-outline" size="small" onClick={() => compare(plugin)}>
            对比基线</Button>}
        </Space><JsonCode value={plugin.effectiveCfg} /></div>
      </details>;
  })}</div>;
}
export function EnvConfirmation({ highRisk, checked, onChange }: { highRisk?: boolean; checked: boolean; onChange: (value: boolean) => void }) {
  const { env } = useConsole();
  if (!highRisk && env?.env_type !== 'prod') return null;
  return <label className="risk-checkbox"><input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
    <WarningOutlined aria-hidden="true"  /> 我已核对目标环境、变更差异及影响范围，确认执行此操作。</label>;
}
export function CheckResult({ verified, children }: { verified: boolean; children: ReactNode }) {
  return <span className={verified ? 'text-ok' : 'text-warn'}>{verified ? <CheckCircleOutlined aria-hidden="true"  /> : <WarningOutlined aria-hidden="true"  />} {children}</span>;
}

export function Metric({ title, children }: { title: string; children: ReactNode }) {
  return <div className="metric"><small>{title}</small><div>{children}</div></div>;
}

export function LastOperatorCell({ item }: { item: ResourceItem }) {
  const name = item.last_operator_name;
  const opId = item.last_operator_id;
  const operatedAt = item.last_operated_at;
  const fallbackAt = item.value.update_time;
  const shortId = opId && opId.length > 12 ? opId.slice(0, 8) + '…' : opId;
  if (!name && !opId) {
    return <div className="last-op-cell">
      <span className="muted">—</span>
      {Boolean(fallbackAt) && <small className="table-meta mono">{formatDate(fallbackAt)}</small>}
    </div>;
  }
  return <div className="last-op-cell">
    <div className="last-op-actor">
      <span className="last-op-name">{name || opId}</span>
      {opId && opId !== name && <Tooltip title={`操作人 ID: ${opId}`}>
        <code className="last-op-id">#{shortId}</code>
      </Tooltip>}
    </div>
    <small className="table-meta mono">{formatDate(operatedAt ?? fallbackAt)}</small>
  </div>;
}
