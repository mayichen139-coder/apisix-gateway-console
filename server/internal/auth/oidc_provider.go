package auth

import (
	"context"
	gocrypto "crypto"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"apisix-console/internal/store"
)

const (
	documentTTL      = time.Hour
	rotationCooldown = 30 * time.Second
	healthTTL        = 15 * time.Second
)

type oidcProvider struct {
	manager                   *OIDCManager
	cfg                       store.OIDCConfig
	userSecret, machineSecret string

	discoveryMu    sync.Mutex
	metadata       discoveryDocument
	discoveryUntil time.Time

	jwksMu                  sync.Mutex
	keys                    map[string]*rsa.PublicKey
	keysUntil, lastRotation time.Time
	keyEndpoint             string

	healthMu    sync.Mutex
	healthy     bool
	healthUntil time.Time

	tokenMu    sync.Mutex
	token      string
	tokenUntil time.Time

	runtimeMu  sync.Mutex
	sessions   map[string]*runtimeEntry
	pruneAfter time.Time
}

type discoveryDocument struct {
	Issuer                string `json:"issuer"`
	AuthorizationEndpoint string `json:"authorization_endpoint"`
	TokenEndpoint         string `json:"token_endpoint"`
	JWKSURI               string `json:"jwks_uri"`
	EndSessionEndpoint    string `json:"end_session_endpoint"`
}

func (p *oidcProvider) loadDiscovery(ctx context.Context) (discoveryDocument, error) {
	var doc discoveryDocument
	endpoint := p.cfg.Issuer + "/.well-known/openid-configuration"
	status, err := p.manager.getJSON(ctx, endpoint, "", &doc)
	if err != nil || status != http.StatusOK || doc.Issuer != p.cfg.Issuer ||
		!p.endpointAllowed(doc.AuthorizationEndpoint) || !p.endpointAllowed(doc.TokenEndpoint) || !p.endpointAllowed(doc.JWKSURI) {
		return doc, ErrOIDCUpstream
	}
	if !p.endpointAllowed(doc.EndSessionEndpoint) {
		doc.EndSessionEndpoint = ""
	}
	return doc, nil
}

func (p *oidcProvider) endpointAllowed(endpoint string) bool {
	return httpURL(endpoint) && (!strings.HasPrefix(p.cfg.Issuer, "https://") || strings.HasPrefix(endpoint, "https://"))
}

func (p *oidcProvider) discovery(ctx context.Context) (discoveryDocument, error) {
	p.discoveryMu.Lock()
	defer p.discoveryMu.Unlock()
	if p.manager.now().Before(p.discoveryUntil) {
		return p.metadata, nil
	}
	doc, err := p.loadDiscovery(ctx)
	if err == nil {
		p.metadata, p.discoveryUntil = doc, p.manager.now().Add(documentTTL)
	}
	return doc, err
}

func (m *OIDCManager) CheckHealth(ctx context.Context) bool {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	p, err := m.activeProvider(ctx)
	if err != nil {
		return false
	}
	p.healthMu.Lock()
	defer p.healthMu.Unlock()
	if !m.now().Before(p.healthUntil) {
		_, err := p.loadDiscovery(ctx)
		p.healthy, p.healthUntil = err == nil, m.now().Add(healthTTL)
	}
	return p.healthy
}

func (m *OIDCManager) getJSON(ctx context.Context, endpoint, bearer string, out any) (int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return 0, ErrOIDCUpstream
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	return m.doJSON(req, out)
}

func (m *OIDCManager) doJSON(req *http.Request, out any) (int, error) {
	req.Header.Set("Accept", "application/json")
	res, err := m.client.Do(req)
	if err != nil {
		return 0, ErrOIDCUpstream
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return res.StatusCode, nil
	}
	const maxResponse = 4 << 20
	data, err := io.ReadAll(io.LimitReader(res.Body, maxResponse+1))
	if err != nil || len(data) > maxResponse || json.Unmarshal(data, out) != nil {
		return res.StatusCode, ErrOIDCUpstream
	}
	return res.StatusCode, nil
}

