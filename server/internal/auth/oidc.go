package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	"apisix-console/internal/crypto"
	"apisix-console/internal/store"
)

const (
	OIDCConfigKey     = "oidc_config"
	OIDCCookieName    = "apisix_oidc_tx"
	oidcPath          = "/api/v1/auth/oidc"
	transactionTTL    = 5 * time.Minute
	transactionPrefix = "apisix-oidc-tx:"
)

var (
	ErrOIDCNoAccess = errors.New("OIDC access revoked")
	ErrOIDCUpstream = errors.New("OIDC upstream unavailable")
	ErrOIDCState    = errors.New("invalid OIDC transaction")
	ErrOIDCExchange = errors.New("OIDC code exchange failed")
	ErrOIDCConfig   = errors.New("invalid OIDC configuration")
)

type OIDCManager struct {
	repo      *store.Repo
	cipher    *crypto.Cipher
	publicURL string
	client    *http.Client
	now       func() time.Time

	mu         sync.Mutex
	provider   *oidcProvider
	usedStates map[string]time.Time
	idTokens   map[string]idTokenEntry
}

type idTokenEntry struct {
	token     string
	expiresAt time.Time
}

func NewOIDCManager(repo *store.Repo, cipher *crypto.Cipher, publicURL string) *OIDCManager {
	return &OIDCManager{
		repo: repo, cipher: cipher, publicURL: strings.TrimRight(publicURL, "/"), now: time.Now,
		client: &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		}},
		usedStates: make(map[string]time.Time),
		idTokens:   make(map[string]idTokenEntry),
	}
}

func (m *OIDCManager) CallbackURL() string {
	if m.publicURL == "" {
		return ""
	}
	return m.publicURL + oidcPath + "/callback"
}
func (m *OIDCManager) PostLogoutURL() string {
	if m.publicURL == "" {
		return ""
	}
	return m.publicURL + "/login"
}
func (m *OIDCManager) SecureCookie(r *http.Request) bool {
	return r.TLS != nil || strings.HasPrefix(m.publicURL, "https://")
}

func defaultOIDCConfig() store.OIDCConfig {
	return store.OIDCConfig{
		DisplayName: "OIDC 单点登录",
		Scopes:      []string{"openid", "profile", "email"}, LocalLoginEnabled: true, RPLogoutEnabled: true,
	}
}

func (m *OIDCManager) Settings(ctx context.Context) (store.OIDCConfig, error) {
	cfg := defaultOIDCConfig()
	entry, err := m.repo.GetSetting(ctx, OIDCConfigKey)
	if errors.Is(err, sql.ErrNoRows) {
		return cfg, nil
	}
	if err != nil {
		return cfg, err
	}
	body, err := json.Marshal(entry.Value)
	if err != nil {
		return cfg, err
	}
	err = json.Unmarshal(body, &cfg)
	if !httpURL(cfg.AuthAdminURL) {
		cfg.AuthAdminURL = ""
	}
	return cfg, err
}

func httpURL(value string) bool {
	u, err := url.Parse(value)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Hostname() != "" &&
		u.User == nil && u.Fragment == "" && !strings.Contains(value, "#")
}

func baseURL(value string) bool {
	return httpURL(value) && !strings.Contains(value, "?")
}

func (m *OIDCManager) configured(cfg store.OIDCConfig, userSecret, machineSecret string) (*oidcProvider, error) {
	if !baseURL(m.publicURL) || !baseURL(cfg.Issuer) || cfg.UserClientID == "" || !slices.Contains(cfg.Scopes, "openid") {
		return nil, ErrOIDCConfig
	}
	hasExternalRBAC := cfg.IntegrationBaseURL != ""
	if hasExternalRBAC {
		if !baseURL(cfg.IntegrationBaseURL) || cfg.MachineClientID == "" || cfg.UserClientID == cfg.MachineClientID {
			return nil, ErrOIDCConfig
		}
	}
	p := &oidcProvider{manager: m, cfg: cfg, sessions: make(map[string]*runtimeEntry)}
	keys := []struct {
		encrypted, replacement string
		dst                    *string
	}{
		{cfg.UserClientSecretEnc, userSecret, &p.userSecret},
	}
	if hasExternalRBAC {
		keys = append(keys, struct {
			encrypted, replacement string
			dst                    *string
		}{cfg.MachineClientSecretEnc, machineSecret, &p.machineSecret})
	}
	for _, key := range keys {
		if key.replacement != "" {
			*key.dst = key.replacement
			continue
		}
		data, err := base64.StdEncoding.DecodeString(key.encrypted)
		if err != nil {
			return nil, ErrOIDCConfig
		}
		plain, err := m.cipher.Decrypt(data)
		if err != nil || len(plain) == 0 {
			return nil, ErrOIDCConfig
		}
		*key.dst = string(plain)
	}
	return p, nil
}

