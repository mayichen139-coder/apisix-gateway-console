# Deployment Guide

APISIX Gateway Console can be deployed with Docker Compose, a single Docker container, or a standalone zero-CGO Linux binary managed by `systemd`.

## 1. Docker Compose (Recommended)

```bash
cp .env.example .env
```

Edit `.env` and configure production secrets:

```bash
# Generate two independent 32-byte Base64 keys
openssl rand -base64 32   # -> CONSOLE_MASTER_KEY
openssl rand -base64 32   # -> CONSOLE_SESSION_SECRET
```

Key settings in `.env`:
- `CONSOLE_SEED_DEMO=false`
- `CONSOLE_ADMIN_PASSWORD=<strong-password>`
- `CONSOLE_PUBLIC_URL=https://gateway-console.example.com` (required if enabling OIDC)
- `CONSOLE_WATERMARK_ENABLED=false` (set `true` to display user + date page watermark)

Start the service:

```bash
docker compose up -d
docker compose logs -f apisix-console
```

Verify health:

```bash
curl -sf http://127.0.0.1:8080/api/v1/auth/info
```

## 2. Single Static Binary (`systemd`)

Build the embedded frontend and static Linux binary:

```bash
make build-web
cd server && GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o ../bin/apisix-console-linux-amd64 ./cmd/console
```

Install on the target host:

```bash
sudo mkdir -p /opt/apisix-console/{bin,data}
sudo chmod 700 /opt/apisix-console/data
sudo cp bin/apisix-console-linux-amd64 /opt/apisix-console/bin/apisix-console
sudo chmod 755 /opt/apisix-console/bin/apisix-console
sudo cp deploy/console.env.example /opt/apisix-console/console.env
sudo chmod 600 /opt/apisix-console/console.env
# Edit /opt/apisix-console/console.env with your port, public URL, and secrets
sudo cp deploy/apisix-console.service /etc/systemd/system/apisix-console.service
sudo systemctl daemon-reload
sudo systemctl enable --now apisix-console
```

For repeated SSH deployments, you can use `deploy/deploy.sh` with a gitignored `deploy/deploy.local.env`:

```bash
cat > deploy/deploy.local.env <<'EOF'
DEPLOY_HOST=your-ssh-host
DEPLOY_DIR=/opt/apisix-console
DEPLOY_PORT=8080
DEPLOY_SERVICE=apisix-console
EOF

make build-web
./deploy/deploy.sh
```

## 3. Reverse Proxy (Nginx + HTTPS)

Place the console behind HTTPS in production so session and OIDC transaction cookies are transmitted over TLS:

```nginx
server {
    listen 443 ssl http2;
    server_name gateway-console.example.com;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

## 4. Backup & Recovery

All console state lives in the SQLite database (`CONSOLE_DB_PATH`) and encryption keys (`CONSOLE_MASTER_KEY` / `.master.key`):
- Back up both the SQLite file (e.g., via `sqlite3 console.db ".backup console-backup.db"`) and `CONSOLE_MASTER_KEY`.
- **Important**: Without `CONSOLE_MASTER_KEY`, encrypted Admin API keys, OIDC secrets, and snapshot payloads cannot be decrypted.
