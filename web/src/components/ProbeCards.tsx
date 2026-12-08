import { CheckCircleOutlined, CloseCircleOutlined, WarningOutlined } from '@ant-design/icons';
import { Alert } from 'antd';
import type { Environment, Probe } from '../types';
import { formatDate } from '../utils/json';
import { EmptyState } from './Common';

export function ProbeStatus({ data }: { data?: Probe | null }) {
  const state = !data?.endpoints?.length ? 'pending' : data.consistent ? 'ok' : 'warn';
  return <span className={`pill probe-status ${state}`}>
    {state === 'warn' ? <WarningOutlined aria-hidden="true" /> : <span className="status-dot" />}
    {state === 'ok' ? '全节点插件指纹一致' : state === 'warn' ? '节点存在差异' : '待探测'}
  </span>;
}

export function ProbeCards({ data, env, showConsistency = true }: { data?: Probe | null; env?: Environment; showConsistency?: boolean }) {
  const endpoints = data?.endpoints;
  if (!endpoints?.length) return env?.endpoints.length ? <div className="probe-grid">
    {env.endpoints.map((node, index) => <div className="probe-card" key={node.url + ':' + index}>
      <div className="probe-card-heading"><strong><span className="status-dot" />{node.alias || node.url}</strong><span className="pill">待探测</span></div>
      <code title={node.url}>{node.url}</code>
    </div>)}
  </div> : <EmptyState description="暂无配置或探测结果" />;
  return <div className="stack">
    {showConsistency && data?.consistent === false && <Alert showIcon type="warning" message="节点探测结果或插件指纹存在差异" />}
    <div className="probe-grid">{endpoints.map((node, index) => {
      const reachable = node.status === 'ok';
      const latency = node.latency_ms < 1000 ? 'ok' : node.latency_ms <= 2500 ? 'warn' : 'error';
      return <div className="probe-card" key={node.url + ':' + index}>
        <div className="probe-card-heading"><strong><span className={`status-dot ${reachable ? 'live' : 'offline'}`} />{node.alias || node.url}</strong>
          <span className={`pill ${reachable ? 'ok' : 'error'}`}>
            {reachable ? <CheckCircleOutlined aria-hidden="true" /> : <CloseCircleOutlined aria-hidden="true" />}
            {reachable ? '可达' : '失败'}
          </span>
        </div>
        <code title={node.url}>{node.url}</code>
        <div className="probe-card-metrics">
          <span className={`pill latency-pill mono ${reachable ? latency : ''}`}>{reachable ? node.latency_ms + ' ms' : '—'}</span>
          <small>HTTP <b className="mono">{node.http_plugin_count ?? '—'}</b> · Stream <b className="mono">{node.stream_plugin_count ?? '—'}</b></small>
        </div>
        <div className="probe-card-footer">
          <small className="muted mono">{formatDate(node.checked_at)}</small>
          {node.plugins_hash && <small title={node.plugins_hash} className="pill fingerprint mono">{node.plugins_hash.replace(/^sha256:/, '').slice(0, 14)}</small>}
        </div>
        {node.error && <small className="text-error">{node.error}</small>}
      </div>;
    })}</div>
  </div>;
}
