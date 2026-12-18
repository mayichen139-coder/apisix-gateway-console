import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { Button, Segmented, Select, Space, Tag } from 'antd';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { envPath, useApi, usePlugins } from '../api';
import { useConsole } from '../context';
import { detailPath, editPath } from '../navigation';
import type { JsonObject, ResourceItem } from '../types';
import { change, label, num, object, pretty, str } from '../utils/json';
import { basePlugins } from '../utils/inheritance';
import type { EffectivePlugin } from '../utils/inheritance';
import { PluginPill, ResourceLink, SourceBadge } from './Common';
import { focusField } from './DraftIssues';
import { ChoiceField, CopyButton, ReadOnlyProvider, useReadOnly, WriteActions } from './EditorFields';
import { PluginEditor } from './PluginEditor';
import type { ResourceDraft } from './ResourceDraft';

interface GlobalRulePlugin {
  key: string; ruleId: string; ruleName: string; name: string; config: JsonObject;
  priority: number; disabled: boolean; loaded?: boolean; isCustom: boolean;
}

const httpDefaults = new Map(basePlugins.filter(p => p.subsystem === 'http').map(p => [p.name, p]));

export function PluginOrchestration({ draft, effective, configs = [], globalRules = [], compare, service, unknown }: {
  draft: ResourceDraft; effective: EffectivePlugin[]; configs?: ResourceItem[]; globalRules?: ResourceItem[];
  service?: boolean; compare?: (plugin: EffectivePlugin) => void; unknown: boolean;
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
  const current = object(draft.doc.plugins);
  const installed = (collection.data?.items ?? []).filter(p => p.subsystem.toLowerCase() === 'http' && p.loaded);
  const available = installed.filter(p => !Object.hasOwn(current, p.name));
  const invalid = draft.invalidFields.some(key => key.startsWith('plugins.'));

  const globalPlugins = useMemo<GlobalRulePlugin[]>(() => {
    if (service) return [];
    const list: GlobalRulePlugin[] = [];
    for (const rule of globalRules) {
      const rulePlugins = object(rule.value.plugins);
      for (const [name, cfg] of Object.entries(rulePlugins)) {
        const config = object(cfg);
        const meta = object(config._meta);
        const info = installed.find(p => p.name === name);
        const defaults = httpDefaults.get(name);
        list.push({
          key: 'global:' + rule.id + ':' + name,
          ruleId: rule.id,
          ruleName: label(rule),
          name,
          config,
          priority: num(meta.priority, info?.priority ?? defaults?.priority ?? 0),
          disabled: meta.disable === true,
          loaded: info?.loaded,
          isCustom: info?.custom ?? defaults?.custom ?? false,
        });
      }
    }
    return list.sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name));
  }, [globalRules, installed, service]);

  const globalNames = useMemo(() => new Set(globalPlugins.filter(p => !p.disabled).map(p => p.name)), [globalPlugins]);

  const shown = filter === '全局规则' ? [] : effective.filter(p => (!unknown || p.routeCfg !== undefined) &&
    (filter === '全部' || (filter === '仅本地') === (p.routeCfg !== undefined)));
  const shownGlobals = !service && (filter === '全部' || filter === '全局规则') ? globalPlugins : [];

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
  const filterOptions = service ? [] : [
    '全部', '仅本地', '仅继承',
    ...(globalPlugins.length ? ['全局规则'] : []),
  ];
  const configId = str(draft.doc.plugin_config_id);

  return <div className="stack">
    {!service && <ChoiceField path="plugin_config_id" label="公共插件配置（通用插件）plugin_config_id"
      labelExtra={configId && <ResourceLink type="plugin_configs" id={configId}>查看公共插件配置 ↗</ResourceLink>}
      value={draft.doc.plugin_config_id}
      options={configs.map(item => ({
        value: item.id,
        label: `${label(item)} · ${item.id}${Object.keys(object(item.value.plugins)).length ? ` (${Object.keys(object(item.value.plugins)).join(', ')})` : ''}`,
      }))}
      onChange={(value) => draft.set('plugin_config_id', value)} placeholder="未绑定公共插件配置" />}
    <div className="toolbar spread">
      {service ? <span>公共插件 · {shown.length}</span> :
        <Segmented value={filterOptions.includes(filter) ? filter : '全部'} onChange={setFilter} options={filterOptions} disabled={invalid} />}
      <WriteActions><Button size="small" icon={<PlusOutlined aria-hidden="true" />} disabled={invalid || unknown}
        onClick={() => setAdding(!adding)}>{adding ? '取消' : '添加插件'}</Button></WriteActions>
    </div>
    {!readOnly && adding && !unknown && <div className="toolbar">
      <Select showSearch className="grow" placeholder="从已加载插件列表选择添加" aria-label="选择已加载插件" optionFilterProp="label"
        options={available.map(p => ({
          value: p.name,
          label: `${p.name}${p.category ? ' · ' + p.category : ''}${globalNames.has(p.name) ? '（全局规则已生效）' : ''}`,
        }))}
        onChange={name => add(name, object(effective.find(p => p.name === name)?.effectiveCfg))} />
    </div>}
    {unknown && <span className="text-warn">{service ? '插件目录加载失败' : '继承状态未知'}</span>}
    {!shown.length && !shownGlobals.length && !unknown && <span className="muted">暂无插件</span>}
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
    {shownGlobals.map(gp => {
      const open = expanded.includes(gp.key);
      const hasLocal = Object.hasOwn(current, gp.name);
      return <div key={gp.key} className="plugin-edit-row stack">
        <div className="toolbar spread"><Space wrap>
          <span className={'pill plugin-pill plugin_config' + (gp.isCustom ? ' custom' : '')}>{gp.name}{gp.disabled ? ' · 停用' : ''}</span>
          <Tag color="geekblue">全局规则 · 自动生效</Tag>
          <Link to={detailPath('global_rules', gp.ruleId, envId)}>{gp.ruleName}</Link>
          <small className="muted">P {gp.priority}</small>
        </Space><Space wrap>
          <CopyButton label={'复制全局 ' + gp.name + ' JSON'} text={pretty(gp.config)} />
          <Button size="small" aria-expanded={open}
            onClick={() => setExpanded(old => open ? old.filter(entry => entry !== gp.key) : [...old, gp.key])}>
            {open ? '收起' : '展开参数'}
          </Button>
          <WriteActions>
            {!hasLocal && <Button size="small" disabled={invalid} onClick={() => add(gp.name, gp.config)}>复制到路由</Button>}
            <Link to={detailPath('global_rules', gp.ruleId, envId, { edit: 'all' })}>前往全局规则</Link>
          </WriteActions>
        </Space></div>
        {open && <div>
          <ReadOnlyProvider readOnly>
            <PluginEditor key={gp.key} name={gp.name} config={gp.config}
              schema={installed.find(p => p.name === gp.name)?.schema} onChange={() => {}} onInvalid={() => {}} />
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
