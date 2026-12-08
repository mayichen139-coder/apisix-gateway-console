package service

import (
	"context"
	"net/http"
	"sort"
	"strings"
	"time"

	"apisix-console/internal/apisix"
)

type Bundle struct {
	Version     int                         `json:"version"`
	EnvID       string                      `json:"env_id"`
	ExportedAt  time.Time                   `json:"exported_at"`
	MaskSecrets bool                        `json:"mask_secrets"`
	Resources   map[string][]apisix.RawItem `json:"resources"`
}

func (s *Service) ExportBundle(ctx context.Context, envID string, types []string, maskSecrets bool) (Bundle, error) {
	g, err := s.client(ctx, envID)
	if err != nil {
		return Bundle{}, err
	}
	out := Bundle{Version: 1, EnvID: envID, ExportedAt: time.Now().UTC(), MaskSecrets: maskSecrets, Resources: map[string][]apisix.RawItem{}}
	if len(types) == 0 {
		types = append(append([]string{}, apisix.ResourceTypes...), "credentials")
	}
	for _, kind := range types {
		if !apisix.IsResource(kind) {
			return Bundle{}, Invalid("Unsupported export resource type")
		}
		if _, seen := out.Resources[kind]; seen {
			continue
		}
		items := []apisix.RawItem{}
		if kind == "credentials" {
			consumers, err := g.List(ctx, "consumers")
			if err != nil {
				return Bundle{}, gatewayError(err)
			}
			for _, consumer := range consumers {
				creds, err := g.ListCredentials(ctx, consumer.ID)
				if err != nil {
					return Bundle{}, gatewayError(err)
				}
				items = append(items, creds...)
			}
		} else {
			items, err = g.List(ctx, kind)
			if err != nil {
				return Bundle{}, gatewayError(err)
			}
		}
		for i, item := range items {
			if kind == "ssls" {
				ssl, err := s.live(ctx, g, envID, kind, item.ID)
				if err != nil {
					return Bundle{}, err
				}
				if ssl == nil {
					return Bundle{}, conflict("RESOURCE_CHANGED", "An SSL resource disappeared during export")
				}
				item = *ssl
				if !hasSSLKey(item.Value) {
					if !maskSecrets {
						return Bundle{}, conflict("SSL_KEY_UNAVAILABLE", apisix.ErrSSLKeyUnavailable.Error())
					}
					item.Value["key"] = "***REDACTED***"
				}
			}
			value := apisix.WriteValue(kind, item.ID, item.Value)
			if maskSecrets {
				value = masked(value)
			}
			items[i].Value = value
		}
		out.Resources[kind] = items
	}
	return out, nil
}

var importTypes = []string{"upstreams", "plugin_configs", "ssls", "protos", "secrets", "consumer_groups", "services", "consumers", "routes", "stream_routes", "global_rules", "plugin_metadata", "credentials"}

type importResource struct {
	key   resourceKey
	value map[string]any
}

func plan(bundle Bundle) ([]importResource, error) {
	if bundle.Version != 0 && bundle.Version != 1 {
		return nil, Invalid("Unsupported import bundle version")
	}
	if bundle.Resources == nil {
		return nil, Invalid("Bundle resources must be an object")
	}
	batch := map[resourceKey]map[string]any{}
	for kind, items := range bundle.Resources {
		if !apisix.IsResource(kind) {
			return nil, Invalid("Unsupported import resource type")
		}
		for _, item := range items {
			id := item.ID
			if id == "" {
				id = apisix.IDOf(kind, item.Value)
			}
			key := resourceKey{kind, id}
			if item.Value == nil || !apisix.ValidID(kind, id) {
				return nil, Invalid("Invalid bundle resource ID or value")
			}
			if _, exists := batch[key]; exists {
				return nil, Invalid("Duplicate resource in import bundle")
			}
			batch[key] = item.Value
		}
	}

	// Use the stable type order for independent objects, with explicit
	// dependencies taking priority when both objects are in the bundle.
	order := make([]importResource, 0, len(batch))
	visited := map[resourceKey]bool{}
	active := map[resourceKey]bool{}
	var visit func(resourceKey) error
	visit = func(key resourceKey) error {
		if active[key] {
			return &Error{Status: 422, Message: "Import bundle contains a dependency cycle", Code: "DEPENDENCY_CYCLE"}
		}
		if visited[key] {
			return nil
		}
		active[key] = true
		val := batch[key]
		for _, dep := range orderedDependencies(dependencies(key.kind, key.id, val)) {
			if _, ok := batch[dep]; ok {
				if err := visit(dep); err != nil {
					return err
				}
			}
		}
		delete(active, key)
		visited[key] = true
		order = append(order, importResource{key, val})
		return nil
	}
	for _, kind := range importTypes {
		keys := []string{}
		for key := range batch {
			if key.kind == kind {
				keys = append(keys, key.id)
			}
		}
		sort.Strings(keys)
		for _, id := range keys {
			if err := visit(resourceKey{kind, id}); err != nil {
				return nil, err
			}
		}
	}
	return order, nil
}

