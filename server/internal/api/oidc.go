package api

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"apisix-console/internal/auth"
	"apisix-console/internal/store"
	"github.com/google/uuid"
)

var errOIDCAccountDisabled = errors.New("OIDC account disabled")

func redirectOIDCError(w http.ResponseWriter, r *http.Request, err error) {
	code := "oidc_exchange_failed"
	switch {
	case errors.Is(err, auth.ErrOIDCState):
		code = "oidc_state_invalid"
	case errors.Is(err, auth.ErrOIDCNoAccess):
		code = "oidc_no_access"
	case errors.Is(err, errOIDCAccountDisabled):
		code = "account_disabled"
	case errors.Is(err, auth.ErrOIDCUpstream):
		code = "oidc_upstream_unavailable"
	}
	http.Redirect(w, r, "/login?auth_error="+code, http.StatusFound)
}

func (a *API) oidcLogin(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	if a.auth.OIDC == nil {
		redirectOIDCError(w, r, auth.ErrOIDCNoAccess)
		return
	}
	location, err := a.auth.OIDC.StartLogin(w, r)
	if err != nil {
		redirectOIDCError(w, r, err)
		return
	}
	http.Redirect(w, r, location, http.StatusFound)
}

func (a *API) oidcCallback(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	manager := a.auth.OIDC
	if manager == nil {
		redirectOIDCError(w, r, auth.ErrOIDCNoAccess)
		return
	}
	identity, err := manager.FinishLogin(w, r)
	if err != nil {
		redirectOIDCError(w, r, err)
		return
	}
	ctx := r.Context()
	session, err := manager.RefreshLoginPermissions(ctx, identity)
	if err != nil {
		redirectOIDCError(w, r, err)
		return
	}
	user, err := a.syncOIDCUser(w, r, identity, session)
	if err != nil {
		redirectOIDCError(w, r, err)
		return
	}
	sessionToken := a.auth.Issue(user.ID)
	manager.RememberIDToken(sessionToken, identity.IDToken)
	a.auth.SetSessionCookie(w, r, sessionToken, int(auth.SessionTTL.Seconds()))
	http.Redirect(w, r, identity.ReturnTo, http.StatusFound)
}

func (a *API) syncOIDCUser(w http.ResponseWriter, r *http.Request, identity auth.Identity, runtime auth.RuntimeSession) (u store.User, err error) {
	ctx := r.Context()
	now := time.Now().UTC()
	err = a.svc.Repo.Transaction(ctx, func(tx *store.Repo) error {
		var err error
		u, err = tx.UserByExternalSubject(ctx, identity.Issuer, identity.Subject)
		fresh := errors.Is(err, sql.ErrNoRows)
		switch {
		case fresh:
			id := uuid.NewString()
			login, err := freeOIDCLogin(ctx, tx, id, identity.Login, runtime.User.Username, identity.UserID)
			if err != nil {
				return err
			}
			u = store.User{ID: id, Login: login, AuthSource: "oidc", Status: "active", GlobalRole: "Viewer",
				CreatedAt: now, ExternalIssuer: identity.Issuer, ExternalSubject: identity.Subject}
		case err != nil:
			return err
		case u.Status != "active":
			return errOIDCAccountDisabled
		case u.ExternalUserID != "" && u.ExternalUserID != identity.UserID:
			return auth.ErrOIDCExchange
		}
		u.ExternalUserID = identity.UserID
		u.DisplayName = firstText(runtime.User.RealName, identity.Name, store.CleanLogin(u.Login))
		u.Email, u.SyncedAt, u.LastLoginAt = identity.Email, &now, &now
		if fresh {
			err = tx.CreateUser(ctx, u)
		} else if err = tx.UpdateUser(ctx, u); err == nil {
			err = tx.RecordLogin(ctx, u.ID, now)
		}
		if err != nil {
			return err
		}
		return tx.CreateLog(ctx, store.OperationLog{
			ID: uuid.NewString(), RequestID: w.Header().Get("X-Request-ID"),
			ActorID: u.ID, ActorLogin: u.Login, ActorName: firstText(u.DisplayName, u.Login), ClientIP: clientIP(r), ResourceType: "user", ResourceID: u.ID,
			Action: "oidc_login", Result: "success", Summary: "统一认证登录", CreatedAt: now,
		})
	})
	return u, err
}

