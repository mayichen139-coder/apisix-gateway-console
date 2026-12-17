package api

import (
	"errors"
	"net/http"
	"net/url"
	"strings"
	"sync"

	"apisix-console/internal/apisix"
	"apisix-console/internal/auth"
	"github.com/go-chi/chi/v5"
)

func upstreamFailure(w http.ResponseWriter, err error) {
	if errors.Is(err, apisix.ErrNotFound) {
		reply(w, nil, err)
		return
	}
	fail(w, 502, "GATEWAY_ERROR", "APISIX request failed: "+err.Error())
}

func resourceType(w http.ResponseWriter, r *http.Request) (string, bool) {
	kind := chi.URLParam(r, "type")
	if !apisix.IsResource(kind) || kind == "credentials" {
		fail(w, 404, "UNKNOWN_RESOURCE", "Unsupported resource type")
		return "", false
	}
	return kind, true
}

func resourceID(w http.ResponseWriter, r *http.Request, kind string) (string, bool) {
	id, err := url.PathUnescape(chi.URLParam(r, "*"))
	if id == "item" && r.URL.Query().Has("id") {
		id = r.URL.Query().Get("id")
	}
	if err != nil || !apisix.ValidID(kind, id) {
		fail(w, 400, "INVALID_REQUEST", "Invalid or missing resource ID")
		return "", false
	}
	return id, true
}
func (a *API) listResources(w http.ResponseWriter, r *http.Request) {
	kind, ok := resourceType(w, r)
	if !ok {
		return
	}
	items, err := a.svc.ListResources(r.Context(), envID(r), kind, r.URL.Query().Get("include_refs") != "0")
	reply(w, fields{"type": kind, "total": len(items), "items": items}, err)
}
func (a *API) getResource(w http.ResponseWriter, r *http.Request) {
	kind, ok := resourceType(w, r)
	if !ok {
		return
	}
	id, ok := resourceID(w, r, kind)
	if !ok {
		return
	}
	item, err := a.svc.GetResource(r.Context(), envID(r), kind, id, r.URL.Query().Get("include_refs") != "0")
	reply(w, item, err)
}

type resourceInput struct {
	Operation    string         `json:"operation"`
	ID           string         `json:"id"`
	Value        map[string]any `json:"value"`
	Summary      string         `json:"summary"`
	ExpectedHash string         `json:"expected_hash"`
}

func (a *API) validate(w http.ResponseWriter, r *http.Request) {
	kind, ok := resourceType(w, r)
	if !ok {
		return
	}
	var in resourceInput
	if !body(w, r, &in, false) {
		return
	}
	if in.ID == "" {
		in.ID = apisix.IDOf(kind, in.Value)
	}
	if in.Operation == "delete" && apisix.ValidID(kind, in.ID) {
		result, err := a.svc.PreviewDelete(r.Context(), envID(r), kind, in.ID)
		reply(w, result, err)
		return
	}
	if in.Value == nil || !apisix.ValidID(kind, in.ID) {
		fail(w, 400, "INVALID_REQUEST", "Resource id and value are required")
		return
	}
	result, err := a.svc.ValidateResource(r.Context(), envID(r), kind, in.ID, in.Value)
	reply(w, result, err)
}
func (a *API) putResource(w http.ResponseWriter, r *http.Request) {
	if !auth.RequireEnvWrite(w, r, envID(r)) {
		return
	}
	kind, ok := resourceType(w, r)
	if !ok {
		return
	}
	id, ok := resourceID(w, r, kind)
	if ok {
		a.put(w, r, kind, id)
	}
}
func (a *API) put(w http.ResponseWriter, r *http.Request, kind, id string) {
	var in resourceInput
	if !body(w, r, &in, false) {
		return
	}
	if in.Value == nil {
		fail(w, 400, "INVALID_REQUEST", "Resource value is required")
		return
	}
	result, err := a.svc.UpsertResource(r.Context(), actor(w, r), envID(r), kind, id, in.Value, in.Summary, in.ExpectedHash)
	reply(w, result, err)
}
func (a *API) deleteResource(w http.ResponseWriter, r *http.Request) {
	if !auth.RequireEnvWrite(w, r, envID(r)) {
		return
	}
	kind, ok := resourceType(w, r)
	if !ok {
		return
	}
	id, ok := resourceID(w, r, kind)
	if ok {
		a.delete(w, r, kind, id)
	}
}
func (a *API) delete(w http.ResponseWriter, r *http.Request, kind, id string) {
	in := resourceInput{Summary: r.URL.Query().Get("summary"), ExpectedHash: r.URL.Query().Get("expected_hash")}
	if !body(w, r, &in, true) {
		return
	}
	snap, err := a.svc.DeleteResource(r.Context(), actor(w, r), envID(r), kind, id, in.Summary, in.ExpectedHash)
	reply(w, fields{"deleted": true, "snapshot": snap}, err)
}