func withQuery(endpoint string, params url.Values) string {
	u, _ := url.Parse(endpoint) // Callers use validated discovery or configuration URLs.
	q := u.Query()
	for key, values := range params {
		q[key] = values
	}
	u.RawQuery = q.Encode()
	return u.String()
}

type jwk struct {
	Kid, Kty, Alg, Use, N, E string
}

func (p *oidcProvider) loadJWKS(ctx context.Context, endpoint string) error {
	var doc struct{ Keys []jwk }
	status, err := p.manager.getJSON(ctx, endpoint, "", &doc)
	if err != nil || status != http.StatusOK {
		return ErrOIDCUpstream
	}
	keys := make(map[string]*rsa.PublicKey, len(doc.Keys))
	for _, k := range doc.Keys {
		if k.Kty != "RSA" || (k.Alg != "" && k.Alg != "RS256") || (k.Use != "" && k.Use != "sig") {
			continue
		}
		n, nerr := urlEncoding.DecodeString(k.N)
		e, eerr := urlEncoding.DecodeString(k.E)
		if nerr != nil || eerr != nil || len(n) > 1024 || len(e) == 0 || len(e) > 4 {
			continue
		}
		modulus := new(big.Int).SetBytes(n)
		exponent := new(big.Int).SetBytes(e).Int64()
		if modulus.BitLen() < 2048 || modulus.Bit(0) != 1 || exponent < 3 || exponent > 1<<31-1 || exponent%2 == 0 {
			continue
		}
		if keys[k.Kid] != nil {
			return ErrOIDCUpstream
		}
		keys[k.Kid] = &rsa.PublicKey{N: modulus, E: int(exponent)}
	}
	if len(keys) == 0 {
		return ErrOIDCUpstream
	}
	p.keyEndpoint, p.keys, p.keysUntil = endpoint, keys, p.manager.now().Add(documentTTL)
	return nil
}

func (p *oidcProvider) signingKey(ctx context.Context, endpoint, kid string) (*rsa.PublicKey, error) {
	p.jwksMu.Lock()
	defer p.jwksMu.Unlock()
	now := p.manager.now()
	expired := endpoint != p.keyEndpoint || !now.Before(p.keysUntil)
	if expired {
		if err := p.loadJWKS(ctx, endpoint); err != nil {
			return nil, err
		}
	} else if p.keys[kid] == nil && (kid != "" || len(p.keys) != 1) && !now.Before(p.lastRotation.Add(rotationCooldown)) {
		p.lastRotation = now
		if err := p.loadJWKS(ctx, endpoint); err != nil {
			return nil, err
		}
	}
	if key := p.keys[kid]; key != nil {
		return key, nil
	}
	if kid == "" && len(p.keys) == 1 {
		for _, key := range p.keys {
			return key, nil
		}
	}
	return nil, ErrOIDCExchange
}

type audience []string

func (a *audience) UnmarshalJSON(data []byte) error {
	if len(data) > 0 && data[0] == '"' {
		var value string
		if err := json.Unmarshal(data, &value); err != nil {
			return err
		}
		*a = audience{value}
		return nil
	}
	return json.Unmarshal(data, (*[]string)(a))
}

type jwtClaims struct {
	Issuer            string   `json:"iss"`
	Subject           string   `json:"sub"`
	Audience          audience `json:"aud"`
	AuthorizedParty   string   `json:"azp"`
	Expiry            int64    `json:"exp"`
	NotBefore         int64    `json:"nbf"`
	Nonce             string   `json:"nonce"`
	UserID            string   `json:"user_id"`
	PreferredUsername string   `json:"preferred_username"`
	Username          string   `json:"username"`
	Name              string   `json:"name"`
	Email             string   `json:"email"`
}

func jwtPart(encoded string, out any) error {
	data, err := urlEncoding.Strict().DecodeString(encoded)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, out)
}

