<div align="center">

<img src="web/public/favicon.svg" width="76" height="76" alt="APISIX Gateway Console Logo" />

# APISIX Gateway Console

**现代化、零侵入的 Apache APISIX 3.x 可视化管理控制台（APISIX Dashboard 替代方案 · 多集群 API 网关管控台）**

Go 零 CGO 单二进制 · 内嵌 React 19 + Ant Design 5 + Monaco 编辑器 · 纯 Go SQLite WAL · Dry-Run 差异校验与加密无损回滚

[![License](https://img.shields.io/badge/License-Apache_2.0-2563EB.svg?style=flat-square)](LICENSE)
[![Apache APISIX](https://img.shields.io/badge/Apache_APISIX-3.x_%2F_3.15+-1D4ED8.svg?style=flat-square)](https://apisix.apache.org/)
[![Go](https://img.shields.io/badge/Go-1.25+-00ADD8.svg?style=flat-square&logo=go&logoColor=white)](https://go.dev/)
[![React](https://img.shields.io/badge/React-19-61DAFB.svg?style=flat-square&logo=react&logoColor=black)](https://react.dev/)
[![Docker](https://img.shields.io/badge/Docker-Ready-2496ED.svg?style=flat-square&logo=docker&logoColor=white)](Dockerfile)
[![Zero CGO](https://img.shields.io/badge/Storage-SQLite_WAL_(Zero_CGO)-0EA5E9.svg?style=flat-square)](server/go.mod)

[English](README.md) | **简体中文**

[项目背景与对比](#-项目背景为什么需要-apisix-gateway-console) · [核心特性](#-核心特性) · [界面预览](#-界面截图预览) · [快速开始](#-快速开始) · [配置参数](#️-环境变量配置) · [系统架构](#️-系统架构) · [文档导航](#-文档导航)

<br/>

<img src="docs/images/overview-light.png" alt="APISIX Gateway Console 概览大盘" width="100%" />

</div>

---

## 💡 项目背景：为什么需要 APISIX Gateway Console？

[Apache APISIX](https://apisix.apache.org/) 是高性能云原生 API 网关，但在生产落地 APISIX 3.x 时，团队普遍面临以下运维痛点：

- 原官方 `apisix-dashboard` 长期停滞且与 APISIX 3.x Schema 存在漂移，部署需要**直连 etcd**，缺乏多集群切换能力，也无法看清 APISIX 的 **Route ↔ Service 继承与插件整块覆盖** 语义。
- 直接通过 `curl` 或手工拼装 Admin API JSON 维护线上路由，缺乏 **变更前 Dry-Run 校验、可视化 Diff、多角色 RBAC、操作审计留痕、敏感密钥脱敏与一键版本回滚**，极易引发误操作事故。

**APISIX Gateway Console** 定位为可独立部署、零侵入、生产可用的 **Apache APISIX 3.x Web 管理台与 Dashboard 现代替代方案**：

| 核心能力 | APISIX Gateway Console | 传统 APISIX Dashboard | 直接调用 Admin API (`curl`) |
|---|:---:|:---:|:---:|
| **Apache APISIX 3.x / 3.15+ 全量资源支持** | ✅ 完整覆盖 13+ 类原生资源 | ❌ 长期滞后 / Schema 漂移 | ✅ 手工拼 JSON |
| **严格零侵入（仅走 Admin API，不直连 etcd）** | ✅ 数据面零风险 | ❌ 强依赖直连 etcd | ✅ |
| **多集群切换与多节点高可用读容错** | ✅ Prod / Test + 多节点探活 | ❌ 单集群 | ❌ 自写脚本 |
| **Service 继承与插件整块覆盖可视化矩阵** | ✅ 4 阶段拓扑 + 一键 Service Diff | ❌ 不可见 | ❌ 人肉合并排查 |
| **Dry-Run 校验与实时配置 Diff** | ✅ 统一/并排双视图差异对照 | ❌ | ❌ |
| **加密版本快照与无损一键回滚** | ✅ AES-256-GCM + 已删资源按原 ID 恢复 | ❌ | ❌ |
| **RBAC、标准 OIDC 单点登录与操作审计** | ✅ 环境级 RBAC + OIDC + 最后操作人追踪 | ⚠️ 仅基础登录 | ❌ |
| **部署形态与资源占用** | ✅ 单个 ~15 MB Go 二进制（SQLite WAL） | ⚠️ Go + etcd 耦合 | — |

---

## ✨ 核心特性

### 🛡️ 严格零侵入与多集群高可用
- **纯 Admin API 交互**：不改 APISIX 源码与 `config.yaml`、不重启网关、不装节点 Agent、不直连 etcd；控制台升级或停机对线上业务流量零影响。
- **多节点容错与探活**：支持生产多节点 Admin API 只读故障转移、写超时精确 ID 自动对账，以及一键全集群节点探活（响应延迟、已加载 HTTP/Stream 插件数与全节点插件指纹一致性检测）。
- **生产环境安全护栏**：生产环境顶部常驻醒目 `PRODUCTION` 警示条、乐观锁防并发覆盖、删除前反向引用影响检查与变更二次确认。

### 🔀 L1 / L2 / L3 分层路由治理与服务继承视图
- **L1 资源列表**：HTTP 路由按有效 `Host` 分组（自动识别继承自 Service 的 Host），支持按状态/Service/插件/外部漂移筛选、速览抽屉，并在全核心列表直观展示 **最后操作人（姓名 + ID + 时间）**。
- **L2 独立详情页**：4 阶段可视化请求拓扑（`客户端 → HTTP Route → Service → Upstream`）、**继承与覆盖矩阵**（清晰标示 APISIX 同名插件整块覆盖行为并支持对比 Service 原配置 Diff），内置本地 **路由匹配模拟器**（`radixtree_host_uri`）。
- **L3 左右分屏编辑页**：**表单 ↔ Monaco JSON** 无损双模编辑与实时 Schema 校验，内置高频插件专用可视化表单（`forward-auth`、`proxy-rewrite` 含本地正则沙箱、`traffic-split`、`limit-count`、`cors`、`real-ip`），右侧固定实时继承与路由冲突预览栏。

### ⏪ 加密快照、漂移感知与无损回滚
- **写前自动留存快照**：每次变更与删除前均自动抓拍线上原始配置，经 **AES-256-GCM** 加密落盘 SQLite WAL。
- **全链路脱敏与无损还原**：私钥与密钥字段（`*_key`、`secret`、`password`、`token`、`tls.client_key` 等）在前端和 Diff 视图自动脱敏，编辑保留或版本回滚时由后端在内存中无损还原。
- **4 重回滚预检与误删恢复**：回滚前自动校验目标状态、上游/服务依赖完整性与外部漂移，支持将 **已删除的路由/服务/上游按原资源 ID 一键恢复**。

### 🔐 企业级 RBAC、标准 OIDC 单点登录与审计追溯
- **内置环境级 RBAC**：Argon2id 密码哈希、`Admin` / `Operator` / `Viewer` 三角色按环境细粒度授权、登录防爆破限流、登出与改密后服务端会话即时吊销。
- **开箱支持标准 OIDC / SSO**：兼容 Keycloak、Authentik、Okta、Authelia、Dex 等标准 RS256 OIDC 提供方（Authorization Code + PKCE + RP-Logout），IdP 不可用时自动降级本地应急登录。
- **全量敏感操作审计与按需水印**：完整记录变更人姓名/ID、来源 IP、操作动作与关联版本快照；支持通过 `CONSOLE_WATERMARK_ENABLED=true` 按需开启含登录人与日期的全局防截屏水印。

### 📦 完整覆盖 Apache APISIX 3.x 原生资源
一站式纳管 **HTTP 路由**、**Stream 路由（四层 TCP/UDP/gRPC）**、**服务（Services）**、**上游（Upstreams）**、**消费者与多凭证（Consumers & Credentials）**、**消费者分组**、**插件目录与自定义 Lua 插件发现**、**公共插件配置**、**全局规则**、**插件元数据**、**配置模板**、**SSL 证书**、**密钥管理（Vault/KMS）** 与 **Proto 定义**。

---

## 📸 界面截图预览

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/routes-list.png" alt="HTTP 路由按 Host 分组列表" />
      <br/><sub><b>L1 HTTP 路由列表</b> — 按 Host 分组、URI/方法标签、Service 关联与最后操作人列</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/route-detail-inheritance.png" alt="4 阶段请求拓扑与服务继承矩阵" />
      <br/><sub><b>L2 路由详情页</b> — 4 阶段请求转发拓扑与 Service 继承/覆盖矩阵</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/route-editor.png" alt="L3 分屏路由编辑器与实时预览栏" />
      <br/><sub><b>L3 左右分屏编辑器</b> — 表单/Monaco JSON 双模切换 + 右侧实时继承与冲突预检</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/snapshots-rollback.png" alt="版本快照与已删资源一键恢复" />
      <br/><sub><b>版本快照与回滚</b> — 加密历史时间线、差异对比与已删除资源按原 ID 恢复</sub>
    </td>
  </tr>
  <tr>
    <td align="center" colspan="2">
      <img src="docs/images/overview-dark.png" alt="深色模式概览大盘" width="92%" />
      <br/><sub><b>深色主题模式</b> — 全页面原生适配深浅双主题、三节点集群探活与插件使用分布</sub>
    </td>
  </tr>
</table>

---

## 🚀 快速开始

### 方式一：30 秒本地体验（无需预先安装 APISIX）

内置脱敏的 `PROD`（三节点）与 `TEST` 模拟演示集群，启动即可完整体验服务继承、外部漂移、配置 Diff、回滚与审计日志：

```bash
# 1. 一键构建内嵌前端并编译零 CGO 单二进制（约 15 MB）
make build

# 2. 启动控制台（默认开启内置 Mock 演示环境）
./bin/apisix-console
```

浏览器访问 **`http://127.0.0.1:8080`**，可使用内置演示账号登录：

| 角色 | 账号 | 密码 | 权限范围 |
|---|---|---|---|
| **管理员（Admin）** | `admin` | `Admin@123456` | 全权管理（环境、账号、OIDC、完整导出） |
| **运维（Operator）** | `operator` | `Operator@123456` | 网关资源读写、删除与版本回滚 |
| **只读（Viewer）** | `viewer` | `Viewer@123456` | 脱敏只读查看与审计查阅 |

### 方式二：Docker Compose 独立生产部署

```bash
git clone https://github.com/mayichen139-coder/apisix-gateway-console.git
cd apisix-gateway-console

cp .env.example .env
# 生成两组 32 字节 Base64 密钥并写入 .env：
#   openssl rand -base64 32   -> CONSOLE_MASTER_KEY
#   openssl rand -base64 32   -> CONSOLE_SESSION_SECRET
#   设置高强度初始密码 CONSOLE_ADMIN_PASSWORD

docker compose up -d
```

打开 **`http://localhost:8080`** 使用管理员登录后，点击首页 **接入首个 APISIX 集群**，填入 Apache APISIX Admin API 地址与 `X-API-KEY` 即可纳管真实网关。

### 方式三：Linux 单二进制 + `systemd` 部署

完整的单二进制部署、SSH 参数化发布脚本（`deploy/deploy.sh`）、Nginx HTTPS 反向代理与 SQLite 备份指引详见 [独立部署指南](docs/deployment.md)。

---

## ⚙️ 环境变量配置

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `CONSOLE_ADDR` | `:8080` | HTTP 服务监听地址 |
| `CONSOLE_PUBLIC_URL` | *(空)* | 控制台外部访问根地址（启用 OIDC 回调与登出跳转时必填） |
| `CONSOLE_DB_PATH` | `./data/console.db` | SQLite WAL 数据文件路径 |
| `CONSOLE_SEED_DEMO` | `true`（Docker 默认 `false`） | 首次启动是否初始化模拟演示集群 |
| `CONSOLE_ADMIN_USER` | `admin` | 初始本地管理员登录账号 |
| `CONSOLE_ADMIN_PASSWORD` | `Admin@123456` | 初始本地管理员密码（生产环境请务必覆盖并及时轮换） |
| `CONSOLE_MASTER_KEY` | *(首次自动生成文件)* | 32 字节 Base64 主密钥（AES-256-GCM 加密 Admin Key、OIDC 密钥与快照） |
| `CONSOLE_SESSION_SECRET` | *(首次自动生成文件)* | 32 字节 Base64 会话签名密钥（HMAC-SHA256） |
| `CONSOLE_WATERMARK_ENABLED` | `false` | 按需开启全局页面水印（展示登录人信息与当前日期） |
| `GOMEMLIMIT` | *(Go 默认)* | 可选 Go 软内存上限（如 `64MiB`） |

---

## 🏗️ 系统架构

```mermaid
flowchart LR
  Browser["浏览器 (React 19 + AntD 5 + Monaco)"] -->|HTTPS / HTTP| Console["APISIX Gateway Console (Go 1.25 单二进制)"]
  Console -->|AES-256-GCM 加密快照与审计日志| SQLite[("SQLite WAL (纯 Go)")]
  Console -.->|可选标准 OIDC / PKCE| IdP["OIDC 统一认证提供方 (Keycloak / Authentik / Okta)"]
  Console -->|Admin API (:9180) + 读故障转移| APISIX1["Apache APISIX 生产集群"]
  Console -->|Admin API (:9180)| APISIX2["Apache APISIX 测试集群"]
```

---

## 🛠️ 技术栈与本地开发

- **后端**：Go 1.25、`chi/v5`、`modernc.org/sqlite`（零 CGO WAL）、`x/crypto/argon2`、AES-256-GCM、RS256 OIDC/JWKS
- **前端**：React 19、TypeScript 5.9、Vite 6、Ant Design 5、TanStack Query 5、Monaco Editor

```bash
# 启动后端开发服务（:8080）
make dev-server

# 启动前端开发服务（:5173，自动代理 /api 至 :8080）
make dev-web

# 运行全量 Go 竞态单元测试与 TypeScript 类型校验
make test
```

---

## 📚 文档导航

- [架构与安全设计](docs/architecture.md)
- [独立部署指南（Docker Compose / 单二进制 / Systemd / HTTPS）](docs/deployment.md)
- [使用手册（路由治理 / 服务继承 / 版本回滚 / 审计）](docs/user-guide.md)
- [OIDC 单点登录与 RBAC 接入指南](docs/oidc-sso.md)
- [贡献指南](CONTRIBUTING.md) · [安全策略](SECURITY.md)

## 🤝 参与贡献与开源协议

欢迎提交 Issue、Feature Request 与 Pull Request！参与开发前请先查阅 [CONTRIBUTING.md](CONTRIBUTING.md)。

如果这个项目帮助你的团队更安全高效地运维 Apache APISIX，欢迎点亮右上角的 **⭐ Star** 支持！

本项目基于 [Apache License 2.0](LICENSE) 协议开源。