// mergeSettings preserves stored secrets when an administrator leaves a password field blank.
func (m *OIDCManager) mergeSettings(ctx context.Context, cfg store.OIDCConfig) (store.OIDCConfig, error) {
	prior, err := m.Settings(ctx)
	if err != nil {
		return cfg, err
	}
	cfg.UserClientSecretEnc = prior.UserClientSecretEnc
	cfg.MachineClientSecretEnc = prior.MachineClientSecretEnc
	cfg.UserClientSecretMask, cfg.MachineClientSecretMask = "", ""
	cfg.Issuer = strings.TrimRight(strings.TrimSpace(cfg.Issuer), "/")
	cfg.IntegrationBaseURL = strings.TrimRight(strings.TrimSpace(cfg.IntegrationBaseURL), "/")
	cfg.AuthAdminURL = strings.TrimSpace(cfg.AuthAdminURL)
	cfg.UserClientID = strings.TrimSpace(cfg.UserClientID)
	cfg.MachineClientID = strings.TrimSpace(cfg.MachineClientID)
	if cfg.DisplayName = strings.TrimSpace(cfg.DisplayName); cfg.DisplayName == "" {
		cfg.DisplayName = defaultOIDCConfig().DisplayName
	}
	if len(cfg.Scopes) == 0 {
		cfg.Scopes = defaultOIDCConfig().Scopes
	}
	if cfg.AuthAdminURL != "" && !httpURL(cfg.AuthAdminURL) ||
		cfg.Issuer != "" && !baseURL(cfg.Issuer) ||
		cfg.IntegrationBaseURL != "" && !baseURL(cfg.IntegrationBaseURL) {
		return cfg, ErrOIDCConfig
	}
	return cfg, nil
}

func (m *OIDCManager) SaveSettings(ctx context.Context, cfg store.OIDCConfig, userSecret, machineSecret string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	cfg, err := m.mergeSettings(ctx, cfg)
	if err != nil {
		return err
	}
	if cfg.Enabled {
		if _, err := m.configured(cfg, userSecret, machineSecret); err != nil {
			return err
		}
	}
	for _, secret := range []struct {
		input  string
		output *string
	}{
		{userSecret, &cfg.UserClientSecretEnc}, {machineSecret, &cfg.MachineClientSecretEnc},
	} {
		if secret.input == "" {
			continue
		}
		data, err := m.cipher.Encrypt([]byte(secret.input))
		if err != nil {
			return err
		}
		*secret.output = base64.StdEncoding.EncodeToString(data)
	}
	if err := m.repo.UpsertSetting(ctx, OIDCConfigKey, cfg); err != nil {
		return err
	}
	m.provider = nil
	return nil
}

func (m *OIDCManager) activeProvider(ctx context.Context) (*oidcProvider, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	cfg, err := m.Settings(ctx)
	if err != nil {
		return nil, ErrOIDCUpstream
	}
	if !cfg.Enabled {
		return nil, ErrOIDCNoAccess
	}
	if m.provider == nil || !reflect.DeepEqual(m.provider.cfg, cfg) {
		m.provider, err = m.configured(cfg, "", "")
		if err != nil {
			return nil, ErrOIDCUpstream
		}
	}
	return m.provider, nil
}

type oidcTransaction struct {
	State     string    `json:"state"`
	Nonce     string    `json:"nonce"`
	Verifier  string    `json:"verifier"`
	ReturnTo  string    `json:"return_to"`
	ExpiresAt time.Time `json:"expires_at"`
	Issuer    string    `json:"issuer"`
	ClientID  string    `json:"client_id"`
}

