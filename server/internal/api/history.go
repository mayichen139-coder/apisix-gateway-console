package api

import (
	"net/http"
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
