import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Segmented, Select, Space } from 'antd';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { envPath, useApi, usePlugins } from '../api';
import { useConsole } from '../context';
import { editPath } from '../navigation';
import type { Items, JsonObject, PluginTemplate } from '../types';
import { change, object, pretty } from '../utils/json';
import type { EffectivePlugin } from '../utils/inheritance';
import { PluginPill, SourceBadge } from './Common';
import { focusField } from './DraftIssues';
import { CopyButton, ReadOnlyProvider, useReadOnly, WriteActions } from './EditorFields';
import { PluginEditor } from './PluginEditor';
import type { ResourceDraft } from './ResourceDraft';

export function PluginOrchestration({ draft, effective, compare, service, unknown }: {
  draft: ResourceDraft; effective: EffectivePlugin[]; service?: boolean; compare?: (plugin: EffectivePlugin) => void;
  unknown: boolean;
}) {
  const { envId } = useConsole();
  const readOnly = useReadOnly();
  const [params] = useSearchParams();
  const focus = params.get('plugin');
  const collection = usePlugins(envId);
  const [filter, setFilter] = useState('全部');
  const [adding, setAdding] = useState(false);
  const [expanded, setExpanded] = useState<string[]>(focus ? [focus] : []);
  useEffect(() => {
    if (readOnly) setAdding(false);
  }, [readOnly]);
  useEffect(() => {
    const name = draft.focusPlugin?.name ?? focus;
    if (!name) return;
    setFilter('全部');
    setExpanded(old => [...new Set([...old, name])]);
    if (!draft.focusPlugin) focusField('plugins.' + name);
  }, [draft.focusPlugin, focus]);
  const templates = useApi<Items<PluginTemplate>>('/templates', adding);
  const current = object(draft.doc.plugins);
  const installed = (collection.data?.items ?? []).filter(p => p.subsystem.toLowerCase() === 'http' && p.loaded);
  const available = installed.filter(p => !Object.hasOwn(current, p.name));
  const options = (templates.data?.items ?? []).filter(t => t.subsystem.toLowerCase() === 'http' &&
    available.some(p => p.name === t.plugin_name));
  const invalid = draft.invalidFields.some(key => key.startsWith('plugins.'));
  const shown = effective.filter(p => (!unknown || p.routeCfg !== undefined) &&
    (filter === '全部' || (filter === '仅本地') === (p.routeCfg !== undefined)));
  function update(name: string, value?: JsonObject) {
    const next = change(current, name, value);
    const doc = draft.doc;
    const keepEmpty = doc.plugin_config_id && !doc.service_id && !doc.upstream_id && !doc.upstream && !doc.script;
    draft.set('plugins', Object.keys(next).length || keepEmpty ? next : undefined);
  }
  function add(name: string, value: JsonObject) {
    update(name, structuredClone(value));
    setFilter('全部');
    setAdding(false);
    setExpanded(old => [...new Set([...old, name])]);
  }
  return <div className="stack">
    <div className="toolbar spread">
      {service ? <span>公共插件 · {shown.length}</span> : <Segmented value={filter} onChange={setFilter} options={['全部', '仅本地', '仅继承']} disabled={invalid} />}
      <WriteActions><Button size="small" icon={<PlusOutlined aria-hidden="true" />} disabled={invalid || unknown}
        onClick={() => setAdding(!adding)}>{adding ? '取消' : '添加'}</Button></WriteActions>
    </div>
    {!readOnly && adding && !unknown && <div className="toolbar">
      <Select showSearch className="grow" placeholder="选择已加载插件" aria-label="选择已加载插件"
        options={available.map(p => ({ value: p.name }))} onChange={name => add(name,
          object(effective.find(p => p.name === name)?.effectiveCfg))} />
      {options.length > 0 && <Select className="grow" showSearch optionFilterProp="label" placeholder="套用模板"
        options={options.map(t => ({ value: t.id, label: t.name }))} onChange={id => {
          const template = options.find(t => t.id === id);
          if (template) add(template.plugin_name, object(template.config));
        }} />}
      {templates.error && <Alert type="warning" message="模板加载失败" action={<Button onClick={() => void templates.refetch()}>重试</Button>} />}
    </div>}
    {unknown && <span className="text-warn">{service ? '插件目录加载失败' : '继承状态未知'}</span>}
    {!shown.length && !unknown && <span className="muted">暂无插件</span>}
    {shown.map(plugin => {
      const { name, baseline, routeCfg, effectiveCfg } = plugin;
      const local = routeCfg !== undefined;
      const open = expanded.includes(name);
      const field = 'plugins.' + name;
      return <div key={name} data-field={field} id={'plugin-' + name} className="plugin-edit-row stack">
        <div className="toolbar spread"><Space wrap>
          <PluginPill plugin={service ? { ...plugin, sourceLabel: 'Service 公共' } : plugin} />
          {!service && <SourceBadge source={plugin.sourceType}>{unknown && local ? '本地配置' : plugin.sourceLabel}</SourceBadge>}
          {!local && baseline?.name}
          <small className="muted">P {plugin.priority}</small>
        </Space><Space wrap>
          {local && baseline && !unknown && <Button size="small" onClick={() => compare?.(plugin)}>对比基线</Button>}
          <CopyButton label={'复制 ' + name + ' JSON'} text={pretty(effectiveCfg)} />
          <Button size="small" aria-expanded={open} disabled={draft.invalidFields.includes(field)}
            onClick={() => setExpanded(old => open ? old.filter(entry => entry !== name) : [...old, name])}>
            {open ? '收起' : '展开参数'}
          </Button>
          <WriteActions>{local ?
            <Button size="small" type="text" danger icon={<DeleteOutlined aria-hidden="true" />} onClick={() => {
              draft.markInvalid(field, false);
              update(name);
            }}>{baseline && !unknown ? '恢复继承' : '删除'}</Button> :
            baseline && !unknown && <Space>
              <Button size="small" disabled={invalid} onClick={() => add(name, object(effectiveCfg))}>本地覆写</Button>
              <Link to={editPath(baseline.type, envId, baseline.id)}>前往来源修改</Link>
            </Space>}
          </WriteActions>
        </Space></div>
        {open && <div data-plugin-editor={name}>
          <ReadOnlyProvider readOnly={readOnly || !local}>
            <PluginEditor key={local ? 'local' : 'inherited'} name={name} config={object(effectiveCfg)}
              schema={installed.find(p => p.name === name)?.schema} onChange={value => update(name, value)}
              onInvalid={status => draft.markInvalid(field, status)} />
          </ReadOnlyProvider>
        </div>}
      </div>;
    })}
  </div>;
}

export function useResourceSchema(type: string) {
  const { envId } = useConsole();
  const names: Record<string, string> = { routes: 'route', stream_routes: 'stream_route', services: 'service', upstreams: 'upstream',
    plugin_configs: 'plugin_config', plugin_metadata: 'plugin_metadata', protos: 'proto', consumers: 'consumer',
    consumer_groups: 'consumer_group', credentials: 'credential', global_rules: 'global_rule', ssls: 'ssl' };
  return useApi<JsonObject>(envPath(envId) + '/schema/' + (names[type] ?? type), Boolean(envId && names[type]));
}
