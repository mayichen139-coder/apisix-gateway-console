package store

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"time"
)

func TestOpenMigratesLegacyUsersIdempotently(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "legacy.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`
CREATE TABLE users (
 id TEXT PRIMARY KEY, login TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL,
 password_hash TEXT NOT NULL, global_role TEXT NOT NULL, env_roles_json TEXT NOT NULL,
 auth_source TEXT NOT NULL, status TEXT NOT NULL, last_login_at DATETIME, created_at DATETIME NOT NULL
);
INSERT INTO users VALUES ('local','admin','Emergency Admin','test-hash','Admin','{}','local','active',NULL,'2026-01-01T00:00:00Z');
`)
	_ = db.Close()
	if err != nil {
		t.Fatal(err)
	}
	for pass := range 2 {
		repo, err := Open(path)
		if err != nil {
			t.Fatal(err)
		}
		defer repo.Close()
		local, err := repo.GetUser(ctx, "local")
		if err != nil || local.PasswordHash != "test-hash" || !local.IsAdmin() || local.ExternalSubject != "" || local.SyncedAt != nil {
			t.Fatalf("legacy user changed after migration: %+v, %v", local, err)
		}
		if pass == 0 {
			at := time.Now().UTC()
			u := User{ID: "oidc", Login: "oidc", DisplayName: "OIDC", Status: "active", AuthSource: "oidc", GlobalRole: "Viewer",
				CreatedAt: at, SyncedAt: &at, ExternalIssuer: "https://example.invalid", ExternalSubject: "subject",
				ExternalUserID: "sys-id", Email: "oidc@example.invalid"}
			if err := repo.CreateUser(ctx, u); err != nil {
				t.Fatal(err)
			}
			u.ID, u.Login = "duplicate", "duplicate"
			if err := repo.CreateUser(ctx, u); err == nil {
				t.Fatal("duplicate external identity was saved")
			}
			if err := repo.Close(); err != nil {
				t.Fatal(err)
			}
		} else {
			u, err := repo.UserByExternalSubject(ctx, "https://example.invalid", "subject")
			if err != nil || u.ExternalUserID != "sys-id" || u.Email != "oidc@example.invalid" || u.SyncedAt == nil {
				t.Fatalf("OIDC user did not survive reopening: %+v, %v", u, err)
			}
		}
	}
}
