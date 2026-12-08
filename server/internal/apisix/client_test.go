package apisix

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"apisix-console/internal/crypto"
	"apisix-console/internal/store"
)

func realFixture(t *testing.T, timeout int, handlers ...http.HandlerFunc) GatewayClient {
	t.Helper()
	cipher, err := crypto.NewCipher(bytes.Repeat([]byte{57}, 32))
	if err != nil {
		t.Fatal(err)
	}
	key, err := cipher.Encrypt([]byte("synthetic-admin-key"))
	if err != nil {
		t.Fatal(err)
	}
	env := store.Environment{ID: "local-real-test", Mode: "real", AdminKeyEnc: key, TimeoutMs: timeout}
	for _, handler := range handlers {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("X-API-KEY") != "synthetic-admin-key" {
				t.Error("real client omitted the decrypted Admin Key")
				w.WriteHeader(401)
				return
			}
			handler(w, r)
		}))
		t.Cleanup(server.Close)
		env.Endpoints = append(env.Endpoints, store.EndpointConfig{URL: server.URL})
	}
	client, err := NewFactory(cipher).Client(env)
	if err != nil {
		t.Fatal(err)
	}
	return client
}

func TestRealReadFailoverPaginationAndSchemaCache(t *testing.T) {
	var schemas, lists atomic.Int32
	first := func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(503) }
	second := func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/apisix/admin/routes":
			lists.Add(1)
			if r.URL.Query().Get("page_size") != "500" {
				t.Error("expected paginated list request")
			}
			id := "first"
			if r.URL.Query().Get("page") == "2" {
				id = "second"
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"total": 2, "list": []any{map[string]any{"key": "/apisix/routes/" + id, "value": map[string]any{"name": id}}}})
		case "/apisix/admin/schema/route":
			schemas.Add(1)
			_, _ = io.WriteString(w, `{"type":"object"}`)
		case "/apisix/admin/schema/validate/routes":
			if r.Method != "POST" {
				t.Error("schema validation did not use POST")
			}
			w.WriteHeader(400)
			_, _ = io.WriteString(w, `{"error_msg":"internal synthetic input must not surface"}`)
		case "/apisix/admin/consumers/example":
			_, _ = io.WriteString(w, `{"key":"/apisix/consumers/example","value":{"username":"example"}}`)
		case "/apisix/admin/consumers/example/credentials":
			w.WriteHeader(404)
			_, _ = io.WriteString(w, `{"errorCode":100,"message":"Key not found"}`)
		case "/apisix/admin/plugins":
			w.Header().Set("Server", "APISIX/3.15.0")
			if r.URL.Query().Get("all") != "true" {
				t.Error("expected full loaded plugin catalog")
			}
			if r.URL.Query().Get("subsystem") == "stream" {
				_, _ = io.WriteString(w, `{"syslog":{"priority":401,"schema":{"type":"object"}}}`)
			} else {
				_, _ = io.WriteString(w, `{"cors":{"priority":4000,"schema":{"type":"object"}}}`)
			}
		default:
			w.WriteHeader(404)
		}
	}
	g := realFixture(t, 1000, first, second)
	ctx := context.Background()
	items, err := g.List(ctx, "routes")
	if err != nil || len(items) != 2 || items[0].ID != "first" || items[1].ID != "second" || lists.Load() != 2 {
		t.Fatalf("list normalization or failover failed: %#v %v", items, err)
	}
	for _, kind := range []string{"routes", "route"} {
		schema, err := g.GetSchema(ctx, kind)
		if err != nil || schema["type"] != "object" {
			t.Fatalf("normalized schema path failed: %v", err)
		}
	}
	if schemas.Load() != 1 {
		t.Fatalf("schema cache used upstream %d times", schemas.Load())
	}
	valid, message, err := g.ValidateSchema(ctx, "routes", map[string]any{"uri": "/synthetic"})
	if err != nil || valid || message != "APISIX schema dry-run rejected the configuration" {
		t.Fatalf("bad schema response: %v %s %v", valid, message, err)
	}
	creds, err := g.ListCredentials(ctx, "example")
	if err != nil || len(creds) != 0 {
		t.Fatalf("empty credential collection: %#v %v", creds, err)
	}
	if _, err := g.Get(ctx, "routes", "missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("404 did not map to ErrNotFound: %v", err)
	}
	probe, err := g.Probe(ctx)
	if err != nil || probe.Consistent || len(probe.Endpoints) != 2 || probe.Endpoints[0].Status != "error" || probe.Endpoints[1].HTTPPluginCount != 1 || probe.Endpoints[1].StreamPluginCount != 1 {
		t.Fatalf("bad endpoint probe: %#v %v", probe, err)
	}
}

func TestRealWriteTimeoutReconcilesExactIDWithoutReplaying(t *testing.T) {
	var writes, readbacks atomic.Int32
	var stale atomic.Bool
	first := func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPut {
			t.Errorf("unexpected primary request %s %s", r.Method, r.URL.Path)
			return
		}
		writes.Add(1)
		_, _ = io.Copy(io.Discard, r.Body)
		select {
		case <-r.Context().Done():
		case <-time.After(500 * time.Millisecond):
		}
	}
	second := func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/apisix/admin/routes/reconcile-demo" {
			t.Errorf("expected exact-ID GET for reconciliation, got %s %s", r.Method, r.URL.Path)
			w.WriteHeader(400)
			return
		}
		readbacks.Add(1)
		if stale.Load() {
			_, _ = io.WriteString(w, `{"key":"/apisix/routes/reconcile-demo","value":{"id":"reconcile-demo","uri":"/demo","name":"old field that PUT would remove"}}`)
		} else {
			_, _ = io.WriteString(w, `{"key":"/apisix/routes/reconcile-demo","value":{"id":"reconcile-demo","uri":"/demo","update_time":42}}`)
		}
	}
	g := realFixture(t, 100, first, second)
	ctx := context.Background()
	value := map[string]any{"uri": "/demo"}
	item, err := g.Put(ctx, "routes", "reconcile-demo", value)
	if err != nil || item.ID != "reconcile-demo" {
		t.Fatalf("matching live state was not reconciled: %v", err)
	}
	stale.Store(true)
	if _, err := g.Put(ctx, "routes", "reconcile-demo", value); !errors.Is(err, ErrPendingReconcile) {
		t.Fatalf("inexact live state was marked successful: %v", err)
	}
	if writes.Load() != 2 || readbacks.Load() != 2 {
		t.Fatalf("unexpected writes/readbacks: %d/%d", writes.Load(), readbacks.Load())
	}
}
