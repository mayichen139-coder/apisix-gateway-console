import { Progress, Tag } from 'antd';
import type { Json } from '../types';
import { address, nodesOf, weightPercentages } from '../utils/upstream';
import { EmptyState } from './Common';

export function NodeWeights({ value }: { value?: Json }) {
  const nodes = weightPercentages(nodesOf(value));
  return nodes.length ? <div className="stack weights">{nodes.map((node) => {
    const name = address(node.host, node.port) || '待填写节点';
    return <div className="weight-row" key={node.key}>
      <div className="toolbar spread"><span><code>{name}</code> <Tag className="mono">P {node.priority}</Tag></span>
        <small className="muted">权重 <b className="mono">{node.weight ?? '—'}</b></small></div>
      <Progress size="small" percent={Math.max(0, Math.min(100, node.percent))} aria-label={`${name} 的同优先级权重比例`}
        trailColor="var(--bg-subtle)" strokeColor={{ '0%': '#2563eb', '100%': '#0891b2' }} />
    </div>;
  })}</div> : <EmptyState description="暂无静态节点" />;
}
