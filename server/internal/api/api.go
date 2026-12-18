package api

import (
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"

	"apisix-console/internal/apisix"
	"apisix-console/internal/auth"
	"apisix-console/internal/service"
	"apisix-console/internal/store"
	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/google/uuid"
	"modernc.org/sqlite"
)

type API struct {
	svc              *service.Service
	auth             *auth.Auth
	localLogins      loginLimiter
	watermarkEnabled bool
}

type Option func(*API)

func WithWatermark(enabled bool) Option {
	return func(a *API) { a.watermarkEnabled = enabled }
}

func New(svc *service.Service, sessions *auth.Auth, spa http.Handler, opts ...Option) http.Handler {
	a := &API{svc: svc, auth: sessions}
	for _, opt := range opts {
		if opt != nil {
			opt(a)
		}
	}
	r := chi.NewRouter()
	r.Use(requestID, recoverJSON, middleware.Compress(5,
		"application/json", "text/javascript", "application/javascript",
		"text/css", "text/html", "image/svg+xml", "text/plain"))
	r.Route("/api", func(r chi.Router) {
		r.Use(cors)
		r.NotFound(func(w http.ResponseWriter, r *http.Request) { fail(w, 404, "NOT_FOUND", "API endpoint not found") })
		r.MethodNotAllowed(func(w http.ResponseWriter, r *http.Request) { fail(w, 405, "METHOD_NOT_ALLOWED", "Method not allowed") })
		r.Route("/v1", func(r chi.Router) {
			r.Get("/auth/info", a.authInfo)
			r.Post("/auth/login", a.login)
			r.Post("/auth/logout", a.logout)
			r.Get("/auth/oidc/login", a.oidcLogin)
			r.Get("/auth/oidc/callback", a.oidcCallback)
			r.With(a.auth.RequireFreshPermissions).Post("/auth/refresh-permissions", a.me)
			r.Group(func(r chi.Router) {
				r.Use(a.auth.RequireAuth)
				r.Get("/auth/me", a.me)
				r.With(auth.RequireAuthAdmin).Get("/users", a.listUsers)
				r.With(auth.RequireAuthAdmin).Post("/users", a.createUser)
				r.With(auth.RequireAuthAdmin).Put("/users/{id}", a.updateUser)
				r.With(auth.RequireAuthAdmin).Get("/settings/oidc", a.getOIDCSettings)
				r.With(auth.RequireAuthAdmin).Put("/settings/oidc", a.putOIDCSettings)
				r.With(auth.RequireAuthAdmin).Post("/settings/oidc/test", a.testOIDCSettings)
				r.Get("/envs", a.listEnvs)
				r.With(auth.RequireEnvAdmin).Post("/envs", a.createEnv)
				r.Get("/templates", a.listTemplates)
				r.Post("/templates", a.createTemplate)
				r.Delete("/templates/{id}", a.deleteTemplate)
				r.Route("/envs/{envId}", func(r chi.Router) {
					r.Use(requireEnvironmentRead)
					r.With(auth.RequireEnvAdmin).Put("/", a.updateEnv)
					r.With(auth.RequireEnvAdmin).Delete("/", a.deleteEnv)
					r.Post("/probe", a.probe)
					r.Get("/overview", a.overview)
					r.Get("/plugins", a.plugins)
					r.Get("/schema/*", a.schema)
					r.Get("/logs", a.logs)
					r.Get("/snapshots", a.snapshots)
					r.Post("/sync-drift", a.syncDrift)
					r.Get("/snapshots/{snapId}/preview-rollback", a.previewRollback)
					r.Post("/snapshots/{snapId}/rollback", a.rollback)
					r.Post("/export", a.export)
					r.Post("/import/preview", a.previewImport)
					r.Post("/import/execute", a.executeImport)
					r.Get("/consumers/{username}/credentials", a.credentials)
					r.Put("/consumers/{username}/credentials/{credId}", a.putCredential)
					r.Delete("/consumers/{username}/credentials/{credId}", a.deleteCredential)
					r.Get("/resources/{type}", a.listResources)
					r.Post("/resources/{type}/validate", a.validate)
					r.Get("/resources/{type}/*", a.getResource)
					r.Put("/resources/{type}/*", a.putResource)
					r.Delete("/resources/{type}/*", a.deleteResource)
				})
			})
		})
	})
	if spa != nil {
		r.Get("/*", spa.ServeHTTP)
		r.Head("/*", spa.ServeHTTP)
	}
	return r
}

