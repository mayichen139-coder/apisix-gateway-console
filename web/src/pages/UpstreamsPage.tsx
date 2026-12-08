import { Tag } from 'antd';
import { ResourceInventory } from '../components/ResourceInventory';
import { nodesOf } from '../utils/upstream';
import { object, str } from '../utils/json';

export function UpstreamsPage() {
  return <ResourceInventory type="upstreams" title="上游管理" description="查看负载均衡、服务发现、节点权重和健康检查配置。"
    fields={[
      { title: '负载均衡', render: (_, item) => <Tag color="blue">{str(item.value.type, 'roundrobin')}</Tag> },
      { title: '协议', render: (_, item) => <code>{str(item.value.scheme, 'http')}</code> },
      { title: '节点 / 服务发现', render: (_, item) => item.value.discovery_type ?
        <><Tag>{str(item.value.discovery_type)}</Tag><code>{str(item.value.service_name)}</code></> : `${nodesOf(item.value.nodes).length} 个节点` },
      { title: '健康检查', render: (_, item) => {
        const checks = object(item.value.checks);
        return <>{checks.active && <Tag color="green">主动</Tag>}{checks.passive && <Tag color="blue">被动</Tag>}{!checks.active && !checks.passive ? '—' : null}</>;
      } },
    ]} />;
}