func (p *oidcProvider) verifyJWT(ctx context.Context, token string) (jwtClaims, error) {
	var claims jwtClaims
	parts := strings.Split(token, ".")
	if len(parts) != 3 || len(token) > 128<<10 {
		return claims, ErrOIDCExchange
	}
	var header struct{ Alg, Kid string }
	if jwtPart(parts[0], &header) != nil || header.Alg != "RS256" {
		return claims, ErrOIDCExchange
	}
	signature, err := urlEncoding.Strict().DecodeString(parts[2])
	if err != nil {
		return claims, ErrOIDCExchange
	}
	doc, err := p.discovery(ctx)
	if err != nil {
		return claims, err
	}
	key, err := p.signingKey(ctx, doc.JWKSURI, header.Kid)
	if err != nil {
		return claims, err
	}
	digest := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if rsa.VerifyPKCS1v15(key, gocrypto.SHA256, digest[:], signature) != nil || jwtPart(parts[1], &claims) != nil {
		return claims, ErrOIDCExchange
	}
	now := p.manager.now().Unix()
	if claims.Issuer != p.cfg.Issuer || claims.Expiry == 0 || claims.Expiry <= now-30 || claims.NotBefore > now+30 {
		return claims, ErrOIDCExchange
	}
	return claims, nil
}

type tokenResponse struct {
	AccessToken string `json:"access_token"`
	IDToken     string `json:"id_token"`
	ExpiresIn   int64  `json:"expires_in"`
}

