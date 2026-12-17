# Stage 1: Build React 19 + Ant Design 5 + Monaco frontend
FROM node:24-alpine AS web-builder
WORKDIR /src/web
RUN corepack enable
COPY web/package.json web/pnpm-lock.yaml* web/pnpm-workspace.yaml* ./
RUN pnpm install --frozen-lockfile
COPY web/ ./
RUN pnpm exec tsc --noEmit && pnpm build

# Stage 2: Build zero-CGO Go single binary with embedded frontend & pure-Go SQLite WAL
FROM golang:1.25-alpine AS go-builder
WORKDIR /src/server
COPY server/go.mod server/go.sum ./
RUN go mod download
COPY server/ ./
RUN rm -rf webembed/dist && mkdir -p webembed/dist
COPY --from=web-builder /src/web/dist ./webembed/dist
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/apisix-console ./cmd/console

# Stage 3: Minimal single-container runtime
FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata && adduser -D -u 10001 console
WORKDIR /app
COPY --from=go-builder /out/apisix-console /app/apisix-console
RUN mkdir -p /data && chown -R console:console /app /data
USER console
ENV CONSOLE_ADDR=":8080" \
    CONSOLE_DB_PATH="/data/console.db" \
    CONSOLE_SEED_DEMO="false" \
    GOMEMLIMIT="52MiB"
VOLUME ["/data"]
EXPOSE 8080
ENTRYPOINT ["/app/apisix-console"]
