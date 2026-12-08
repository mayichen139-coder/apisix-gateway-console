package api

import (
	"database/sql"
	"errors"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"apisix-console/internal/auth"
	"apisix-console/internal/service"
	"apisix-console/internal/store"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

var passwordWork = make(chan struct{}, 4)

// A demo-only hash keeps the verification cost the same for an unknown login.
var dummyHash, _ = auth.HashPassword("unused-console-login")

const (
	loginWindow      = 5 * time.Minute
	maxLoginFailures = 10
	maxLoginKeys     = 16384
)

type loginKey struct{ ip, login string }
type loginAttempts struct {
	failures []time.Time
	pending  int
}

type loginLimiter struct {
	mu        sync.Mutex
	keys      map[loginKey]*loginAttempts
	nextSweep time.Time
}

func (l *loginLimiter) begin(key loginKey, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.keys == nil {
		l.keys = make(map[loginKey]*loginAttempts)
	}
	cutoff := now.Add(-loginWindow)
	expired := func(at time.Time) bool { return !at.After(cutoff) }
	if !now.Before(l.nextSweep) {
		for k, attempts := range l.keys {
			if attempts.pending == 0 && !slices.ContainsFunc(attempts.failures, func(at time.Time) bool { return !expired(at) }) {
				delete(l.keys, k)
			}
		}
		l.nextSweep = now.Add(time.Minute)
	}
	attempts := l.keys[key]
	if attempts == nil {
		if len(l.keys) >= maxLoginKeys {
			return false
		}
		attempts = &loginAttempts{}
		l.keys[key] = attempts
	}
	attempts.failures = slices.DeleteFunc(attempts.failures, expired)
	if len(attempts.failures)+attempts.pending >= maxLoginFailures {
		return false
	}
	attempts.pending++
	return true
}

func (l *loginLimiter) finish(key loginKey, now time.Time, failed, succeeded bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	attempts := l.keys[key]
	attempts.pending--
	if failed {
		attempts.failures = append(attempts.failures, now)
	} else if succeeded {
		attempts.failures = nil
	}
	if attempts.pending == 0 && len(attempts.failures) == 0 {
		delete(l.keys, key)
	}
}

func passwordSlot(w http.ResponseWriter, r *http.Request) bool {
	select {
	case passwordWork <- struct{}{}:
		return true
	case <-r.Context().Done():
		return false
	default:
		fail(w, 429, "AUTH_BUSY", "Authentication is busy. Try again shortly.")
		return false
	}
}

func (a *API) authInfo(w http.ResponseWriter, r *http.Request) {
	envs, err := a.svc.Repo.ListEnvironments(r.Context())
	if err != nil {
		reply(w, nil, err)
		return
	}
	demoMode := false
	for _, e := range envs {
		if e.Mode == "mock" {
			demoMode = true
			break
		}
	}
	info := fields{"demo_mode": demoMode, "watermark_enabled": a.watermarkEnabled,
		"oidc_enabled": false, "oidc_display_name": "OIDC 单点登录",
		"oidc_healthy": false, "local_login_enabled": true, "auth_admin_url": ""}
	if manager := a.auth.OIDC; manager != nil {
		cfg, err := manager.Settings(r.Context())
		if err == nil {
			info["oidc_enabled"] = cfg.Enabled
			info["oidc_display_name"] = cfg.DisplayName
			info["local_login_enabled"] = cfg.LocalLoginEnabled
			info["auth_admin_url"] = cfg.AuthAdminURL
			info["oidc_healthy"] = cfg.Enabled && manager.CheckHealth(r.Context())
		}
	}
	write(w, 200, info)
}

func (a *API) login(w http.ResponseWriter, r *http.Request) {
	var input struct{ Login, Password string }
	if !body(w, r, &input, false) {
		return
	}
	login := strings.TrimSpace(input.Login)
	key := loginKey{clientIP(r), strings.ToLower(login)}
	auditLogin := login
	if len(key.login) > 256 {
		key.login = ""
		auditLogin = "(login exceeds 256 bytes)"
	}
	if !a.localLogins.begin(key, time.Now()) {
		w.Header().Set("Retry-After", "300")
		fail(w, 429, "RATE_LIMITED", "尝试过于频繁，请 5 分钟后再试")
		return
	}
	failed, succeeded := false, false
	defer func() { a.localLogins.finish(key, time.Now(), failed, succeeded) }()
	if !passwordSlot(w, r) {
		return
	}
	defer func() { <-passwordWork }()
	ctx := r.Context()
	u, err := a.svc.Repo.UserByLogin(ctx, login)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		reply(w, nil, err)
		return
	}
	hash := u.PasswordHash
	if hash == "" {
		hash = dummyHash
	}
	ok := auth.VerifyPassword(input.Password, hash)
	log := store.OperationLog{ID: uuid.NewString(), RequestID: w.Header().Get("X-Request-ID"),
		ActorID: u.ID, ActorLogin: auditLogin, ActorName: firstText(u.DisplayName, auditLogin), ClientIP: key.ip, ResourceType: "users", ResourceID: u.ID, CreatedAt: time.Now().UTC()}
	rejectLogin := func() {
		failed = true
		log.Action, log.Result = "local_login_failed", "failed"
		if err := a.svc.Repo.CreateLog(ctx, log); err != nil {
			reply(w, nil, err)
			return
		}
		fail(w, 401, "INVALID_CREDENTIALS", "Invalid login or password")
	}
	if !ok || u.Status != "active" || u.AuthSource != "local" {
		rejectLogin()
		return
	}
	if err := a.auth.ApplyPermissions(ctx, &u, false); err != nil {
		reply(w, nil, err)
		return
	}
	token := a.auth.Issue(u.ID)
	log.Action, log.Result = "local_login", "success"
	err = a.svc.Repo.Transaction(ctx, func(tx *store.Repo) error {
		current, err := tx.GetUser(ctx, u.ID)
		if err != nil {
			return err
		}
		if current.PasswordHash != hash || current.Status != "active" || current.AuthSource != "local" || current.Login != u.Login {
			return sql.ErrNoRows
		}
		if err := tx.RecordLogin(ctx, u.ID, log.CreatedAt); err != nil {
			return err
		}
		return tx.CreateLog(ctx, log)
	})
	if errors.Is(err, sql.ErrNoRows) {
		log.ActorID = ""
		rejectLogin()
		return
	}
	if err != nil {
		reply(w, nil, err)
		return
	}
	succeeded = true
	u.LastLoginAt = &log.CreatedAt
	a.auth.SetSessionCookie(w, r, token, int(auth.SessionTTL.Seconds()))
	data := a.sessionInfo(r, &u)
	data["token"] = token
	write(w, 200, data)
}
func (a *API) logout(w http.ResponseWriter, r *http.Request) {
	rawToken := a.auth.SessionToken(r)
	u, userErr := a.auth.SessionUser(r)
	a.auth.RevokeToken(rawToken)
	a.auth.SetSessionCookie(w, r, "", -1)
	result := fields{"ok": true}
	if manager := a.auth.OIDC; manager != nil {
		manager.ConsumeIDToken(rawToken)
		if userErr == nil && u.AuthSource == "oidc" {
			manager.InvalidateUser(firstText(u.ExternalUserID, u.ExternalSubject))
			if url := manager.LogoutURL(r.Context(), u.ExternalIssuer); url != "" {
				result["logout_url"] = url
			}
		}
	}
	write(w, 200, result)
}
func (a *API) me(w http.ResponseWriter, r *http.Request) {
	write(w, 200, a.sessionInfo(r, auth.User(r)))
}

