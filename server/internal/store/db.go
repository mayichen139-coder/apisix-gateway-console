package store

import (
	"context"
	"database/sql"
	"net/url"
	"path/filepath"

	_ "modernc.org/sqlite"
)

type dbAccess interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

type Repo struct {
	db *sql.DB
	q  dbAccess
}

func Open(path string) (*Repo, error) {
	var dsn string
	if path == ":memory:" {
		dsn = "file::memory:"
	} else {
		absolute, err := filepath.Abs(path)
		if err != nil {
			return nil, err
		}
		dsn = (&url.URL{Scheme: "file", Path: filepath.ToSlash(absolute)}).String()
	}
	query := url.Values{"_pragma": {"busy_timeout(5000)", "foreign_keys(ON)"}}
	db, err := sql.Open("sqlite", dsn+"?"+query.Encode())
	if err != nil {
		return nil, err
	}
	// Serialize access to the local SQLite file. The DSN also applies connection
	// PRAGMAs if the driver opens a replacement connection.
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	if _, err := db.Exec(schema); err != nil {
		db.Close()
		return nil, err
	}
	repo := &Repo{db: db, q: db}
	if err := repo.Transaction(context.Background(), migrateUsers); err != nil {
		db.Close()
		return nil, err
	}
	if err := repo.Transaction(context.Background(), migrateLogs); err != nil {
		db.Close()
		return nil, err
	}
	return repo, nil
}

func (r *Repo) Close() error { return r.db.Close() }

func (r *Repo) Transaction(ctx context.Context, run func(*Repo) error) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := run(&Repo{db: r.db, q: tx}); err != nil {
		return err
	}
	return tx.Commit()
}

func migrateUsers(r *Repo) error {
	ctx := context.Background()
	columns, err := list(ctx, r, func(s scanner) (string, error) {
		var index, required, primary int
		var name, kind string
		var defaultValue sql.NullString
		err := s.Scan(&index, &name, &kind, &required, &defaultValue, &primary)
		return name, err
	}, "PRAGMA table_info(users)")
	if err != nil {
		return err
	}
	existing := make(map[string]bool, len(columns))
	for _, name := range columns {
		existing[name] = true
	}
	for _, column := range []struct{ name, definition string }{
		{"external_issuer", "TEXT NOT NULL DEFAULT ''"},
		{"external_subject", "TEXT NOT NULL DEFAULT ''"},
		{"external_user_id", "TEXT NOT NULL DEFAULT ''"},
		{"email", "TEXT NOT NULL DEFAULT ''"},
		{"synced_at", "DATETIME"},
	} {
		if !existing[column.name] {
			if err := r.exec(ctx, "ALTER TABLE users ADD COLUMN "+column.name+" "+column.definition); err != nil {
				return err
			}
		}
	}
	return r.exec(ctx, "CREATE UNIQUE INDEX IF NOT EXISTS users_oidc_identity ON users(external_issuer, external_subject) WHERE external_subject != ''")
}

func migrateLogs(r *Repo) error {
	ctx := context.Background()
	columns, err := list(ctx, r, func(s scanner) (string, error) {
		var index, required, primary int
		var name, kind string
		var defaultValue sql.NullString
		err := s.Scan(&index, &name, &kind, &required, &defaultValue, &primary)
		return name, err
	}, "PRAGMA table_info(operation_logs)")
	if err != nil {
		return err
	}
	existing := make(map[string]bool, len(columns))
	for _, name := range columns {
		existing[name] = true
	}
	if !existing["actor_name"] {
		if err := r.exec(ctx, "ALTER TABLE operation_logs ADD COLUMN actor_name TEXT NOT NULL DEFAULT ''"); err != nil {
			return err
		}
	}
	return r.exec(ctx, "CREATE INDEX IF NOT EXISTS logs_env_type_res_time ON operation_logs(env_id, resource_type, resource_id, result, created_at DESC)")
}

const schema = `
PRAGMA busy_timeout=5000;
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS environments (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, env_type TEXT NOT NULL, mode TEXT NOT NULL,
 endpoints_json TEXT NOT NULL, admin_key_mask TEXT NOT NULL, admin_key_enc BLOB,
 timeout_ms INTEGER NOT NULL, stream_ports TEXT NOT NULL, description TEXT NOT NULL,
 created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
 id TEXT PRIMARY KEY, login TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL,
 password_hash TEXT NOT NULL, global_role TEXT NOT NULL, env_roles_json TEXT NOT NULL,
 auth_source TEXT NOT NULL, status TEXT NOT NULL, last_login_at DATETIME, created_at DATETIME NOT NULL
);
CREATE TABLE IF NOT EXISTS resource_snapshots (
 id TEXT PRIMARY KEY, env_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
 resource_type TEXT NOT NULL, resource_id TEXT NOT NULL, resource_name TEXT NOT NULL,
 version_no INTEGER NOT NULL, action TEXT NOT NULL, operator TEXT NOT NULL, status TEXT NOT NULL,
 summary TEXT NOT NULL, source_snapshot_id TEXT REFERENCES resource_snapshots(id) ON DELETE SET NULL,
 payload_enc BLOB NOT NULL, payload_hash TEXT NOT NULL, payload_masked TEXT NOT NULL, created_at DATETIME NOT NULL,
 UNIQUE(env_id, resource_type, resource_id, version_no)
);
CREATE INDEX IF NOT EXISTS snapshots_env_time ON resource_snapshots(env_id, created_at DESC);
CREATE TABLE IF NOT EXISTS operation_logs (
 id TEXT PRIMARY KEY, request_id TEXT NOT NULL, env_id TEXT REFERENCES environments(id) ON DELETE SET NULL,
 actor_id TEXT REFERENCES users(id) ON DELETE SET NULL, actor_login TEXT NOT NULL, client_ip TEXT NOT NULL,
 resource_type TEXT NOT NULL, resource_id TEXT NOT NULL, action TEXT NOT NULL,
 before_snapshot_id TEXT REFERENCES resource_snapshots(id) ON DELETE SET NULL,
 after_snapshot_id TEXT REFERENCES resource_snapshots(id) ON DELETE SET NULL,
 version_label TEXT NOT NULL, result TEXT NOT NULL, summary TEXT NOT NULL, created_at DATETIME NOT NULL,
 gateway_mode TEXT NOT NULL DEFAULT '' 
);
CREATE INDEX IF NOT EXISTS logs_env_time ON operation_logs(env_id, created_at DESC);
CREATE INDEX IF NOT EXISTS logs_resource_result ON operation_logs(env_id, resource_type, resource_id, result);
CREATE TABLE IF NOT EXISTS plugin_templates (
 id TEXT PRIMARY KEY, owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
 name TEXT NOT NULL, plugin_name TEXT NOT NULL, subsystem TEXT NOT NULL, description TEXT NOT NULL,
 schema_fingerprint TEXT NOT NULL, config_json TEXT NOT NULL, created_at DATETIME NOT NULL
);
CREATE TABLE IF NOT EXISTS app_settings (
 key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at DATETIME NOT NULL
);
`
