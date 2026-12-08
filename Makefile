.PHONY: dev-server dev-web build-web build-server build test docker clean

build-web:
	cd web && pnpm install --frozen-lockfile || pnpm install
	cd web && pnpm exec tsc --noEmit && pnpm build
	rm -rf server/webembed/dist
	cp -R web/dist server/webembed/dist

build-server:
	cd server && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o ../bin/apisix-console ./cmd/console

build: build-web build-server

test:
	cd server && go vet ./... && go test -race -count=1 ./...
	cd web && pnpm exec tsc --noEmit

dev-server:
	cd server && go run ./cmd/console

dev-web:
	cd web && pnpm dev

docker:
	docker build -t apisix-gateway-console:latest .

clean:
	rm -rf bin web/dist server/webembed/dist
	mkdir -p server/webembed/dist
	printf '<!doctype html><html><body>Build frontend with make build</body></html>\n' > server/webembed/dist/index.html
