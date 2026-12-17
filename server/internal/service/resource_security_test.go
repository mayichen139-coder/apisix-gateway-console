package service

import (
	"bytes"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"apisix-console/internal/crypto"
	"apisix-console/internal/store"
)

func TestClientKeyPlaintextInResourcesSnapshotsAndOptionalMaskedExport(t *testing.T) {
	ctx, s, who := fixture(t)
	const privateKey = "-----BEGIN PRIVATE KEY-----\nsynthetic-mtls-private"
	upstream := map[string]any{"type": "roundrobin", "scheme": "https", "nodes": map[string]any{"127.0.0.1:8443": 1},
		"tls": map[string]any{"client_key": privateKey, "client_cert": "synthetic-mtls-certificate"}}
	for _, tc := range []struct {
		kind  string
		value map[string]any
	}{
		{"upstreams", upstream},
		{"routes", map[string]any{"uri": "/synthetic-mtls", "upstream": upstream}},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			id := "synthetic-mtls"
			created, err := s.UpsertResource(ctx, who, "test", tc.kind, id, tc.value, "test mTLS plaintext display", "")
			if err != nil {
				t.Fatal(err)
			}
			assertPlaintext := func(value any) {
				t.Helper()
				body, err := json.Marshal(value)
				if err != nil || !bytes.Contains(body, []byte("synthetic-mtls-private")) ||
					bytes.Contains(body, []byte(crypto.RedactedPlaceholder)) {
					t.Fatalf("mTLS key was unexpectedly masked: %v", err)
				}
			}
			assertPlaintext(created.ResourceItem.Value)
			assertPlaintext(created.Snapshot.PayloadMasked)
			detail, err := s.GetResource(ctx, "test", tc.kind, id)
			if err != nil {
				t.Fatal(err)
			}
			assertPlaintext(detail.Value)
			if _, err := s.UpsertResource(ctx, who, "test", tc.kind, id, detail.Value, "save edited config", detail.Hash); err != nil {
				t.Fatal(err)
			}
			snapshot, err := s.Repo.GetSnapshot(ctx, "test", created.Snapshot.ID)
			if err != nil {
				t.Fatal(err)
			}
			assertPlaintext(snapshot.PayloadMasked)
			export, err := s.ExportBundle(ctx, "test", []string{tc.kind}, true)
			if err != nil {
				t.Fatal(err)
			}
			body, marshalErr := json.Marshal(export.Resources[tc.kind])
			if marshalErr != nil || bytes.Contains(body, []byte("synthetic-mtls-private")) ||
				!bytes.Contains(body, []byte(`"client_key":"`+crypto.RedactedPlaceholder+`"`)) {
				t.Fatalf("explicit masked export did not redact key: %v", marshalErr)
			}
			export, err = s.ExportBundle(ctx, "test", []string{tc.kind}, false)
			body, marshalErr = json.Marshal(export.Resources[tc.kind])
			if err != nil || marshalErr != nil || !bytes.Contains(body, []byte("synthetic-mtls-private")) {
				t.Fatal("unmasked export lost the original private key")
			}
		})
	}
}

func TestNamedUpstreamBlocksReferencedSSLDeletion(t *testing.T) {
	ctx, s, who := fixture(t)
	_, gateway, err := s.Gateway(ctx, "test")
	if err != nil {
		t.Fatal(err)
	}
	const certID = "synthetic-client-cert"
	const upstreamID = "synthetic-upstream"
	if _, err := gateway.Put(ctx, "ssls", certID, map[string]any{"cert": "synthetic", "key": "synthetic"}); err != nil {
		t.Fatal(err)
	}
	if _, err := gateway.Put(ctx, "upstreams", upstreamID, map[string]any{"type": "roundrobin", "nodes": map[string]any{"127.0.0.1:8443": 1},
		"tls": map[string]any{"client_cert_id": certID}, "example_secret": "$secret://vault/synthetic/client-key"}); err != nil {
		t.Fatal(err)
	}
	_, err = s.DeleteResource(ctx, who, "test", "ssls", certID, "reference guard", "")
	var blocked *Error
	if !errors.As(err, &blocked) || blocked.Code != "RESOURCE_REFERENCED" || len(blocked.References) != 1 {
		t.Fatalf("expected certificate deletion to be blocked by one reference, got %v", err)
	}
	ref := blocked.References[0]
	if ref.Type != "upstreams" || ref.ID != upstreamID || !strings.Contains(ref.Note, "client_cert_id") {
		t.Fatalf("unexpected certificate reference details: %+v", ref)
	}
	refs, err := BuildRefs(ctx, gateway)
	if err != nil {
		t.Fatal(err)
	}
	secret := refsFor(refs, "secrets", "vault/synthetic")
	if len(secret) != 1 || secret[0].Type != "upstreams" || secret[0].ID != upstreamID {
		t.Fatalf("unexpected named upstream secret references: %+v", secret)
	}
}

