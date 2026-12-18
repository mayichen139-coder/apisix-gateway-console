package api

import (
	"net/http"
	"strings"
	"time"

	"apisix-console/internal/auth"
	"apisix-console/internal/service"
	"apisix-console/internal/store"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

func (a *API) snapshots(w http.ResponseWriter, r *http.Request) {
	if _, err := a.svc.Repo.GetEnvironment(r.Context(), envID(r)); err != nil {
		reply(w, nil, err)
		return
	}
	q := r.URL.Query()
	items, err := a.svc.ListSnapshots(r.Context(), envID(r), store.SnapshotFilter{Type: q.Get("resource_type"), ResourceID: q.Get("resource_id"), Status: q.Get("status"), Query: q.Get("q")})
	reply(w, fields{"items": items}, err)
}
func (a *API) syncDrift(w http.ResponseWriter, r *http.Request) {
	if !auth.RequireEnvWrite(w, r, envID(r)) {
		return
	}
	var in struct {
		ResourceType string   `json:"resource_type"`
		ResourceID   string   `json:"resource_id"`
		Types        []string `json:"types"`
		Summary      string   `json:"summary"`
	}
	if !body(w, r, &in, true) {
		return
	}
	var (
		res service.SyncDriftResult
		err error
	)
	if in.ResourceType != "" && in.ResourceID != "" {
		res, err = a.svc.SyncDrift(r.Context(), actor(w, r), envID(r), in.ResourceType, in.ResourceID, in.Summary)
	} else {
		res, err = a.svc.SyncEnvironmentDrift(r.Context(), actor(w, r), envID(r), in.Types, in.Summary)
	}
	reply(w, res, err)
}
func (a *API) previewRollback(w http.ResponseWriter, r *http.Request) {
	result, err := a.svc.PreviewRollback(r.Context(), envID(r), chi.URLParam(r, "snapId"))
	reply(w, result, err)
}
func (a *API) rollback(w http.ResponseWriter, r *http.Request) {
	if !auth.RequireEnvWrite(w, r, envID(r)) {
		return
	}
	var in resourceInput
	if !body(w, r, &in, true) {
		return
	}
	result, err := a.svc.ExecuteRollback(r.Context(), actor(w, r), envID(r), chi.URLParam(r, "snapId"), in.Summary, in.ExpectedHash)
	reply(w, fields{"restored": true, "snapshot": result}, err)
}
func (a *API) logs(w http.ResponseWriter, r *http.Request) {
	if _, err := a.svc.Repo.GetEnvironment(r.Context(), envID(r)); err != nil {
		reply(w, nil, err)
		return
	}
	q := r.URL.Query()
	items, err := a.svc.Repo.ListLogs(r.Context(), envID(r), q.Get("q"), q.Get("action"))
	reply(w, fields{"items": items}, err)
}
func (a *API) export(w http.ResponseWriter, r *http.Request) {
	if !auth.RequirePermission(w, r, "apisix:transfer:export") {
		return
	}
	var in struct {
		Types       []string `json:"types"`
		MaskSecrets *bool    `json:"mask_secrets"`
	}
	if !body(w, r, &in, false) {
		return
	}
	mask := in.MaskSecrets != nil && *in.MaskSecrets
	out, err := a.svc.ExportBundle(r.Context(), envID(r), in.Types, mask)
	if err == nil {
		who := actor(w, r)
		err = a.svc.Repo.CreateLog(r.Context(), store.OperationLog{ID: uuid.NewString(), RequestID: who.RequestID, EnvID: envID(r), ActorID: who.ID, ActorLogin: who.Login, ActorName: who.Name, ClientIP: who.ClientIP, Action: "export", Result: "success", CreatedAt: time.Now().UTC()})
	}
	reply(w, out, err)
}

type importInput struct {
	Bundle  service.Bundle `json:"bundle"`
	Summary string         `json:"summary"`
}

func (a *API) previewImport(w http.ResponseWriter, r *http.Request) {
	if !auth.RequirePermission(w, r, "apisix:transfer:import") || !auth.RequireEnvWrite(w, r, envID(r)) {
		return
	}
	var in importInput
	if !body(w, r, &in, false) {
		return
	}
	out, err := a.svc.PreviewImport(r.Context(), envID(r), in.Bundle)
	reply(w, out, err)
}
func (a *API) executeImport(w http.ResponseWriter, r *http.Request) {
	if !auth.RequirePermission(w, r, "apisix:transfer:import") || !auth.RequireEnvWrite(w, r, envID(r)) {
		return
	}
	var in importInput
	if !body(w, r, &in, false) {
		return
	}
	out, err := a.svc.ExecuteImport(r.Context(), actor(w, r), envID(r), in.Bundle, in.Summary)
	reply(w, out, err)
}
func (a *API) listTemplates(w http.ResponseWriter, r *http.Request) {
	items, err := a.svc.Repo.ListTemplates(r.Context())
	reply(w, fields{"items": items}, err)
}
func canEditTemplates(w http.ResponseWriter, r *http.Request) bool {
	u := auth.User(r)
	if u.CanManageEnvs() || (u.AuthSource == "local" && u.GlobalRole == "Operator") {
		return true
	}
	for _, role := range u.EnvRoles {
		if role == "Admin" || role == "Operator" {
			return true
		}
	}
	fail(w, 403, "FORBIDDEN", "Operator or Administrator role required")
	return false
}
func (a *API) createTemplate(w http.ResponseWriter, r *http.Request) {
	if !canEditTemplates(w, r) {
		return
	}
	var in struct {
		Name, Subsystem, Description string
		PluginName                   string `json:"plugin_name"`
		SchemaFingerprint            string `json:"schema_fingerprint"`
		Config                       map[string]any
	}
	if !body(w, r, &in, false) {
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Subsystem == "" {
		in.Subsystem = "http"
	}
	if in.Name == "" || in.PluginName == "" || in.Config == nil || (in.Subsystem != "http" && in.Subsystem != "stream") {
		fail(w, 400, "INVALID_REQUEST", "Template name, plugin, subsystem and config are required")
		return
	}
	t := store.PluginTemplate{ID: uuid.NewString(), OwnerID: auth.User(r).ID, Name: in.Name, PluginName: in.PluginName, Subsystem: in.Subsystem, Description: in.Description, SchemaFingerprint: in.SchemaFingerprint, Config: in.Config, CreatedAt: time.Now().UTC()}
	ctx := r.Context()
	err := a.svc.Repo.Transaction(ctx, func(tx *store.Repo) error {
		if err := tx.CreateTemplate(ctx, t); err != nil {
			return err
		}
		return tx.CreateLog(ctx, templateLog(actor(w, r), t, "create_template"))
	})
	reply(w, fields{"item": t}, err)
}
func (a *API) deleteTemplate(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user := auth.User(r)
	err := a.svc.Repo.Transaction(ctx, func(tx *store.Repo) error {
		t, err := tx.GetTemplate(ctx, chi.URLParam(r, "id"))
		if err != nil {
			return err
		}
		if t.OwnerID != user.ID && !user.IsAdmin() {
			return &service.Error{Status: http.StatusForbidden, Code: "FORBIDDEN", Message: "Only the template owner or an administrator can delete this template"}
		}
		if err := tx.DeleteTemplate(ctx, t.ID); err != nil {
			return err
		}
		return tx.CreateLog(ctx, templateLog(actor(w, r), t, "delete_template"))
	})
	reply(w, fields{"deleted": true}, err)
}

func templateLog(who service.Actor, template store.PluginTemplate, action string) store.OperationLog {
	return store.OperationLog{ID: uuid.NewString(), RequestID: who.RequestID, ActorID: who.ID, ActorLogin: who.Login, ActorName: who.Name,
		ClientIP: who.ClientIP, ResourceType: "plugin_templates", ResourceID: template.ID, Action: action,
		Result: "success", Summary: template.Name, CreatedAt: time.Now().UTC()}
}
