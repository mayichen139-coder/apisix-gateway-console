import { usePlugins } from '../api';
import { TagsField } from '../components/EditorFields';
import { PluginOrchestration } from '../components/PluginOrchestration';
import { ResourceWorkbench } from '../components/ResourceWorkbench';
import type { SectionProps } from '../components/ResourceWorkbench';
import { ForwardEditor } from '../components/RouteSections';
import { useConsole } from '../context';
import { resolveRouteInheritance } from '../utils/inheritance';
import { listOrSingle } from '../utils/json';

export function ServiceDetailPage() {
  return <ResourceWorkbench type="services" render={props => <ServiceSections {...props} />} />;
}

function ServiceSections({ draft, panel, upstreams }: SectionProps) {
  const { envId } = useConsole();
  const plugins = usePlugins(envId);
  const doc = draft.doc;
  const hosts = listOrSingle(doc, 'hosts', 'host');
  const effective = resolveRouteInheritance({ plugins: doc.plugins }, [], [], [], plugins.data?.items ?? undefined);
  return <>
    {panel('默认主机与上游', <div className="stack">
      <TagsField path="hosts" label="默认主机 hosts" placeholder="任意 Host" value={hosts} onChange={v => {
        draft.set('host', undefined);
        draft.set('hosts', v);
      }} />
      <ForwardEditor draft={draft} service context={{ services: [], upstreams, configs: [] }} />
    </div>)}
    {panel('公共插件编排', <PluginOrchestration service draft={draft} effective={effective.plugins} unknown={!!plugins.error} />)}
  </>;
}
