package auth

import (
	"bytes"
	"context"
	gocrypto "crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"math/big"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sync/atomic"
	"testing"
	"time"

	"apisix-console/internal/crypto"
	"apisix-console/internal/store"
)

func authManager(t *testing.T, publicURL string) *OIDCManager {
	t.Helper()
	repo, err := store.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = repo.Close() })
	cipher, err := crypto.NewCipher(bytes.Repeat([]byte{77}, 32))
	if err != nil {
		t.Fatal(err)
	}
	return NewOIDCManager(repo, cipher, publicURL)
}

func testProviderConfig(t *testing.T, m *OIDCManager, issuer string) store.OIDCConfig {
	t.Helper()
	cfg := defaultOIDCConfig()
	cfg.Enabled, cfg.Issuer, cfg.IntegrationBaseURL = true, issuer, issuer
	cfg.UserClientID, cfg.MachineClientID = "console-user", "console-machine"
	if err := m.SaveSettings(context.Background(), cfg, "client-secret", "machine-secret"); err != nil {
		t.Fatal(err)
	}
	return cfg
}

func serveJSON(t *testing.T, w http.ResponseWriter, value any) {
	t.Helper()
	if err := json.NewEncoder(w).Encode(value); err != nil {
		t.Errorf("mock OIDC response: %v", err)
	}
}

func testDiscovery(t *testing.T, w http.ResponseWriter, r *http.Request) {
	t.Helper()
	issuer := "http://" + r.Host
	serveJSON(t, w, discoveryDocument{Issuer: issuer, AuthorizationEndpoint: issuer + "/authorize", TokenEndpoint: issuer + "/token", JWKSURI: issuer + "/jwks"})
}

func TestSanitizeReturnToAndCookieSecurity(t *testing.T) {
	for _, tc := range []struct{ path, want string }{
		{"/routes?search=login", "/routes?search=login"}, {"", "/"}, {"https://evil.invalid/a", "/"},
		{"//evil.invalid", "/"}, {"/\\evil.invalid", "/"}, {"/%5cevil.invalid", "/"},
		{"/%2f%2fevil.invalid", "/"}, {"/%0devil.invalid", "/"}, {"/https://evil.invalid/a", "/"},
	} {
		if got := SanitizeReturnTo(tc.path); got != tc.want {
			t.Errorf("%q => %q; want %q", tc.path, got, tc.want)
		}
	}
	for _, tc := range []struct {
		base, request string
		secure        bool
	}{
		{"http://console.example.internal:8080", "http://console.invalid", false},
		{"http://console.example.internal:8080", "https://console.invalid", true},
		{"https://console.invalid", "http://console.invalid", true},
	} {
		m := authManager(t, tc.base)
		r := httptest.NewRequest("GET", tc.request, nil)
		r.Header.Set("X-Forwarded-Proto", "https")
		if actual := m.transactionCookie(r, "test", 300).Secure; actual != tc.secure {
			t.Errorf("%s and %s: secure = %v", tc.base, tc.request, actual)
		}
		w := httptest.NewRecorder()
		a := New(make([]byte, 32), m.repo)
		a.OIDC = m
		a.SetSessionCookie(w, r, "test", 300)
		if actual := w.Result().Cookies()[0].Secure; actual != tc.secure {
			t.Errorf("session cookie: %s and %s: secure = %v", tc.base, tc.request, actual)
		}
	}
}

