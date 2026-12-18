import { createContext, useCallback, useContext, useEffect, useId } from 'react';
import { envPath, usePlugins, useResources } from './api';
import type { Environment, ResourceItem, Role, User } from './types';

export interface ConsoleState {
  env?: Environment; envs: Environment[]; envId: string; user: User; role: Role;
  canWrite: boolean; dark: boolean; setDirty: (key: string, dirty: boolean) => void;
}
export const ConsoleContext = createContext<ConsoleState | null>(null);
export function useConsole() {
  const context = useContext(ConsoleContext);
  if (!context) throw new Error('ConsoleContext missing');
  return context;
}
export function useDirty(dirty: boolean) {
  const { setDirty } = useConsole();
  const id = useId();
  useEffect(() => {
    setDirty(id, dirty);
    return () => setDirty(id, false);
  }, [id, dirty, setDirty]);
  return useCallback(() => setDirty(id, false), [id, setDirty]);
}
const emptyResources: ResourceItem[] = [];
export function useRouteContext() {
  const { envId } = useConsole();
  const services = useResources(envId, 'services');
  const upstreams = useResources(envId, 'upstreams');
  const configs = useResources(envId, 'plugin_configs');
  const globalRules = useResources(envId, 'global_rules');
  const plugins = usePlugins(envId);
  return {
    services: services.data?.items ?? emptyResources, upstreams: upstreams.data?.items ?? emptyResources,
    configs: configs.data?.items ?? emptyResources, globalRules: globalRules.data?.items ?? emptyResources,
    plugins: plugins.data?.items ?? undefined,
    loading: [services, upstreams, configs, plugins].some((query) => query.isLoading),
    errors: [services, upstreams, configs, plugins].flatMap((query) => query.error ? [query.error] : []),
    retry: () => Promise.all([services.refetch(), upstreams.refetch(), configs.refetch(), globalRules.refetch(), plugins.refetch()]),
  };
}
export const snapshotsPath = (envId: string) => envPath(envId) + '/snapshots';
