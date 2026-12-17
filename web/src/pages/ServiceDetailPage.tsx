import { Space, Tag } from 'antd';
import { usePlugins } from '../api';
import { JsonCode, ResourceLink } from '../components/Common';
import { TagsField } from '../components/EditorFields';
import { PluginOrchestration } from '../components/PluginOrchestration';
import { ResourceWorkbench } from '../components/ResourceWorkbench';
import type { SectionProps } from '../components/ResourceWorkbench';
import { ForwardEditor } from '../components/RouteSections';
import { useConsole } from '../context';
import { resolveRouteInheritance } from '../utils/inheritance';
import { listOrSingle, str } from '../utils/json';

export function ServiceDetailPage() {
  return <ResourceWorkbench type="services" sections={['basic', 'forward', 'plugins']} render={props => <ServiceSections {...props} />} />;
}

function ServiceSections({ draft, editing, toggle, panel, upstreams }: SectionProps) {
  const { envId } = useConsole();
  const plugins = usePlugins(envId);
  const doc = draft.doc;
  const hosts = listOrSingle(doc, 'hosts', 'host');
  const effective = resolveRouteInheritance({ plugins: doc.plugins }, [], [], [], plugins.data?.items ?? undefined);
  return <>
    {panel('forward', '默认主机与上游', editing.includes('forward') ? <div className="stack">
      <TagsField path="hosts" label="默认主机 hosts" value={hosts} onChange={v => {
        draft.set('host', undefined);
        draft.set('hosts', v);
      }} />
      <ForwardEditor draft={draft} service context={{ services: [], upstreams, configs: [] }} />
    </div> : <dl className="route-facts">
      <dt>Host</dt><dd><Space wrap>{hosts.length ? hosts.map(host => <Tag key={host}>{host}</Tag>) : '*'}</Space></dd>
      <dt>默认上游</dt><dd>{doc.upstream_id ? <ResourceLink type="upstreams" id={str(doc.upstream_id)} /> :
        doc.upstream ? <JsonCode value={doc.upstream} copy /> : '—'}</dd>
      <dt>WebSocket</dt><dd><Tag>{doc.enable_websocket ? '启用' : '关闭'}</Tag></dd>
      <dt>超时（秒）</dt><dd>{doc.timeout ? JSON.stringify(doc.timeout) : '默认'}</dd>
    </dl>)}
    {panel('plugins', '公共插件编排', <PluginOrchestration service draft={draft} effective={effective.plugins}
      editing={editing.includes('plugins')} startEdit={() => toggle('plugins', true)} unknown={!!plugins.error} />)}
  </>;
}
