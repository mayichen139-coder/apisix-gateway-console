# Contributing to APISIX Gateway Console

Thank you for your interest in contributing! This project follows a lightweight, zero-intrusion design philosophy for Apache APISIX 3.x management.

## Prerequisites

- **Go** `1.25+`
- **Node.js** `22+` and **pnpm** `10+`
- Optional: **Docker** for container build verification

## Development Setup

```bash
# 1. Start the Go backend (with built-in mock APISIX demo environments)
make dev-server

# 2. In another terminal, start the React/Vite frontend dev server
make dev-web
```

The frontend runs on `http://localhost:5173` and proxies `/api` requests to `http://127.0.0.1:8080`.

## Project Layout

```text
├── server/                 # Go backend (chi router, pure-Go SQLite, AES-256-GCM, OIDC, APISIX Admin API client)
│   ├── cmd/console/        # Entry point
│   ├── internal/           # api, apisix, auth, config, crypto, demo, service, store
│   └── webembed/           # Embeds built frontend static assets
├── web/                    # React 19 + TypeScript + Ant Design 5 + Monaco frontend
│   ├── public/             # Static assets (favicon.svg)
│   └── src/                # pages, components, utils, data
├── deploy/                 # Generic systemd & SSH deploy templates
├── docs/                   # Architecture, deployment, user & OIDC documentation
├── Dockerfile              # Multi-stage static Alpine image
└── docker-compose.yml      # Standalone production deployment template
```

## Quality Checks Before Submitting a PR

Run the full check suite locally before opening a pull request:

```bash
make test
make build
```

Please ensure:
1. All Go tests pass under `-race` with zero warnings from `go vet ./...`.
2. `tsc --noEmit` and `vite build` pass cleanly.
3. No real secrets, internal IPs, hostnames, or local `.db`/`.key` files are included in commits.
4. Keep UI copy concise and compatible with both Light and Dark themes.
5. Do not add external CGO dependencies to `server/go.mod` unless explicitly discussed in an issue.

## License

By contributing, you agree that your contributions will be licensed under the [Apache License 2.0](LICENSE).