func firstText(values ...string) string {
	for _, value := range values {
		if value = strings.TrimSpace(value); value != "" {
			return value
		}
	}
	return ""
}

func freeOIDCLogin(ctx context.Context, tx *store.Repo, id string, names ...string) (string, error) {
	base := firstText(names...)
	for _, suffix := range []string{"", "@oidc", "@oidc-" + id[:8], "@oidc-" + id} {
		login := base
		if limit := 128 - len(suffix); len(login) > limit {
			for !utf8.RuneStart(login[limit]) {
				limit--
			}
			login = login[:limit]
		}
		login += suffix
		_, err := tx.UserByLogin(ctx, login)
		if errors.Is(err, sql.ErrNoRows) {
			return login, nil
		}
		if err != nil {
			return "", err
		}
	}
	return "", errors.New("could not allocate an OIDC login")
}

type oidcSettingsInput struct {
	store.OIDCConfig
	UserSecret    string `json:"user_client_secret"`
	MachineSecret string `json:"machine_client_secret"`
	RuntimeUserID string `json:"runtime_user_id"`
}

func (a *API) getOIDCSettings(w http.ResponseWriter, r *http.Request) {
	manager := a.auth.OIDC
	if manager == nil {
		fail(w, 503, "OIDC_UNAVAILABLE", "OIDC configuration is unavailable")
		return
	}
	cfg, err := manager.Settings(r.Context())
	if err != nil {
		reply(w, nil, err)
		return
	}
	cfg.UserClientSecretMask, cfg.MachineClientSecretMask = secretMask(cfg.UserClientSecretEnc), secretMask(cfg.MachineClientSecretEnc)
	cfg.UserClientSecretEnc, cfg.MachineClientSecretEnc = "", ""
	write(w, 200, struct {
		store.OIDCConfig
		CallbackURL   string `json:"callback_url"`
		PostLogoutURL string `json:"post_logout_url"`
	}{cfg, manager.CallbackURL(), manager.PostLogoutURL()})
}

func secretMask(encrypted string) string {
	if encrypted == "" {
		return ""
	}
	return "********"
}

func (a *API) putOIDCSettings(w http.ResponseWriter, r *http.Request) {
	manager := a.auth.OIDC
	if manager == nil {
		fail(w, 503, "OIDC_UNAVAILABLE", "OIDC configuration is unavailable")
		return
	}
	var input oidcSettingsInput
	current, err := manager.Settings(r.Context())
	if err != nil {
		reply(w, nil, err)
		return
	}
	input.OIDCConfig = current
	if !body(w, r, &input, false) {
		return
	}
	err = manager.SaveSettings(r.Context(), input.OIDCConfig, input.UserSecret, input.MachineSecret)
	if err != nil {
		replyOIDCSettingsError(w, err)
		return
	}
	a.getOIDCSettings(w, r)
}

func (a *API) testOIDCSettings(w http.ResponseWriter, r *http.Request) {
	manager := a.auth.OIDC
	if manager == nil {
		fail(w, 503, "OIDC_UNAVAILABLE", "OIDC configuration is unavailable")
		return
	}
	cfg, err := manager.Settings(r.Context())
	if err != nil {
		reply(w, nil, err)
		return
	}
	input := oidcSettingsInput{OIDCConfig: cfg}
	if !body(w, r, &input, true) {
		return
	}
	user := auth.User(r)
	if input.RuntimeUserID == "" && user.AuthSource == "oidc" && user.ExternalIssuer == input.Issuer {
		input.RuntimeUserID = firstText(user.ExternalUserID, user.ExternalSubject)
	}
	checks, err := manager.TestSettings(r.Context(), input.OIDCConfig, input.UserSecret, input.MachineSecret, strings.TrimSpace(input.RuntimeUserID))
	if err != nil {
		replyOIDCSettingsError(w, err)
		return
	}
	write(w, 200, fields{"checks": checks})
}

func replyOIDCSettingsError(w http.ResponseWriter, err error) {
	if errors.Is(err, auth.ErrOIDCConfig) {
		fail(w, 400, "INVALID_OIDC_CONFIG", "请检查 CONSOLE_PUBLIC_URL、Issuer 与客户端配置（启用外部权限同步时需同时填写 Machine 客户端）")
		return
	}
	reply(w, nil, err)
}
