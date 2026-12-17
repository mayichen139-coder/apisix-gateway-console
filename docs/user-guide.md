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

## 2. Overview and Command Palette

- The overview shows node connectivity, external drift, broken references, pending reconciliation, and recent changes before inventory and plugin statistics. Select an affected resource to open its workbench, or open a recent version to inspect the diff and rollback preview.
- Press `⌘K` or `Ctrl+K` to search the current environment. Combine plain keywords with `type:`, `host:`, or `plugin:` filters. Type `>` for environment switching, creation, simulation, version history, and node probe actions. Use the arrow keys to select and Enter to run an action. Actions follow page and environment permissions.

## 3. Resource Workbenches

- The HTTP route list groups by effective Host, including Hosts inherited from a Service. Use filters and Quick Peek to find a route, then open its workbench.
- HTTP routes, services, and upstreams support in-place edits, JSON, references, and version history. The inheritance view shows where effective settings come from and which Route plugin blocks replace Service configurations.
- Select **Simulate** from a route workbench to compare a draft with the live route set locally. Compare matches, forwarding targets, and plugin results before saving.
- Stream routes, SSL certificates, and consumers support both form and JSON editing in a single drawer. Other generic resources use JSON. The form preserves fields outside its controls, and invalid JSON must be fixed before switching back.

## 4. Review Changes and Roll Back

- Save opens Dry-Run validation and a diff of the live configuration and the candidate. Authorized configuration views, editors, and diffs show original values, including keys and credentials. Confirm production or high-risk changes as prompted. Deletion checks live references and uses the expected configuration hash.
- If the live version changes during a workbench edit, the `409` recovery flow can show the latest configuration alongside the draft. Confirm the new baseline, then review and retry the change.
- Changes leave an encrypted version snapshot and an audit record. Select a version to compare it with live configuration or another version. Rollback preview checks the current state, dependencies, drift, and live hash. Deleted resources can be restored under their original IDs.

## 5. Audit and Import or Export

- **Audit Logs** (`/audit`) can be filtered by resource ID, operator, action, and summary. Expand a row for structured audit details.
- **Import & Export** (`/settings/transfer`) exports selected resources as JSON bundles and previews imports in dependency order. Non-admin exports mask secrets.