func SanitizeReturnTo(value string) string {
	if len(value) > 1024 || !strings.HasPrefix(value, "/") || strings.HasPrefix(value, "//") ||
		strings.Contains(value, "\\") || strings.IndexFunc(value, unicode.IsControl) != -1 {
		return "/"
	}
	u, err := url.Parse(value)
	if err != nil || u.IsAbs() || u.Host != "" || strings.HasPrefix(u.Path, "//") ||
		strings.Contains(u.Path, "\\") || strings.Contains(u.Path, "://") ||
		strings.IndexFunc(u.Path, unicode.IsControl) != -1 {
		return "/"
	}
	return value
}

func (m *OIDCManager) transactionCookie(r *http.Request, value string, age int) *http.Cookie {
	return &http.Cookie{Name: OIDCCookieName, Value: value, Path: oidcPath, HttpOnly: true,
		Secure: m.SecureCookie(r), SameSite: http.SameSiteLaxMode, MaxAge: age}
}

func (m *OIDCManager) StartLogin(w http.ResponseWriter, r *http.Request) (string, error) {
	p, err := m.activeProvider(r.Context())
	if err != nil {
		return "", err
	}
	discovery, err := p.discovery(r.Context())
	if err != nil {
		return "", err
	}
	tx := oidcTransaction{
		ReturnTo: SanitizeReturnTo(r.URL.Query().Get("return_to")), ExpiresAt: m.now().Add(transactionTTL),
		Issuer: p.cfg.Issuer, ClientID: p.cfg.UserClientID,
	}
	for _, target := range []*string{&tx.State, &tx.Nonce, &tx.Verifier} {
		var bytes [32]byte
		if _, err := rand.Read(bytes[:]); err != nil {
			return "", err
		}
		*target = urlEncoding.EncodeToString(bytes[:])
	}
	data, err := json.Marshal(tx)
	if err != nil {
		return "", err
	}
	encrypted, err := m.cipher.Encrypt(append([]byte(transactionPrefix), data...))
	if err != nil {
		return "", err
	}
	http.SetCookie(w, m.transactionCookie(r, urlEncoding.EncodeToString(encrypted), int(transactionTTL.Seconds())))
	challenge := sha256.Sum256([]byte(tx.Verifier))
	return withQuery(discovery.AuthorizationEndpoint, url.Values{
		"client_id": {p.cfg.UserClientID}, "response_type": {"code"}, "redirect_uri": {m.CallbackURL()},
		"scope": {strings.Join(p.cfg.Scopes, " ")}, "state": {tx.State}, "nonce": {tx.Nonce},
		"code_challenge_method": {"S256"}, "code_challenge": {urlEncoding.EncodeToString(challenge[:])},
	}), nil
}

