import { ApiOutlined, DeleteOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { Alert, App, Button, Input, Modal, Segmented, Select, Space, Table, Tabs, Tag } from 'antd';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, queryClient, segment, useApi, usePluginDetail, usePlugins } from '../api';
import { Busy, EnvironmentBadge, JsonCode, PageHeader, Panel, RequestError, TableSkeleton } from '../components/Common';
import { ChoiceField, TextField } from '../components/EditorFields';
import { JsonEditor } from '../components/JsonEditor';
import { useConsole, useDirty } from '../context';
import type { Items, Plugin, PluginTemplate } from '../types';
import { mergePluginCatalog, pluginKey } from '../utils/inheritance';
import { errorText, formatDate, parseObject } from '../utils/json';
import { canManageAuth, canManageEnvs } from '../utils/perm';

type Filter = 'all' | 'loaded' | 'unloaded' | 'custom';
export function PluginCatalogPage({ initialTab = 'catalog' }: { initialTab?: 'catalog' | 'templates' }) {
  const { env, envId } = useConsole();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const [scope, setScope] = useState<string>();
  const [category, setCategory] = useState<string>();
  const [mode, setMode] = useState<Filter>('all');
  const [plugin, setPlugin] = useState<Plugin>();
  const [tab, setTab] = useState(initialTab);
  const plugins = usePlugins(envId);
  const live = plugins.data?.items ?? [];
  const index = mergePluginCatalog(live);
  const selected = plugin ?? index.find((entry) => entry.name === params.get('name') && (!params.get('subsystem') || entry.subsystem === params.get('subsystem')));
  const selectedDetail = usePluginDetail(envId, selected?.name ?? '', selected?.subsystem, Boolean(selected && tab === 'catalog'));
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
  function closePlugin() { setPlugin(undefined); if (params.has('name')) setParams({}, { replace: true }); }
  return <>
    <PageHeader title={initialTab === 'templates' ? '配置模板' : '插件目录'}
      trail={[{ label: '插件与公共配置' }, { label: initialTab === 'templates' ? '配置模板' : '插件目录' }]}
      description="对照 APISIX 3.15.0 静态目录、当前环境加载状态和插件 Schema。" />
    <Tabs activeKey={tab} onChange={(value) => setTab(value as 'catalog' | 'templates')} items={[
      { key: 'catalog', label: '插件目录', children: <Panel><div className="stack">
        <div className="toolbar spread"><Segmented<Filter> value={mode} options={options} onChange={setMode} />
          <Button icon={<ReloadOutlined aria-hidden="true"  />} loading={plugins.isFetching} onClick={() => void plugins.refetch()}>刷新</Button></div>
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
      </div></Panel> },
      { key: 'templates', label: '配置模板', children: <Templates plugins={index} /> },
    ]} />
    {selected && resolvedSelected && tab === 'catalog' && <Modal open title={<Space wrap><ApiOutlined aria-hidden="true"  />{selected.name}<EnvironmentBadge env={env} /></Space>}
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
function Templates({ plugins }: { plugins: Plugin[] }) {
  const { canWrite, user } = useConsole();
  const canDelete = (item: PluginTemplate) => item.owner_id === user.id || canManageAuth(user) || canManageEnvs(user);
  const { message, modal } = App.useApp();
  const query = useApi<Items<PluginTemplate>>('/templates');
  const [view, setView] = useState<PluginTemplate>();
  const [open, setOpen] = useState(false);
  const list = query.data?.items ?? [];
  function remove(item: PluginTemplate) {
    modal.confirm({ title: '删除模板 · ' + item.name, okText: '删除模板', okType: 'danger', cancelText: '取消', autoFocusButton: 'cancel',
      onOk: async () => {
        try {
          await api('/templates/' + segment(item.id), { method: 'DELETE' });
          await queryClient.invalidateQueries({ queryKey: ['/templates'] });
          void message.success('模板已删除');
        } catch (cause) { void message.error(errorText(cause)); return Promise.reject(cause); }
      } });
  }
  return <>
    <Panel title="插件配置模板" extra={canWrite && <Button size="small" type="primary" icon={<PlusOutlined aria-hidden="true"  />} onClick={() => setOpen(true)}>新建模板</Button>}>
      {query.error && <RequestError error={query.error} retry={query.refetch} />}
      {query.isLoading ? <TableSkeleton columns={5} /> : <Table rowKey="id" size="small" dataSource={list} scroll={{ x: 620 }} columns={[
        { title: '模板名称', render: (_, item) => <Button type="link" className="link-compact" onClick={() => setView(item)}>{item.name}</Button> },
        { title: '插件', render: (_, item) => <><Tag>{item.subsystem.toUpperCase()}</Tag><code>{item.plugin_name}</code></> },
        { title: '说明', dataIndex: 'description' },
        { title: '建立时间', render: (_, item) => formatDate(item.created_at) },
        { title: '操作', render: (_, item) => <Space>
          <Button size="small" onClick={() => setView(item)}>查看</Button>
          {canDelete(item) && <Button size="small" danger icon={<DeleteOutlined aria-hidden="true"  />} onClick={() => remove(item)}>删除</Button>}</Space> },
      ]} />}
    </Panel>
    {view && <Modal open width={690} title={view.name} onCancel={() => setView(undefined)} footer={<Button onClick={() => setView(undefined)}>关闭</Button>}>
      <div className="stack"><p>{view.description}</p><JsonCode value={view.config} copy /></div>
    </Modal>}
    {open && <TemplateEditor plugins={plugins} onClose={() => setOpen(false)} />}
  </>;
}
function TemplateEditor({ plugins, onClose }: { plugins: Plugin[]; onClose: () => void }) {
  const { envId } = useConsole();
  const { message } = App.useApp();
  const [name, setName] = useState('');
  const [selected, setSelected] = useState<string>();
  const [desc, setDesc] = useState('');
  const [text, setText] = useState('{}');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const plugin = plugins.find((entry) => pluginKey(entry) === selected);
  const pluginDetail = usePluginDetail(envId, plugin?.name ?? '', plugin?.subsystem, Boolean(plugin));
  useDirty(Boolean(name || selected || desc || text !== '{}'));
  async function create() {
    if (!plugin || !name.trim()) return;
    setBusy(true); setError('');
    try {
      const config = parseObject(text);
      await api('/templates', { method: 'POST', body: { name: name.trim(), plugin_name: plugin.name,
        subsystem: plugin.subsystem, description: desc.trim(), config } });
      await queryClient.invalidateQueries({ queryKey: ['/templates'] });
      void message.success('模板已创建'); onClose();
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  }
  return <Modal open width={740} title="新建插件配置模板" onCancel={onClose} maskClosable={false} confirmLoading={busy}
    okText="创建模板" cancelText="取消" onOk={() => void create()} okButtonProps={{ disabled: !plugin || !name.trim() }}>
    <div className="stack">
      <div className="columns two"><TextField label="模板名称" value={name} onChange={(value) => setName(value ?? '')} />
        <ChoiceField label="插件及子系统" options={plugins.map((entry) => ({ value: pluginKey(entry), label: entry.name + ' · ' + entry.subsystem.toUpperCase() }))}
          value={selected} onChange={setSelected} /></div>
      <TextField label="说明" value={desc} onChange={(value) => setDesc(value ?? '')} />
      <JsonEditor key={selected} value={text} onChange={setText} schema={pluginDetail.data?.items?.[0]?.schema ?? plugin?.schema} height={310} />
      {error && <Alert showIcon type="error" message={error} />}
    </div>
  </Modal>;
}
