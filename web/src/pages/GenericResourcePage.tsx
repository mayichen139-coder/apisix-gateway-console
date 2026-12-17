import { DeleteOutlined, EditOutlined, EyeOutlined, HistoryOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Drawer, Input, Space, Table, Tag } from 'antd';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { credentialsPath, useApi, useResource, useResources } from '../api';
import { Busy, Drift, EnvironmentBadge, JsonCode, LastOperatorCell, PageHeader, Panel, References, RequestError, TableSkeleton } from '../components/Common';
import { MutationConfirmModal } from '../components/MutationConfirmModal';
import type { ResourceChange } from '../components/MutationConfirmModal';
import { ResourceJsonDrawer } from '../components/ResourceJsonDrawer';
import { useConsole } from '../context';
import { historyPath } from '../navigation';
import type { Items, NativeType, ResourceItem } from '../types';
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
  const [editor, setEditor] = useState<string | null | undefined>(() =>
    canWrite && params.get('edit') === 'all' ? params.get('item') ?? undefined : undefined);
  const [showCredentials, setShowCredentials] = useState<string>();
  const [change, setChange] = useState<ResourceChange>();
  const [deleteId, setDeleteId] = useState<string>();
  const detailId = deleteId ?? (editor ?? params.get('item') ?? '');
  const query = useResources(envId, type);
  const detail = useResource(envId, type, detailId, Boolean(detailId));
  const title = resourceNames[type];
  const items = (query.data?.items ?? []).filter((item) => [item.id, label(item), str(item.value.desc), item.last_operator_name ?? '', item.last_operator_id ?? '', ...strings(item.value.snis)]
    .join(' ').toLowerCase().includes(filter.trim().toLowerCase()));
  function view(id?: string) {
    const next = new URLSearchParams(params);
    next.set('env', envId);
    next.delete('edit');
    if (id) next.set('item', id); else next.delete('item');
    setParams(next, { replace: true });
  }
  const ports = env?.stream_ports || '9100';
  const mismatch = (query.data?.items ?? []).filter((item) => item.value.server_port && !ports.split(/[^0-9]+/).includes(str(item.value.server_port)));
  return <>
    <PageHeader title={title} trail={[{ label: groups[type] ?? '资源管理' }, { label: title }]}
      actions={<><Button icon={<ReloadOutlined aria-hidden="true"  />} loading={query.isFetching} onClick={() => void query.refetch()}>刷新</Button>
        {canWrite && <Button type="primary" icon={<PlusOutlined aria-hidden="true"  />} onClick={() => setEditor(null)}>新建</Button>}</>} />
    <div className="stack">
      {type === 'stream_routes' && mismatch.length > 0 && <Alert type="warning" showIcon
        message={`当前有 ${mismatch.length} 条 Stream 路由的端口不在环境监听端口（${ports}）中`} />}
      {(type === 'global_rules' || type === 'plugin_metadata') && <Alert showIcon type="error" message={type === 'global_rules' ?
        '高风险资源 · 全局规则影响所有匹配请求' : '高风险资源 · 插件元数据可影响同名插件的所有实例'} />}
      <Panel><div className="stack">
        <div className="toolbar spread"><Input className="filter-search" aria-label={'搜索' + title} placeholder="名称、ID 或描述"
          value={filter} allowClear onChange={(event) => setFilter(event.target.value)} /><span className="muted">{items.length} / {query.data?.total ?? 0} 项</span></div>
        {query.error && <RequestError error={query.error} retry={query.refetch} />}
        {query.isLoading ? <TableSkeleton columns={5} /> : <Table<ResourceItem> size="small" rowKey="id" dataSource={items} scroll={{ x: 860 }} columns={[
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
          { title: '引用', render: (_, item) => item.ref_count ?? '—' },
          { title: '最后操作人 / 时间', width: 168, render: (_, item) => <LastOperatorCell item={item} /> },
          { title: '操作', fixed: 'right', width: canWrite ? 244 : 146, render: (_, item) => <Space wrap size={6}>
            <Button size="small" type="text" icon={<EyeOutlined aria-hidden="true"  />} onClick={() => view(item.id)}>详情</Button>
            {type === 'consumers' && <Button size="small" onClick={() => setShowCredentials(str(item.value.username, item.id))}>凭证</Button>}
            <Link to={historyPath(type, item.id, envId)}><HistoryOutlined aria-hidden="true"  /> 历史</Link>
            {canWrite && <><Button size="small" type="text" icon={<EditOutlined aria-hidden="true"  />} onClick={() => setEditor(item.id)}>编辑</Button>
              <Button size="small" type="text" danger icon={<DeleteOutlined aria-hidden="true"  />} onClick={() => setDeleteId(item.id)}>删除</Button></>}
          </Space> },
        ]} />}
      </div></Panel>
    </div>
    <Drawer open={Boolean(params.get('item')) && editor === undefined && !deleteId} title={<Space wrap>{title} · 资源详情<EnvironmentBadge env={env} /></Space>}
      width={600} onClose={() => view()} destroyOnHidden>
      {detail.isLoading ? <Busy /> : detail.error ? <RequestError error={detail.error} retry={detail.refetch} /> : detail.data &&
        <div className="stack"><h2>{label(detail.data)}</h2><Drift visible={detail.data.external_drift} /><References refs={detail.data.references} />
          <JsonCode copy value={detail.data.value} /><Space wrap><Link to={historyPath(type, detail.data.id, envId)}>查看版本历史</Link>
            {canWrite && <Button onClick={() => setEditor(detail.data?.id)}>编辑配置</Button>}</Space></div>}
    </Drawer>
    <Drawer open={Boolean(deleteId) && !change} title="删除前读取线上配置" width={540} onClose={() => setDeleteId(undefined)} destroyOnHidden>
      {detail.isLoading ? <Busy /> : detail.error ? <RequestError error={detail.error} retry={detail.refetch} /> : detail.data &&
        <div className="stack"><Drift visible={detail.data.external_drift} /><References refs={detail.data.references} />
          <Button danger onClick={() => {
            if (!detail.data) return;
            setChange({ type, id: detail.data.id, value: detail.data.value, hash: detail.data.hash, method: 'DELETE' });
          }}>检查并删除</Button></div>}
    </Drawer>
    <ResourceJsonDrawer open={editor !== undefined} type={type} item={editor === null ? undefined : detail.data}
      loading={typeof editor === 'string' && detail.isLoading} error={typeof editor === 'string' ? detail.error : undefined}
      onClose={() => setEditor(undefined)} onRequest={setChange} />
    <MutationConfirmModal change={change} onClose={() => setChange(undefined)} onDone={() => {
      if (change?.method === 'DELETE' && params.get('item') === change.id) view();
      setEditor(undefined); setDeleteId(undefined);
    }} />
    {showCredentials && <CredentialsDrawer key={showCredentials} username={showCredentials} onClose={() => setShowCredentials(undefined)} />}
  </>;
}
function CredentialsDrawer({ username, onClose }: { username: string; onClose: () => void }) {
  const { env, envId, canWrite } = useConsole();
  const query = useApi<Items<ResourceItem>>(credentialsPath(envId, username));
  const [edit, setEdit] = useState<ResourceItem | 'new'>();
  const [change, setChange] = useState<ResourceChange>();
  return <>
    <Drawer open width={660} title={<Space wrap>消费者凭证 · {username}<EnvironmentBadge env={env} /></Space>}
      onClose={onClose} extra={canWrite && <Button type="primary" icon={<PlusOutlined aria-hidden="true"  />} onClick={() => setEdit('new')}>添加凭证</Button>}>
      <div className="stack">
        {query.error && <RequestError error={query.error} retry={query.refetch} />}
        {query.isLoading ? <TableSkeleton columns={3} /> : <Table<ResourceItem> size="small" rowKey="id" scroll={{ x: 575 }} dataSource={query.data?.items ?? []} pagination={{ defaultPageSize: 20 }}
          expandable={{ expandedRowRender: (item) => <JsonCode value={item.value} /> }}
          columns={[
            { title: '凭证 ID', dataIndex: 'id', render: (id) => <code>{id}</code> },
            { title: '认证插件', render: (_, item) => Object.keys(object(item.value.plugins)).join(', ') || '—' },
            { title: '操作', fixed: 'right', width: 178, render: (_, item) => <Space wrap>
              <Link to={historyPath('credentials', username + '/' + item.id, envId)} onClick={onClose}>历史</Link>
              {canWrite && <><Button size="small" onClick={() => setEdit(item)}>编辑</Button><Button size="small" danger
                onClick={() => setChange({ type: 'credentials', method: 'DELETE', id: item.id, username, value: item.value, hash: item.hash })}>删除</Button></>}
            </Space> },
          ]} />}
      </div>
    </Drawer>
    <ResourceJsonDrawer open={Boolean(edit)} item={edit === 'new' ? undefined : edit} type="credentials" username={username}
      onClose={() => setEdit(undefined)}
      onRequest={setChange} />
    <MutationConfirmModal change={change} onClose={() => setChange(undefined)} onDone={() => {
      setEdit(undefined); void query.refetch();
    }} />
  </>;
}
