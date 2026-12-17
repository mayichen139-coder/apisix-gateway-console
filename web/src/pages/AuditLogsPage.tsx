import { DownloadOutlined, ReloadOutlined } from '@ant-design/icons';
import { Button, Input, Select, Space, Table, Tag, Tooltip } from 'antd';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { envPath, useApi, withQuery } from '../api';
import { JsonCode, PageHeader, Panel, RequestError, TableSkeleton } from '../components/Common';
import { useConsole } from '../context';
import { historyPath } from '../navigation';
import type { Items, JsonObject, OperationLog } from '../types';
import { resourceNames } from '../types';
import { displayLogin, download, formatDate } from '../utils/json';
import { actionLabels } from '../types';

export function AuditLogsPage() {
  const { envId } = useConsole();
  const [q, setQ] = useState('');
  const [action, setAction] = useState<string>();
  const query = useApi<Items<OperationLog>>(withQuery(envPath(envId) + '/logs', { q, action }), Boolean(envId));
  const list = query.data?.items ?? [];
  return <>
    <PageHeader title="操作记录" trail={[{ label: '配置历史与回滚' }, { label: '操作记录' }]}
      actions={<Button icon={<DownloadOutlined aria-hidden="true"  />} disabled={!list.length} onClick={() => download(`apisix-${envId}-audit.json`, { items: list })}>下载 JSON</Button>} />
    <Panel><div className="stack">
      <div className="toolbar spread"><Space wrap>
        <Input.Search aria-label="搜索操作记录" placeholder="资源 ID、操作者或摘要" allowClear onSearch={(value) => setQ(value.trim())} />
        <Select aria-label="操作类型" placeholder="操作类型" className="filter-select" allowClear options={Object.entries(actionLabels).map(([value, label]) => ({ label, value }))}
          onChange={setAction} value={action} /></Space>
        <Button icon={<ReloadOutlined aria-hidden="true"  />} onClick={() => void query.refetch()} loading={query.isFetching}>刷新</Button></div>
      {query.error && <RequestError error={query.error} retry={query.refetch} />}
      {query.isLoading ? <TableSkeleton columns={6} /> : <Table size="small" rowKey="id" dataSource={list} scroll={{ x: 880 }}
        expandable={{ expandedRowRender: (log) => <JsonCode value={log as unknown as JsonObject} copy /> }}
        columns={[
          { title: '时间', render: (_, log) => <span className="mono">{formatDate(log.created_at)}</span> },
          { title: '操作人', render: (_, log) => {
            const name = displayLogin(log.actor_name || log.actor_login) || '—';
            const cleanLogin = displayLogin(log.actor_login);
            const opId = log.actor_external_id || log.actor_id;
            const shortId = opId && opId.length > 12 ? opId.slice(0, 8) + '…' : opId;
            return <div className="last-op-cell">
              <div className="last-op-actor">
                <span className="last-op-name">{name}</span>
                {opId && opId !== name && <Tooltip title={`操作人 ID: ${opId}`}><code className="last-op-id">#{shortId}</code></Tooltip>}
              </div>
              {cleanLogin && cleanLogin !== name && <small className="table-meta">{cleanLogin}</small>}
            </div>;
          } },
          { title: '动作', render: (_, log) => <Tag>{actionLabels[log.action] ?? log.action}</Tag> },
          { title: '资源', render: (_, log) => <><Tag>{resourceNames[log.resource_type] ?? log.resource_type}</Tag><code>{log.resource_id}</code></> },
          { title: '版本', render: (_, log) => log.after_snapshot_id ? <Link to={historyPath(log.resource_type, log.resource_id, envId, log.after_snapshot_id)}>{log.version_label || '查看'}</Link> : log.version_label || '—' },
          { title: '结果', dataIndex: 'result' }, { title: '摘要', dataIndex: 'summary' },
        ]} />}
    </div></Panel>
  </>;
}
