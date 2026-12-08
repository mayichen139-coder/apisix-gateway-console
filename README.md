<div align="center">

<img src="web/public/favicon.svg" width="76" height="76" alt="APISIX Gateway Console Logo" />

# APISIX Gateway Console

**A modern, zero-intrusion Apache APISIX 3.x Web UI, Dashboard Alternative & Multi-Cluster API Gateway Control Plane.**

Single Go binary · Embedded React 19 + Ant Design 5 + Monaco Editor · Pure-Go SQLite WAL · Dry-Run Diff & Encrypted Rollback

[![License](https://img.shields.io/badge/License-Apache_2.0-2563EB.svg?style=flat-square)](LICENSE)
[![Apache APISIX](https://img.shields.io/badge/Apache_APISIX-3.x_%2F_3.15+-1D4ED8.svg?style=flat-square)](https://apisix.apache.org/)
[![Go](https://img.shields.io/badge/Go-1.25+-00ADD8.svg?style=flat-square&logo=go&logoColor=white)](https://go.dev/)
[![React](https://img.shields.io/badge/React-19-61DAFB.svg?style=flat-square&logo=react&logoColor=black)](https://react.dev/)
[![Docker](https://img.shields.io/badge/Docker-Ready-2496ED.svg?style=flat-square&logo=docker&logoColor=white)](Dockerfile)
[![Zero CGO](https://img.shields.io/badge/Storage-SQLite_WAL_(Zero_CGO)-0EA5E9.svg?style=flat-square)](server/go.mod)

**English** | [简体中文](README_ZH.md)

[Why This Project](#-background--why-apisix-gateway-console) · [Features](#-key-features) · [Screenshots](#-screenshots) · [Quick Start](#-quick-start) · [Configuration](#-configuration) · [Architecture](#-architecture) · [Documentation](#-documentation)

<br/>

<img src="docs/images/overview-light.png" alt="APISIX Gateway Console Dashboard Overview" width="100%" />

</div>

---

## 💡 Background & Why APISIX Gateway Console?

[Apache APISIX](https://apisix.apache.org/) is one of the fastest cloud-native API Gateways, yet operating APISIX 3.x clusters in production still comes with painful day-2 gaps:

- The legacy official `apisix-dashboard` has long stalled on older schemas, requires **direct etcd access**, lacks multi-cluster isolation, and does not visualize APISIX's **Route ↔ Service inheritance & full-block plugin override** behavior.
- Managing production routes directly via `curl` or raw Admin API JSON lacks **pre-flight validation, live diff, RBAC, audit trails, secret masking, and one-click rollback**.

**APISIX Gateway Console** is built as a drop-in, production-grade **Apache APISIX 3.x Admin UI / Dashboard replacement**:

| Capability | APISIX Gateway Console | Legacy APISIX Dashboard | Raw Admin API (`curl`) |
|---|:---:|:---:|:---:|
| **Apache APISIX 3.x / 3.15+ Native Support** | ✅ Full 13+ resource types | ❌ Stalled / schema drift | ✅ Manual JSON |
| **Zero-Intrusion (Admin API Only, No etcd Access)** | ✅ Zero data-plane risk | ❌ Requires direct etcd | ✅ |
| **Multi-Cluster Switching & HA Read Failover** | ✅ Prod / Test + 3-node probe | ❌ Single cluster | ❌ Manual scripts |
| **Service Inheritance & Plugin Override Matrix** | ✅ Visual topology + Service Diff | ❌ Hidden | ❌ Manual mental merge |
| **Dry-Run Validation & Live JSON Diff** | ✅ Unified & Side-by-Side Diff | ❌ | ❌ |
| **Encrypted Version Snapshots & Lossless Rollback** | ✅ AES-256-GCM + Deleted ID Recovery | ❌ | ❌ |
| **RBAC, OIDC SSO & Sensitive Operation Audit** | ✅ Local RBAC + Standard OIDC + Last Operator | ⚠️ Basic auth only | ❌ |
| **Deployment Footprint** | ✅ 1× 15 MB Go Binary (SQLite WAL) | ⚠️ Go + etcd coupling | — |

---

## ✨ Key Features

### 🛡️ Zero-Intrusion & Multi-Cluster High Availability
- **Admin API Only**: Never patches APISIX, never edits `config.yaml`, never deploys sidecar agents, and never touches etcd directly. Console downtime has **zero impact** on live gateway traffic.
- **Multi-Node Resilience**: Supports multi-endpoint Admin API read failover, write-timeout exact-ID reconciliation, and one-click cluster probing (node latency, loaded HTTP/Stream plugin counts, and cluster-wide plugin fingerprint consistency).
- **Production Safety Guardrails**: Persistent crimson `PRODUCTION` banner, optimistic hash locking, reference impact checks before deletion, and mandatory confirmation checkboxes.

### 🔀 L1 / L2 / L3 Route Governance & Service Inheritance Visibility
- **L1 Inventory**: Group HTTP routes by effective `Host` (including hosts inherited from bound `Service` objects), filter by status/service/plugin/external-drift, inspect via Quick-Peek drawer, and track **Last Operator (Name + ID + Time)** directly on resource tables.
- **L2 Detail Topology**: 4-stage visual request path (`Client → HTTP Route → Service → Upstream`), **Inheritance & Override Matrix** explicitly highlighting APISIX's full-block plugin replacement semantics with 1-click Service Diff, and local **Route Match Simulator** (`radixtree_host_uri`).
- **L3 Split-Screen Editor**: Lossless **Form ↔ Monaco JSON** dual-mode editor with real-time JSON Schema validation, visual forms for high-frequency plugins (`forward-auth`, `proxy-rewrite` with local regex sandbox, `traffic-split`, `limit-count`, `cors`, `real-ip`), and a live inheritance & conflict preview rail.

### ⏪ Encrypted Snapshots, External Drift & Lossless Rollback
- **Automatic Pre-Change Backups**: Every mutation captures an encrypted **AES-256-GCM** snapshot in SQLite WAL.
- **Secret Masking & Lossless Restore**: Sensitive fields (`*_key`, `secret`, `password`, `token`, `tls.client_key`) are redacted in APIs and Diffs, and restored losslessly in server memory during edits or rollbacks.
- **4-Point Rollback Pre-Flight & Deleted Recovery**: Verifies live hash, external drift, and missing upstream/service dependencies before restoring—and can **recreate deleted routes/services/upstreams under their original resource ID**.

### 🔐 Enterprise RBAC, OIDC SSO & Audit Trail
- **Built-In RBAC**: Argon2id password hashing, environment-scoped roles (`Admin` / `Operator` / `Viewer`), login rate limiting, and server-side session revocation.
- **Standard OIDC / SSO Ready**: Works out of the box with Keycloak, Authentik, Okta, Authelia, Dex, and any RS256 OIDC provider (Authorization Code + PKCE + RP-Logout), with automatic local break-glass login fallback if the IdP is unreachable.
- **Full Audit Logs & Optional Watermark**: Records every mutation, rollback, export/import, and login with actor identity and snapshot links; supports an optional `CONSOLE_WATERMARK_ENABLED` user/date watermark.

### 📦 Complete Apache APISIX 3.x Resource Coverage
Manage **HTTP Routes**, **Stream Routes (L4 TCP/UDP/gRPC)**, **Services**, **Upstreams**, **Consumers & Credentials**, **Consumer Groups**, **Plugin Catalog & Custom Lua Plugins**, **Plugin Configs**, **Global Rules**, **Plugin Metadata**, **Plugin Templates**, **SSL Certificates**, **Secrets (Vault/KMS)**, and **gRPC Protos**.

---

## 📸 Screenshots

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/routes-list.png" alt="HTTP Routes Host-Grouped Inventory" />
      <br/><sub><b>L1 HTTP Routes</b> — Host grouping, URI/method chips, Service badges & Last Operator</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/route-detail-inheritance.png" alt="4-Stage Topology and Service Inheritance Matrix" />
      <br/><sub><b>L2 Route Detail</b> — 4-stage forwarding topology & Service Inheritance/Override Matrix</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/route-editor.png" alt="L3 Split-Screen Route Editor with Live Preview" />
      <br/><sub><b>L3 Split-Screen Editor</b> — Dual-mode Form/Monaco JSON + real-time inheritance & conflict rail</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/snapshots-rollback.png" alt="Version Snapshots and Deleted Resource Recovery" />
      <br/><sub><b>Snapshots & Rollback</b> — Encrypted version timeline, live Diff & deleted ID recovery</sub>
    </td>
  </tr>
  <tr>
    <td align="center" colspan="2">
      <img src="docs/images/overview-dark.png" alt="Dark Mode Overview Dashboard" width="92%" />
      <br/><sub><b>Full Dark Mode</b> — High-contrast dark theme with multi-node cluster probe & plugin distribution</sub>
    </td>
  </tr>
</table>

---

## 🚀 Quick Start

### Option 1: 30-Second Local Demo (No APISIX Required)

Explore the full console immediately using built-in sanitized mock `PROD` (3-node) & `TEST` environments—including Service inheritance, external drift, rollback, and audit logs:

```bash
# 1. Build embedded React frontend + zero-CGO single Go binary (~15 MB)
make build

# 2. Launch with built-in demo clusters enabled
./bin/apisix-console
```

Open **`http://127.0.0.1:8080`** and sign in with built-in demo accounts:

| Role | Username | Password | Scope |
|---|---|---|---|
| **Admin** | `admin` | `Admin@123456` | Full control (clusters, users, OIDC, unmasked export) |
| **Operator** | `operator` | `Operator@123456` | Read/write/delete/rollback resources |
| **Viewer** | `viewer` | `Viewer@123456` | Read-only with masked secrets |

### Option 2: Production Deployment with Docker Compose

```bash
git clone https://github.com/mayichen139-coder/apisix-gateway-console.git
cd apisix-gateway-console

cp .env.example .env
# Generate two independent 32-byte Base64 secrets and update .env:
#   openssl rand -base64 32   -> CONSOLE_MASTER_KEY
#   openssl rand -base64 32   -> CONSOLE_SESSION_SECRET
#   Set a strong CONSOLE_ADMIN_PASSWORD

docker compose up -d
```

Open **`http://localhost:8080`**, sign in as `admin`, and click **Connect First APISIX Cluster** to add your Apache APISIX Admin API endpoint(s) and `X-API-KEY`.

### Option 3: Standalone Linux Binary (`systemd`)

See [Deployment Guide](docs/deployment.md) for single-binary `systemd` setup, SSH deployment (`deploy/deploy.sh`), Nginx HTTPS reverse proxy, and SQLite backup best practices.

---

## ⚙️ Configuration

| Environment Variable | Default | Description |
|---|---|---|
| `CONSOLE_ADDR` | `:8080` | HTTP server listen address |
| `CONSOLE_PUBLIC_URL` | *(empty)* | External base URL (required for OIDC callback & post-logout URLs) |
| `CONSOLE_DB_PATH` | `./data/console.db` | SQLite WAL file path |
| `CONSOLE_SEED_DEMO` | `true` (`false` in Docker) | Seed built-in mock `prod`/`test` clusters on first startup |
| `CONSOLE_ADMIN_USER` | `admin` | Initial local administrator username |
| `CONSOLE_ADMIN_PASSWORD` | `Admin@123456` | Initial local administrator password (rotate immediately in production) |
| `CONSOLE_MASTER_KEY` | *(auto-generated file)* | 32-byte Base64 AES-256-GCM key for Admin Keys, OIDC secrets & snapshots |
| `CONSOLE_SESSION_SECRET` | *(auto-generated file)* | 32-byte Base64 HMAC-SHA256 signing key for session cookies |
| `CONSOLE_WATERMARK_ENABLED` | `false` | Opt-in subtle page watermark displaying logged-in user and date |
| `GOMEMLIMIT` | *(Go default)* | Optional Go soft memory limit (e.g., `64MiB`) |

---

## 🏗️ Architecture

```mermaid
flowchart LR
  Browser["Browser (React 19 + AntD 5 + Monaco)"] -->|HTTPS / HTTP| Console["APISIX Gateway Console (Go 1.25 Single Binary)"]
  Console -->|AES-256-GCM Snapshots & Audit Logs| SQLite[("SQLite WAL (Pure Go)")]
  Console -.->|Optional Standard OIDC / PKCE| IdP["OIDC Identity Provider (Keycloak / Authentik / Okta)"]
  Console -->|Admin API (:9180) + HA Failover| APISIX1["Apache APISIX Prod Cluster"]
  Console -->|Admin API (:9180)| APISIX2["Apache APISIX Test / Staging Cluster"]
```

---

## 🛠️ Tech Stack & Development

- **Backend**: Go 1.25, `chi/v5`, `modernc.org/sqlite` (zero-CGO WAL), `x/crypto/argon2`, AES-256-GCM, RS256 OIDC/JWKS
- **Frontend**: React 19, TypeScript 5.9, Vite 6, Ant Design 5, TanStack Query 5, Monaco Editor

```bash
# Start backend dev server (:8080)
make dev-server

# Start frontend dev server (:5173, proxies /api -> :8080)
make dev-web

# Run full Go race tests + TypeScript typecheck
make test
```

---

## 📚 Documentation

- [Architecture & Security Model](docs/architecture.md)
- [Deployment Guide (Docker Compose, Binary, Systemd, HTTPS)](docs/deployment.md)
- [User Guide (Routes, Service Inheritance, Rollback & Audit)](docs/user-guide.md)
- [OIDC SSO & RBAC Integration](docs/oidc-sso.md)
- [Contributing Guide](CONTRIBUTING.md) · [Security Policy](SECURITY.md)

## 🤝 Contributing & License

Contributions, bug reports, and feature discussions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a Pull Request.

If this project helps you manage Apache APISIX more safely, consider giving it a **⭐ Star** on GitHub!

Licensed under the [Apache License 2.0](LICENSE).
