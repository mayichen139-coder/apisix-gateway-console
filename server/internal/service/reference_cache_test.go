package service

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"apisix-console/internal/store"
)

func TestReadReferenceCacheSharesScanAndSkipsOptOut(t *testing.T) {
	ctx, svc, _ := fixture(t)
	var routeScans atomic.Int32
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/apisix/admin/services/service":
			fmt.Fprint(w, `{"key":"/apisix/services/service","value":{"id":"service","name":"Demo"}}`)
		case "/apisix/admin/services":
			fmt.Fprint(w, `{"total":1,"list":[{"key":"/apisix/services/service","value":{"id":"service","name":"Demo"}}]}`)
		case "/apisix/admin/routes":
			routeScans.Add(1)
			fmt.Fprint(w, `{"total":1,"list":[{"key":"/apisix/routes/ref","value":{"id":"ref","uri":"/demo","service_id":"service"}}]}`)
		default:
			fmt.Fprint(w, `{"total":0,"list":[]}`)
		}
	}))
	t.Cleanup(gateway.Close)
	addReferenceTestEnvironment(t, ctx, svc, "refs-test", gateway.URL)
	addReferenceTestEnvironment(t, ctx, svc, "refs-other", gateway.URL)
	item, err := svc.GetResource(ctx, "refs-test", "services", "service", false)
	if err != nil || item.References != nil {
		t.Fatalf("detail opt-out: %#v, %v", item, err)
	}
	items, err := svc.ListResources(ctx, "refs-test", "services", false)
	if err != nil || len(items) != 1 || items[0].RefCount != nil || routeScans.Load() != 0 {
		t.Fatalf("list opt-out: %#v, %v, %d route scans", items, err, routeScans.Load())
	}

	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < 24; i++ {
		wg.Go(func() {
			<-start
			item, err := svc.GetResource(ctx, "refs-test", "services", "service")
			if err != nil || item.References == nil || len(*item.References) != 1 {
				t.Errorf("detail with references: %#v, %v", item, err)
			}
		})
	}
	close(start)
	wg.Wait()
	items, err = svc.ListResources(ctx, "refs-test", "services")
	if err != nil || len(items) != 1 || items[0].RefCount == nil || *items[0].RefCount != 1 || routeScans.Load() != 1 {
		t.Fatalf("list reuses detail scan: %#v, %v, %d route scans", items, err, routeScans.Load())
	}
	if _, err := svc.GetResource(ctx, "refs-other", "services", "service"); err != nil || routeScans.Load() != 2 {
		t.Fatalf("separate environment should scan: %v, %d route scans", err, routeScans.Load())
	}
}

func addReferenceTestEnvironment(t *testing.T, ctx context.Context, svc *Service, id, url string) {
	t.Helper()
	key, err := svc.Cipher.Encrypt([]byte("test-only-admin-key"))
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	err = svc.Repo.CreateEnvironment(ctx, store.Environment{ID: id, Name: id, Mode: "real",
		EnvType: "test", AdminKeyEnc: key, TimeoutMs: 2000, Endpoints: []store.EndpointConfig{{URL: url}},
		CreatedAt: now, UpdatedAt: now})
	if err != nil {
		t.Fatal(err)
	}
}

func TestWriteInvalidatesReferenceCache(t *testing.T) {
	ctx, svc, actor := fixture(t)
	const env, target, route = "test", "upstream-orders-app", "refs-write"
	readCount := func() int {
		t.Helper()
		item, err := svc.GetResource(ctx, env, "upstreams", target)
		if err != nil || item.References == nil {
			t.Fatalf("get upstream: %#v, %v", item, err)
		}
		return len(*item.References)
	}
	before := readCount()
	created, err := svc.UpsertResource(ctx, actor, env, "routes", route,
		map[string]any{"uri": "/p2-cache-test", "upstream_id": target}, "test write", "")
	if err != nil {
		t.Fatal(err)
	}
	if got := readCount(); got != before+1 {
		t.Fatalf("reference cache after write: %d, want %d", got, before+1)
	}
	if _, err := svc.DeleteResource(ctx, actor, env, "routes", route, "test delete", created.ResourceItem.Hash); err != nil {
		t.Fatal(err)
	}
	if got := readCount(); got != before {
		t.Fatalf("reference cache after delete: %d, want %d", got, before)
	}
}

func TestValidateAndDeleteBypassBothReferenceAndGatewayListCaches(t *testing.T) {
	ctx, svc, actor := fixture(t)
	var externalRoute atomic.Bool
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/apisix/admin/upstreams/upstream":
			if r.Method != http.MethodGet {
				t.Errorf("unexpected gateway write: %s", r.Method)
			}
			fmt.Fprint(w, `{"key":"/apisix/upstreams/upstream","value":{"id":"upstream","type":"roundrobin","nodes":{}}}`)
		case "/apisix/admin/routes":
			if externalRoute.Load() {
				fmt.Fprint(w, `{"total":1,"list":[{"key":"/apisix/routes/external","value":{"id":"external","uri":"/demo","upstream_id":"upstream"}}]}`)
			} else {
				fmt.Fprint(w, `{"total":0,"list":[]}`)
			}
		case "/apisix/admin/schema/upstreams":
			fmt.Fprint(w, `{}`)
		default:
			fmt.Fprint(w, `{"total":0,"list":[]}`)
		}
	}))
	t.Cleanup(gateway.Close)
	const env, id = "refs-fresh", "upstream"
	addReferenceTestEnvironment(t, ctx, svc, env, gateway.URL)
	if _, err := svc.ListResources(ctx, env, "routes", false); err != nil {
		t.Fatal(err)
	}
	item, err := svc.GetResource(ctx, env, "upstreams", id)
	if err != nil || item.References == nil || len(*item.References) != 0 {
		t.Fatalf("cache should start empty: %#v, %v", item, err)
	}
	externalRoute.Store(true)

	validated, err := svc.ValidateResource(ctx, env, "upstreams", id, item.Value)
	if err != nil || len(validated.ImpactedRefs) != 1 || validated.ImpactedRefs[0].ID != "external" {
		t.Fatalf("validation missed the external reference: %#v, %v", validated, err)
	}
	preview, err := svc.PreviewDelete(ctx, env, "upstreams", id)
	if err != nil || len(preview.ImpactedRefs) != 1 || preview.CurrentHash != item.Hash {
		t.Fatalf("delete preview missed current state: %#v, %v", preview, err)
	}
	_, err = svc.DeleteResource(ctx, actor, env, "upstreams", id, "test delete", item.Hash)
	var conflict *Error
	if !errors.As(err, &conflict) || conflict.Code != "RESOURCE_REFERENCED" || len(conflict.References) != 1 {
		t.Fatalf("delete should be blocked by the live reference: %v", err)
	}
}
