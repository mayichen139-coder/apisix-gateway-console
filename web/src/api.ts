import { QueryClient, useQuery } from '@tanstack/react-query';
import type { AuthSession, Items, Json, NativeType, Plugin, ResourceItem, ResourceList } from './types';

export const queryClient = new QueryClient({ defaultOptions: { queries: {
  staleTime: 60_000, gcTime: 10 * 60_000, retry: false, refetchOnWindowFocus: false,
}, mutations: { retry: false } } });

export class ApiError extends Error {
  constructor(public status: number, message: string, public payload: Record<string, Json>) {
    super(message);
  }
}
export async function api<T>(path: string, options: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const publicInfo = path === '/auth/info';
  const response = await fetch('/api/v1' + path, {
    credentials: 'same-origin', method: options.method ?? 'GET', signal: options.signal,
    headers: {
      Accept: 'application/json',
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401 && path !== '/auth/login' && !publicInfo) {
      queryClient.removeQueries({ predicate: (entry) => entry.queryKey[0] !== '/auth/me' });
      if (path !== '/auth/me') queryClient.setQueryData(['/auth/me'], null);
    }
    if (payload?.code === 'AUTH_UPSTREAM_UNAVAILABLE' && path !== '/auth/me') {
      void queryClient.invalidateQueries({ queryKey: ['/auth/me'] });
    }
    throw new ApiError(response.status, payload?.error ?? `请求失败 (HTTP ${response.status})`, payload ?? {});
  }
  if (payload === null) throw new Error('API 返回了空响应或非 JSON 内容');
  return payload as T;
}

export const segment = (id: string | number) => encodeURIComponent(id);
export const envPath = (env: string) => '/envs/' + segment(env);
export function withQuery(path: string, values: Record<string, string | undefined>) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value) query.set(key, value);
  return query.size ? path + '?' + query.toString() : path;
}
export function resourcePath(env: string, type: NativeType, id?: string) {
  const base = envPath(env) + '/resources/' + type;
  if (id === undefined) return base;
  return type === 'secrets' || id === 'validate' || id === 'item' ? withQuery(base + '/item', { id }) : base + '/' + segment(id);
}
export function resourceReadPath(env: string, type: NativeType, id?: string, includeRefs = false) {
  const path = resourcePath(env, type, id);
  return includeRefs ? path : path + (path.includes('?') ? '&' : '?') + 'include_refs=0';
}
export function credentialsPath(env: string, username: string, id?: string) {
  const base = envPath(env) + '/consumers/' + segment(username) + '/credentials';
  return id === undefined ? base : base + '/' + segment(id);
}
export function useSession() {
  return useQuery({
    queryKey: ['/auth/me'],
    queryFn: ({ signal }) => api<AuthSession | null>('/auth/me', { signal }),
    staleTime: 60_000,
    refetchInterval: (query) => query.state.data?.user.auth_source === 'oidc' && !query.state.error ? 60_000 : false,
  });
}

export function useApi<T>(path: string, enabled = true, staleTime?: number) {
  return useQuery({ queryKey: [path], queryFn: ({ signal }) => api<T>(path, { signal }), enabled, ...(staleTime !== undefined ? { staleTime } : {}) });
}
export const useResources = (env: string, type: NativeType, enabled = true) => useApi<ResourceList>(resourceReadPath(env, type), Boolean(env) && enabled);
export const useResource = (env: string, type: NativeType, id: string, enabled = true, includeRefs = false) => useApi<ResourceItem>(resourceReadPath(env, type, id, includeRefs), Boolean(env && id) && enabled, includeRefs ? 15_000 : undefined);
export const usePlugins = (env: string, enabled = true) => useApi<Items<Plugin>>(envPath(env) + '/plugins', Boolean(env) && enabled, 5 * 60_000);
export const usePluginDetail = (env: string, name: string, subsystem?: string, enabled = true) =>
  useApi<Items<Plugin>>(withQuery(envPath(env) + '/plugins', { name, subsystem, include_schema: '1' }), Boolean(env && name) && enabled, 10 * 60_000);
export function refreshEnvironment(env: string) {
  return queryClient.invalidateQueries({ predicate: ({ queryKey }) => {
    const key = String(queryKey[0]);
    const prefix = envPath(env);
    return key === prefix || key.startsWith(prefix + '/');
  } });
}
