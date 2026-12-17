package api

import (
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"apisix-console/internal/apisix"
	"apisix-console/internal/auth"
	"apisix-console/internal/crypto"
	"apisix-console/internal/store"
)

type envInput struct {
	ID          string                  `json:"id"`
	Name        *string                 `json:"name"`
	EnvType     *string                 `json:"env_type"`
	Mode        *string                 `json:"mode"`
	Endpoints   *[]store.EndpointConfig `json:"endpoints"`
	AdminKey    *string                 `json:"admin_key"`
	TimeoutMS   *int                    `json:"timeout_ms"`
	StreamPorts *string                 `json:"stream_ports"`
	Description *string                 `json:"description"`
}

func applyEnvironment(e *store.Environment, in envInput) string {
	if in.Name != nil {
		e.Name = strings.TrimSpace(*in.Name)
	}
	if in.EnvType != nil {
		e.EnvType = *in.EnvType
	}
	if in.Mode != nil {
		e.Mode = *in.Mode
	}
	if in.Endpoints != nil {
		e.Endpoints = *in.Endpoints
	}
	if in.TimeoutMS != nil {
		e.TimeoutMs = *in.TimeoutMS
	}
	if in.StreamPorts != nil {
		e.StreamPorts = *in.StreamPorts
	}
	if in.Description != nil {
		e.Description = *in.Description
	}
	if !apisix.ValidID("routes", e.ID) || e.Name == "" {
		return "Environment ID and name are required"
	}
	if (e.EnvType != "prod" && e.EnvType != "test") || (e.Mode != "real" && e.Mode != "mock") {
		return "Invalid environment type or mode"
	}
	if e.TimeoutMs < 1 || e.TimeoutMs > 60000 {
		return "Endpoint timeout must be between 1 and 60000 ms"
	}
	if e.Mode == "real" && len(e.Endpoints) == 0 {
		return "An APISIX endpoint is required for real mode"
	}
	for i, ep := range e.Endpoints {
		u, err := url.Parse(ep.URL)
		if err != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (strings.TrimRight(u.Path, "/") != "" && strings.TrimRight(u.Path, "/") != "/apisix/admin") {
			return "Endpoint URL must use HTTP(S) and contain only the host and optional /apisix/admin path"
		}
		e.Endpoints[i].URL = strings.TrimRight(ep.URL, "/")
	}
	e.UpdatedAt = time.Now().UTC()
	return ""
}

