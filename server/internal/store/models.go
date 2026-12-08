package store

import (
	"slices"
	"strings"
	"time"
)

type EndpointConfig struct {
	URL   string `json:"url"`
	Alias string `json:"alias"`
}

type Environment struct {
	ID           string           `json:"id"`
	Name         string           `json:"name"`
	EnvType      string           `json:"env_type"` // prod | test
	Mode         string           `json:"mode"`     // real | mock
	Endpoints    []EndpointConfig `json:"endpoints"`
	AdminKeyMask string           `json:"admin_key_mask,omitempty"`
	AdminKeyEnc  []byte           `json:"-"`
	TimeoutMs    int              `json:"timeout_ms"`
	StreamPorts  string           `json:"stream_ports"`
	Description  string           `json:"description"`
	CreatedAt    time.Time        `json:"created_at"`
	UpdatedAt    time.Time        `json:"updated_at"`
}

type User struct {
	ID              string            `json:"id"`
	Login           string            `json:"login"`
	DisplayName     string            `json:"display_name"`
	PasswordHash    string            `json:"-"`
	GlobalRole      string            `json:"global_role"` // Admin | Operator | Viewer
	EnvRoles        map[string]string `json:"env_roles"`   // env_id -> Admin | Operator | Viewer
	AuthSource      string            `json:"auth_source"` // local | oidc
	Status          string            `json:"status"`      // active | disabled
	LastLoginAt     *time.Time        `json:"last_login_at,omitempty"`
	CreatedAt       time.Time         `json:"created_at"`
	ExternalIssuer  string            `json:"external_issuer,omitempty"`
	ExternalSubject string            `json:"external_subject,omitempty"`
	ExternalUserID  string            `json:"-"`
	Email           string            `json:"email,omitempty"`
	SyncedAt        *time.Time        `json:"synced_at,omitempty"`
	Roles           []string          `json:"roles,omitempty"`
	Permissions     []string          `json:"permissions,omitempty"`
	Menus           []MenuNode        `json:"menus,omitempty"`
}

func (u *User) RoleForEnv(envID string) string {
	if u.GlobalRole == "Admin" {
		return "Admin"
	}
	if len(u.EnvRoles) > 0 {
		if r, ok := u.EnvRoles[envID]; ok && r != "" {
			return r
		}
		return "Viewer"
	}
	return u.GlobalRole
}

func (u *User) CanReadEnv(envID string) bool {
	if u.AuthSource == "oidc" {
		return u.HasPermission("apisix:env:"+envID+":read") || u.CanWriteEnv(envID)
	}
	if u.GlobalRole == "Admin" || len(u.EnvRoles) == 0 {
		return true
	}
	_, ok := u.EnvRoles[envID]
	return ok
}

func (u *User) CanWriteEnv(envID string) bool {
	if u.AuthSource == "oidc" {
		return u.HasPermission("apisix:env:"+envID+":write") || u.CanManageEnvs()
	}
	r := u.RoleForEnv(envID)
	return r == "Admin" || r == "Operator"
}

type MenuNode struct {
	ID       string `json:"id"`
	ParentID string `json:"parentId"`
	Name     string `json:"name"`
	URL      string `json:"url"`
	MenuType int    `json:"menuType"`
	Perms    string `json:"perms"`
	Hidden   bool   `json:"hidden"`
}

type OIDCConfig struct {
	Enabled                 bool     `json:"enabled"`
	DisplayName             string   `json:"display_name"`
	Issuer                  string   `json:"issuer"`
	IntegrationBaseURL      string   `json:"integration_base_url"`
	AuthAdminURL            string   `json:"auth_admin_url"`
	UserClientID            string   `json:"user_client_id"`
	UserClientSecretEnc     string   `json:"user_client_secret_enc,omitempty"`
	UserClientSecretMask    string   `json:"user_client_secret_mask,omitempty"`
	MachineClientID         string   `json:"machine_client_id"`
	MachineClientSecretEnc  string   `json:"machine_client_secret_enc,omitempty"`
	MachineClientSecretMask string   `json:"machine_client_secret_mask,omitempty"`
	Scopes                  []string `json:"scopes"`
	LocalLoginEnabled       bool     `json:"local_login_enabled"`
	RPLogoutEnabled         bool     `json:"rp_logout_enabled"`
}

