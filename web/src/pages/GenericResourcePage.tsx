import { DeleteOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Input, Space, Table, Tag } from 'antd';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useResources } from '../api';
import { LastOperatorCell, PageHeader, Panel, RequestError, TableSkeleton } from '../components/Common';
import { MutationConfirmModal } from '../components/MutationConfirmModal';
import type { ResourceChange } from '../components/MutationConfirmModal';
import { ResourceJsonDrawer } from '../components/ResourceJsonDrawer';
import { useConsole } from '../context';
import { historyPath } from '../navigation';
import type { NativeType, ResourceItem } from '../types';
import { resourceNames } from '../types';
import { label, object, str, strings } from '../utils/json';

const groups: Partial<Record<NativeType, string>> = {
  stream_routes: '路由管理', protos: '服务与上游', consumers: '消费者', consumer_groups: '消费者',
  global_rules: '插件与公共配置', plugin_configs: '插件与公共配置', plugin_metadata: '插件与公共配置',
  ssls: '证书与密钥', secrets: '证书与密钥',
};
export function GenericResourcePage({ type }: { type: NativeType }) {
  const { envId, env, canWrite } = useConsole();
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState('');
  const [mutation, setMutation] = useState<ResourceChange>();
  const query = useResources(envId, type);
  const title = resourceNames[type];
  const items = (query.data?.items ?? []).filter((item) => [item.id, label(item), str(item.value.desc), item.last_operator_name ?? '', item.last_operator_id ?? '', ...strings(item.value.snis)]
    .join(' ').toLowerCase().includes(filter.trim().toLowerCase()));
  function view(id?: string, edit = false) {
    const next = new URLSearchParams(params);
    next.set('env', envId);
    next.delete('credential');
    next.delete('create');
    if (edit) next.set('edit', 'all'); else next.delete('edit');
    if (!id && edit) next.set('create', 'item');
    if (id) next.set('item', id); else next.delete('item');
    setParams(next, { replace: true });
  }
  const ports = env?.stream_ports || '9100';
  const mismatch = (query.data?.items ?? []).filter((item) => item.value.server_port && !ports.split(/[^0-9]+/).includes(str(item.value.server_port)));
  return <>
    <PageHeader title={title} trail={[{ label: groups[type] ?? '资源管理' }, { label: title }]}
      actions={<><Button icon={<ReloadOutlined aria-hidden="true"  />} loading={query.isFetching} onClick={() => void query.refetch()}>刷新</Button>
        {canWrite && <Button type="primary" icon={<PlusOutlined aria-hidden="true"  />} onClick={() => view(undefined, true)}>新建</Button>}</>} />
    <div className="stack">
      {type === 'stream_routes' && mismatch.length > 0 && <Alert type="warning" showIcon
        message={`当前有 ${mismatch.length} 条 Stream 路由的端口不在环境监听端口（${ports}）中`} />}
      {(type === 'global_rules' || type === 'plugin_metadata') && <Alert showIcon type="error" message={type === 'global_rules' ?
        '高风险资源 · 全局规则影响所有匹配请求' : '高风险资源 · 插件元数据可影响同名插件的所有实例'} />}
      <Panel><div className="stack">
        <div className="toolbar spread"><Input className="filter-search" aria-label={'搜索' + title} placeholder="名称、ID 或描述"
          value={filter} allowClear onChange={(event) => setFilter(event.target.value)} /><span className="muted">{items.length} / {query.data?.total ?? 0} 项</span></div>
        {query.error && <RequestError error={query.error} retry={query.refetch} />}
        {query.isLoading ? <TableSkeleton columns={5} /> : <Table<ResourceItem> size="small" rowKey="id" dataSource={items} scroll={{ x: 920 }} columns={[
          { title: '名称 / ID', render: (_, item) => <><Button className="link-compact" type="link" onClick={() => view(item.id)}>{label(item)}</Button>
            <small className="table-meta mono">{item.id}</small>{item.external_drift && <Tag color="warning">漂移</Tag>}</> },
          { title: '配置摘要', render: (_, item) => {
            const plugins = Object.keys(object(item.value.plugins));
            if (type === 'stream_routes') return <Space wrap><Tag color={mismatch.includes(item) ? 'orange' : 'blue'}>端口 {str(item.value.server_port, '任意')}</Tag>
              <code>{str(item.value.upstream_id, item.value.upstream ? '内嵌上游' : '—')}</code></Space>;
            if (type === 'ssls') return strings(item.value.snis).join(', ') || str(item.value.sni, '—');
            if (type === 'secrets') return <Tag>{item.id.split('/')[0]}</Tag>;
            if (plugins.length) return <Space size={4} wrap>{plugins.map((plugin) => <Tag key={plugin}>{plugin}</Tag>)}</Space>;
            return str(item.value.desc || item.value.group_id, '—');
          } },
          { title: '最后操作人 / 时间', width: 168, render: (_, item) => <LastOperatorCell item={item} /> },
          { title: '操作', fixed: 'right', width: canWrite ? 210 : 94, render: (_, item) => <div className="resource-actions">
            <Button size="small" type="link" onClick={() => view(item.id)}>详情</Button>
            {canWrite && <Button size="small" type="link" onClick={() => view(item.id, true)}>编辑</Button>}
            <Link to={historyPath(type, item.id, envId)}>历史</Link>
            {canWrite && <Button size="small" type="text" danger icon={<DeleteOutlined aria-hidden="true" />}
              onClick={() => setMutation({ type, id: item.id, hash: item.hash, method: 'DELETE', value: item.value })}>删除</Button>}
          </div> },
        ]} />}
      </div></Panel>
    </div>
    <ResourceJsonDrawer type={type} onClose={() => view()} />
    <MutationConfirmModal change={mutation} onClose={() => setMutation(undefined)} onDone={({ deleted }) => {
      if (deleted && params.get('item') === mutation?.id) view();
    }} />
  </>;
}
