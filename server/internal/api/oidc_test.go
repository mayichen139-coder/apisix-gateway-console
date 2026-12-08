package api

import (
	"bytes"
	"context"
	gocrypto "crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"apisix-console/internal/apisix"
	"apisix-console/internal/auth"
	"apisix-console/internal/config"
	"apisix-console/internal/crypto"
	"apisix-console/internal/service"
	"apisix-console/internal/store"
)

const (
	testConsoleURL    = "http://console.example.internal:8080"
	testUserID        = "sys-uid+1"
	testSubject       = "oidc-subject"
	testUserClient    = "apisix-console-user"
	testMachineClient = "apisix-console-machine"
)

var (
	testRoleCodes   = []string{"apisix-test-operator"}
	testPermissions = []string{"apisix:menu:routes", "apisix:env:test:write", "apisix:env:prod:read", "apisix:transfer:export"}
	testMenus       = []store.MenuNode{{ID: "routes", ParentID: "traffic", Name: "HTTP 路由", URL: "/routes", MenuType: 1, Perms: "apisix:menu:routes"}}
)

type oidcFixture struct {
	idp                                   *httptest.Server
	reqs                                  atomic.Int64
	runtimeCalls                          atomic.Int64
	runtimeMode                           atomic.Int32
	mu                                    sync.Mutex
	nonce, challenge, issuedCode, variant string
}