func credentialID(w http.ResponseWriter, r *http.Request) (string, bool) {
	username, id := chi.URLParam(r, "username"), chi.URLParam(r, "credId")
	if !apisix.ValidID("consumers", username) || !apisix.ValidID("routes", id) {
		fail(w, 400, "INVALID_REQUEST", "Invalid credential ID or consumer username")
		return "", false
	}
	return username + "/" + id, true
}

func (a *API) credentials(w http.ResponseWriter, r *http.Request) {
	username := chi.URLParam(r, "username")
	if !apisix.ValidID("consumers", username) {
		fail(w, 400, "INVALID_REQUEST", "Invalid consumer username")
		return
	}
	items, err := a.svc.ListCredentials(r.Context(), envID(r), username)
	reply(w, fields{"items": items}, err)
}
func (a *API) putCredential(w http.ResponseWriter, r *http.Request) {
	if !auth.RequireEnvWrite(w, r, envID(r)) {
		return
	}
	if id, ok := credentialID(w, r); ok {
		a.put(w, r, "credentials", id)
	}
}
func (a *API) deleteCredential(w http.ResponseWriter, r *http.Request) {
	if !auth.RequireEnvWrite(w, r, envID(r)) {
		return
	}
	if id, ok := credentialID(w, r); ok {
		a.delete(w, r, "credentials", id)
	}
}

func (a *API) schema(w http.ResponseWriter, r *http.Request) {
	_, g, ok := a.gateway(w, r)
	if !ok {
		return
	}
	resource, err := url.PathUnescape(chi.URLParam(r, "*"))
	if err != nil || resource == "" {
		fail(w, 400, "INVALID_REQUEST", "Invalid schema resource")
		return
	}
	if !apisix.ValidID("routes", resource) {
		name, valid := strings.CutPrefix(resource, "plugins/")
		if !valid || !apisix.ValidID("routes", name) {
			fail(w, 400, "INVALID_REQUEST", "Invalid schema resource")
			return
		}
	}
	schema, err := g.GetSchema(r.Context(), resource)
	if err != nil {
		upstreamFailure(w, err)
		return
	}
	reply(w, schema, nil)
}

func (a *API) plugins(w http.ResponseWriter, r *http.Request) {
	_, g, ok := a.gateway(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	q := r.URL.Query()
	filterName := strings.TrimSpace(q.Get("name"))
	filterSub := strings.TrimSpace(q.Get("subsystem"))
	includeSchema := q.Get("include_schema") == "1" || q.Get("include_schema") == "true" || filterName != ""
	if filterName != "" {
		items, err := g.ListPlugins(ctx)
		if err != nil {
			upstreamFailure(w, err)
			return
		}
		matched := make([]apisix.PluginCatalogItem, 0, 2)
		for _, item := range items {
			if item.Name == filterName && (filterSub == "" || strings.EqualFold(item.Subsystem, filterSub)) {
				matched = append(matched, item)
			}
		}
		reply(w, fields{"items": matched}, nil)
		return
	}
	kinds := []string{"routes", "stream_routes", "services", "global_rules", "plugin_configs", "consumers", "consumer_groups"}
	type kindRes struct {
		objects []apisix.RawItem
		creds   []apisix.RawItem
		err     error
	}
	res := make([]kindRes, len(kinds))
	var items []apisix.PluginCatalogItem
	var itemsErr error
	var wg sync.WaitGroup

	wg.Add(1)
	go func() {
		defer wg.Done()
		items, itemsErr = g.ListPlugins(ctx)
	}()
	for i, kind := range kinds {
		wg.Add(1)
		go func(idx int, k string) {
			defer wg.Done()
			objects, err := g.List(ctx, k)
			if err != nil {
				res[idx].err = err
				return
			}
			res[idx].objects = objects
			if k == "consumers" {
				for _, item := range objects {
					creds, err := g.ListCredentials(ctx, item.ID)
					if err != nil {
						res[idx].err = err
						return
					}
					res[idx].creds = append(res[idx].creds, creds...)
				}
			}
		}(i, kind)
	}
	wg.Wait()

	if itemsErr != nil {
		upstreamFailure(w, itemsErr)
		return
	}
	counts := map[string]int{}
	count := func(value map[string]any, subsystem string) {
		if configs, ok := value["plugins"].(map[string]any); ok {
			for p := range configs {
				counts[subsystem+"/"+p]++
			}
		}
	}
	for i, kind := range kinds {
		if res[i].err != nil {
			upstreamFailure(w, res[i].err)
			return
		}
		subsystem := "http"
		if kind == "stream_routes" {
			subsystem = "stream"
		}
		for _, item := range res[i].objects {
			count(item.Value, subsystem)
		}
		for _, cred := range res[i].creds {
			count(cred.Value, "http")
		}
	}
	for i := range items {
		items[i].BoundCount = counts[items[i].Subsystem+"/"+items[i].Name]
		if !includeSchema {
			items[i].Schema = nil
			items[i].MetadataSchema = nil
			items[i].ConsumerSchema = nil
		}
	}
	reply(w, fields{"items": items}, nil)
}
