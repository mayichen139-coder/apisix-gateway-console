package service

import (
	"bytes"
	"context"
	"errors"
	"path/filepath"
	"testing"

	"apisix-console/internal/apisix"
	"apisix-console/internal/auth"
	"apisix-console/internal/config"
	"apisix-console/internal/crypto"
	"apisix-console/internal/store"
)

func fixture(t *testing.T) (context.Context, *Service, Actor) {
	t.Helper()
	ctx := context.Background()
	repo, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = repo.Close() })
	key := bytes.Repeat([]byte{11}, 32)
	cipher, err := crypto.NewCipher(key)
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.SeedIfEmpty(ctx, &config.Config{SeedDemoEnvs: true}, cipher, auth.HashPassword); err != nil {
		t.Fatal(err)
	}
	return ctx, New(repo, cipher, apisix.NewFactory(cipher)), Actor{ID: "u-admin", Login: "admin", RequestID: "test-request", ClientIP: "127.0.0.1"}
}
func routeWithSecret(secret string) map[string]any {
	return map[string]any{"name": "test route", "uris": []any{"/synthetic/*"}, "upstream_id": "upstream-orders-app", "plugins": map[string]any{
		"openid-connect": map[string]any{"client_id": "demo-client", "client_secret": secret, "discovery": "https://idp.example.test/.well-known/openid-configuration"},
	}}
}
func routeSecret(value map[string]any) any {
	return value["plugins"].(map[string]any)["openid-connect"].(map[string]any)["client_secret"]
}

