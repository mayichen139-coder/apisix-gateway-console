package service

import (
	"testing"
)

func TestSyncDriftCreatesMatchingBaselineAndClearsDrift(t *testing.T) {
	ctx, svc, actor := fixture(t)
	const id = "drift-sync-route"
	created, err := svc.UpsertResource(ctx, actor, "test", "routes", id, map[string]any{
		"name": "drift-demo", "uri": "/v1/*", "upstream_id": "upstream-orders-app",
	}, "initial", "")
	if err != nil {
		t.Fatal(err)
	}
	// Mutate APISIX directly to simulate external drift outside console.
	g, err := svc.client(ctx, "test")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := g.Put(ctx, "routes", id, map[string]any{
		"id": id, "name": "drift-demo", "uri": "/v2/*", "upstream_id": "upstream-orders-app",
	}); err != nil {
		t.Fatal(err)
	}
	before, err := svc.GetResource(ctx, "test", "routes", id, false)
	if err != nil {
		t.Fatal(err)
	}
	if !before.ExternalDrift {
		t.Fatalf("expected external drift before sync")
	}

	res, err := svc.SyncEnvironmentDrift(ctx, actor, "test", []string{"routes"}, "同步61测试环境漂移基线")
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Synced) == 0 {
		t.Fatalf("expected drifted routes to be synced, got %+v", res)
	}
	var syncedTarget *SyncedItem
	for i := range res.Synced {
		if res.Synced[i].ResourceID == id {
			syncedTarget = &res.Synced[i]
		}
	}
	if syncedTarget == nil || syncedTarget.VersionNo <= created.Snapshot.VersionNo || syncedTarget.Status != "success" {
		t.Fatalf("unexpected synced item: %+v", syncedTarget)
	}

	after, err := svc.GetResource(ctx, "test", "routes", id, false)
	if err != nil {
		t.Fatal(err)
	}
	if after.ExternalDrift {
		t.Fatalf("expected external drift to be cleared after sync")
	}
	if after.Value["uri"] != "/v2/*" {
		t.Fatalf("sync must not overwrite APISIX live value, got %v", after.Value["uri"])
	}

	// Second sync is idempotent and skips already-aligned items.
	again, err := svc.SyncDrift(ctx, actor, "test", "routes", id, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(again.Synced) != 0 || again.Skipped != 1 {
		t.Fatalf("expected idempotent skip on second sync, got %+v", again)
	}
}