func TestDeleteVersionConflictDoesNotCreateSnapshotOrAudit(t *testing.T) {
	ctx, svc, actor := fixture(t)
	const id = "delete-version-guard"
	created, err := svc.UpsertResource(ctx, actor, "test", "routes", id, routeWithSecret("synthetic"), "create", "")
	if err != nil {
		t.Fatal(err)
	}
	_, err = svc.DeleteResource(ctx, actor, "test", "routes", id, "stale", "outdated")
	var conflict *Error
	if !errors.As(err, &conflict) || conflict.Status != 409 || conflict.Code != "HASH_MISMATCH" {
		t.Fatalf("expected version conflict, got %v", err)
	}
	head, err := svc.Repo.LatestSnapshot(ctx, "test", "routes", id)
	if err != nil || head.ID != created.Snapshot.ID {
		t.Fatalf("conflict changed snapshot head: %v", err)
	}
	logs, err := svc.Repo.ListLogs(ctx, "test", id, "delete")
	if err != nil || len(logs) != 0 {
		t.Fatalf("unexpected delete logs: %d, %v", len(logs), err)
	}
	deleted, err := svc.DeleteResource(ctx, actor, "test", "routes", id, "approved", created.ResourceItem.Hash)
	if err != nil || deleted.Status != "deleted" || deleted.Summary != "approved" {
		t.Fatalf("matched delete failed: %v", err)
	}
	logs, err = svc.Repo.ListLogs(ctx, "test", id, "delete")
	if err != nil || len(logs) != 1 || logs[0].AfterSnapshotID != deleted.ID {
		t.Fatalf("missing deletion audit: %v", err)
	}
}

func TestOIDCSnapshotOperatorUsesDisplayNameAndCleansLegacySuffix(t *testing.T) {
	ctx, svc, _ := fixture(t)
	oidcUser := store.User{
		ID: "oidc-admin-1", Login: "admin@oidc", DisplayName: "统一管理员",
		AuthSource: "oidc", Status: "active", GlobalRole: "Admin",
	}
	if err := svc.Repo.CreateUser(ctx, oidcUser); err != nil {
		t.Fatal(err)
	}
	oidcActor := Actor{ID: oidcUser.ID, Login: oidcUser.Login, Name: oidcUser.DisplayName, ClientIP: "127.0.0.1", RequestID: "req-oidc"}
	created, err := svc.UpsertResource(ctx, oidcActor, "test", "routes", "oidc-op-route", routeWithSecret("s"), "create by oidc", "")
	if err != nil {
		t.Fatal(err)
	}
	if created.Snapshot.Operator != "统一管理员" {
		t.Fatalf("expected snapshot operator to use display name, got %q", created.Snapshot.Operator)
	}
	// Simulate a historical snapshot whose operator column stored raw "admin@oidc"
	legacy := created.Snapshot
	legacy.Operator = "admin@oidc"
	if err := svc.Repo.UpdateSnapshot(ctx, legacy); err != nil {
		t.Fatal(err)
	}
	loaded, err := svc.Repo.GetSnapshot(ctx, "test", created.Snapshot.ID)
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Operator != "统一管理员" {
		t.Fatalf("expected legacy admin@oidc snapshot to resolve display name, got %q", loaded.Operator)
	}
	if got := store.CleanLogin("admin@oidc-1234abcd"); got != "admin" {
		t.Fatalf("CleanLogin did not strip @oidc suffix: %q", got)
	}
}