func TestRollbackRestoresOriginalSecret(t *testing.T) {
	ctx, s, actor := fixture(t)
	const id = "generated-route"
	first, err := s.UpsertResource(ctx, actor, "test", "routes", id, routeWithSecret("synthetic-original"), "create", "")
	if err != nil {
		t.Fatal(err)
	}
	if first.Snapshot.Action != "create" || first.Snapshot.VersionNo != 1 {
		t.Fatalf("unexpected first snapshot: %#v", first.Snapshot)
	}
	if routeSecret(first.ResourceItem.Value) != "synthetic-original" || routeSecret(first.Snapshot.PayloadMasked) != "synthetic-original" {
		t.Fatal("API result did not return raw config value")
	}
	stored, err := s.Repo.GetSnapshot(ctx, "test", first.Snapshot.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(stored.PayloadEnc) == 0 || bytes.Contains(stored.PayloadEnc, []byte("synthetic-original")) {
		t.Fatal("snapshot payload was not encrypted")
	}
	if _, err := s.UpsertResource(ctx, actor, "test", "routes", id, routeWithSecret(crypto.RedactedPlaceholder), "masked edit", first.ResourceItem.Hash); err != nil {
		t.Fatal(err)
	}
	_, g, err := s.Gateway(ctx, "test")
	if err != nil {
		t.Fatal(err)
	}
	current, err := g.Get(ctx, "routes", id)
	if err != nil || routeSecret(current.Value) != "synthetic-original" {
		t.Fatalf("masked edit lost the original secret: %v", err)
	}
	if _, err := s.UpsertResource(ctx, actor, "test", "routes", id, routeWithSecret("synthetic-replacement"), "rotate", ""); err != nil {
		t.Fatal(err)
	}
	preview, err := s.PreviewRollback(ctx, "test", first.Snapshot.ID)
	if err != nil || !preview.CanRestore || len(preview.Checks) != 4 || preview.ExternalDrift {
		t.Fatalf("invalid rollback preview: %#v %v", preview, err)
	}
	restored, err := s.ExecuteRollback(ctx, actor, "test", first.Snapshot.ID, "restore", preview.LiveHash)
	if err != nil {
		t.Fatal(err)
	}
	if restored.Action != "rollback" || restored.SourceSnapshotID != first.Snapshot.ID || restored.VersionNo != 5 {
		t.Fatalf("missing linked rollback snapshot: %#v", restored)
	}
	live, err := g.Get(ctx, "routes", id)
	if err != nil || routeSecret(live.Value) != "synthetic-original" {
		t.Fatalf("rollback did not recover the original secret: %v", err)
	}
	logs, err := s.Repo.ListLogs(ctx, "test", id, "rollback")
	if err != nil || len(logs) != 1 || logs[0].AfterSnapshotID != restored.ID || logs[0].BeforeSnapshotID == "" {
		t.Fatalf("rollback audit record: %#v %v", logs, err)
	}
}

func TestDeletedRouteRestoresOriginalID(t *testing.T) {
	ctx, s, actor := fixture(t)
	id := "restore-demo-route"
	if _, err := s.UpsertResource(ctx, actor, "test", "routes", id, routeWithSecret("synthetic-delete"), "create", ""); err != nil {
		t.Fatal(err)
	}
	deleted, err := s.DeleteResource(ctx, actor, "test", "routes", id, "delete", "")
	if err != nil || deleted.Status != "deleted" || deleted.Action != "delete" {
		t.Fatalf("delete snapshot: %#v %v", deleted, err)
	}
	if _, err := s.GetResource(ctx, "test", "routes", id); !errors.Is(err, apisix.ErrNotFound) {
		t.Fatalf("expected 404 after delete, got %v", err)
	}
	preview, err := s.PreviewRollback(ctx, "test", deleted.ID)
	if err != nil || !preview.IsDeletedResource || !preview.CanRestore {
		t.Fatalf("deleted preview: %#v %v", preview, err)
	}
	restored, err := s.ExecuteRollback(ctx, actor, "test", deleted.ID, "restore", "")
	if err != nil || restored.ResourceID != id || restored.SourceSnapshotID != deleted.ID {
		t.Fatalf("restored ID: %#v %v", restored, err)
	}
	_, g, err := s.Gateway(ctx, "test")
	if err != nil {
		t.Fatal(err)
	}
	live, err := g.Get(ctx, "routes", id)
	if err != nil || routeSecret(live.Value) != "synthetic-delete" {
		t.Fatalf("restored route has wrong content: %v", err)
	}

	seeded, err := s.PreviewRollback(ctx, "prod", "snap-p-102")
	if err != nil || !seeded.IsDeletedResource || !seeded.CanRestore {
		t.Fatalf("seeded deleted route could not be recovered: %#v %v", seeded, err)
	}
}

func TestRollbackMissingDependencyAndExternalDrift(t *testing.T) {
	ctx, s, actor := fixture(t)
	state, err := s.GetResource(ctx, "prod", "routes", "route-drift-sample")
	if err != nil || !state.ExternalDrift {
		t.Fatalf("prototype external drift missing: %#v %v", state, err)
	}
	first, err := s.UpsertResource(ctx, actor, "test", "routes", "dependency-demo", routeWithSecret("synthetic-dependency"), "", "")
	if err != nil {
		t.Fatal(err)
	}
	_, g, err := s.Gateway(ctx, "test")
	if err != nil {
		t.Fatal(err)
	}
	if err := g.Delete(ctx, "upstreams", "upstream-orders-app"); err != nil {
		t.Fatal(err)
	}
	preview, err := s.PreviewRollback(ctx, "test", first.Snapshot.ID)
	if err != nil || preview.CanRestore || preview.Checks[1].Status != "error" {
		t.Fatalf("missing dependency accepted: %#v %v", preview, err)
	}
}

func TestImportOrderStopsAtFirstFailure(t *testing.T) {
	ctx, s, actor := fixture(t)
	bundle := Bundle{Version: 1, Resources: map[string][]apisix.RawItem{
		"routes": {
			{ID: "a-invalid", Value: map[string]any{"uris": []any{"/invalid"}, "service_id": "missing"}},
			{ID: "z-valid", Value: map[string]any{"uris": []any{"/valid"}, "service_id": "new-service"}},
		},
		"services":  {{ID: "new-service", Value: map[string]any{"upstream_id": "new-upstream"}}},
		"upstreams": {{ID: "new-upstream", Value: map[string]any{"type": "roundrobin", "nodes": map[string]any{"127.0.0.1:9090": 1}}}},
	}}
	preview, err := s.PreviewImport(ctx, "test", bundle)
	if err != nil || preview.Valid || len(preview.Order) != 4 || preview.Order[0].Type != "upstreams" || preview.Order[1].Type != "services" || !preview.Order[3].Validation.Valid {
		t.Fatalf("preview should order dependencies and identify invalid route: %#v %v", preview, err)
	}
	result, err := s.ExecuteImport(ctx, actor, "test", bundle, "test import")
	if err != nil || len(result.Succeeded) != 2 || result.Failed == nil || result.Failed.ID != "a-invalid" || len(result.Skipped) != 1 || result.Skipped[0].ID != "z-valid" {
		t.Fatalf("unexpected import: %#v %v", result, err)
	}
}

func TestMockRestoresCommittedChangesOnRestart(t *testing.T) {
	ctx, s, actor := fixture(t)
	if _, err := s.UpsertResource(ctx, actor, "test", "routes", "persist-mock", routeWithSecret("synthetic-restart"), "create", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := s.DeleteResource(ctx, actor, "prod", "routes", "auth-public-api", "delete", ""); err != nil {
		t.Fatal(err)
	}
	restarted := New(s.Repo, s.Cipher, apisix.NewFactory(s.Cipher))
	if err := restarted.RestoreMocks(ctx); err != nil {
		t.Fatal(err)
	}
	_, g, err := restarted.Gateway(ctx, "test")
	if err != nil {
		t.Fatal(err)
	}
	item, err := g.Get(ctx, "routes", "persist-mock")
	if err != nil || routeSecret(item.Value) != "synthetic-restart" {
		t.Fatalf("confirmed mock write did not survive restart: %v", err)
	}
	if _, err := restarted.GetResource(ctx, "prod", "routes", "auth-public-api"); !errors.Is(err, apisix.ErrNotFound) {
		t.Fatalf("confirmed mock delete did not survive restart: %v", err)
	}
	drift, err := restarted.GetResource(ctx, "prod", "routes", "route-drift-sample")
	if err != nil || !drift.ExternalDrift {
		t.Fatalf("restart lost the prototype drift example: %v", err)
	}
}