func TestOIDCJWKSRotationAndClaims(t *testing.T) {
	first, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	second, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	var rotation atomic.Bool
	var jwksRequests, discoveryRequests atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			discoveryRequests.Add(1)
			testDiscovery(t, w, r)
		case "/jwks":
			jwksRequests.Add(1)
			key, kid := first, "first"
			if rotation.Load() {
				key, kid = second, "second"
			}
			serveJSON(t, w, map[string]any{"keys": []jwk{{
				Kid: kid, Kty: "RSA", N: urlEncoding.EncodeToString(key.N.Bytes()),
				E: urlEncoding.EncodeToString(big.NewInt(int64(key.E)).Bytes()),
			}}})
		default:
			w.WriteHeader(404)
		}
	}))
	t.Cleanup(server.Close)
	m := authManager(t, "http://console.example.internal:8080")
	now := time.Now().UTC().Truncate(time.Second)
	m.now = func() time.Time { return now }
	testProviderConfig(t, m, server.URL)
	ctx := context.Background()
	p, err := m.activeProvider(ctx)
	if err != nil {
		t.Fatal(err)
	}

	token := func(key *rsa.PrivateKey, kid, alg, issuer string, expiry, notBefore int64) string {
		header, _ := json.Marshal(map[string]string{"alg": alg, "kid": kid})
		data, _ := json.Marshal(map[string]any{"iss": issuer, "exp": expiry, "nbf": notBefore, "aud": "a-client"})
		message := urlEncoding.EncodeToString(header) + "." + urlEncoding.EncodeToString(data)
		digest := sha256.Sum256([]byte(message))
		sig, err := rsa.SignPKCS1v15(rand.Reader, key, gocrypto.SHA256, digest[:])
		if err != nil {
			t.Fatal(err)
		}
		return message + "." + urlEncoding.EncodeToString(sig)
	}

	if claims, err := p.verifyJWT(ctx, token(first, "first", "RS256", server.URL, now.Unix()-29, now.Unix()+30)); err != nil ||
		!reflect.DeepEqual(claims.Audience, audience{"a-client"}) {
		t.Fatalf("valid token: %+v %v", claims, err)
	}
	rotation.Store(true)
	if _, err := p.verifyJWT(ctx, token(second, "second", "RS256", server.URL, now.Unix()+3600, 0)); err != nil {
		t.Fatalf("rotated key rejected: %v", err)
	}
	for _, tc := range []struct {
		kid, alg, issuer string
		exp, nbf         int64
	}{
		{"unrecognized", "RS256", server.URL, now.Unix() + 3600, 0},
		{"second", "RS256", server.URL, now.Unix() - 31, 0},
		{"second", "RS256", server.URL, now.Unix() + 3600, now.Unix() + 31},
		{"second", "RS256", "wrong-issuer", now.Unix() + 3600, 0},
		{"second", "HS256", server.URL, now.Unix() + 3600, 0},
	} {
		if _, err := p.verifyJWT(ctx, token(second, tc.kid, tc.alg, tc.issuer, tc.exp, tc.nbf)); !errors.Is(err, ErrOIDCExchange) {
			t.Errorf("expected token rejection for %+v, got %v", tc, err)
		}
	}
	if jwksRequests.Load() != 2 || discoveryRequests.Load() != 1 {
		t.Fatalf("unexpected cache calls: JWKS %d, discovery %d", jwksRequests.Load(), discoveryRequests.Load())
	}
	now = now.Add(time.Hour + time.Second)
	if _, err := p.verifyJWT(ctx, token(second, "second", "RS256", server.URL, now.Unix()+3600, 0)); err != nil {
		t.Fatal(err)
	}
	if jwksRequests.Load() != 3 || discoveryRequests.Load() != 2 {
		t.Fatal("provider documents did not expire after one hour")
	}
}

