import { ResourceInventory } from '../components/ResourceInventory';
import { ResourceLink } from '../components/Common';
import { listOrSingle, object, str } from '../utils/json';

export function ServicesPage() {
  return <ResourceInventory type="services" title="服务管理"
      fields={[
        { title: '默认 Upstream', render: (_, item) => item.value.upstream_id ? <ResourceLink type="upstreams" id={str(item.value.upstream_id)} /> : item.value.upstream ? '内嵌上游' : '—' },
        { title: 'Host', render: (_, item) => <code>{listOrSingle(item.value, 'hosts', 'host').join(', ') || '*'}</code> },
        { title: '公共插件', render: (_, item) => Object.keys(object(item.value.plugins)).map((name) => <span className="pill plugin-pill inherited" key={name}>{name}</span>) },
      ]} />;
}
