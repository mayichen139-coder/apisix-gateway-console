#!/usr/bin/env bash
# Generic SSH/systemd deployment script for APISIX Gateway Console.
# Optionally create a gitignored deploy/deploy.local.env file with:
#   DEPLOY_HOST=your-ssh-host
#   DEPLOY_DIR=/opt/apisix-console
#   DEPLOY_PORT=8080
#   DEPLOY_SERVICE=apisix-console
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
if [[ -f deploy/deploy.local.env ]]; then
    # shellcheck disable=SC1091
    source deploy/deploy.local.env
fi

host="${DEPLOY_HOST:?Set DEPLOY_HOST (or configure deploy/deploy.local.env)}"
target="${DEPLOY_DIR:-/opt/apisix-console}"
service="${DEPLOY_SERVICE:-apisix-console}"
port="${DEPLOY_PORT:-8080}"
unit="/etc/systemd/system/${service}.service"
binary="bin/apisix-console-linux-amd64"
ssh_options=(-o BatchMode=yes -o ConnectTimeout=15)

if [[ ! -s server/webembed/dist/index.html ]]; then
    echo "Build the embedded frontend first: run 'make build-web'." >&2
    exit 1
fi

mkdir -p bin
(
    cd server
    GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" \
        -o "../$binary" ./cmd/console
)
file "$binary"

ssh "${ssh_options[@]}" "$host" bash -s -- "$target" <<'REMOTE'
set -euo pipefail
target="$1"
mkdir -p "$target/bin" "$target/data"
chmod 700 "$target/data"
REMOTE

scp "${ssh_options[@]}" "$binary" "$host:$target/bin/apisix-console.new"
ssh "${ssh_options[@]}" "$host" \
    "umask 077; if [ ! -e '$target/console.env' ] && [ ! -L '$target/console.env' ]; then
        set -C
        cat > '$target/console.env'
    fi" < deploy/console.env.example

ssh "${ssh_options[@]}" "$host" bash -s -- "$target" "$service" "$port" "$unit" <<'REMOTE'
set -euo pipefail
target="$1"
service="$2"
port="$3"
unit="$4"
chmod 755 "$target/bin/apisix-console.new"
mv -f "$target/bin/apisix-console.new" "$target/bin/apisix-console"
if [[ -f "$unit" ]]; then
    systemctl daemon-reload
    systemctl enable "$service"
    systemctl restart "$service"
else
    echo "Systemd unit $unit not found; copy deploy/apisix-console.service and adjust WorkingDirectory first." >&2
    exit 1
fi

for (( attempt=1; attempt<=30; attempt++ )); do
    if systemctl is-active --quiet "$service" &&
        curl --noproxy '*' --fail --silent --max-time 2 --output /dev/null \
            "http://127.0.0.1:${port}/api/v1/auth/info"; then
        echo "${service} is active and responding on port ${port}."
        exit 0
    fi
    sleep 1
done
echo "${service} failed its startup health check." >&2
exit 1
REMOTE