func TestRuntimeSessionCacheMachineRetryAndHealth(t *testing.T) {
	var requests, tokens, discovery atomic.Int64
	var status atomic.Int32
	status.Store(200)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			discovery.Add(1)
			if status.Load() == 500 {
				w.WriteHeader(500)
				return
			}
			testDiscovery(t, w, r)
		case "/token":
			n := tokens.Add(1)
			access := "replacement-token"
			if n == 1 {
				access = "expired-upstream-token"
			}
			serveJSON(t, w, tokenResponse{AccessToken: access, ExpiresIn: 180})
		case "/tapi/api/AUTH/api/integration/v1/runtime/session":
			requests.Add(1)
			if r.Header.Get("Authorization") == "Bearer expired-upstream-token" {
				w.WriteHeader(401)
				return
			}
			if code := status.Load(); code != 200 {
				w.WriteHeader(int(code))
				return
			}
			serveJSON(t, w, map[string]any{
				"code": 200, "success": true, "result": map[string]any{
					"user":            map[string]string{"id": r.URL.Query().Get("userId")},
					"roles":           []string{"tester"},
					"permissionCodes": []string{"apisix:env:test:write"},
				},
			})
		default:
			w.WriteHeader(404)
		}
	}))
	t.Cleanup(server.Close)

	m := authManager(t, "http://console.example.internal:8080")
	now := time.Now()
	m.now = func() time.Time { return now }
	cfg := testProviderConfig(t, m, server.URL)
	ctx := context.Background()
	if !m.CheckHealth(ctx) || !m.CheckHealth(ctx) || discovery.Load() != 1 {
		t.Fatal("health probe cache failed")
	}
	session, err := m.FetchRuntimeSession(ctx, "user+1", false)
	if err != nil || session.User.ID != "user+1" || tokens.Load() != 2 || requests.Load() != 2 {
		t.Fatalf("expected one retry with renewed MACHINE token, got %+v %v (%d, %d)", session, err, tokens.Load(), requests.Load())
	}
	now = now.Add(59 * time.Second)
	if _, err := m.FetchRuntimeSession(ctx, "user+1", false); err != nil || requests.Load() != 2 {
		t.Fatal("runtime cache missed before TTL")
	}
	if _, err := m.FetchRuntimeSession(ctx, "other-user", false); err != nil || requests.Load() != 3 {
		t.Fatal("runtime cache was shared across different users")
	}
	now = now.Add(time.Second)
	status.Store(500)
	if _, err := m.FetchRuntimeSession(ctx, "user+1", false); !errors.Is(err, ErrOIDCUpstream) {
		t.Fatalf("stale permissions survived expiry: %v", err)
	}
	if m.CheckHealth(ctx) || m.CheckHealth(ctx) || discovery.Load() != 3 {
		t.Fatal("unhealthy probe was not cached independently of discovery")
	}
	status.Store(200)
	now = now.Add(65 * time.Second)
	if _, err := m.FetchRuntimeSession(ctx, "user+1", false); err != nil || tokens.Load() != 3 {
		t.Fatalf("expected proactive MACHINE refresh after recovery: %v, calls %d", err, tokens.Load())
	}
	status.Store(404)
	u := store.User{AuthSource: "oidc", ExternalIssuer: cfg.Issuer, ExternalSubject: "user+1"}
	if err := m.ApplyRuntimePermissions(ctx, &u, true); !errors.Is(err, ErrOIDCNoAccess) {
		t.Fatalf("force refresh did not revoke user: %v", err)
	}

	cfg.Enabled = false
	if err := m.SaveSettings(ctx, cfg, "", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := m.FetchRuntimeSession(ctx, "other-user", false); !errors.Is(err, ErrOIDCNoAccess) {
		t.Fatalf("disabled configuration served permissions: %v", err)
	}
}

func TestOIDCPermissionsKeepAdminScopesSeparate(t *testing.T) {
	for _, tc := range []struct {
		code      string
		auth, env bool
	}{
		{"apisix:admin:auth", true, false}, {"apisix:admin:env", false, true}, {"apisix:admin:*", true, true},
	} {
		u := store.User{AuthSource: "oidc", GlobalRole: "Admin", EnvRoles: map[string]string{"prod": "Admin"}, Permissions: []string{tc.code}}
		if u.CanManageAuth() != tc.auth || u.CanManageEnvs() != tc.env ||
			u.CanReadEnv("prod") != tc.env || u.CanWriteEnv("prod") != tc.env || !u.IsAdmin() {
			t.Errorf("permission %s leaked across administrator scopes: %+v", tc.code, u)
		}
	}
}

func TestForcedRefreshSupersedesOlderRuntimeRequest(t *testing.T) {
	started, release := make(chan struct{}), make(chan struct{}, 1)
	var first atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			testDiscovery(t, w, r)
		case "/token":
			serveJSON(t, w, tokenResponse{AccessToken: "machine-test", ExpiresIn: 180})
		case "/tapi/api/AUTH/api/integration/v1/runtime/session":
			if first.CompareAndSwap(false, true) {
				close(started)
				select {
				case <-release:
				case <-r.Context().Done():
					return
				}
				serveJSON(t, w, map[string]any{"code": 200, "success": true, "result": map[string]any{
					"user": map[string]string{"id": "user"}, "roles": []string{"operator"},
					"permissionCodes": []string{"apisix:env:prod:write"},
				}})
				return
			}
			w.WriteHeader(http.StatusNotFound)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(server.Close)
	defer close(release)
	m := authManager(t, "http://console.example.internal:8080")
	testProviderConfig(t, m, server.URL)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	result := make(chan error, 1)
	go func() {
		_, err := m.FetchRuntimeSession(ctx, "user", false)
		result <- err
	}()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("initial runtime request did not start")
	}
	if _, err := m.FetchRuntimeSession(ctx, "user", true); !errors.Is(err, ErrOIDCNoAccess) {
		t.Fatalf("forced revocation: %v", err)
	}
	// Send the older authorization snapshot only after the forced refresh has revoked access.
	release <- struct{}{}
	if err := <-result; !errors.Is(err, ErrOIDCNoAccess) {
		t.Fatalf("older refresh authorized the revoked user: %v", err)
	}
}