func (a *API) setAdminKey(w http.ResponseWriter, e *store.Environment, key *string) bool {
	if key != nil && strings.TrimSpace(*key) != "" && !strings.Contains(*key, "***") {
		if strings.ContainsAny(*key, "\r\n") {
			fail(w, 400, "INVALID_REQUEST", "Invalid Admin Key")
			return false
		}
		enc, err := a.svc.Cipher.Encrypt([]byte(*key))
		if err != nil {
			reply(w, nil, err)
			return false
		}
		e.AdminKeyEnc, e.AdminKeyMask = enc, crypto.RedactedPlaceholder
	}
	if e.Mode == "real" && len(e.AdminKeyEnc) == 0 {
		fail(w, 400, "INVALID_REQUEST", "An Admin Key is required for real mode")
		return false
	}
	return true
}
func (a *API) listEnvs(w http.ResponseWriter, r *http.Request) {
	items, err := a.svc.Repo.ListEnvironments(r.Context())
	if err != nil {
		reply(w, nil, err)
		return
	}
	u := auth.User(r)
	visible := make([]store.Environment, 0, len(items))
	for _, e := range items {
		if u.CanReadEnv(e.ID) {
			visible = append(visible, e)
		}
	}
	reply(w, fields{"items": visible}, nil)
}
func (a *API) createEnv(w http.ResponseWriter, r *http.Request) {
	var in envInput
	if !body(w, r, &in, false) {
		return
	}
	e := store.Environment{ID: in.ID, Mode: "mock", EnvType: "test", TimeoutMs: 5000, Endpoints: []store.EndpointConfig{}, CreatedAt: time.Now().UTC()}
	if msg := applyEnvironment(&e, in); msg != "" {
		fail(w, 400, "INVALID_REQUEST", msg)
		return
	}
	if !a.setAdminKey(w, &e, in.AdminKey) {
		return
	}
	defer a.svc.LockEnvironment(e.ID)()
	err := a.svc.Repo.CreateEnvironment(r.Context(), e)
	if err == nil {
		a.svc.InvalidateRefs(e.ID)
	}
	reply(w, fields{"env": e}, err)
}
func (a *API) updateEnv(w http.ResponseWriter, r *http.Request) {
	var in envInput
	if !body(w, r, &in, false) {
		return
	}
	defer a.svc.LockEnvironment(envID(r))()
	e, err := a.svc.Repo.GetEnvironment(r.Context(), envID(r))
	if err != nil {
		reply(w, nil, err)
		return
	}
	if msg := applyEnvironment(&e, in); msg != "" {
		fail(w, 400, "INVALID_REQUEST", msg)
		return
	}
	if !a.setAdminKey(w, &e, in.AdminKey) {
		return
	}
	err = a.svc.Repo.UpdateEnvironment(r.Context(), e)
	if err == nil {
		a.svc.InvalidateRefs(e.ID)
	}
	reply(w, fields{"env": e}, err)
}
func (a *API) deleteEnv(w http.ResponseWriter, r *http.Request) {
	id := envID(r)
	defer a.svc.LockEnvironment(id)()
	err := a.svc.Repo.DeleteEnvironment(r.Context(), id)
	if err == nil {
		a.svc.InvalidateRefs(id)
	}
	if err == nil {
		a.svc.Gateways.Forget(id)
	}
	reply(w, fields{"deleted": true}, err)
}
func (a *API) probe(w http.ResponseWriter, r *http.Request) {
	_, g, ok := a.gateway(w, r)
	if !ok {
		return
	}
	result, err := g.Probe(r.Context())
	a.svc.InvalidateRefs(envID(r))
	reply(w, result, err)
}
func (a *API) overview(w http.ResponseWriter, r *http.Request) {
	env, g, ok := a.gateway(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	type listRes struct {
		items    []apisix.RawItem
		creds    []apisix.RawItem
		credsErr error
		err      error
	}
	results := make([]listRes, len(apisix.ResourceTypes))
	var probe *apisix.ProbeResult
	var probeErr error
	var wg sync.WaitGroup

	wg.Add(1)
	go func() {
		defer wg.Done()
		probe, probeErr = g.Probe(ctx)
		a.svc.InvalidateRefs(env.ID)
	}()

	for i, kind := range apisix.ResourceTypes {
		wg.Add(1)
		go func(idx int, k string) {
			defer wg.Done()
			items, err := g.List(ctx, k)
			if err != nil {
				results[idx].err = err
				return
			}
			results[idx].items = items
			if k == "consumers" {
				for _, item := range items {
					creds, err := g.ListCredentials(ctx, item.ID)
					if err != nil {
						results[idx].credsErr = err
						return
					}
					results[idx].creds = append(results[idx].creds, creds...)
				}
			}
		}(i, kind)
	}
	wg.Wait()

	counts := map[string]int{}
	inventory := make(map[string][]apisix.RawItem, len(results)+1)
	unavailable := []string{}
	for i, kind := range apisix.ResourceTypes {
		if results[i].err != nil {
			unavailable = append(unavailable, kind)
			if kind == "consumers" {
				unavailable = append(unavailable, "credentials")
			}
			continue
		}
		items := results[i].items
		inventory[kind] = items
		counts[kind] = len(items)
		switch kind {
		case "routes":
			counts["routes_enabled"], counts["routes_service_bound"] = 0, 0
		case "upstreams":
			counts["upstreams_with_checks"] = 0
		case "consumers":
			if results[i].credsErr != nil {
				unavailable = append(unavailable, "credentials")
			} else {
				inventory["credentials"] = results[i].creds
				counts["credentials"] = len(results[i].creds)
			}
		}
		for _, item := range items {
			switch kind {
			case "routes":
				if apisix.String(item.Value["status"]) != "0" {
					counts["routes_enabled"]++
				}
				if apisix.String(item.Value["service_id"]) != "" {
					counts["routes_service_bound"]++
				}
			case "upstreams":
				if item.Value["checks"] != nil {
					counts["upstreams_with_checks"]++
				}
			}
		}
	}
	var httpCount, streamCount int
	if probe != nil {
		for _, ep := range probe.Endpoints {
			if ep.Status == "ok" {
				httpCount, streamCount = ep.HTTPPluginCount, ep.StreamPluginCount
				break
			}
		}
	}
	probeError := ""
	if probeErr != nil {
		probeError = probeErr.Error()
	}
	snapshots, err := a.svc.ListSnapshots(ctx, env.ID, store.SnapshotFilter{Limit: 5})
	if err != nil {
		reply(w, nil, err)
		return
	}
	issues, err := a.svc.OverviewIssues(ctx, env.ID, inventory)
	reply(w, fields{"env": env, "probe": probe, "probe_error": probeError, "counts": counts,
		"loaded_http_plugins": httpCount, "loaded_stream_plugins": streamCount, "recent_snapshots": snapshots,
		"issues": issues, "unavailable_types": unavailable}, err)
}