func write(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

type fields map[string]any

func fail(w http.ResponseWriter, status int, code, message string) {
	write(w, status, &service.Error{Status: status, Code: code, Message: message})
}
func reply(w http.ResponseWriter, v any, err error) {
	if err == nil {
		write(w, 200, v)
		return
	}
	var failure *service.Error
	var dbErr *sqlite.Error
	switch {
	case errors.As(err, &failure):
		write(w, failure.Status, failure)
	case errors.Is(err, sql.ErrNoRows), errors.Is(err, apisix.ErrNotFound):
		fail(w, 404, "NOT_FOUND", "Resource not found")
	case errors.Is(err, apisix.ErrPendingReconcile):
		fail(w, 409, "PENDING_RECONCILE", err.Error())
	case errors.As(err, &dbErr) && (dbErr.Code() == 1555 || dbErr.Code() == 2067):
		fail(w, 409, "ALREADY_EXISTS", "An item with that identifier already exists")
	default:
		fail(w, 500, "INTERNAL_ERROR", "The server could not complete the request")
	}
}

func body(w http.ResponseWriter, r *http.Request, out any, optional bool) bool {
	reader := http.MaxBytesReader(w, r.Body, 8<<20)
	defer reader.Close()
	d := json.NewDecoder(reader)
	d.UseNumber()
	err := d.Decode(out)
	if optional && errors.Is(err, io.EOF) {
		return true
	}
	if err == nil {
		var extra any
		if err = d.Decode(&extra); errors.Is(err, io.EOF) {
			return true
		}
	}
	var tooBig *http.MaxBytesError
	if errors.As(err, &tooBig) {
		fail(w, 413, "REQUEST_TOO_LARGE", "JSON body exceeds 8 MiB")
	} else {
		fail(w, 400, "INVALID_JSON", "A valid JSON request body is required")
	}
	return false
}

func requestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Request-ID", uuid.NewString())
		next.ServeHTTP(w, r)
	})
}
func recoverJSON(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if recover() != nil {
				fail(w, 500, "INTERNAL_ERROR", "The server could not complete the request")
			}
		}()
		next.ServeHTTP(w, r)
	})
}
func cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" {
			w.Header().Add("Vary", "Origin")
			u, err := url.Parse(origin)
			if err == nil && (u.Scheme == "http" || u.Scheme == "https") {
				host := u.Hostname()
				local := host == "localhost" || host == "127.0.0.1" || host == "::1"
				if local || strings.EqualFold(u.Host, r.Host) {
					w.Header().Set("Access-Control-Allow-Origin", origin)
					w.Header().Set("Access-Control-Allow-Credentials", "true")
					w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
					w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Request-ID")
					w.Header().Set("Access-Control-Expose-Headers", "X-Request-ID")
					if r.Method == http.MethodOptions {
						w.WriteHeader(204)
						return
					}
				} else if r.Method != http.MethodGet && r.Method != http.MethodHead {
					fail(w, 403, "ORIGIN_FORBIDDEN", "Request origin is forbidden")
					return
				}
			}
		}
		next.ServeHTTP(w, r)
	})
}

func requireEnvironmentRead(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !auth.User(r).CanReadEnv(envID(r)) {
			fail(w, 403, "FORBIDDEN", "Read access to this environment is required")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func envID(r *http.Request) string { return chi.URLParam(r, "envId") }
func actor(w http.ResponseWriter, r *http.Request) service.Actor {
	u := auth.User(r)
	name := strings.TrimSpace(u.DisplayName)
	if name == "" {
		name = u.Login
	}
	return service.Actor{ID: u.ID, Login: u.Login, Name: name, RequestID: w.Header().Get("X-Request-ID"), ClientIP: clientIP(r)}
}
func clientIP(r *http.Request) string {
	ip, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return ip
}
func (a *API) gateway(w http.ResponseWriter, r *http.Request) (store.Environment, apisix.GatewayClient, bool) {
	env, g, err := a.svc.Gateway(r.Context(), envID(r))
	if err != nil {
		reply(w, nil, err)
	}
	return env, g, err == nil
}
