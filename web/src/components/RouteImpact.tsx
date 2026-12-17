import { Alert, Button, Space, Table, Tag } from 'antd';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { resourceReadPath, useApi } from '../api';
import { useConsole } from '../context';
import { detailPath } from '../navigation';
import type { JsonObject, Reference, ResourceList } from '../types';
import { analyzeImpact } from '../utils/impact';
import type { ParentType, Relation } from '../utils/impact';
import { resolveRouteInheritance } from '../utils/inheritance';
import type { EffectivePlugin } from '../utils/inheritance';
import { label, str } from '../utils/json';
import { References, ResourceLink, TableSkeleton } from './Common';
import { ServicePluginDiffModal } from './ServicePluginDiffModal';

const colors: Record<Relation, string> = { 直接引用: 'blue', 继承生效: 'green', 本地覆写: 'orange', 公共配置覆写: 'purple', 来源未知: 'red' };
export function RouteImpact({ type, id, before, after, refs, review }: {
  type: ParentType; id: string; before: JsonObject; after: JsonObject; refs?: Reference[] | null; review?: boolean;
}) {
  const { envId } = useConsole();
  const routes = useApi<ResourceList>(resourceReadPath(envId, 'routes'), true, 0);
  const services = useApi<ResourceList>(resourceReadPath(envId, 'services'), type === 'upstreams', 0);
  const configs = useApi<ResourceList>(resourceReadPath(envId, 'plugin_configs'), type === 'services', 0);
  const [compare, setCompare] = useState<EffectivePlugin>();
  const queries = [routes, type === 'services' ? configs : services];
  const rows = useMemo(() => analyzeImpact(type, id, before, after, routes.data?.items ?? [],
    services.data?.items ?? [], configs.data?.items ?? []), [type, id, before, after, routes.data, services.data, configs.data]);
  if (queries.some(q => q.error)) return <div className="stack">
    <Alert type="warning" showIcon message="路由影响未知" action={<Button onClick={() => queries.forEach(q => void q.refetch())}>重试</Button>} />
    <References refs={refs} /></div>;
  if (queries.some(q => q.isFetching)) return <TableSkeleton columns={3} />;
  const others = (refs ?? []).filter(ref => ref.type !== 'routes' || !rows.some(r => r.route.id === ref.id));
  const changed = review || rows.some(row => row.fields.some(f => f.changed));
  return <div className="stack">
    {!!others.length && <References refs={others} />}
    <Table size="small" rowKey={row => row.route.id} tableLayout="fixed" dataSource={rows} locale={{ emptyText: '暂无关联路由' }}
      pagination={{ pageSize: 10, hideOnSinglePage: true }} columns={[
        { title: 'HTTP 路由', width: '25%', render: (_, { route }) => <div>
          <Link to={detailPath('routes', route.id, envId, { section: 'forward' })}>{label(route)}</Link>
          <small className="table-meta mono">{route.id}</small>
          {route.value.status === 0 && <Tag>停用</Tag>}
          {type === 'upstreams' && !!route.value.service_id && <ResourceLink type="services" id={str(route.value.service_id)} />}
        </div> },
        { title: '配置来源', render: (_, { route, fields }) => <Space wrap size={4}>{fields.map(f => {
          const section = f.plugin ? 'plugins' : f.name === 'hosts' ? 'match' : 'forward';
          const plugin = f.relation === '本地覆写' && f.plugin && !review ?
            resolveRouteInheritance(route.value, [{ ...after, id }], [], configs.data?.items ?? []).plugins.find(p => p.name === f.plugin) : undefined;
          return <span key={(f.plugin ? 'plugin:' : '') + f.name}>
            <Link to={detailPath('routes', route.id, envId, { section, plugin: f.plugin })}>
              <Tag color={colors[f.relation]}>{f.name} · {f.relation}</Tag>
            </Link>
            {plugin?.baseline && <Button size="small" type="link" onClick={() => setCompare(plugin)}>对比</Button>}
          </span>;
        })}</Space> },
        ...(changed ? [{ title: '本次影响', width: '25%', render: (_: unknown, { fields, route }: typeof rows[number]) => {
          const changes = fields.filter(f => f.changed);
          const affected = changes.filter(f => f.relation === '直接引用' || f.relation === '继承生效');
          return <>{route.value.status === 0 ? '已停用' : affected.length ? affected.map(f => f.name).join('、') :
            changes.some(f => f.relation === '来源未知') ? '未知' : changes.length ? '已覆写，不受影响' : '无运行时变更'}</>;
        } }] : []),
      ]} />
    <ServicePluginDiffModal plugin={compare} onClose={() => setCompare(undefined)} />
  </div>;
}