func (m *OIDCManager) consumeTransaction(w http.ResponseWriter, r *http.Request) (oidcTransaction, error) {
	http.SetCookie(w, m.transactionCookie(r, "", -1))
	var tx oidcTransaction
	cookie, err := r.Cookie(OIDCCookieName)
	if err != nil {
		return tx, ErrOIDCState
	}
	encrypted, err := urlEncoding.DecodeString(cookie.Value)
	if err != nil {
		return tx, ErrOIDCState
	}
	data, err := m.cipher.Decrypt(encrypted)
	if err != nil {
		return tx, ErrOIDCState
	}
	payload, ok := strings.CutPrefix(string(data), transactionPrefix)
	now := m.now()
	if !ok || json.Unmarshal([]byte(payload), &tx) != nil || !now.Before(tx.ExpiresAt) ||
		tx.State == "" || subtle.ConstantTimeCompare([]byte(tx.State), []byte(r.URL.Query().Get("state"))) != 1 {
		return tx, ErrOIDCState
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for state, expiry := range m.usedStates {
		if !now.Before(expiry) {
			delete(m.usedStates, state)
		}
	}
	if _, seen := m.usedStates[tx.State]; seen {
		return tx, ErrOIDCState
	}
	m.usedStates[tx.State] = tx.ExpiresAt
	return tx, nil
}

type Identity struct {
	Issuer, Subject, UserID, Login, Name, Email, ReturnTo, IDToken string
}

func (m *OIDCManager) FinishLogin(w http.ResponseWriter, r *http.Request) (Identity, error) {
	var identity Identity
	tx, err := m.consumeTransaction(w, r)
	if err != nil {
		return identity, err
	}
	p, err := m.activeProvider(r.Context())
	if err != nil {
		return identity, err
	}
	if tx.Issuer != p.cfg.Issuer || tx.ClientID != p.cfg.UserClientID {
		return identity, ErrOIDCState
	}
	q := r.URL.Query()
	if q.Get("error") == "access_denied" {
		return identity, ErrOIDCNoAccess
	}
	if q.Get("code") == "" || q.Get("error") != "" {
		return identity, ErrOIDCExchange
	}
	ctx := r.Context()
	tokens, err := p.requestToken(ctx, p.cfg.UserClientID, p.userSecret, url.Values{
		"grant_type": {"authorization_code"}, "code": {q.Get("code")}, "redirect_uri": {m.CallbackURL()}, "code_verifier": {tx.Verifier},
	})
	if err != nil {
		return identity, err
	}
	id, err := p.verifyJWT(ctx, tokens.IDToken)
	if err != nil {
		return identity, err
	}
	if id.Subject == "" || id.Nonce != tx.Nonce || !slices.Contains(id.Audience, p.cfg.UserClientID) ||
		(id.AuthorizedParty != "" && id.AuthorizedParty != p.cfg.UserClientID) ||
		(len(id.Audience) > 1 && id.AuthorizedParty != p.cfg.UserClientID) {
		return identity, ErrOIDCExchange
	}
	var access jwtClaims
	if p.cfg.IntegrationBaseURL != "" {
		access, err = p.verifyJWT(ctx, tokens.AccessToken)
		if err != nil {
			return identity, err
		}
	} else if strings.Count(tokens.AccessToken, ".") == 2 {
		if parsed, verifyErr := p.verifyJWT(ctx, tokens.AccessToken); verifyErr == nil {
			access = parsed
		}
	}
	identity = Identity{
		Issuer: id.Issuer, Subject: id.Subject, UserID: firstNonempty(access.UserID, id.Subject),
		Login: firstNonempty(access.PreferredUsername, access.Username, id.PreferredUsername, id.Username),
		Name:  firstNonempty(access.Name, id.Name), Email: firstNonempty(access.Email, id.Email),
		ReturnTo: SanitizeReturnTo(tx.ReturnTo), IDToken: tokens.IDToken,
	}
	return identity, nil
}

func firstNonempty(values ...string) string {
	for _, value := range values {
		if value = strings.TrimSpace(value); value != "" {
			return value
		}
	}
	return ""
}

func sessionTokenKey(token string) string {
	sum := sha256.Sum256([]byte(token))
	return urlEncoding.EncodeToString(sum[:])
}

func (m *OIDCManager) RememberIDToken(sessionToken, idToken string) {
	if sessionToken == "" || idToken == "" {
		return
	}
	now := m.now()
	m.mu.Lock()
	defer m.mu.Unlock()
	for k, entry := range m.idTokens {
		if !now.Before(entry.expiresAt) {
			delete(m.idTokens, k)
		}
	}
	m.idTokens[sessionTokenKey(sessionToken)] = idTokenEntry{token: idToken, expiresAt: now.Add(SessionTTL)}
}

func (m *OIDCManager) ConsumeIDToken(sessionToken string) string {
	if sessionToken == "" {
		return ""
	}
	key := sessionTokenKey(sessionToken)
	now := m.now()
	m.mu.Lock()
	defer m.mu.Unlock()
	entry, ok := m.idTokens[key]
	delete(m.idTokens, key)
	if !ok || !now.Before(entry.expiresAt) {
		return ""
	}
	return entry.token
}

func (m *OIDCManager) InvalidateUser(userID string) {
	if userID == "" {
		return
	}
	m.mu.Lock()
	p := m.provider
	m.mu.Unlock()
	if p == nil {
		return
	}
	p.runtimeMu.Lock()
	delete(p.sessions, userID)
	p.runtimeMu.Unlock()
}

func (m *OIDCManager) LogoutURL(ctx context.Context, issuer string) string {
	p, err := m.activeProvider(ctx)
	if err != nil || p.cfg.Issuer != issuer || !p.cfg.RPLogoutEnabled {
		return ""
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	discovery, err := p.discovery(ctx)
	if err != nil || discovery.EndSessionEndpoint == "" {
		return ""
	}
	return withQuery(discovery.EndSessionEndpoint, url.Values{
		"client_id":                {p.cfg.UserClientID},
		"post_logout_redirect_uri": {m.PostLogoutURL()},
		"state":                    {"logged_out"},
	})
}
