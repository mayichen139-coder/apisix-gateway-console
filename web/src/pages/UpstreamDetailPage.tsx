import { Navigate, useParams, useSearchParams } from 'react-router-dom';
import { ResourceWorkbench } from '../components/ResourceWorkbench';
import { UpstreamSections } from '../components/UpstreamSections';
import { useConsole } from '../context';
import { paths } from '../navigation';

export function LegacyUpstreamEditor() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const { envId } = useConsole();
  const next = new URLSearchParams(params);
  next.set('env', envId);
  next.set('edit', 'all');
  next.set('tab', 'config');
  return <Navigate replace to={paths.upstreams + '/detail/' + encodeURIComponent(id) + '?' + next} />;
}

export function UpstreamDetailPage() {
  return <ResourceWorkbench type="upstreams" sections={['basic', 'nodes', 'checks', 'advanced']}
    render={props => <UpstreamSections {...props} />} />;
}