func (p *oidcProvider) requestToken(ctx context.Context, clientID, secret string, form url.Values) (tokenResponse, error) {
	var token tokenResponse
	doc, err := p.discovery(ctx)
	if err != nil {
		return token, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, doc.TokenEndpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return token, ErrOIDCUpstream
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.SetBasicAuth(url.QueryEscape(clientID), url.QueryEscape(secret))
	status, err := p.manager.doJSON(req, &token)
	switch {
	case err != nil || status >= 500:
		return token, ErrOIDCUpstream
	case status != http.StatusOK || token.AccessToken == "":
		return token, ErrOIDCExchange
	default:
		return token, nil
	}
}

func (p *oidcProvider) machineToken(ctx context.Context, rejected string) (string, error) {
	p.tokenMu.Lock()
	defer p.tokenMu.Unlock()
	if p.token != "" && p.token != rejected && p.manager.now().Add(time.Minute).Before(p.tokenUntil) {
		return p.token, nil
	}
	start := p.manager.now()
	token, err := p.requestToken(ctx, p.cfg.MachineClientID, p.machineSecret,
		url.Values{"grant_type": {"client_credentials"}, "scope": {"api"}})
	if err != nil || token.ExpiresIn <= 0 || token.ExpiresIn > int64((1<<63-1)/time.Second) {
		return "", ErrOIDCUpstream
	}
	p.token, p.tokenUntil = token.AccessToken, start.Add(time.Duration(token.ExpiresIn)*time.Second)
	return p.token, nil
}

// TestSettings checks the submitted configuration without persisting it or filling live caches.
func (m *OIDCManager) TestSettings(ctx context.Context, cfg store.OIDCConfig, userSecret, machineSecret, userID string) ([]OIDCCheck, error) {
	cfg, err := m.mergeSettings(ctx, cfg)
	if err != nil {
		return nil, err
	}
	p, err := m.configured(cfg, userSecret, machineSecret)
	if err != nil {
		return nil, err
	}

	checks := []OIDCCheck{}
	add := func(name, detail string, err error) {
		status := "ok"
		if err != nil {
			status = "error"
		}
		checks = append(checks, OIDCCheck{Name: name, Status: status, Detail: detail})
	}
	doc, err := p.discovery(ctx)
	if err != nil {
		add("Discovery", "无法读取或校验 OIDC 提供方元数据", err)
		return checks, nil
	}
	add("Discovery", "已验证提供方与端点", nil)
	err = p.loadJWKS(ctx, doc.JWKSURI)
	if err != nil {
		add("JWKS", "无法读取可用于 RS256 验签的密钥", err)
		return checks, nil
	}
	add("JWKS", "已取得 RS256 验签密钥", nil)
	if p.cfg.IntegrationBaseURL == "" {
		checks = append(checks, OIDCCheck{Name: "External RBAC Sync", Status: "skipped", Detail: "未配置外部权限同步地址，将使用控制台本地角色权限"})
		return checks, nil
	}
	_, err = p.machineToken(ctx, "")
	if err != nil {
		add("Machine Token", "MACHINE 客户端未能以 scope=api 获取令牌", err)
		return checks, nil
	}
	add("Machine Token", "已以 scope=api 获取令牌", nil)
	if userID == "" {
		checks = append(checks, OIDCCheck{Name: "Runtime Session", Status: "skipped", Detail: "填入已授权统一认证用户的 ID 可验证权限接口"})
		return checks, nil
	}
	_, err = p.loadRuntime(ctx, userID)
	switch {
	case errors.Is(err, ErrOIDCNoAccess):
		add("Runtime Session", "该用户没有网关控制台角色", err)
	case err != nil:
		add("Runtime Session", "权限接口调用失败", err)
	default:
		add("Runtime Session", "已取得用户角色与权限", nil)
	}
	return checks, nil
}

type OIDCCheck struct {
	Name   string `json:"name"`
	Status string `json:"status"`
	Detail string `json:"detail"`
}

type RuntimeSession struct {
	User struct {
		ID       string `json:"id"`
		Username string `json:"username"`
		RealName string `json:"realname"`
	} `json:"user"`
	Roles                    []string         `json:"roles"`
	Menus                    []store.MenuNode `json:"permissions"`
	PermissionCodes          []string         `json:"permissionCodes"`
	AuthorizationFingerprint string           `json:"authorizationFingerprint"`
}

type runtimeEntry struct {
	done    chan struct{}
	session RuntimeSession
	err     error
	until   time.Time
}

func (p *oidcProvider) loadRuntime(ctx context.Context, userID string) (RuntimeSession, error) {
	var result struct {
		Code    int            `json:"code"`
		Success bool           `json:"success"`
		Result  RuntimeSession `json:"result"`
	}
	token, err := p.machineToken(ctx, "")
	if err != nil {
		return result.Result, err
	}
	endpoint := withQuery(p.cfg.IntegrationBaseURL+"/tapi/api/AUTH/api/integration/v1/runtime/session", url.Values{"userId": {userID}})
	status, err := p.manager.getJSON(ctx, endpoint, token, &result)
	if status == http.StatusUnauthorized {
		token, err = p.machineToken(ctx, token)
		if err != nil {
			return result.Result, err
		}
		status, err = p.manager.getJSON(ctx, endpoint, token, &result)
	}
	switch {
	case status == http.StatusNotFound || (status == http.StatusOK && err == nil && result.Code == 404):
		return result.Result, ErrOIDCNoAccess
	case err != nil || status != http.StatusOK || !result.Success || result.Code != 200:
		return result.Result, ErrOIDCUpstream
	case len(result.Result.Roles) == 0:
		return result.Result, ErrOIDCNoAccess
	case result.Result.User.ID != userID:
		return result.Result, fmt.Errorf("%w: runtime identity mismatch", ErrOIDCUpstream)
	default:
		return result.Result, nil
	}
}

func (p *oidcProvider) runtimeSession(ctx context.Context, userID string, force bool) (RuntimeSession, error) {
	for {
		p.runtimeMu.Lock()
		entry := p.sessions[userID]
		now := p.manager.now()
		if !now.Before(p.pruneAfter) {
			for id, cached := range p.sessions {
				if cached.done == nil && !now.Before(cached.until) {
					delete(p.sessions, id)
				}
			}
			p.pruneAfter = now.Add(time.Minute)
		}
		if !force && entry != nil {
			if entry.done != nil {
				wait := entry.done
				p.runtimeMu.Unlock()
				select {
				case <-ctx.Done():
					return RuntimeSession{}, ErrOIDCUpstream
				case <-wait:
				}
				p.runtimeMu.Lock()
				if p.sessions[userID] == entry && (entry.err != nil || p.manager.now().Before(entry.until)) {
					p.runtimeMu.Unlock()
					return entry.session, entry.err
				}
				p.runtimeMu.Unlock()
				continue
			}
			if now.Before(entry.until) {
				p.runtimeMu.Unlock()
				return entry.session, nil
			}
		}
		// Installing the refresh first invalidates the old snapshot immediately.
		entry = &runtimeEntry{done: make(chan struct{})}
		p.sessions[userID] = entry
		p.runtimeMu.Unlock()

		session, err := p.loadRuntime(ctx, userID)
		p.runtimeMu.Lock()
		entry.session, entry.err = session, err
		if err == nil {
			entry.until = now.Add(time.Minute)
		}
		close(entry.done)
		entry.done = nil
		current := p.sessions[userID] == entry
		p.runtimeMu.Unlock()
		if current {
			return session, err
		}
		// A newer forced refresh superseded this response.
		force = false
	}
}

func (m *OIDCManager) FetchRuntimeSession(ctx context.Context, userID string, forceRefresh bool) (RuntimeSession, error) {
	if userID == "" {
		return RuntimeSession{}, ErrOIDCNoAccess
	}
	p, err := m.activeProvider(ctx)
	if err != nil {
		return RuntimeSession{}, err
	}
	return p.runtimeSession(ctx, userID, forceRefresh)
}

func (m *OIDCManager) ApplyRuntimePermissions(ctx context.Context, u *store.User, forceRefresh bool) error {
	p, err := m.activeProvider(ctx)
	if err != nil {
		return err
	}
	if u.ExternalIssuer != p.cfg.Issuer || u.ExternalSubject == "" {
		return ErrOIDCNoAccess
	}
	if p.cfg.IntegrationBaseURL == "" {
		envs, err := m.repo.ListEnvironments(ctx)
		if err != nil {
			return err
		}
		u.ApplyLocalPermissions(envs)
		return nil
	}
	session, err := p.runtimeSession(ctx, firstNonempty(u.ExternalUserID, u.ExternalSubject), forceRefresh)
	if err != nil {
		return err
	}
	u.Roles, u.Permissions, u.Menus = slices.Clone(session.Roles), slices.Clone(session.PermissionCodes), slices.Clone(session.Menus)
	u.GlobalRole = "Viewer"
	u.EnvRoles = make(map[string]string)
	for _, permission := range u.Permissions {
		if strings.HasSuffix(permission, ":write") {
			u.GlobalRole = "Operator"
		}
		env, ok := strings.CutPrefix(permission, "apisix:env:")
		if !ok {
			continue
		}
		id, level, found := strings.Cut(env, ":")
		if !found || id == "" {
			continue
		}
		switch level {
		case "read":
			if u.EnvRoles[id] == "" {
				u.EnvRoles[id] = "Viewer"
			}
		case "write":
			u.EnvRoles[id] = "Operator"
		}
	}
	if u.IsAdmin() {
		u.GlobalRole = "Admin"
	}
	return nil
}

func (m *OIDCManager) RefreshLoginPermissions(ctx context.Context, identity Identity) (RuntimeSession, error) {
	p, err := m.activeProvider(ctx)
	if err != nil {
		return RuntimeSession{}, err
	}
	if identity.Issuer != p.cfg.Issuer || identity.UserID == "" {
		return RuntimeSession{}, ErrOIDCNoAccess
	}
	if p.cfg.IntegrationBaseURL == "" {
		return RuntimeSession{}, nil
	}
	return p.runtimeSession(ctx, identity.UserID, true)
}
