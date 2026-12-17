import { EditOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { Button, Input, Select, Space, Table, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useListState } from './useListState';
import { Link } from 'react-router-dom';
import { useResources } from '../api';
import { useConsole } from '../context';
import { detailPath, editPath } from '../navigation';
import type { ResourceItem } from '../types';
import { label, str } from '../utils/json';
import { LastOperatorCell, PageHeader, Panel, RequestError, TableSkeleton } from './Common';

export function ResourceInventory({ type, title, fields, newAction }: {
  type: 'services' | 'upstreams'; title: string; fields: ColumnsType<ResourceItem>; newAction?: () => void;
}) {
  const { envId, canWrite } = useConsole();
  const query = useResources(envId, type);
  const { filters, setFilters, pagination } = useListState(type, { q: '', status: 'all' }, query.isSuccess);
  const rows = (query.data?.items ?? []).filter((item) =>
    (filters.status === 'all' || (filters.status === 'drift') === item.external_drift) && [label(item), item.id, str(item.value.desc), item.last_operator_name ?? '', item.last_operator_id ?? ''].join(' ').toLowerCase().includes(filters.q.trim().toLowerCase()));
  return <>
    <PageHeader title={title} trail={[{ label: '服务与上游' }, { label: title }]} actions={<>
      <Button icon={<ReloadOutlined aria-hidden="true"  />} loading={query.isFetching} onClick={() => void query.refetch()}>刷新</Button>
      {canWrite && (newAction ? <Button type="primary" icon={<PlusOutlined aria-hidden="true"  />} onClick={newAction}>新建</Button> :
        <Link className="ant-btn ant-btn-primary" to={editPath(type, envId)}><PlusOutlined aria-hidden="true"  /> 新建上游</Link>)}</>} />
    <Panel><div className="stack">
      <div className="toolbar spread"><Input className="filter-search" aria-label={'搜索' + title} placeholder="按名称、ID 或描述筛选"
        allowClear value={filters.q} onChange={(event) => setFilters({ ...filters, q: event.target.value })} />
        <Select aria-label="漂移状态" value={filters.status} onChange={status => setFilters({ ...filters, status })}
          options={[{ value: 'all', label: '全部状态' }, { value: 'drift', label: '外部漂移' }, { value: 'stable', label: '无漂移' }]} /><span className="muted">{rows.length} / {query.data?.total ?? 0} 项</span></div>
      {query.error && <RequestError error={query.error} retry={query.refetch} />}
      {query.isLoading ? <TableSkeleton columns={8} /> : <Table<ResourceItem> size="small" rowKey="id" dataSource={rows} scroll={{ x: 980 }} pagination={pagination()}
        columns={[
          { title: '名称 / ID', render: (_, item) => <><Link className="table-link" to={detailPath(type, item.id, envId)}>{label(item)}</Link>
            <small className="table-meta mono">{item.id}</small>{item.external_drift && <Tag color="warning">漂移</Tag>}</> },
          ...fields,
          { title: '引用', width: 56, render: (_, item) => item.ref_count ?? '—' },
          { title: '最后操作人 / 时间', width: 168, render: (_, item) => <LastOperatorCell item={item} /> },
          { title: '操作', fixed: 'right', width: canWrite && !newAction ? 110 : 64, render: (_, item) => <Space size={6}><Link to={detailPath(type, item.id, envId)}>详情</Link>
            {canWrite && !newAction && <Link to={editPath(type, envId, item.id)}><EditOutlined aria-hidden="true"  /> 编辑</Link>}</Space> },
        ]} />}
    </div></Panel>
  </>;
}
