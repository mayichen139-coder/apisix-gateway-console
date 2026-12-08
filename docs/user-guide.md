# User Guide

## 1. Connect Your First APISIX Cluster

1. Sign in as an **Admin** account.
2. Navigate to **Settings → Environments** (or click **Connect First APISIX Cluster** on the empty onboarding screen).
3. Click **New Environment** and fill in:
   - **Environment ID & Name**: e.g., `prod` / `Production Gateway` or `test` / `Staging Gateway`
   - **Type**: `prod` (enables the persistent red production warning banner and confirmation checkbox) or `test`
   - **Mode**: `real`
   - **Admin API Endpoints**: one or more APISIX Admin API URLs (e.g., `http://10.0.1.11:9180`)
   - **Admin API Key**: your APISIX `X-API-KEY` (encrypted immediately via AES-256-GCM; never sent back to browsers)
4. Click **Probe** to verify connectivity, latency, and loaded HTTP/Stream plugins.

## 2. Managing HTTP Routes (L1 / L2 / L3)

- **L1 Route List (`/routes`)**:
  - Group routes by effective `Host` (including hosts inherited from bound `Service` objects) or switch to a flat table.
  - Filter by status (`Enabled` / `Disabled` / `Service Bound` / `External Drift`), Host, Service, Plugin, or Last Operator.
  - Use **Quick Peek** for fast inspection without leaving the list.
- **L2 Route Detail (`/routes/:id`)**:
  - Inspect the 4-stage forwarding topology (`Client → Route → Service → Upstream`).
  - Review the **Inheritance & Override Matrix**: APISIX replaces an inherited Service plugin completely when the same plugin name is configured on a Route—click **Compare Service Diff** to inspect exact differences.
  - Run local conflict detection against loaded routes or jump to the **Route Match Simulator** (`/simulator`).
- **L3 Split-Screen Route Editor (`/routes/:id/edit`)**:
  - Edit match rules (multi-URI list with bulk paste, HTTP methods, `vars` builder), Service/Upstream binding (reference Service, standalone Upstream, or inline Upstream), timeouts, and plugin orchestration.
  - Switch seamlessly between **Form** and **Monaco JSON** modes without losing fields.
  - Use the right-hand live preview rail to check effective inherited values before saving.

## 3. Dry-Run Validation, Diff & Rollback

- Clicking **Save** or **Delete** opens the **Dry-Run & Confirmation** modal:
  - Validates schema and dependency references.
  - Shows a side-by-side or unified Diff against live APISIX state (ignoring server-maintained `create_time`/`update_time` timestamps).
  - Prevents accidental saves when no effective changes exist.
- Every confirmed change creates an encrypted version snapshot under **History → Snapshots** (`/snapshots`):
  - Preview rollback impact with 4 pre-flight checks (target state, missing dependencies, external drift, hash match).
  - Restore deleted routes/services/upstreams under their **original resource ID**.

## 4. Sensitive Operation Audit & Import/Export

- **Audit Logs (`/audit`)**: Search all mutations and logins by resource ID, operator name, operator ID, action type, or summary; expand any row for full structured audit JSON.
- **Import & Export (`/settings/transfer`)**: Export selected resource types as JSON bundles (non-admin exports are always secret-masked) and preview dependency-ordered imports before execution.
- **Global Search**: Press `Cmd+K` / `Ctrl+K` anywhere to jump across pages, routes, services, upstreams, and plugins.
