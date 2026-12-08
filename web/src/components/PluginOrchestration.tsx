import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Select, Space, Tag } from 'antd';
import { useState } from 'react';
import { envPath, useApi, usePlugins } from '../api';
import { useConsole } from '../context';
import type { Items, JsonObject, PluginTemplate } from '../types';
import { change, isRedacted, object, stripRedactions } from '../utils/json';
import { mergePluginCatalog } from '../utils/inheritance';
import type { EffectivePlugin } from '../utils/inheritance';
import { JsonCode, PluginPill, SourceBadge } from './Common';
import { PluginVisualModal } from './PluginVisualModal';

export function PluginOrchestration({ value, onChange, subsystem = 'http', effective = [], compare }: {
  value?: JsonObject; onChange: (value: JsonObject | undefined) => void; subsystem?: string;
  effective?: EffectivePlugin[]; compare?: (plugin: EffectivePlugin) => void;
}) {
  const { envId } = useConsole();
  const collection = usePlugins(envId);
  const templates = useApi<Items<PluginTemplate>>('/templates');
  const [pluginName, setPluginName] = useState<string>();
  const [templateId, setTemplateId] = useState<string>();
  const [edit, setEdit] = useState<{ name: string; config: JsonObject }>();
  const current = value ?? {};
  const loaded = collection.data?.items ?? [];
  const metadata = mergePluginCatalog(loaded);
  const installed = loaded.filter((plugin) => plugin.subsystem.toLowerCase() === subsystem)
    .map((plugin) => metadata.find((entry) => entry.name === plugin.name && entry.subsystem.toLowerCase() === subsystem) ?? plugin);
  const available = installed.filter((plugin) => plugin.loaded && !Object.hasOwn(current, plugin.name));
  const shortcuts = ['proxy-rewrite', 'forward-auth', 'cors', 'limit-count'].filter((name) => available.some((plugin) => plugin.name === name));
  const inherited = effective.filter((plugin) => !Object.hasOwn(current, plugin.name));
  const templateOptions = (templates.data?.items ?? []).filter((template) => template.subsystem.toLowerCase() === subsystem &&
    installed.some((plugin) => plugin.loaded && plugin.name === template.plugin_name));
  const selectedTemplate = templateOptions.find((template) => template.id === templateId);
  function apply(name: string, config: JsonObject) {
    onChange({ ...current, [name]: config });
    setEdit(undefined);
    setPluginName(undefined);
    setTemplateId(undefined);
  }
  function remove(name: string) {
    const next = change(current, name, undefined);
    onChange(Object.keys(next).length ? next : undefined);
  }
  function configureNew(name: string) {
    const baseline = inherited.find((plugin) => plugin.name === name);
    setEdit({ name, config: baseline ? object(stripRedactions(baseline.effectiveCfg)) : {} });
  }
  return <div className="stack">
    {shortcuts.length > 0 && <Space wrap role="group" aria-label="常用插件">
      {shortcuts.map((name) => <Button size="small" className="plugin-shortcut" key={name}
        icon={<PlusOutlined aria-hidden="true" />} onClick={() => configureNew(name)}>{name}</Button>)}
    </Space>}
    <div className="toolbar">
      <Select aria-label="选择已加载插件" placeholder="选择已加载插件" showSearch value={pluginName} onChange={setPluginName}
        className="grow" options={available.map((plugin) => ({ value: plugin.name, label: plugin.name, category: plugin.category, priority: plugin.priority }))}
        optionFilterProp="label" loading={collection.isLoading}
        optionRender={({ data }) => <div className="toolbar spread plugin-option"><span>{data.label}</span>
          <small className="muted">{data.category || '其他'} · P {data.priority ?? '—'}</small></div>} />
      <Button icon={<PlusOutlined aria-hidden="true"  />} disabled={!pluginName || !available.some((plugin) => plugin.name === pluginName)}
        onClick={() => pluginName && configureNew(pluginName)}>添加插件</Button>
    </div>
    <div className="toolbar">
      <Select aria-label="选择配置模板" placeholder="选择配置模板" showSearch optionFilterProp="label" value={templateId} onChange={setTemplateId}
        className="grow" options={templateOptions.map((template) => ({ value: template.id, label: template.name }))} loading={templates.isLoading} />
      <Button disabled={!selectedTemplate} onClick={() => {
        if (!selectedTemplate) return;
        const name = selectedTemplate.plugin_name;
        const prepared = object(stripRedactions(selectedTemplate.config));
        for (const [key, val] of Object.entries(selectedTemplate.config)) {
          if (isRedacted(val) && Object.hasOwn(object(current[name]), key)) prepared[key] = object(current[name])[key];
        }
        setEdit({ name, config: prepared });
      }}>套用模板</Button>
    </div>
    {collection.error && <Alert showIcon type="warning" message="当前环境插件列表读取失败" action={<Button size="small" onClick={() => void collection.refetch()}>重试</Button>} />}
    {templates.error && <Alert showIcon type="warning" message="配置模板读取失败" action={<Button size="small" onClick={() => void templates.refetch()}>重试</Button>} />}
    {Object.entries(current).map(([name, config]) => {
      const plugin = effective.find((entry) => entry.name === name);
      const overriding = plugin?.sourceType === 'overridden';
      return <div className="plugin-edit-row" key={name}>
        <div className="toolbar spread"><Space wrap>{plugin ? <PluginPill plugin={plugin} /> : <span className="pill plugin-pill">{name}</span>}
          <Tag color={overriding ? 'warning' : 'default'}>{overriding ? plugin.sourceLabel : '本地配置'}</Tag></Space>
          <Space wrap>
            <Button size="small" onClick={() => setEdit({ name, config: object(config) })}>配置</Button>
            {overriding && <>
              {compare && <Button size="small" onClick={() => compare(plugin)}>{plugin.serviceCfg !== undefined ? '对比 Service Diff' : '对比 Plugin Config Diff'}</Button>}
              <Button size="small" onClick={() => remove(name)}>恢复继承</Button>
            </>}
            <Button size="small" danger type="text" icon={<DeleteOutlined aria-hidden="true"  />} aria-label={'移除 ' + name} onClick={() => remove(name)}>移除</Button>
          </Space></div>
        <details><summary>预览脱敏配置</summary><JsonCode value={config} /></details>
      </div>;
    })}
    {inherited.map((plugin) => <div className="plugin-edit-row plugin-inherited" key={plugin.name}>
      <div className="toolbar spread"><Space wrap><PluginPill plugin={plugin} /><SourceBadge source={plugin.sourceType}>{plugin.sourceLabel}</SourceBadge></Space>
        <Button size="small" onClick={() => configureNew(plugin.name)}>覆写此插件</Button>
      </div>
      <details><summary>预览脱敏配置</summary><JsonCode value={plugin.effectiveCfg} /></details>
    </div>)}
    {!Object.keys(current).length && !inherited.length && <span className="muted">暂无插件配置。</span>}
    {edit && <PluginVisualModal name={edit.name} config={edit.config} schema={installed.find((plugin) => plugin.name === edit.name)?.schema}
      onApply={(config) => apply(edit.name, config)} onClose={() => setEdit(undefined)} />}
  </div>;
}
export function useResourceSchema(type: string) {
  const { envId } = useConsole();
  const names: Record<string, string> = { routes: 'route', stream_routes: 'stream_route', services: 'service', upstreams: 'upstream',
    plugin_configs: 'plugin_config', plugin_metadata: 'plugin_metadata', protos: 'proto', consumers: 'consumer',
    consumer_groups: 'consumer_group', credentials: 'credential', global_rules: 'global_rule', ssls: 'ssl' };
  return useApi<JsonObject>(envPath(envId) + '/schema/' + (names[type] ?? type), Boolean(envId && names[type]));
}