func (u *User) HasPermission(code string) bool {
	if u.AuthSource == "oidc" {
		return slices.Contains(u.Permissions, code) || slices.Contains(u.Permissions, "apisix:admin:*")
	}
	menu := strings.HasPrefix(code, "apisix:menu:")
	env := strings.HasPrefix(code, "apisix:env:")
	switch u.GlobalRole {
	case "Admin":
		return true
	case "Operator":
		return (menu && code != "apisix:menu:auth_settings") ||
			(env && (strings.HasSuffix(code, ":read") || strings.HasSuffix(code, ":write"))) ||
			code == "apisix:transfer:export" || code == "apisix:transfer:import"
	case "Viewer":
		return (menu && code != "apisix:menu:auth_settings") || (env && strings.HasSuffix(code, ":read"))
	default:
		return false
	}
}

func (u *User) IsAdmin() bool { return u.CanManageAuth() || u.CanManageEnvs() }

func (u *User) CanManageAuth() bool { return u.HasPermission("apisix:admin:auth") }
func (u *User) CanManageEnvs() bool { return u.HasPermission("apisix:admin:env") }

func (u *User) ApplyLocalPermissions(envs []Environment) {
	u.Roles = []string{u.GlobalRole}
	u.Permissions = []string{}
	for _, code := range []string{
		"apisix:admin:*", "apisix:admin:env", "apisix:admin:auth",
		"apisix:menu:overview", "apisix:menu:traffic", "apisix:menu:routes",
		"apisix:menu:services", "apisix:menu:upstreams", "apisix:menu:stream_routes",
		"apisix:menu:plugins", "apisix:menu:consumers", "apisix:menu:plugin_catalog",
		"apisix:menu:security", "apisix:menu:governance", "apisix:menu:snapshots",
		"apisix:menu:logs", "apisix:menu:settings", "apisix:menu:environments",
		"apisix:menu:transfer", "apisix:menu:auth_settings",
		"apisix:transfer:export", "apisix:transfer:import",
	} {
		if u.HasPermission(code) {
			u.Permissions = append(u.Permissions, code)
		}
	}
	for _, env := range envs {
		if u.CanReadEnv(env.ID) {
			u.Permissions = append(u.Permissions, "apisix:env:"+env.ID+":read")
		}
		if u.CanWriteEnv(env.ID) {
			u.Permissions = append(u.Permissions, "apisix:env:"+env.ID+":write")
		}
	}
}

type ResourceSnapshot struct {
	ID               string         `json:"id"`
	EnvID            string         `json:"env_id"`
	ResourceType     string         `json:"resource_type"`
	ResourceID       string         `json:"resource_id"`
	ResourceName     string         `json:"resource_name"`
	VersionNo        int            `json:"version_no"`
	Action           string         `json:"action"` // create | update | delete | rollback | import | pre-backup
	Operator         string         `json:"operator"`
	Status           string         `json:"status"` // success | deleted | pending_reconcile
	Summary          string         `json:"summary"`
	SourceSnapshotID string         `json:"source_snapshot_id,omitempty"`
	PayloadEnc       []byte         `json:"-"`
	PayloadHash      string         `json:"payload_hash"`
	PayloadMasked    map[string]any `json:"payload_masked,omitempty"`
	CreatedAt        time.Time      `json:"created_at"`
}

type OperationLog struct {
	GatewayMode      string    `json:"-"`
	ID               string    `json:"id"`
	RequestID        string    `json:"request_id"`
	EnvID            string    `json:"env_id"`
	ActorID          string    `json:"actor_id"`
	ActorExternalID  string    `json:"actor_external_id,omitempty"`
	ActorLogin       string    `json:"actor_login"`
	ActorName        string    `json:"actor_name,omitempty"`
	ClientIP         string    `json:"client_ip"`
	ResourceType     string    `json:"resource_type"`
	ResourceID       string    `json:"resource_id"`
	Action           string    `json:"action"`
	BeforeSnapshotID string    `json:"before_snapshot_id,omitempty"`
	AfterSnapshotID  string    `json:"after_snapshot_id,omitempty"`
	VersionLabel     string    `json:"version_label"`
	Result           string    `json:"result"`
	Summary          string    `json:"summary"`
	CreatedAt        time.Time `json:"created_at"`
}

type ResourceLastOp struct {
	ResourceID   string
	OperatorID   string
	OperatorName string
	OperatedAt   time.Time
}

type PluginTemplate struct {
	ID                string         `json:"id"`
	OwnerID           string         `json:"owner_id"`
	Name              string         `json:"name"`
	PluginName        string         `json:"plugin_name"`
	Subsystem         string         `json:"subsystem"`
	Description       string         `json:"description"`
	SchemaFingerprint string         `json:"schema_fingerprint"`
	Config            map[string]any `json:"config"`
	CreatedAt         time.Time      `json:"created_at"`
}

type AppSetting struct {
	Key       string         `json:"key"`
	Value     map[string]any `json:"value"`
	UpdatedAt time.Time      `json:"updated_at"`
}
