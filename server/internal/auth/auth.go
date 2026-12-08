package auth

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"

	"apisix-console/internal/store"
	"golang.org/x/crypto/argon2"
)

const (
	CookieName         = "apisix_console_token"
	SessionTTL         = 12 * time.Hour
	argonMemory        = 32 * 1024
	argonTime          = 3
	argonThreads       = 2
	argonPrefix        = "$argon2id$v=19$m=32768,t=3,p=2$"
	maxRevokedSessions = 65536
)

var raw = base64.RawStdEncoding
var urlEncoding = base64.RawURLEncoding

func HashPassword(password string) (string, error) {
	if len(password) == 0 || len(password) > 4096 {
		return "", errors.New("password must contain 1 to 4096 bytes")
	}
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	hash := argon2.IDKey([]byte(password), salt, argonTime, argonMemory, argonThreads, 32)
	return argonPrefix + raw.EncodeToString(salt) + "$" + raw.EncodeToString(hash), nil
}

func VerifyPassword(password, encoded string) bool {
	if len(password) == 0 || len(password) > 4096 {
		return false
	}
	body, ok := strings.CutPrefix(encoded, argonPrefix)
	if !ok {
		return false
	}
	saltText, hashText, ok := strings.Cut(body, "$")
	if !ok {
		return false
	}
	salt, e1 := raw.DecodeString(saltText)
	expected, e2 := raw.DecodeString(hashText)
	if e1 != nil || e2 != nil || len(salt) != 16 || len(expected) != 32 {
		return false
	}
	hash := argon2.IDKey([]byte(password), salt, argonTime, argonMemory, argonThreads, 32)
	return subtle.ConstantTimeCompare(hash, expected) == 1
}

type Auth struct {
	secret        []byte
	repo          *store.Repo
	OIDC          *OIDCManager
	mu            sync.Mutex
	revoked       map[string]int64
	userNotBefore map[string]time.Time
	allNotBefore  time.Time
	nextSweep     time.Time
}

func New(secret []byte, repo *store.Repo) *Auth {
	return &Auth{secret: append([]byte(nil), secret...), repo: repo,
		revoked: make(map[string]int64), userNotBefore: make(map[string]time.Time)}
}

func tokenDigest(token string) string {
	sum := sha256.Sum256([]byte(token))
	return urlEncoding.EncodeToString(sum[:])
}