func mockOIDC(t *testing.T) *oidcFixture {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	f := &oidcFixture{}
	sign := func(claims map[string]any, breakSignature bool) string {
		header := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"RS256","kid":"test-key"}`))
		body, _ := json.Marshal(claims)
		payload := header + "." + base64.RawURLEncoding.EncodeToString(body)
		hash := sha256.Sum256([]byte(payload))
		raw, err := rsa.SignPKCS1v15(rand.Reader, key, gocrypto.SHA256, hash[:])
		if err != nil {
			t.Error(err)
			return ""
		}
		if breakSignature {
			raw[0] ^= 1
		}
		return payload + "." + base64.RawURLEncoding.EncodeToString(raw)
	}
	f.idp = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.reqs.Add(1)
		issuer := "http://" + r.Host
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			write(w, 200, fields{"issuer": issuer, "authorization_endpoint": issuer + "/authorize", "token_endpoint": issuer + "/token",
				"jwks_uri": issuer + "/jwks", "end_session_endpoint": issuer + "/logout"})
		case "/jwks":
			write(w, 200, fields{"keys": []fields{{"kty": "RSA", "kid": "test-key", "alg": "RS256",
				"n": base64.RawURLEncoding.EncodeToString(key.N.Bytes()), "e": base64.RawURLEncoding.EncodeToString(big.NewInt(int64(key.E)).Bytes())}}})
		case "/token":
			client, secret, _ := r.BasicAuth()
			switch r.FormValue("grant_type") {
			case "client_credentials":
				if client != testMachineClient || secret != "machine-secret" || r.FormValue("scope") != "api" {
					t.Error("unexpected MACHINE request")
					w.WriteHeader(401)
					return
				}
				write(w, 200, fields{"access_token": "mock-machine-token", "expires_in": 3600})
			case "authorization_code":
				f.mu.Lock()
				nonce, code, challenge, variant := f.nonce, f.issuedCode, f.challenge, f.variant
				f.issuedCode = ""
				f.mu.Unlock()
				hash := sha256.Sum256([]byte(r.FormValue("code_verifier")))
				if client != testUserClient || secret != "user-secret" || code == "" || r.FormValue("code") != code ||
					r.FormValue("redirect_uri") != testConsoleURL+"/api/v1/auth/oidc/callback" ||
					base64.RawURLEncoding.EncodeToString(hash[:]) != challenge {
					t.Error("unexpected USER request or PKCE mismatch")
					w.WriteHeader(401)
					return
				}
				if variant == "nonce" {
					nonce = "unexpected"
				}
				audience := testUserClient
				if variant == "audience" {
					audience = "another-client"
				}
				exp := time.Now().Add(time.Hour).Unix()
				id := sign(map[string]any{"iss": issuer, "sub": testSubject, "aud": []string{audience}, "exp": exp, "nonce": nonce},
					variant == "id-signature")
				access := sign(map[string]any{"iss": issuer, "sub": testSubject, "exp": exp, "user_id": testUserID,
					"preferred_username": "admin", "name": "SSO Admin Name", "email": "oidc@example.invalid"}, variant == "access-signature")
				write(w, 200, fields{"id_token": id, "access_token": access})
			default:
				w.WriteHeader(400)
			}
		case "/tapi/api/AUTH/api/integration/v1/runtime/session":
			f.runtimeCalls.Add(1)
			if r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bearer mock-machine-token" ||
				r.URL.Query().Get("userId") != testUserID {
				t.Error("unexpected runtime/session request")
				w.WriteHeader(401)
				return
			}
			roles := testRoleCodes
			switch f.runtimeMode.Load() {
			case 1:
				w.WriteHeader(404)
				return
			case 2:
				roles = nil
			case 3:
				w.WriteHeader(500)
				return
			}
			write(w, 200, fields{"code": 200, "success": true, "result": fields{
				"user":  fields{"id": testUserID, "username": "admin", "realname": "统一认证用户"},
				"roles": roles, "permissions": testMenus, "permissionCodes": testPermissions,
				"authorizationFingerprint": "test-fingerprint",
			}})
		default:
			w.WriteHeader(404)
		}
	}))
	t.Cleanup(f.idp.Close)
	return f
}

func (f *oidcFixture) login(t *testing.T, app http.Handler, returnTo, variant string) *httptest.ResponseRecorder {
	t.Helper()
	w := call(t, app, "GET", "/api/v1/auth/oidc/login?return_to="+url.QueryEscape(returnTo), "", "", 302)
	destination, err := url.Parse(w.Header().Get("Location"))
	if err != nil || destination.Host != strings.TrimPrefix(f.idp.URL, "http://") || destination.Path != "/authorize" {
		t.Fatalf("authorize redirect = %s, err = %v", destination, err)
	}
	q := destination.Query()
	if q.Get("client_id") != testUserClient || q.Get("code_challenge_method") != "S256" ||
		q.Get("redirect_uri") != testConsoleURL+"/api/v1/auth/oidc/callback" || q.Get("scope") != "openid profile email" {
		t.Fatalf("unexpected authorization parameters: %v", q)
	}
	for _, field := range []string{"state", "nonce", "code_challenge"} {
		if decoded, err := base64.RawURLEncoding.DecodeString(q.Get(field)); err != nil || len(decoded) != 32 {
			t.Fatalf("invalid %s: %v", field, err)
		}
	}
	var cookie *http.Cookie
	for _, c := range w.Result().Cookies() {
		if c.Name == auth.OIDCCookieName {
			cookie = c
		}
	}
	if cookie == nil || cookie.Path != "/api/v1/auth/oidc" || cookie.Secure || !cookie.HttpOnly ||
		cookie.SameSite != http.SameSiteLaxMode || cookie.MaxAge != 300 {
		t.Fatalf("unexpected transaction cookie: %+v", cookie)
	}
	f.mu.Lock()
	f.nonce, f.challenge, f.issuedCode, f.variant = q.Get("nonce"), q.Get("code_challenge"), q.Get("state"), variant
	f.mu.Unlock()
	state := q.Get("state")
	if variant == "state" {
		state = "invalid-state"
	}
	if variant == "cookie" {
		cookie.Value = "invalid-cookie"
	}
	req := httptest.NewRequest("GET", "/api/v1/auth/oidc/callback?"+url.Values{"state": {state}, "code": {q.Get("state")}}.Encode(), nil)
	req.AddCookie(cookie)
	w = httptest.NewRecorder()
	app.ServeHTTP(w, req)
	if w.Code != 302 {
		t.Fatalf("callback HTTP %d: %s", w.Code, w.Body.String())
	}
	if variant == "replay" {
		replay := httptest.NewRecorder()
		app.ServeHTTP(replay, req)
		if replay.Header().Get("Location") != "/login?auth_error=oidc_state_invalid" {
			t.Fatalf("replayed callback: %s", replay.Header().Get("Location"))
		}
	}
	return w
}

func oidcConsole(t *testing.T, f *oidcFixture) (http.Handler, *store.Repo) {
	t.Helper()
	repo, err := store.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = repo.Close() })
	key := bytes.Repeat([]byte{42}, 32)
	cipher, err := crypto.NewCipher(key)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if err := repo.SeedIfEmpty(ctx, &config.Config{SeedDemoEnvs: true}, cipher, auth.HashPassword); err != nil {
		t.Fatal(err)
	}
	sessions := auth.New(key, repo)
	sessions.OIDC = auth.NewOIDCManager(repo, cipher, testConsoleURL)
	cfg, err := sessions.OIDC.Settings(ctx)
	if err != nil {
		t.Fatal(err)
	}
	cfg.Enabled, cfg.Issuer, cfg.IntegrationBaseURL, cfg.AuthAdminURL = true, f.idp.URL, f.idp.URL, f.idp.URL
	cfg.UserClientID, cfg.MachineClientID = testUserClient, testMachineClient
	if err := sessions.OIDC.SaveSettings(ctx, cfg, "user-secret", "machine-secret"); err != nil {
		t.Fatal(err)
	}
	return New(service.New(repo, cipher, apisix.NewFactory(cipher)), sessions, nil), repo
}

func oidcSession(t *testing.T, callback *httptest.ResponseRecorder) *http.Cookie {
	t.Helper()
	for _, c := range callback.Result().Cookies() {
		if c.Name != auth.CookieName || c.Value == "" {
			continue
		}
		if c.SameSite != http.SameSiteLaxMode || !c.HttpOnly || c.Secure || c.Path != "/" {
			t.Fatalf("unexpected session cookie: %+v", c)
		}
		return c
	}
	t.Fatalf("missing session cookie, callback redirected to %s", callback.Header().Get("Location"))
	return nil
}

func cookieRequest(t *testing.T, app http.Handler, method, path, body string, cookie *http.Cookie, status int, code string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if cookie != nil {
		req.AddCookie(cookie)
	}
	w := httptest.NewRecorder()
	app.ServeHTTP(w, req)
	if w.Code != status {
		t.Fatalf("%s %s: got %d, want %d: %s", method, path, w.Code, status, w.Body.String())
	}
	if code != "" {
		var out struct{ Code string }
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || out.Code != code {
			t.Fatalf("%s %s: want %s, got %s", method, path, code, w.Body.String())
		}
	}
	return w
}

func TestOIDCLoginPermissionsAndLocalSafety(t *testing.T) {
	f := mockOIDC(t)
	app, repo := oidcConsole(t, f)
	callback := f.login(t, app, "/routes?name=test", "replay")
	if location := callback.Header().Get("Location"); location != "/routes?name=test" {
		t.Fatal(location)
	}
	session := oidcSession(t, callback)
	me := cookieRequest(t, app, "GET", "/api/v1/auth/me", "", session, 200, "")
	var data struct{ User store.User }
	if err := json.Unmarshal(me.Body.Bytes(), &data); err != nil {
		t.Fatal(err)
	}
	u := data.User
	if u.Login != "admin@oidc" || u.ExternalSubject != testSubject || u.ExternalIssuer != f.idp.URL ||
		u.AuthSource != "oidc" || u.Email != "oidc@example.invalid" || u.DisplayName != "统一认证用户" ||
		u.SyncedAt == nil || u.LastLoginAt == nil || !reflect.DeepEqual(u.Roles, testRoleCodes) ||
		!reflect.DeepEqual(u.Permissions, testPermissions) || !reflect.DeepEqual(u.Menus, testMenus) ||
		u.GlobalRole != "Operator" || !reflect.DeepEqual(u.EnvRoles, map[string]string{"prod": "Viewer", "test": "Operator"}) {
		t.Fatalf("unexpected OIDC session: %+v", u)
	}
	ctx := context.Background()
	original, _ := repo.UserByLogin(ctx, "admin")
	if original.ID != "u-admin" || original.AuthSource != "local" || original.GlobalRole != "Admin" || original.LastLoginAt != nil {
		t.Fatalf("local account changed: %+v", original)
	}
	mirror, _ := repo.UserByExternalSubject(ctx, f.idp.URL, testSubject)
	if mirror.ID != u.ID || mirror.ExternalUserID != testUserID || mirror.GlobalRole != "Viewer" || len(mirror.EnvRoles) != 0 || mirror.PasswordHash != "" {
		t.Fatalf("unexpected mirror: %+v", mirror)
	}
	logs, err := repo.ListLogs(ctx, "", "", "oidc_login")
	if err != nil || len(logs) != 1 || logs[0].ActorID != u.ID || logs[0].Result != "success" {
		t.Fatalf("missing OIDC audit entry: %v, %+v", err, logs)
	}
	if f.runtimeCalls.Load() != 1 {
		t.Fatal("callback and /me did not share the cache")
	}

	cookieRequest(t, app, "GET", "/api/v1/envs/prod/overview", "", session, 200, "")
	cookieRequest(t, app, "PUT", "/api/v1/envs/test/resources/routes/oidc-test-route",
		`{"value":{"uri":"/oidc-permissions-test","upstream_id":"upstream-orders-app"},"summary":"permission test"}`, session, 200, "")
	cookieRequest(t, app, "PUT", "/api/v1/envs/prod/resources/routes/oidc-test-route", "{}", session, 403, "FORBIDDEN")
	cookieRequest(t, app, "POST", "/api/v1/envs/test/import/preview", "{}", session, 403, "FORBIDDEN")
	cookieRequest(t, app, "POST", "/api/v1/envs/test/export", `{"types":["routes"]}`, session, 200, "")
	cookieRequest(t, app, "GET", "/api/v1/settings/oidc", "", session, 403, "FORBIDDEN")
	cookieRequest(t, app, "POST", "/api/v1/envs", "{}", session, 403, "FORBIDDEN")

	logout := cookieRequest(t, app, "POST", "/api/v1/auth/logout", "", session, 200, "")
	var out struct {
		LogoutURL string `json:"logout_url"`
	}
	_ = json.Unmarshal(logout.Body.Bytes(), &out)
	dest, err := url.Parse(out.LogoutURL)
	if err != nil || dest.Path != "/logout" || dest.Query().Get("client_id") != testUserClient ||
		dest.Query().Get("post_logout_redirect_uri") != testConsoleURL+"/login" ||
		dest.Query().Get("state") != "logged_out" ||
		logout.Result().Cookies()[0].MaxAge != -1 {
		t.Fatalf("RP logout: %s (%v)", out.LogoutURL, err)
	}
	cookieRequest(t, app, "GET", "/api/v1/auth/me", "", session, 401, "UNAUTHORIZED")

	relogin := oidcSession(t, f.login(t, app, "/", ""))
	renewed, _ := repo.UserByExternalSubject(ctx, f.idp.URL, testSubject)
	if renewed.ID != u.ID || f.runtimeCalls.Load() != 2 {
		t.Fatal("fresh login must refresh permissions and reuse the identity mirror")
	}
	cookieRequest(t, app, "GET", "/api/v1/auth/me", "", relogin, 200, "")

	calls := f.reqs.Load()
	_, local := signIn(t, app, "admin", "Admin@123456")
	cookieRequest(t, app, "PUT", "/api/v1/users/"+u.ID, `{"password":"replace","global_role":"Admin"}`, local, 400, "OIDC_MANAGED_USER")
	for _, input := range []string{`{"status":"disabled"}`, `{"global_role":"Viewer"}`} {
		cookieRequest(t, app, "PUT", "/api/v1/users/u-admin", input, local, 400, "LAST_LOCAL_ADMIN")
	}
	view := cookieRequest(t, app, "GET", "/api/v1/settings/oidc", "", local, 200, "").Body.String()
	if strings.Contains(view, "secret_enc") || strings.Contains(view, "machine-secret") || !strings.Contains(view, "********") ||
		!strings.Contains(view, testConsoleURL+"/api/v1/auth/oidc/callback") {
		t.Fatal("OIDC settings failed to mask credentials or show the fixed callback")
	}
	if f.reqs.Load() != calls {
		t.Fatal("local authentication made an upstream request")
	}
	checked := cookieRequest(t, app, "POST", "/api/v1/settings/oidc/test", `{"runtime_user_id":"sys-uid+1"}`, local, 200, "")
	if strings.Count(checked.Body.String(), `"status":"ok"`) != 4 {
		t.Fatalf("connectivity checks: %s", checked.Body.String())
	}
}

func TestOIDCCallbackValidation(t *testing.T) {
	f := mockOIDC(t)
	app, _ := oidcConsole(t, f)
	for _, tc := range []struct{ variant, code string }{
		{"state", "oidc_state_invalid"}, {"cookie", "oidc_state_invalid"}, {"nonce", "oidc_exchange_failed"},
		{"audience", "oidc_exchange_failed"}, {"id-signature", "oidc_exchange_failed"}, {"access-signature", "oidc_exchange_failed"},
	} {
		t.Run(tc.variant, func(t *testing.T) {
			w := f.login(t, app, "/", tc.variant)
			if got := w.Header().Get("Location"); got != "/login?auth_error="+tc.code {
				t.Fatal(got)
			}
			for _, c := range w.Result().Cookies() {
				if c.Name == auth.CookieName && c.Value != "" {
					t.Fatal("invalid callback created a session")
				}
			}
		})
	}
	if f.runtimeCalls.Load() != 0 {
		t.Fatal("invalid callbacks called runtime/session")
	}
	w := f.login(t, app, "//evil.com", "")
	if w.Header().Get("Location") != "/" {
		t.Fatal(w.Header().Get("Location"))
	}
	oidcSession(t, w)
}

func TestOIDCRevocationAndOutage(t *testing.T) {
	f := mockOIDC(t)
	app, _ := oidcConsole(t, f)
	for _, mode := range []int32{1, 2} {
		f.runtimeMode.Store(0)
		session := oidcSession(t, f.login(t, app, "/", ""))
		f.runtimeMode.Store(mode)
		cookieRequest(t, app, "GET", "/api/v1/auth/me", "", session, 200, "")
		w := cookieRequest(t, app, "POST", "/api/v1/auth/refresh-permissions", "", session, 401, "OIDC_SESSION_REVOKED")
		if cookies := w.Result().Cookies(); len(cookies) != 1 || cookies[0].Name != auth.CookieName || cookies[0].MaxAge != -1 {
			t.Fatalf("revoked session cookie was not cleared: %+v", cookies)
		}
		cookieRequest(t, app, "PUT", "/api/v1/envs/test/resources/routes/revoked", "{}", session, 401, "OIDC_SESSION_REVOKED")
	}

	f.runtimeMode.Store(0)
	session := oidcSession(t, f.login(t, app, "/", ""))
	f.runtimeMode.Store(3)
	cookieRequest(t, app, "POST", "/api/v1/auth/refresh-permissions", "", session, 503, "AUTH_UPSTREAM_UNAVAILABLE")
	f.idp.Close()
	cookieRequest(t, app, "PUT", "/api/v1/envs/test/resources/routes/unavailable", "{}", session, 503, "AUTH_UPSTREAM_UNAVAILABLE")
	info := cookieRequest(t, app, "GET", "/api/v1/auth/info", "", nil, 200, "")
	if !strings.Contains(info.Body.String(), `"oidc_healthy":false`) {
		t.Fatalf("unexpected health: %s", info.Body.String())
	}

	_, local := signIn(t, app, "admin", "Admin@123456")
	cookieRequest(t, app, "GET", "/api/v1/auth/me", "", local, 200, "")
	cookieRequest(t, app, "GET", "/api/v1/envs/prod/overview", "", local, 200, "")
	cookieRequest(t, app, "PUT", "/api/v1/envs/test/resources/routes/local-outage",
		`{"value":{"uri":"/local-outage","upstream_id":"upstream-orders-app"},"summary":"emergency operation"}`, local, 200, "")
}

func TestConcurrentChangesPreserveOneLocalAdmin(t *testing.T) {
	app := testAPI(t)
	originalToken, _ := signIn(t, app, "admin", "Admin@123456")
	added := call(t, app, "POST", "/api/v1/users",
		`{"login":"backup-admin","password":"backup-test-password","global_role":"Admin"}`, originalToken, 200)
	var created struct{ User store.User }
	if err := json.Unmarshal(added.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	backupToken, _ := signIn(t, app, "backup-admin", "backup-test-password")

	start := make(chan struct{})
	outcomes := make(chan *httptest.ResponseRecorder, 2)
	for _, entry := range []struct{ id, token string }{{"u-admin", originalToken}, {created.User.ID, backupToken}} {
		go func() {
			<-start
			r := httptest.NewRequest("PUT", "/api/v1/users/"+entry.id, strings.NewReader(`{"status":"disabled"}`))
			r.Header.Set("Authorization", "Bearer "+entry.token)
			w := httptest.NewRecorder()
			app.ServeHTTP(w, r)
			outcomes <- w
		}()
	}
	close(start)
	passed, rejected := 0, 0
	for range 2 {
		w := <-outcomes
		switch {
		case w.Code == 200:
			passed++
		case w.Code == 400 && strings.Contains(w.Body.String(), "LAST_LOCAL_ADMIN"):
			rejected++
		default:
			t.Fatalf("unexpected response %d: %s", w.Code, w.Body.String())
		}
	}
	if passed != 1 || rejected != 1 {
		t.Fatalf("passed %d, rejected %d", passed, rejected)
	}
}

func TestStandardOIDCStandaloneMode(t *testing.T) {
	f := mockOIDC(t)
	repo, err := store.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = repo.Close() })
	key := bytes.Repeat([]byte{42}, 32)
	cipher, err := crypto.NewCipher(key)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if err := repo.SeedIfEmpty(ctx, &config.Config{SeedDemoEnvs: true}, cipher, auth.HashPassword); err != nil {
		t.Fatal(err)
	}
	sessions := auth.New(key, repo)
	sessions.OIDC = auth.NewOIDCManager(repo, cipher, testConsoleURL)
	cfg, err := sessions.OIDC.Settings(ctx)
	if err != nil {
		t.Fatal(err)
	}
	cfg.Enabled, cfg.Issuer, cfg.UserClientID = true, f.idp.URL, testUserClient
	if err := sessions.OIDC.SaveSettings(ctx, cfg, "user-secret", ""); err != nil {
		t.Fatalf("standard OIDC config without integration_base_url should succeed: %v", err)
	}
	app := New(service.New(repo, cipher, apisix.NewFactory(cipher)), sessions, nil)
	callback := f.login(t, app, "/routes", "")
	if location := callback.Header().Get("Location"); location != "/routes" {
		t.Fatalf("unexpected callback redirect: %s", location)
	}
	session := oidcSession(t, callback)
	me := cookieRequest(t, app, "GET", "/api/v1/auth/me", "", session, 200, "")
	var data struct{ User store.User }
	if err := json.Unmarshal(me.Body.Bytes(), &data); err != nil {
		t.Fatal(err)
	}
	if data.User.AuthSource != "oidc" || data.User.GlobalRole != "Viewer" || f.runtimeCalls.Load() != 0 {
		t.Fatalf("unexpected standalone OIDC user=%+v runtimeCalls=%d", data.User, f.runtimeCalls.Load())
	}
}