func (a *API) sessionInfo(r *http.Request, u *store.User) fields {
	data := fields{"user": u, "auth_admin_url": ""}
	if manager := a.auth.OIDC; manager != nil {
		if cfg, err := manager.Settings(r.Context()); err == nil {
			data["auth_admin_url"] = cfg.AuthAdminURL
		}
	}
	return data
}
func (a *API) listUsers(w http.ResponseWriter, r *http.Request) {
	items, err := a.svc.Repo.ListUsers(r.Context())
	reply(w, fields{"items": items}, err)
}

type userInput struct {
	Login       *string           `json:"login"`
	DisplayName *string           `json:"display_name"`
	Password    *string           `json:"password"`
	GlobalRole  *string           `json:"global_role"`
	EnvRoles    map[string]string `json:"env_roles"`
	Status      *string           `json:"status"`
}

func applyUser(u *store.User, in userInput) string {
	if in.Login != nil {
		u.Login = strings.TrimSpace(*in.Login)
	}
	if in.DisplayName != nil {
		u.DisplayName = strings.TrimSpace(*in.DisplayName)
	}
	if in.GlobalRole != nil {
		u.GlobalRole = *in.GlobalRole
	}
	if in.Status != nil {
		u.Status = *in.Status
	}
	if in.EnvRoles != nil {
		u.EnvRoles = in.EnvRoles
	}
	if u.Login == "" || len(u.Login) > 128 {
		return "Login must contain 1 to 128 bytes"
	}
	if u.DisplayName == "" {
		u.DisplayName = u.Login
	}
	if !validRole(u.GlobalRole) {
		return "Invalid global role"
	}
	if u.Status != "active" && u.Status != "disabled" {
		return "Invalid account status"
	}
	for env, role := range u.EnvRoles {
		if env == "" || !validRole(role) {
			return "Invalid environment role"
		}
	}
	return ""
}
func validRole(role string) bool { return role == "Admin" || role == "Operator" || role == "Viewer" }