func (a *Auth) RevokeToken(token string) {
	now := time.Now()
	c, ok := a.signedClaims(token, now.Unix())
	if !ok {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	digest := tokenDigest(token)
	if a.revoked[digest] > now.Unix() || !a.sessionAllowed(c) {
		return
	}
	a.sweepSessions(now)
	if len(a.revoked) >= maxRevokedSessions {
		// Keep the bound without making any previously revoked token usable.
		a.allNotBefore = time.Now()
		clear(a.revoked)
		return
	}
	a.revoked[digest] = c.Expiry
}

func (a *Auth) InvalidateUserSessions(userID string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	now := time.Now()
	a.sweepSessions(now)
	a.userNotBefore[userID] = now
}

func (a *Auth) sweepSessions(now time.Time) {
	if now.Before(a.nextSweep) && len(a.revoked) < maxRevokedSessions {
		return
	}
	a.nextSweep = now.Add(time.Minute)
	for k, exp := range a.revoked {
		if exp <= now.Unix() {
			delete(a.revoked, k)
		}
	}
	for id, mark := range a.userNotBefore {
		if !now.Before(mark.Add(SessionTTL)) {
			delete(a.userNotBefore, id)
		}
	}
}

type claims struct {
	UserID           string `json:"sub"`
	Expiry           int64  `json:"exp"`
	ID               string `json:"jti,omitempty"`
	IssuedAt         int64  `json:"iat,omitempty"`
	IssuedAtUnixNano int64  `json:"iat_ns,omitempty"`
}

func (a *Auth) Issue(userID string) string {
	now := time.Now()
	var nonce [12]byte
	_, _ = rand.Read(nonce[:])
	body, _ := json.Marshal(claims{UserID: userID, Expiry: now.Add(SessionTTL).Unix(), ID: urlEncoding.EncodeToString(nonce[:]),
		IssuedAt: now.Unix(), IssuedAtUnixNano: now.UnixNano()})
	payload := urlEncoding.EncodeToString(body)
	return payload + "." + urlEncoding.EncodeToString(a.sign(payload))
}

func (a *Auth) sign(payload string) []byte {
	mac := hmac.New(sha256.New, a.secret)
	mac.Write([]byte(payload))
	return mac.Sum(nil)
}

func (a *Auth) signedClaims(token string, now int64) (claims, bool) {
	var c claims
	if len(token) > 4096 {
		return c, false
	}
	payload, sig, ok := strings.Cut(token, ".")
	if !ok || !hmac.Equal([]byte(sig), []byte(urlEncoding.EncodeToString(a.sign(payload)))) {
		return c, false
	}
	body, err := urlEncoding.DecodeString(payload)
	if err != nil || json.Unmarshal(body, &c) != nil || c.UserID == "" || c.Expiry <= now {
		return claims{}, false
	}
	return c, true
}

func (a *Auth) sessionAllowed(c claims) bool {
	issued := c.IssuedAt
	if issued == 0 {
		issued = c.Expiry - int64(SessionTTL.Seconds())
	}
	issuedAt := time.Unix(issued, 0)
	if c.IssuedAtUnixNano != 0 {
		// Preserve ordering for sessions issued in the same second as a password change.
		issuedAt = time.Unix(0, c.IssuedAtUnixNano)
	}
	return !issuedAt.Before(a.userNotBefore[c.UserID]) && !issuedAt.Before(a.allNotBefore)
}

func (a *Auth) verify(token string) (string, bool) {
	now := time.Now().Unix()
	c, ok := a.signedClaims(token, now)
	if !ok {
		return "", false
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.revoked[tokenDigest(token)] > now || !a.sessionAllowed(c) {
		return "", false
	}
	return c.UserID, true
}

type userKey struct{}

func User(r *http.Request) *store.User {
	u, _ := r.Context().Value(userKey{}).(*store.User)
	return u
}

func reject(w http.ResponseWriter, status int, message, code string) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": message, "code": code})
}

func (a *Auth) SetSessionCookie(w http.ResponseWriter, r *http.Request, value string, age int) {
	secure := r.TLS != nil
	if a.OIDC != nil {
		secure = a.OIDC.SecureCookie(r)
	}
	cookie := &http.Cookie{Name: CookieName, Value: value, Path: "/", HttpOnly: true,
		Secure: secure, SameSite: http.SameSiteLaxMode, MaxAge: age}
	if age < 0 {
		cookie.Expires = time.Unix(1, 0)
	}
	http.SetCookie(w, cookie)
}

func (a *Auth) SessionToken(r *http.Request) string {
	if header := r.Header.Get("Authorization"); header != "" {
		scheme, value, _ := strings.Cut(header, " ")
		if strings.EqualFold(scheme, "Bearer") {
			return strings.TrimSpace(value)
		}
	} else if cookie, err := r.Cookie(CookieName); err == nil {
		return cookie.Value
	}
	return ""
}

func (a *Auth) SessionUser(r *http.Request) (store.User, error) {
	if id, ok := a.verify(a.SessionToken(r)); ok {
		return a.repo.GetUser(r.Context(), id)
	}
	return store.User{}, sql.ErrNoRows
}

func (a *Auth) ApplyPermissions(ctx context.Context, u *store.User, force bool) error {
	if u.AuthSource == "oidc" {
		if a.OIDC == nil {
			return ErrOIDCNoAccess
		}
		return a.OIDC.ApplyRuntimePermissions(ctx, u, force)
	}
	envs, err := a.repo.ListEnvironments(ctx)
	if err != nil {
		return err
	}
	u.ApplyLocalPermissions(envs)
	return nil
}

func (a *Auth) RequireAuth(next http.Handler) http.Handler {
	return a.requireSession(next, false)
}

func (a *Auth) RequireFreshPermissions(next http.Handler) http.Handler {
	return a.requireSession(next, true)
}

func (a *Auth) requireSession(next http.Handler, force bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u, err := a.SessionUser(r)
		switch {
		case errors.Is(err, sql.ErrNoRows) || (err == nil && u.Status != "active"):
			reject(w, http.StatusUnauthorized, "Authentication required", "UNAUTHORIZED")
			return
		case err != nil:
			reject(w, http.StatusInternalServerError, "The server could not check the session", "INTERNAL_ERROR")
			return
		}
		err = a.ApplyPermissions(r.Context(), &u, force)
		switch {
		case errors.Is(err, ErrOIDCNoAccess):
			a.SetSessionCookie(w, r, "", -1)
			reject(w, http.StatusUnauthorized, "统一认证账号已失去网关控制台访问权限", "OIDC_SESSION_REVOKED")
		case errors.Is(err, ErrOIDCUpstream):
			reject(w, http.StatusServiceUnavailable, "统一认证服务暂时不可用，请稍后重试或使用本地应急账号登录", "AUTH_UPSTREAM_UNAVAILABLE")
		case err != nil:
			reject(w, http.StatusInternalServerError, "The server could not check the session", "INTERNAL_ERROR")
		default:
			next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), userKey{}, &u)))
		}
	})
}

func RequireAuthAdmin(next http.Handler) http.Handler {
	return requirePermission("apisix:admin:auth")(next)
}

func RequireEnvAdmin(next http.Handler) http.Handler {
	return requirePermission("apisix:admin:env")(next)
}

func requirePermission(code string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if RequirePermission(w, r, code) {
				next.ServeHTTP(w, r)
			}
		})
	}
}

func RequirePermission(w http.ResponseWriter, r *http.Request, code string) bool {
	if u := User(r); u != nil && u.HasPermission(code) {
		return true
	}
	reject(w, http.StatusForbidden, "Permission required: "+code, "FORBIDDEN")
	return false
}

func RequireEnvWrite(w http.ResponseWriter, r *http.Request, envID string) bool {
	if u := User(r); u != nil && u.CanWriteEnv(envID) {
		return true
	}
	reject(w, http.StatusForbidden, "Write access to this environment is required", "FORBIDDEN")
	return false
}
