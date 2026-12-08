package store

import (
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"time"

	"apisix-console/internal/config"
	"apisix-console/internal/crypto"
	"apisix-console/internal/demo"
)

func (r *Repo) SeedIfEmpty(ctx context.Context, cfg *config.Config, cipher *crypto.Cipher, hashPassword func(string) (string, error)) error {
	admin, pass := cfg.DefaultAdminUser, cfg.DefaultAdminPass
	if admin == "" {
		admin = "admin"
	}
	if pass == "" {
		pass = "Admin@123456"
	}
	if !cfg.SeedDemoEnvs && pass == "Admin@123456" {
		slog.Warn("Rotate the emergency local administrator password immediately if it still uses the factory default", "login", admin)
	}
	return r.Transaction(ctx, func(tx *Repo) error {
		now := time.Now().UTC()
		var count int
		if err := tx.q.QueryRowContext(ctx, "SELECT COUNT(*) FROM users").Scan(&count); err != nil {
			return err
		}
		if count == 0 {
			type seedUser struct{ id, login, name, role, password string }
			users := []seedUser{{"u-admin", admin, "系统管理员", "Admin", pass}}
			if cfg.SeedDemoEnvs {
				users = append(users,
					seedUser{"u-operator", "operator", "Demo Operator", "Operator", "Operator@123456"},
					seedUser{"u-viewer", "viewer", "Demo Viewer", "Viewer", "Viewer@123456"},
				)
			}
			for _, seed := range users {
				hash, err := hashPassword(seed.password)
				if err != nil {
					return err
				}
				if err := tx.CreateUser(ctx, User{ID: seed.id, Login: seed.login, DisplayName: seed.name, PasswordHash: hash, GlobalRole: seed.role, EnvRoles: map[string]string{"prod": seed.role, "test": seed.role}, AuthSource: "local", Status: "active", CreatedAt: now}); err != nil {
					return err
				}
			}
		}
		if !cfg.SeedDemoEnvs {
			return nil
		}
		if err := tx.q.QueryRowContext(ctx, "SELECT COUNT(*) FROM environments").Scan(&count); err != nil || count != 0 {
			return err
		}
		seed := demo.Load()
		adminID, adminLogin := "", "admin"
		if err := tx.q.QueryRowContext(ctx, "SELECT id,login FROM users WHERE global_role='Admin' ORDER BY created_at,id LIMIT 1").Scan(&adminID, &adminLogin); err != nil {
			return err
		}
		users, err := tx.ListUsers(ctx)
		if err != nil {
			return err
		}
		actorIDs := map[string]string{"admin": adminID}
		for _, user := range users {
			actorIDs[user.Login] = user.ID
		}
		for _, id := range []string{"prod", "test"} {
			data := seed.Environments[id]
			env := Environment{ID: id, Name: data.Name, EnvType: id, Mode: "mock", TimeoutMs: 5000, StreamPorts: "9100", Description: data.Description, CreatedAt: now, UpdatedAt: now}
			for _, ep := range data.Endpoints {
				env.Endpoints = append(env.Endpoints, EndpointConfig{URL: ep.URL, Alias: ep.Alias})
			}
			env.AdminKeyEnc, err = cipher.Encrypt([]byte("demo-only-admin-" + id))
			if err != nil {
				return err
			}
			env.AdminKeyMask = "***REDACTED***"
			if err := tx.CreateEnvironment(ctx, env); err != nil {
				return err
			}
			latest := map[[2]string]int{}
			for _, s := range data.Snapshots {
				key := [2]string{s.ResourceType, s.ResourceID}
				latest[key] = max(latest[key], s.VersionNo)
			}
			snapshots := make(map[[3]string]string)
			for _, s := range data.Snapshots {
				payload := s.Payload
				// Prototype history shows a shortened diff. Seed the latest synced record
				// with the full live object, preserving the intentional customer drift.
				if s.Status == "success" && s.ResourceID != "route-drift-sample" && s.VersionNo == latest[[2]string{s.ResourceType, s.ResourceID}] {
					for _, live := range data.Resources[s.ResourceType] {
						if live["id"] == s.ResourceID {
							payload = live
							break
						}
					}
				}
				body, err := json.Marshal(payload)
				if err != nil {
					return err
				}
				enc, err := cipher.Encrypt(body)
				if err != nil {
					return err
				}
				operator := s.Operator
				if operator == "admin" {
					operator = adminLogin
				}
				v := ResourceSnapshot{ID: s.ID, EnvID: id, ResourceType: s.ResourceType, ResourceID: s.ResourceID, ResourceName: s.ResourceName, VersionNo: s.VersionNo, Action: s.Action, Operator: operator, Status: s.Status, Summary: s.Summary, PayloadEnc: enc, PayloadHash: crypto.NormalizedHash(payload), PayloadMasked: crypto.MaskSecrets(payload).(map[string]any), CreatedAt: seedTime(s.CreatedAt)}
				if err := tx.CreateSnapshot(ctx, &v); err != nil {
					return err
				}
				snapshots[[3]string{s.ResourceType, s.ResourceID, VersionLabel(s.VersionNo)}] = s.ID
			}
			for _, l := range data.Logs {
				operator := l.Operator
				if operator == "admin" {
					operator = adminLogin
				}
				version, _, _ := strings.Cut(l.Version, " ")
				v := OperationLog{ID: l.ID, EnvID: id, ActorID: actorIDs[l.Operator], ActorLogin: operator, ClientIP: l.IP, ResourceType: l.ResourceType, ResourceID: l.ResourceID, Action: strings.ToLower(l.Action), VersionLabel: l.Version, Result: l.Result, Summary: l.Note, CreatedAt: seedTime(l.Time), AfterSnapshotID: snapshots[[3]string{l.ResourceType, l.ResourceID, version}]}
				if err := tx.CreateLog(ctx, v); err != nil {
					return err
				}
			}
		}
		for _, t := range seed.Templates {
			fingerprint := ""
			for _, p := range seed.Plugins {
				if p["name"] == t.Plugin && p["subsystem"] == "http" {
					fingerprint = crypto.NormalizedHash(p["schema"])
					break
				}
			}
			if err := tx.exec(ctx, "INSERT INTO plugin_templates VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING", t.ID, adminID, t.Name, t.Plugin, "http", t.Desc, fingerprint, encoded(crypto.MaskSecrets(t.Config)), now); err != nil {
				return err
			}
		}
		return nil
	})
}

func seedTime(value string) time.Time {
	t, _ := time.ParseInLocation("2006-01-02 15:04:05", value, time.FixedZone("UTC+8", 8*60*60))
	return t.UTC()
}
