import { ApiOutlined, ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Input, Modal, Segmented, Select, Space, Table, Tabs, Tag } from 'antd';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { usePluginDetail, usePlugins } from '../api';
import { Busy, EnvironmentBadge, JsonCode, PageHeader, Panel, RequestError } from '../components/Common';
import { useConsole } from '../context';
import type { Plugin } from '../types';
import { mergePluginCatalog, pluginKey } from '../utils/inheritance';

type Filter = 'all' | 'loaded' | 'unloaded' | 'custom';
export function PluginCatalogPage() {
  const { env, envId } = useConsole();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const [scope, setScope] = useState<string>();
  const [category, setCategory] = useState<string>();
  const [mode, setMode] = useState<Filter>('all');
  const [plugin, setPlugin] = useState<Plugin>();
  const plugins = usePlugins(envId);
  const live = plugins.data?.items ?? [];
  const index = mergePluginCatalog(live);
  const selected = plugin ?? index.find((entry) => entry.name === params.get('name') && (!params.get('subsystem') || entry.subsystem === params.get('subsystem')));
  const selectedDetail = usePluginDetail(envId, selected?.name ?? '', selected?.subsystem, Boolean(selected));
  const resolvedSelected = selectedDetail.data?.items?.[0] ? { ...selected, ...selectedDetail.data.items[0] } : selected;
  const rows = index.filter((entry) => (!scope || scope === entry.subsystem) && (!category || category === entry.category) &&
    (mode === 'all' || mode === 'loaded' && entry.loaded || mode === 'unloaded' && Boolean(plugins.data) && !entry.loaded && !entry.custom || mode === 'custom' && entry.custom) &&
    [entry.name, entry.category, entry.desc].join(' ').toLowerCase().includes(q.trim().toLowerCase()));
  const options: { value: Filter; label: string }[] = [
    { value: 'all', label: `全部 (${index.length})` },
    { value: 'loaded', label: `已加载 (${plugins.data ? index.filter((entry) => entry.loaded).length : '—'})` },
    { value: 'unloaded', label: `3.15.0 未加载 (${plugins.data ? index.filter((entry) => !entry.loaded && !entry.custom).length : '—'})` },
    { value: 'custom', label: `自研 (${index.filter((entry) => entry.custom).length})` },
  ];
  function closePlugin() { setPlugin(undefined); if (params.has('name')) setParams({ env: envId }, { replace: true }); }
  return <>
    <PageHeader title="插件目录" trail={[{ label: '插件与公共配置' }, { label: '插件目录' }]} />
    <Panel><div className="stack">
      <div className="toolbar spread"><Segmented<Filter> value={mode} options={options} onChange={setMode} />
        <Button icon={<ReloadOutlined aria-hidden="true" />} loading={plugins.isFetching} onClick={() => void plugins.refetch()}>刷新</Button></div>
      <div className="toolbar">
        <Input className="filter-search" placeholder="名称、分类或关键词" aria-label="搜索插件" allowClear value={q} onChange={(event) => setQ(event.target.value)} />
        <Select allowClear aria-label="插件子系统" placeholder="全部子系统" className="filter-select" value={scope} onChange={setScope}
          options={[{ value: 'http', label: 'HTTP' }, { value: 'stream', label: 'Stream' }]} />
        <Select allowClear aria-label="插件分类" placeholder="全部分类" className="filter-select" value={category} onChange={setCategory}
          options={[...new Set(index.map((entry) => entry.category))].map((value) => ({ value }))} />
      </div>
      {plugins.error && <RequestError error={plugins.error} retry={plugins.refetch} />}
      <Table<Plugin> size="small" rowKey={pluginKey} dataSource={rows} scroll={{ x: 760 }} pagination={{ defaultPageSize: 20, showSizeChanger: true }}
        columns={[
          { title: '插件', render: (_, entry) => <Button type="link" className="link-compact mono" onClick={() => setPlugin(entry)}>{entry.name}</Button> },
          { title: '子系统 / 分类', render: (_, entry) => <><Tag>{entry.subsystem.toUpperCase()}</Tag>{entry.category}</> },
          { title: '优先级', render: (_, entry) => <code>{entry.priority}</code> },
          { title: '阶段', render: (_, entry) => <Space size={3} wrap>{entry.phases?.map((phase) => <Tag key={phase}>{phase}</Tag>)}</Space> },
          { title: '加载状态', render: (_, entry) => <Space size={4} wrap>
            <Tag color={entry.loaded ? 'success' : 'default'}>{plugins.data ? entry.loaded ? '已加载' : '未加载' : '待探测'}</Tag>
            {entry.custom && <Tag color="purple">自研</Tag>}</Space> },
          { title: '绑定', render: (_, entry) => entry.bound_count ?? '—' },
        ]} />
    </div></Panel>
    {selected && resolvedSelected && <Modal open title={<Space wrap><ApiOutlined aria-hidden="true" />{selected.name}<EnvironmentBadge env={env} /></Space>}
      onCancel={closePlugin} footer={<Button onClick={closePlugin}>关闭</Button>} width={780}>
      <div className="stack"><Space wrap><Tag>{selected.subsystem.toUpperCase()}</Tag><Tag>P {selected.priority}</Tag><Tag>{selected.category}</Tag>
        {selected.custom && <Tag color="purple">自定义</Tag>}</Space>{selected.desc && <p>{selected.desc}</p>}
        {selectedDetail.isLoading ? <Busy /> : resolvedSelected.schema ? <Tabs items={[
          { key: 'schema', label: '插件 Schema', children: <JsonCode value={resolvedSelected.schema} copy /> },
          { key: 'metadata', label: '元数据 Schema', children: resolvedSelected.metadata_schema ? <JsonCode value={resolvedSelected.metadata_schema} copy /> : <span className="muted">当前环境未返回元数据 Schema</span> },
          { key: 'consumer', label: '消费者 Schema', children: resolvedSelected.consumer_schema ? <JsonCode value={resolvedSelected.consumer_schema} copy /> : <span className="muted">当前环境未返回消费者 Schema</span> },
        ]} /> : <Alert showIcon type="info" message="当前环境未返回此插件的实时 Schema。" />}</div>
    </Modal>}
  </>;
}
