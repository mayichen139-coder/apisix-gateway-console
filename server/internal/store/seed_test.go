package store

import (
	"bytes"
	"context"
	"log/slog"
	"path/filepath"
	"strings"
	"testing"

	"apisix-console/internal/config"
	"apisix-console/internal/crypto"
)

func TestSeedLocalAccountsByMode(t *testing.T) {
	for _, tc := range []struct {
		name        string
		demo        bool
		password    string
		wantUsers   int
		wantWarning bool
	}{
		{name: "production default", password: "Admin@123456", wantUsers: 1, wantWarning: true},
		{name: "production configured", password: "synthetic-rotated-password", wantUsers: 1},
		{name: "demo", demo: true, wantUsers: 3},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repo, err := Open(filepath.Join(t.TempDir(), "console.db"))
			if err != nil {
				t.Fatal(err)
			}
			defer repo.Close()
			cipher, err := crypto.NewCipher(make([]byte, 32))
			if err != nil {
				t.Fatal(err)
			}
			var logs bytes.Buffer
			previous := slog.Default()
			slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
			defer slog.SetDefault(previous)
			ctx := context.Background()
			cfg := &config.Config{SeedDemoEnvs: tc.demo, DefaultAdminPass: tc.password}
			for range 2 {
				if err := repo.SeedIfEmpty(ctx, cfg, cipher, func(pass string) (string, error) { return "hash:" + pass, nil }); err != nil {
					t.Fatal(err)
				}
			}
			users, err := repo.ListUsers(ctx)
			if err != nil || len(users) != tc.wantUsers {
				t.Fatalf("seeded %d users, want %d: %v", len(users), tc.wantUsers, err)
			}
			admin, err := repo.UserByLogin(ctx, "admin")
			if err != nil || admin.AuthSource != "local" || admin.GlobalRole != "Admin" || admin.Status != "active" {
				t.Fatalf("missing active local break-glass admin: %v", err)
			}
			if tc.demo {
				for _, name := range []string{"operator", "viewer"} {
					if _, err := repo.UserByLogin(ctx, name); err != nil {
						t.Errorf("demo account %s missing: %v", name, err)
					}
				}
			}
			gotWarning := strings.Contains(logs.String(), "level=WARN") && strings.Contains(logs.String(), "Rotate the emergency local administrator password")
			if gotWarning != tc.wantWarning {
				t.Errorf("rotation warning present = %t, want %t", gotWarning, tc.wantWarning)
			}
		})
	}
}