type ImportItem struct {
	Type       string      `json:"type"`
	ID         string      `json:"id"`
	Action     string      `json:"action,omitempty"`
	SnapshotID string      `json:"snapshot_id,omitempty"`
	Validation *Validation `json:"validation,omitempty"`
	Error      string      `json:"error,omitempty"`
}
type ImportPreview struct {
	Valid bool         `json:"valid"`
	Order []ImportItem `json:"order"`
}
type ImportResult struct {
	Succeeded []ImportItem `json:"succeeded"`
	Failed    *ImportItem  `json:"failed"`
	Skipped   []ImportItem `json:"skipped"`
}

func (s *Service) PreviewImport(ctx context.Context, envID string, bundle Bundle) (ImportPreview, error) {
	g, err := s.client(ctx, envID)
	if err != nil {
		return ImportPreview{}, err
	}
	order, err := plan(bundle)
	if err != nil {
		return ImportPreview{}, err
	}
	refs, err := BuildRefs(ctx, g)
	if err != nil {
		return ImportPreview{}, err
	}
	out := ImportPreview{Valid: true, Order: []ImportItem{}}
	overlay := map[resourceKey]bool{}
	for _, item := range order {
		kind, id := item.key.kind, item.key.id
		live, err := s.live(ctx, g, envID, kind, id)
		if err != nil {
			return ImportPreview{}, err
		}
		action := "create"
		if live != nil {
			action = "update"
		}
		validation, err := s.validate(ctx, g, envID, kind, id, preserve(kind, id, item.value, live), live, refs, overlay)
		if err != nil {
			return ImportPreview{}, err
		}
		if !validation.Valid {
			out.Valid = false
		}
		overlay[item.key] = validation.Valid
		out.Order = append(out.Order, ImportItem{Type: kind, ID: id, Action: action, Validation: &validation})
	}
	return out, nil
}

func (s *Service) ExecuteImport(ctx context.Context, actor Actor, envID string, bundle Bundle, summary string) (ImportResult, error) {
	if _, err := s.client(ctx, envID); err != nil {
		return ImportResult{}, err
	}
	order, err := plan(bundle)
	if err != nil {
		return ImportResult{}, err
	}
	out := ImportResult{Succeeded: []ImportItem{}, Skipped: []ImportItem{}}
	for _, item := range order {
		kind, id := item.key.kind, item.key.id
		row := ImportItem{Type: kind, ID: id}
		if out.Failed != nil {
			out.Skipped = append(out.Skipped, row)
			continue
		}
		result, err := s.upsert(ctx, actor, envID, kind, id, item.value, summary, "", "import")
		if err != nil {
			row.Error = "Import write failed"
			if e, ok := err.(*Error); ok && e.Status < http.StatusInternalServerError {
				row.Error = e.Message
				if len(e.Details) > 0 {
					row.Error += ". " + joinMessages(e.Details)
				}
			}
			if err == apisix.ErrPendingReconcile {
				row.Error = err.Error()
			}
			out.Failed = &row
		} else {
			row.SnapshotID = result.Snapshot.ID
			out.Succeeded = append(out.Succeeded, row)
		}
	}
	return out, nil
}

func joinMessages(list []string) string { return strings.Join(list, "; ") }
