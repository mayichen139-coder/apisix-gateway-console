package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

type scanner interface{ Scan(...any) error }

func encoded(v any) string {
	// All persisted structured values originate from JSON or typed DTOs.
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return string(b)
}

func list[T any](ctx context.Context, r *Repo, scan func(scanner) (T, error), query string, args ...any) ([]T, error) {
	rows, err := r.q.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []T{}
	for rows.Next() {
		item, err := scan(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (r *Repo) exec(ctx context.Context, query string, args ...any) error {
	_, err := r.q.ExecContext(ctx, query, args...)
	return err
}

func (r *Repo) change(ctx context.Context, query string, args ...any) error {
	result, err := r.q.ExecContext(ctx, query, args...)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n == 0 {
		return sql.ErrNoRows
	}
	return err
}

const envColumns = "id,name,env_type,mode,endpoints_json,admin_key_mask,admin_key_enc,timeout_ms,stream_ports,description,created_at,updated_at"

func scanEnv(s scanner) (e Environment, err error) {
	var endpoints string
	err = s.Scan(&e.ID, &e.Name, &e.EnvType, &e.Mode, &endpoints, &e.AdminKeyMask, &e.AdminKeyEnc, &e.TimeoutMs, &e.StreamPorts, &e.Description, &e.CreatedAt, &e.UpdatedAt)
	if err == nil {
		err = json.Unmarshal([]byte(endpoints), &e.Endpoints)
	}
	return
}

func (r *Repo) ListEnvironments(ctx context.Context) ([]Environment, error) {
	return list(ctx, r, scanEnv, "SELECT "+envColumns+" FROM environments ORDER BY env_type,id")
}
func (r *Repo) GetEnvironment(ctx context.Context, id string) (Environment, error) {
	return scanEnv(r.q.QueryRowContext(ctx, "SELECT "+envColumns+" FROM environments WHERE id=?", id))
}
func (r *Repo) CreateEnvironment(ctx context.Context, e Environment) error {
	return r.exec(ctx, "INSERT INTO environments ("+envColumns+") VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", e.ID, e.Name, e.EnvType, e.Mode, encoded(e.Endpoints), e.AdminKeyMask, e.AdminKeyEnc, e.TimeoutMs, e.StreamPorts, e.Description, e.CreatedAt, e.UpdatedAt)
}
func (r *Repo) UpdateEnvironment(ctx context.Context, e Environment) error {
	return r.change(ctx, `UPDATE environments SET name=?,env_type=?,mode=?,endpoints_json=?,admin_key_mask=?,admin_key_enc=?,timeout_ms=?,stream_ports=?,description=?,updated_at=? WHERE id=?`, e.Name, e.EnvType, e.Mode, encoded(e.Endpoints), e.AdminKeyMask, e.AdminKeyEnc, e.TimeoutMs, e.StreamPorts, e.Description, e.UpdatedAt, e.ID)
}
func (r *Repo) DeleteEnvironment(ctx context.Context, id string) error {
	return r.change(ctx, "DELETE FROM environments WHERE id=?", id)
}

const userColumns = "id,login,display_name,password_hash,global_role,env_roles_json,auth_source,status,last_login_at,created_at,external_issuer,external_subject,email,synced_at,external_user_id"

func scanUser(s scanner) (u User, err error) {
	var roles string
	err = s.Scan(&u.ID, &u.Login, &u.DisplayName, &u.PasswordHash, &u.GlobalRole, &roles, &u.AuthSource, &u.Status, &u.LastLoginAt, &u.CreatedAt, &u.ExternalIssuer, &u.ExternalSubject, &u.Email, &u.SyncedAt, &u.ExternalUserID)
	if err == nil {
		err = json.Unmarshal([]byte(roles), &u.EnvRoles)
	}
	return
}

func (r *Repo) ListUsers(ctx context.Context) ([]User, error) {
	return list(ctx, r, scanUser, "SELECT "+userColumns+" FROM users ORDER BY login")
}
func (r *Repo) GetUser(ctx context.Context, id string) (User, error) {
	return scanUser(r.q.QueryRowContext(ctx, "SELECT "+userColumns+" FROM users WHERE id=?", id))
}
func (r *Repo) UserByLogin(ctx context.Context, login string) (User, error) {
	return scanUser(r.q.QueryRowContext(ctx, "SELECT "+userColumns+" FROM users WHERE login=?", login))
}
func (r *Repo) CreateUser(ctx context.Context, u User) error {
	return r.exec(ctx, "INSERT INTO users ("+userColumns+") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", u.ID, u.Login, u.DisplayName, u.PasswordHash, u.GlobalRole, encoded(u.EnvRoles), u.AuthSource, u.Status, u.LastLoginAt, u.CreatedAt, u.ExternalIssuer, u.ExternalSubject, u.Email, u.SyncedAt, u.ExternalUserID)
}
func (r *Repo) UpdateUser(ctx context.Context, u User) error {
	return r.change(ctx, `UPDATE users SET login=?,display_name=?,password_hash=?,global_role=?,env_roles_json=?,auth_source=?,status=?,external_issuer=?,external_subject=?,email=?,synced_at=?,external_user_id=? WHERE id=?`, u.Login, u.DisplayName, u.PasswordHash, u.GlobalRole, encoded(u.EnvRoles), u.AuthSource, u.Status, u.ExternalIssuer, u.ExternalSubject, u.Email, u.SyncedAt, u.ExternalUserID, u.ID)
}
func (r *Repo) RecordLogin(ctx context.Context, id string, at time.Time) error {
	return r.change(ctx, "UPDATE users SET last_login_at=? WHERE id=?", at, id)
}
func (r *Repo) DeleteUser(ctx context.Context, id string) error {
	return r.change(ctx, "DELETE FROM users WHERE id=?", id)
}

// CleanLogin strips internal OIDC deduplication suffixes (@oidc / @oidc-...) for display.
func CleanLogin(login string) string {
	if idx := strings.Index(login, "@oidc"); idx > 0 {
		suffix := login[idx+len("@oidc"):]
		if suffix == "" || strings.HasPrefix(suffix, "-") {
			return login[:idx]
		}
	}
	return login
}

const snapshotColumns = `s.id,s.env_id,s.resource_type,s.resource_id,s.resource_name,s.version_no,s.action,
COALESCE(NULLIF(u.display_name,''),s.operator),s.status,s.summary,
COALESCE(s.source_snapshot_id,''),s.payload_enc,s.payload_hash,s.payload_masked,s.created_at`

const snapshotFrom = ` FROM resource_snapshots s LEFT JOIN users u ON u.login = s.operator`

func scanSnapshot(s scanner) (v ResourceSnapshot, err error) {
	var masked string
	err = s.Scan(&v.ID, &v.EnvID, &v.ResourceType, &v.ResourceID, &v.ResourceName, &v.VersionNo, &v.Action, &v.Operator, &v.Status, &v.Summary, &v.SourceSnapshotID, &v.PayloadEnc, &v.PayloadHash, &masked, &v.CreatedAt)
	if err == nil {
		v.Operator = CleanLogin(v.Operator)
		err = json.Unmarshal([]byte(masked), &v.PayloadMasked)
	}
	return
}

type SnapshotFilter struct {
	Type, ResourceID, Status, Query string
	Limit                           int
}

func (r *Repo) ListSnapshots(ctx context.Context, envID string, f SnapshotFilter) ([]ResourceSnapshot, error) {
	q := "SELECT " + snapshotColumns + snapshotFrom + " WHERE s.env_id=?"
	args := []any{envID}
	q, args = filters(q, args, "s.resource_type", f.Type, "s.resource_id", f.ResourceID, "s.status", f.Status)
	if f.Query != "" {
		q += " AND instr(lower(s.resource_id || ' ' || s.resource_name || ' ' || s.summary || ' ' || s.operator || ' ' || COALESCE(NULLIF(u.display_name,''),'')),?)>0"
		args = append(args, strings.ToLower(f.Query))
	}
	q += " ORDER BY s.created_at DESC,s.version_no DESC,s.id"
	if f.Limit > 0 {
		q += " LIMIT ?"
		args = append(args, f.Limit)
	}
	return list(ctx, r, scanSnapshot, q, args...)
}
func (r *Repo) GetSnapshot(ctx context.Context, envID, id string) (ResourceSnapshot, error) {
	return scanSnapshot(r.q.QueryRowContext(ctx, "SELECT "+snapshotColumns+snapshotFrom+" WHERE s.env_id=? AND s.id=?", envID, id))
}
func (r *Repo) LatestSnapshot(ctx context.Context, envID, kind, id string) (ResourceSnapshot, error) {
	return scanSnapshot(r.q.QueryRowContext(ctx, "SELECT "+snapshotColumns+snapshotFrom+" WHERE s.env_id=? AND s.resource_type=? AND s.resource_id=? AND s.status!='pending_reconcile' ORDER BY s.version_no DESC LIMIT 1", envID, kind, id))
}
func (r *Repo) LatestSnapshotHeads(ctx context.Context, envID, kind string) (map[string]ResourceSnapshot, error) {
	const q = `SELECT resource_id, status, payload_hash FROM (
 SELECT resource_id, status, payload_hash,
  ROW_NUMBER() OVER (PARTITION BY resource_id ORDER BY version_no DESC, id DESC) AS rn
 FROM resource_snapshots
 WHERE env_id = ? AND resource_type = ? AND status != 'pending_reconcile'
) WHERE rn = 1`
	rows, err := list(ctx, r, func(s scanner) (ResourceSnapshot, error) {
		var v ResourceSnapshot
		err := s.Scan(&v.ResourceID, &v.Status, &v.PayloadHash)
		return v, err
	}, q, envID, kind)
	if err != nil {
		return nil, err
	}
	out := make(map[string]ResourceSnapshot, len(rows))
	for _, row := range rows {
		out[row.ResourceID] = row
	}
	return out, nil
}
func (r *Repo) CreateSnapshot(ctx context.Context, v *ResourceSnapshot) error {
	const insert = `INSERT INTO resource_snapshots(id,env_id,resource_type,resource_id,resource_name,version_no,action,operator,status,summary,source_snapshot_id,payload_enc,payload_hash,payload_masked,created_at)
 VALUES (?,?,?,?,?,CASE WHEN ?>0 THEN ? ELSE (SELECT COALESCE(MAX(version_no),0)+1 FROM resource_snapshots WHERE env_id=? AND resource_type=? AND resource_id=?) END,?,?,?,?,NULLIF(?,''),?,?,?,?) RETURNING version_no`
	return r.q.QueryRowContext(ctx, insert, v.ID, v.EnvID, v.ResourceType, v.ResourceID, v.ResourceName, v.VersionNo, v.VersionNo, v.EnvID, v.ResourceType, v.ResourceID, v.Action, v.Operator, v.Status, v.Summary, v.SourceSnapshotID, v.PayloadEnc, v.PayloadHash, encoded(v.PayloadMasked), v.CreatedAt).Scan(&v.VersionNo)
}
func (r *Repo) UpdateSnapshot(ctx context.Context, v ResourceSnapshot) error {
	return r.change(ctx, `UPDATE resource_snapshots SET resource_name=?,action=?,operator=?,status=?,summary=?,source_snapshot_id=NULLIF(?,''),payload_enc=?,payload_hash=?,payload_masked=? WHERE env_id=? AND id=?`, v.ResourceName, v.Action, v.Operator, v.Status, v.Summary, v.SourceSnapshotID, v.PayloadEnc, v.PayloadHash, encoded(v.PayloadMasked), v.EnvID, v.ID)
}
func (r *Repo) DeleteSnapshot(ctx context.Context, envID, id string) error {
	return r.change(ctx, "DELETE FROM resource_snapshots WHERE env_id=? AND id=?", envID, id)
}

const logColumns = `l.id,l.request_id,COALESCE(l.env_id,''),COALESCE(l.actor_id,''),
COALESCE(NULLIF(u.external_user_id,''),COALESCE(l.actor_id,'')),l.actor_login,
COALESCE(NULLIF(l.actor_name,''),NULLIF(u.display_name,''),l.actor_login),l.client_ip,l.resource_type,l.resource_id,
l.action,COALESCE(l.before_snapshot_id,''),COALESCE(l.after_snapshot_id,''),l.version_label,l.result,l.summary,l.created_at,l.gateway_mode`

const logFrom = " FROM operation_logs l LEFT JOIN users u ON u.id = l.actor_id"

func scanLog(s scanner) (v OperationLog, err error) {
	err = s.Scan(&v.ID, &v.RequestID, &v.EnvID, &v.ActorID, &v.ActorExternalID, &v.ActorLogin, &v.ActorName, &v.ClientIP, &v.ResourceType, &v.ResourceID, &v.Action, &v.BeforeSnapshotID, &v.AfterSnapshotID, &v.VersionLabel, &v.Result, &v.Summary, &v.CreatedAt, &v.GatewayMode)
	if err == nil {
		v.ActorName = CleanLogin(v.ActorName)
	}
	return
}
func filters(q string, args []any, pairs ...string) (string, []any) {
	for i := 0; i < len(pairs); i += 2 {
		if pairs[i+1] != "" {
			q += " AND " + pairs[i] + "=?"
			args = append(args, pairs[i+1])
		}
	}
	return q, args
}
func (r *Repo) ListLogs(ctx context.Context, envID, query, action string) ([]OperationLog, error) {
	where := "l.env_id=?"
	args := []any{envID}
	if envID == "" {
		where, args = "l.env_id IS NULL", nil
	}
	q, args := filters("SELECT "+logColumns+logFrom+" WHERE "+where, args, "l.action", strings.ToLower(action))
	if query != "" {
		q += " AND instr(lower(l.resource_id || ' ' || l.resource_type || ' ' || l.actor_login || ' ' || COALESCE(NULLIF(l.actor_name,''),NULLIF(u.display_name,''),'') || ' ' || COALESCE(u.external_user_id,'') || ' ' || l.summary || ' ' || l.result),?)>0"
		args = append(args, strings.ToLower(query))
	}
	return list(ctx, r, scanLog, q+" ORDER BY l.created_at DESC,l.id", args...)
}
func (r *Repo) GetLog(ctx context.Context, id string) (OperationLog, error) {
	return scanLog(r.q.QueryRowContext(ctx, "SELECT "+logColumns+logFrom+" WHERE l.id=?", id))
}
func (r *Repo) PendingLog(ctx context.Context, envID, kind, id string) (OperationLog, error) {
	return scanLog(r.q.QueryRowContext(ctx, "SELECT "+logColumns+logFrom+" WHERE l.env_id=? AND l.resource_type=? AND l.resource_id=? AND l.result='pending_reconcile' ORDER BY l.created_at DESC LIMIT 1", envID, kind, id))
}
func (r *Repo) CreateLog(ctx context.Context, v OperationLog) error {
	const insert = `INSERT INTO operation_logs(id,request_id,env_id,actor_id,actor_login,actor_name,client_ip,resource_type,resource_id,action,before_snapshot_id,after_snapshot_id,version_label,result,summary,created_at,gateway_mode)
 VALUES (?,?,NULLIF(?,''),NULLIF(?,''),?,?,?,?,?,?,NULLIF(?,''),NULLIF(?,''),?,?,?,?,?)`
	return r.exec(ctx, insert, v.ID, v.RequestID, v.EnvID, v.ActorID, v.ActorLogin, v.ActorName, v.ClientIP, v.ResourceType, v.ResourceID, v.Action, v.BeforeSnapshotID, v.AfterSnapshotID, v.VersionLabel, v.Result, v.Summary, v.CreatedAt, v.GatewayMode)
}
func (r *Repo) UpdateLog(ctx context.Context, v OperationLog) error {
	return r.change(ctx, `UPDATE operation_logs SET request_id=?,env_id=NULLIF(?,''),actor_id=NULLIF(?,''),actor_login=?,actor_name=?,client_ip=?,resource_type=?,resource_id=?,action=?,before_snapshot_id=NULLIF(?,''),after_snapshot_id=NULLIF(?,''),version_label=?,result=?,summary=?,gateway_mode=? WHERE id=?`, v.RequestID, v.EnvID, v.ActorID, v.ActorLogin, v.ActorName, v.ClientIP, v.ResourceType, v.ResourceID, v.Action, v.BeforeSnapshotID, v.AfterSnapshotID, v.VersionLabel, v.Result, v.Summary, v.GatewayMode, v.ID)
}
func (r *Repo) DeleteLog(ctx context.Context, id string) error {
	return r.change(ctx, "DELETE FROM operation_logs WHERE id=?", id)
}

func (r *Repo) LatestResourceOps(ctx context.Context, envID, resourceType string) (map[string]ResourceLastOp, error) {
	const q = `SELECT resource_id, operator_id, operator_name, created_at FROM (
 SELECT l.resource_id,
  COALESCE(NULLIF(u.external_user_id,''), COALESCE(l.actor_id,'')) AS operator_id,
  COALESCE(NULLIF(l.actor_name,''), NULLIF(u.display_name,''), l.actor_login) AS operator_name,
  l.created_at,
  ROW_NUMBER() OVER (PARTITION BY l.resource_id ORDER BY l.created_at DESC, l.id DESC) AS rn
 FROM operation_logs l LEFT JOIN users u ON u.id = l.actor_id
 WHERE l.env_id = ? AND l.resource_type = ? AND l.result = 'success'
) WHERE rn = 1`
	rows, err := list(ctx, r, func(s scanner) (ResourceLastOp, error) {
		var op ResourceLastOp
		err := s.Scan(&op.ResourceID, &op.OperatorID, &op.OperatorName, &op.OperatedAt)
		op.OperatorName = CleanLogin(op.OperatorName)
		return op, err
	}, q, envID, resourceType)
	if err != nil {
		return nil, err
	}
	out := make(map[string]ResourceLastOp, len(rows))
	for _, row := range rows {
		out[row.ResourceID] = row
	}
	return out, nil
}

func (r *Repo) LatestResourceOp(ctx context.Context, envID, resourceType, resourceID string) (*ResourceLastOp, error) {
	const q = `SELECT l.resource_id,
 COALESCE(NULLIF(u.external_user_id,''), COALESCE(l.actor_id,'')),
 COALESCE(NULLIF(l.actor_name,''), NULLIF(u.display_name,''), l.actor_login),
 l.created_at
FROM operation_logs l LEFT JOIN users u ON u.id = l.actor_id
WHERE l.env_id = ? AND l.resource_type = ? AND l.resource_id = ? AND l.result = 'success'
ORDER BY l.created_at DESC, l.id DESC LIMIT 1`
	var op ResourceLastOp
	err := r.q.QueryRowContext(ctx, q, envID, resourceType, resourceID).Scan(&op.ResourceID, &op.OperatorID, &op.OperatorName, &op.OperatedAt)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	op.OperatorName = CleanLogin(op.OperatorName)
	return &op, nil
}

const templateColumns = "id,COALESCE(owner_id,''),name,plugin_name,subsystem,description,schema_fingerprint,config_json,created_at"

func scanTemplate(s scanner) (v PluginTemplate, err error) {
	var config string
	err = s.Scan(&v.ID, &v.OwnerID, &v.Name, &v.PluginName, &v.Subsystem, &v.Description, &v.SchemaFingerprint, &config, &v.CreatedAt)
	if err == nil {
		err = json.Unmarshal([]byte(config), &v.Config)
	}
	return
}
func (r *Repo) ListTemplates(ctx context.Context) ([]PluginTemplate, error) {
	return list(ctx, r, scanTemplate, "SELECT "+templateColumns+" FROM plugin_templates ORDER BY created_at,id")
}
func (r *Repo) GetTemplate(ctx context.Context, id string) (PluginTemplate, error) {
	return scanTemplate(r.q.QueryRowContext(ctx, "SELECT "+templateColumns+" FROM plugin_templates WHERE id=?", id))
}
func (r *Repo) CreateTemplate(ctx context.Context, v PluginTemplate) error {
	return r.exec(ctx, "INSERT INTO plugin_templates VALUES (?,NULLIF(?,''),?,?,?,?,?,?,?)", v.ID, v.OwnerID, v.Name, v.PluginName, v.Subsystem, v.Description, v.SchemaFingerprint, encoded(v.Config), v.CreatedAt)
}
func (r *Repo) UpdateTemplate(ctx context.Context, v PluginTemplate) error {
	return r.change(ctx, `UPDATE plugin_templates SET owner_id=NULLIF(?,''),name=?,plugin_name=?,subsystem=?,description=?,schema_fingerprint=?,config_json=? WHERE id=?`, v.OwnerID, v.Name, v.PluginName, v.Subsystem, v.Description, v.SchemaFingerprint, encoded(v.Config), v.ID)
}
func (r *Repo) DeleteTemplate(ctx context.Context, id string) error {
	return r.change(ctx, "DELETE FROM plugin_templates WHERE id=?", id)
}

func scanSetting(s scanner) (v AppSetting, err error) {
	var value string
	err = s.Scan(&v.Key, &value, &v.UpdatedAt)
	if err == nil {
		err = json.Unmarshal([]byte(value), &v.Value)
	}
	return
}
func (r *Repo) ListSettings(ctx context.Context) ([]AppSetting, error) {
	return list(ctx, r, scanSetting, "SELECT key,value_json,updated_at FROM app_settings ORDER BY key")
}
func (r *Repo) GetSetting(ctx context.Context, key string) (AppSetting, error) {
	return scanSetting(r.q.QueryRowContext(ctx, "SELECT key,value_json,updated_at FROM app_settings WHERE key=?", key))
}
func (r *Repo) PutSetting(ctx context.Context, v AppSetting) error {
	return r.exec(ctx, "INSERT INTO app_settings VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at", v.Key, encoded(v.Value), v.UpdatedAt)
}
func (r *Repo) DeleteSetting(ctx context.Context, key string) error {
	return r.change(ctx, "DELETE FROM app_settings WHERE key=?", key)
}

func VersionLabel(n int) string { return fmt.Sprintf("v%d", n) }

// ConfirmedSnapshots returns the last console-committed state of each mock
// resource. Seeded audit events and unconfirmed writes are excluded.
func (r *Repo) ConfirmedSnapshots(ctx context.Context, envID string) ([]ResourceSnapshot, error) {
	return list(ctx, r, scanSnapshot, "SELECT "+snapshotColumns+snapshotFrom+` WHERE s.id IN (
		SELECT id FROM (
			SELECT s.id, ROW_NUMBER() OVER (PARTITION BY s.resource_type,s.resource_id ORDER BY s.version_no DESC) AS n
			FROM resource_snapshots s JOIN operation_logs l ON l.after_snapshot_id=s.id
			WHERE s.env_id=? AND l.gateway_mode='mock' AND l.result='success' AND s.status IN ('success','deleted')
		) WHERE n=1
	)`, envID)
}

func (r *Repo) UserByExternalSubject(ctx context.Context, issuer, subject string) (User, error) {
	return scanUser(r.q.QueryRowContext(ctx, "SELECT "+userColumns+" FROM users WHERE auth_source='oidc' AND external_issuer=? AND external_subject=? AND external_subject!=''", issuer, subject))
}

func (r *Repo) CountActiveLocalAdmins(ctx context.Context) (int, error) {
	var count int
	err := r.q.QueryRowContext(ctx, "SELECT COUNT(*) FROM users WHERE auth_source='local' AND global_role='Admin' AND status='active'").Scan(&count)
	return count, err
}

func (r *Repo) UpsertSetting(ctx context.Context, key string, value any) error {
	return r.exec(ctx, "INSERT INTO app_settings (key,value_json,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at", key, encoded(value), time.Now().UTC())
}
