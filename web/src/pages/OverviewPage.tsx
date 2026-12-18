import { HistoryOutlined, PlusOutlined, RadarChartOutlined, ReloadOutlined, WarningOutlined } from '@ant-design/icons';
import { Alert, Button, Space, Tag } from 'antd';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, envPath, useApi, usePlugins, withQuery } from '../api';
import { EnvironmentBadge, OverviewSkeleton, PageHeader, Panel, RequestError, SyncDriftButton } from '../components/Common';
import { ProbeCards } from '../components/ProbeCards';
import { useConsole } from '../context';
import { canOpenPage, detailPath, editPath, historyPath, paths } from '../navigation';
import type { Overview, OverviewIssue, Probe, ResourceType } from '../types';
import { actionLabels, resourceNames } from '../types';
import { displayLogin, formatDate } from '../utils/json';

const issueLabels: Record<OverviewIssue['kind'], string> = {
  drift: '外部漂移', broken_reference: '断链引用', missing_live: '线上缺失', pending: '待核查',
};
const issueOrder: OverviewIssue['kind'][] = ['broken_reference', 'pending', 'missing_live', 'drift'];

export function OverviewPage() {
  const { env, envId, canWrite, user } = useConsole();
  const overview = useApi<Overview>(envPath(envId) + '/overview');
  const [inventoryOpen, setInventoryOpen] = useState(false);
  const canOpen = (path: string) => canOpenPage(user, path);
  const plugins = usePlugins(envId, inventoryOpen && canOpen('/plugins'));
  const [probe, setProbe] = useState<Probe>();
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState<unknown>();
  const [showAll, setShowAll] = useState(false);
  const data = overview.data;
  const counts = data?.counts ?? {};
  const probeData = probe ?? data?.probe;
  const endpoints = probeData?.endpoints ?? [];
  const reachable = endpoints.filter(node => node.status === 'ok');
  const failedProbe = probeError !== undefined || Boolean(!probe && data?.probe_error);
  const unhealthy = endpoints.length > 0 && (reachable.length < endpoints.length || !probeData?.consistent);
  const inventory = (Object.keys(paths) as ResourceType[]).filter(type => canOpen(paths[type]));
  const issues = (data?.issues ?? []).filter(issue => canOpen(paths[issue.resource.type]))
    .sort((a, b) => issueOrder.indexOf(a.kind) - issueOrder.indexOf(b.kind));
  const unknown = (data?.unavailable_types ?? []).filter(type => canOpen(paths[type]));
  const snapshots = (data?.recent_snapshots ?? []).filter(entry => canOpen(paths[entry.resource_type]));
  const showHistory = canOpen('/snapshots');

  async function runProbe() {
    setProbing(true);
    setProbeError(undefined);
    try {
      setProbe(await api<Probe>(envPath(envId) + '/probe', { method: 'POST' }));
    } catch (error) {
      setProbeError(error);
    } finally {
      setProbing(false);
    }
  }

  return <>
    <PageHeader title="概览" description={<EnvironmentBadge env={env} />}
      actions={<Button icon={<ReloadOutlined aria-hidden />} loading={overview.isFetching}
        onClick={() => { setProbe(undefined); setProbeError(undefined); void overview.refetch(); }}>刷新</Button>} />
    {overview.isLoading ? <OverviewSkeleton /> : <div className="stack overview">
      {overview.error && <RequestError error={overview.error} retry={overview.refetch} />}
      <Panel>
        <div className="stack">
          <div className="toolbar spread">
            <Space wrap size={8}>
              <strong><RadarChartOutlined aria-hidden /> 节点连通性</strong>
              {failedProbe ? <Tag color="error">探测失败</Tag> : !endpoints.length ? <Tag>待探测</Tag> :
                <Tag color={unhealthy ? 'warning' : 'success'}>{reachable.length}/{endpoints.length} 节点可达</Tag>}
              {!failedProbe && !unhealthy && reachable.length > 0 && <span className="muted">
                最高延迟 <span className="mono">{Math.max(...reachable.map(node => node.latency_ms))} ms</span>
              </span>}
            </Space>
            <Button size="small" icon={<ReloadOutlined aria-hidden />} loading={probing} onClick={() => void runProbe()}>重新探测</Button>
          </div>
          {failedProbe && <Alert showIcon type="error" message="节点探测失败"
            description={probeError instanceof Error ? probeError.message : data?.probe_error} />}
          {unhealthy && !failedProbe && <ProbeCards data={probeData} env={env} />}
        </div>
      </Panel>
      <div className="overview-grid">
        <div className="stack">
          <Panel title={<Space><WarningOutlined aria-hidden />异常与漂移</Space>}
            extra={<Space size={6}>
              {issues.some(i => i.kind === 'drift') && <SyncDriftButton label="同步漂移基线" onSynced={() => { void overview.refetch(); }} />}
              {issues.length > 0 && <Tag color="warning">{issues.length} 项</Tag>}
            </Space>}>
            <div className="stack">
              {unknown.length > 0 && <Alert type="warning" showIcon message="部分资源未完成检查"
                description={<Space wrap>{unknown.map(type => <Link key={type}
                  to={withQuery(paths[type], { env: envId })}>{resourceNames[type]}</Link>)}</Space>} />}
              {(showAll ? issues : issues.slice(0, 5)).map(issue => {
                const { resource, target } = issue;
                const version = historyPath(resource.type, resource.id, envId, issue.version);
                const workbench = detailPath(resource.type, resource.id, envId);
                const to = issue.kind === 'pending' || issue.kind === 'missing_live' ? (showHistory ? version : withQuery(paths[resource.type], { env: envId })) : workbench;
                return <div className="overview-row" key={JSON.stringify([issue.kind, resource.type, resource.id, target?.type, target?.id, issue.version])}>
                  <div>
                    <Space size={5} wrap><Tag color={issue.kind === 'broken_reference' ? 'error' : 'warning'}>{issueLabels[issue.kind]}</Tag>
                      <Link to={to}>{resource.name || resource.id}</Link></Space>
                    <small className="table-meta">{resourceNames[resource.type]}{target && <> · 缺少 {resourceNames[target.type]} <code>{target.id}</code></>}</small>
                  </div>
                </div>;
              })}
              {issues.length > 5 && <Button size="small" onClick={() => setShowAll(!showAll)}>{showAll ? '收起' : '查看全部异常'}</Button>}
              {data && !overview.error && !issues.length && !unknown.length && <span className="muted">未发现异常或外部漂移</span>}
            </div>
          </Panel>
          <Panel title="快捷操作"><Space wrap>
            {canWrite && canOpen(paths.routes) && <Link className="ant-btn ant-btn-primary" to={editPath('routes', envId)}><PlusOutlined aria-hidden /> 新建路由</Link>}
            {canOpen('/simulator') && <Link className="ant-btn" to={withQuery('/simulator', { env: envId })}>本地匹配模拟</Link>}
            {showHistory && <Link className="ant-btn" to={historyPath(undefined, undefined, envId)}>版本快照与回滚</Link>}
            {canOpen('/settings/environments') && <Link className="ant-btn" to={withQuery('/settings/environments', { env: envId })}>环境管理</Link>}
          </Space></Panel>
        </div>
        {showHistory && <Panel title={<Space><HistoryOutlined aria-hidden />近期变更</Space>}
          extra={<Link to={historyPath(undefined, undefined, envId)}>全部版本</Link>}>
          <div className="stack">
            {snapshots.slice(0, 4).map(entry => <div className="overview-row" key={entry.id}>
              <div>
                <Space size={5} wrap><Tag>{actionLabels[entry.action] ?? entry.action}</Tag>
                  <strong>{entry.resource_name || entry.resource_id} · v{entry.version_no}</strong></Space>
                <small className="table-meta"><time dateTime={entry.created_at}>{formatDate(entry.created_at)}</time> · {displayLogin(entry.operator)}</small>
                {entry.summary && <small className="table-meta">{entry.summary}</small>}
              </div>
              <Link to={historyPath(entry.resource_type, entry.resource_id, envId, entry.id)}>{canWrite ? '查看差异与回滚' : '查看版本'}</Link>
            </div>)}
            {!snapshots.length && <span className="muted">暂无变更记录</span>}
          </div>
        </Panel>}
      </div>
      <Panel>
        <details onToggle={event => setInventoryOpen(event.currentTarget.open)}>
          <summary>资源与插件统计</summary>
          <div className="stack overview-inventory">
            <div className="overview-counts">
              {inventory.map(type => <Link className="resource-shortcut" key={type} to={withQuery(paths[type], { env: envId })}>
                <span>{resourceNames[type]}</span><strong className="mono">{counts[type] ?? '—'}</strong>
              </Link>)}
            </div>
            {canOpen('/plugins') && <div className="stack">
              <Space wrap><Link to={withQuery('/plugins', { env: envId })}>插件目录</Link><span className="muted">
                HTTP {reachable.length ? data?.loaded_http_plugins ?? '—' : '—'} · Stream {reachable.length ? data?.loaded_stream_plugins ?? '—' : '—'}</span></Space>
              {plugins.error && <RequestError error={plugins.error} retry={plugins.refetch} />}
              <Space wrap>{[...(plugins.data?.items ?? [])].filter(plugin => (plugin.bound_count ?? 0) > 0)
                .sort((a, b) => (b.bound_count ?? 0) - (a.bound_count ?? 0)).slice(0, 7).map(plugin => <Link className="pill"
                  key={plugin.subsystem + ':' + plugin.name} to={withQuery('/plugins', { env: envId, name: plugin.name, subsystem: plugin.subsystem })}>
                  {plugin.name} <strong className="mono">{plugin.bound_count}</strong>
                </Link>)}</Space>
            </div>}
          </div>
        </details>
      </Panel>
    </div>}
  </>;
}
