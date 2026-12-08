# Architecture & Security Model

## Design Principles

1. **Strict Zero Intrusion**: The console treats Apache APISIX as the single source of truth. It communicates exclusively through the standard APISIX Admin API (`/apisix/admin/*`) and never writes custom fields into APISIX objects, modifies `config.yaml`, installs node agents, or touches etcd directly.
2. **Single Binary, Zero External Dependencies**: The Go backend embeds the compiled React 19 frontend (`server/webembed`) and stores console metadata (environments, users, encrypted snapshots, audit logs, templates) in a pure-Go SQLite WAL database (`modernc.org/sqlite`).
3. **Safety-First Mutations**: Every configuration write or deletion passes through a Dry-Run pre-flight check, reference impact check, live hash optimistic lock, encrypted pre-backup snapshot, and post-change audit log.

## High-Level Data Flow

```mermaid
flowchart TD
  UI["React 19 SPA (AntD 5 + Monaco)"] -->|Cookie Session / REST JSON| API["Go API Layer (chi)"]
  API --> Auth["Auth & RBAC (Argon2id / HMAC / OIDC)"]
  API --> Svc["Resource & Rollback Service"]
  Svc --> Store[("SQLite WAL: envs, users, snapshots, operation_logs")]
  Svc --> Crypto["AES-256-GCM & Secret Masking"]
  Svc --> GW["APISIX Admin API Client (HA Failover + Reconcile)"]
  GW --> APISIX["Apache APISIX 3.x Admin API (:9180)"]
```

## Multi-Node Admin API Resilience

When an environment is configured with multiple APISIX Admin API endpoints (e.g., a 3-node production cluster):
- **Read Failover**: Read operations automatically fail over across healthy endpoints.
- **Write Timeout Reconciliation**: If a write times out after reaching the gateway, the console records a `pending_reconcile` log and reconciles the exact resource ID against live Admin API state instead of blindly replaying duplicate mutations.
- **Node Probing**: Administrators can probe every configured Admin API node for latency, HTTP/Stream loaded plugin counts, and plugin hash consistency across the cluster.

## Encryption, Secret Masking & Lossless Rollback

- **At-Rest Encryption**: Admin API keys, OIDC client secrets, and resource snapshot payloads are encrypted with **AES-256-GCM** using `CONSOLE_MASTER_KEY`.
- **Automatic Masking**: Before returning any resource JSON or snapshot diff to the browser, sensitive fields (`password`, `secret`, `token`, `api_key`, `tls.client_key`, `*_key`, etc.) are replaced with a redacted placeholder.
- **Lossless Edit & Rollback**: When a user saves an edited resource with untouched masked fields, or rolls back to an earlier encrypted snapshot, the backend restores the original secret values in memory before calling the APISIX Admin API. Plaintext secrets are never sent to the browser.

## Audit Logs & Last Operator Attribution

- All sensitive mutations (create, update, delete, rollback, import, export, template changes, and logins) are persisted in `operation_logs` with request ID, client IP, actor ID, actor name, action, before/after snapshot IDs, and summary.
- Core resource lists and detail views enrich APISIX responses on the fly using a single indexed SQL window-function query (`LatestResourceOps`)—displaying **Last Operator ID, Name & Timestamp** without altering APISIX resource schemas.