func setPassword(w http.ResponseWriter, r *http.Request, u *store.User, password *string, required bool) bool {
	if password == nil || *password == "" {
		if required {
			fail(w, 400, "INVALID_REQUEST", "Password is required")
			return false
		}
		return true
	}
	if len(*password) > 4096 {
		fail(w, 400, "INVALID_REQUEST", "Password exceeds 4096 bytes")
		return false
	}
	if !passwordSlot(w, r) {
		return false
	}
	defer func() { <-passwordWork }()
	hash, err := auth.HashPassword(*password)
	if err != nil {
		reply(w, nil, err)
		return false
	}
	u.PasswordHash = hash
	return true
}

func (a *API) createUser(w http.ResponseWriter, r *http.Request) {
	var in userInput
	if !body(w, r, &in, false) {
		return
	}
	u := store.User{ID: uuid.NewString(), AuthSource: "local", Status: "active", GlobalRole: "Viewer", EnvRoles: map[string]string{}, CreatedAt: time.Now().UTC()}
	if msg := applyUser(&u, in); msg != "" {
		fail(w, 400, "INVALID_REQUEST", msg)
		return
	}
	if !setPassword(w, r, &u, in.Password, true) {
		return
	}
	err := a.svc.Repo.CreateUser(r.Context(), u)
	reply(w, fields{"user": u}, err)
}
func (a *API) updateUser(w http.ResponseWriter, r *http.Request) {
	var in userInput
	if !body(w, r, &in, false) {
		return
	}
	var password store.User
	// Hash outside the transaction so SQLite remains available to other sessions.
	ctx := r.Context()
	id := chi.URLParam(r, "id")
	current, err := a.svc.Repo.GetUser(ctx, id)
	if err != nil {
		reply(w, nil, err)
		return
	}
	if current.AuthSource == "oidc" {
		fail(w, 400, "OIDC_MANAGED_USER", "统一认证用户由统一认证平台管理")
		return
	}
	if !setPassword(w, r, &password, in.Password, false) {
		return
	}
	var u store.User
	err = a.svc.Repo.Transaction(ctx, func(tx *store.Repo) error {
		var err error
		u, err = tx.GetUser(ctx, id)
		if err != nil {
			return err
		}
		if u.AuthSource == "oidc" {
			return &service.Error{Status: 400, Code: "OIDC_MANAGED_USER", Message: "统一认证用户由统一认证平台管理"}
		}
		protected := u.AuthSource == "local" && u.Status == "active" && u.GlobalRole == "Admin"
		if msg := applyUser(&u, in); msg != "" {
			return &service.Error{Status: 400, Code: "INVALID_REQUEST", Message: msg}
		}
		if protected && (u.Status != "active" || u.GlobalRole != "Admin") {
			count, err := tx.CountActiveLocalAdmins(ctx)
			if err != nil {
				return err
			}
			if count <= 1 {
				return &service.Error{Status: 400, Code: "LAST_LOCAL_ADMIN", Message: "必须保留至少一个启用的本地应急管理员"}
			}
		}
		if password.PasswordHash != "" {
			u.PasswordHash = password.PasswordHash
		}
		return tx.UpdateUser(ctx, u)
	})
	if err == nil && (password.PasswordHash != "" || u.Status == "disabled") {
		a.auth.InvalidateUserSessions(u.ID)
	}
	reply(w, fields{"user": u}, err)
}
