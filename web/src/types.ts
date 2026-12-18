export type Json = null | boolean | number | string | Json[] | JsonObject;
export type JsonObject = { [key: string]: Json | undefined };

export type Role = 'Admin' | 'Operator' | 'Viewer';
export interface User {
  id: string; login: string; display_name: string; global_role: Role;
  env_roles: Record<string, Role> | null; auth_source: 'local' | 'oidc'; status: string; last_login_at?: string;
  email?: string; synced_at?: string; roles?: string[]; permissions?: string[]; menus?: MenuNode[];
}
export interface MenuNode {
  id: string; parentId: string; name: string; url: string; menuType: number; perms: string; hidden: boolean;
}
export interface AuthInfo {
  demo_mode: boolean; watermark_enabled?: boolean; oidc_enabled: boolean; oidc_display_name: string; oidc_healthy: boolean;
  local_login_enabled: boolean; auth_admin_url: string;
}
export interface AuthSession { user: User; auth_admin_url: string }
export interface OIDCSettings {
  enabled: boolean; display_name: string; issuer: string; integration_base_url: string; auth_admin_url: string;
  user_client_id: string; user_client_secret_mask?: string;
  machine_client_id: string; machine_client_secret_mask?: string;
  scopes: string[]; local_login_enabled: boolean; rp_logout_enabled: boolean;
  callback_url: string; post_logout_url: string;
}
export interface OIDCCheck { name: string; status: 'ok' | 'error' | 'skipped'; detail: string }
export interface Endpoint { url: string; alias: string }
export interface Environment {
  id: string; name: string; env_type: 'prod' | 'test'; mode: 'real' | 'mock';
  endpoints: Endpoint[]; admin_key_mask?: string; timeout_ms: number; stream_ports: string; description: string;
}
export interface ProbeEndpoint extends Endpoint {
  status: 'ok' | 'error'; latency_ms: number; plugins_hash?: string; http_plugin_count: number;
  stream_plugin_count: number; error?: string; checked_at: string;
}
export interface Probe {
  env_id: string; apisix_version: string; consistent: boolean; endpoints: ProbeEndpoint[] | null;
}

export const resourceNames = {
  routes: 'HTTP 路由', stream_routes: 'Stream 路由', services: '服务管理', upstreams: '上游管理',
  protos: 'Proto 管理', consumers: '消费者与凭证', credentials: '消费者凭证', consumer_groups: '消费者分组',
  plugin_configs: '公共插件配置', global_rules: '全局规则', plugin_metadata: '插件元数据', ssls: 'SSL 证书', secrets: '密钥管理',
} as const;
export type ResourceType = keyof typeof resourceNames;
export type NativeType = Exclude<ResourceType, 'credentials'>;
export interface Reference { type: ResourceType; id: string; name?: string; note?: string }
export interface ResourceItem {
  id: string; value: JsonObject; hash: string; external_drift: boolean; ref_count?: number;
  type?: NativeType; references?: Reference[] | null;
  last_operator_id?: string; last_operator_name?: string; last_operated_at?: string;
}
export interface Items<T> { items: T[] | null }
export interface ResourceList extends Items<ResourceItem> { type: NativeType; total: number }
export interface Validation {
  valid: boolean; errors: Json[] | null; warnings: Json[] | null; current_masked: JsonObject | null;
  candidate_masked: JsonObject; current_hash?: string; external_drift: boolean; impacted_refs: Reference[] | null;
}
export interface Snapshot {
  id: string; env_id: string; resource_type: ResourceType; resource_id: string; resource_name: string;
  version_no: number; action: string; operator: string; status: string; summary: string;
  source_snapshot_id?: string; payload_masked?: JsonObject; payload_hash: string; created_at: string;
}
export interface RollbackPreview {
  snapshot: Snapshot; can_restore: boolean; is_deleted_resource: boolean; live_masked: JsonObject | null;
  live_hash: string; external_drift: boolean;
  checks: { key: string; status: 'ok' | 'warn' | 'error'; title: string; message: string }[];
}
export interface OperationLog {
  id: string; request_id: string; env_id: string; actor_id: string; actor_external_id?: string;
  actor_login: string; actor_name?: string; client_ip: string;
  resource_type: ResourceType; resource_id: string; action: string; before_snapshot_id?: string;
  after_snapshot_id?: string; version_label: string; result: string; summary: string; created_at: string;
}
export interface Plugin {
  name: string; subsystem: string; category: string; priority: number; loaded: boolean; custom: boolean;
  phases: string[] | null; desc: string; schema?: JsonObject; metadata_schema?: JsonObject;
  consumer_schema?: JsonObject; bound_count?: number;
}
export interface PluginTemplate {
  id: string; owner_id: string; name: string; plugin_name: string; subsystem: string; description: string;
  schema_fingerprint: string; config: JsonObject; created_at: string;
}
export interface OverviewIssue {
  kind: 'drift' | 'broken_reference' | 'missing_live' | 'pending';
  resource: Reference; target?: Reference; version?: string;
}
export interface Overview {
  env: Environment; probe: Probe | null; counts: Record<string, number>;
  loaded_http_plugins: number; loaded_stream_plugins: number; recent_snapshots: Snapshot[] | null;
  issues?: OverviewIssue[]; unavailable_types?: ResourceType[]; probe_error?: string;
}

export const actionLabels: Record<string, string> = {
  create: '新建', update: '更新', delete: '删除', rollback: '回滚', sync: '同步基线', import: '导入', export: '导出',
  'pre-backup': '前置备份', create_template: '新建模板', delete_template: '删除模板',
  oidc_login: '统一认证登录', local_login: '本地登录', local_login_failed: '登录失败',
};
