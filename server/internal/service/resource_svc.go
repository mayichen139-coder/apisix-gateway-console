package service

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"apisix-console/internal/apisix"
	"apisix-console/internal/crypto"
	"apisix-console/internal/store"
	"github.com/google/uuid"
)

type Service struct {
	Repo     *store.Repo
	Cipher   *crypto.Cipher
	Gateways *apisix.Factory
	refs     map[string]*referenceFlight
	mu       sync.Mutex
	locks    map[string]*resourceLock
	gates    map[string]*sync.RWMutex
}
type resourceLock struct {
	mu    sync.Mutex
	users int
}

func New(repo *store.Repo, cipher *crypto.Cipher, gateways *apisix.Factory) *Service {
	return &Service{refs: make(map[string]*referenceFlight), Repo: repo, Cipher: cipher, Gateways: gateways, locks: map[string]*resourceLock{}, gates: map[string]*sync.RWMutex{}}
}

func (s *Service) gate(envID string) *sync.RWMutex {
	s.mu.Lock()
	defer s.mu.Unlock()
	gate := s.gates[envID]
	if gate == nil {
		gate = &sync.RWMutex{}
		s.gates[envID] = gate
	}
	return gate
}

func (s *Service) LockEnvironment(envID string) func() {
	gate := s.gate(envID)
	gate.Lock()
	return gate.Unlock
}

func (s *Service) lock(envID, kind, id string) func() {
	key := envID + ":" + kind + ":" + id
	s.mu.Lock()
	l := s.locks[key]
	if l == nil {
		l = &resourceLock{}
		s.locks[key] = l
	}
	l.users++
	s.mu.Unlock()
	l.mu.Lock()
	return func() {
		l.mu.Unlock()
		s.mu.Lock()
		defer s.mu.Unlock()
		l.users--
		if l.users == 0 {
			delete(s.locks, key)
		}
	}
}

func (s *Service) Gateway(ctx context.Context, envID string) (store.Environment, apisix.GatewayClient, error) {
	env, err := s.Repo.GetEnvironment(ctx, envID)
	if err != nil {
		return env, nil, err
	}
	g, err := s.Gateways.Client(env)
	return env, g, err
}
func (s *Service) client(ctx context.Context, envID string) (apisix.GatewayClient, error) {
	_, g, err := s.Gateway(ctx, envID)
	return g, err
}

type Error struct {
	Status     int         `json:"-"`
	Message    string      `json:"error"`
	Code       string      `json:"code,omitempty"`
	Details    []string    `json:"details,omitempty"`
	References []Reference `json:"references,omitempty"`
}

func (e *Error) Error() string { return e.Message }
func Invalid(message string) *Error {
	return &Error{Status: 400, Message: message, Code: "INVALID_REQUEST"}
}
func conflict(code, message string) *Error { return &Error{Status: 409, Message: message, Code: code} }
func validationError(details []string) *Error {
	return &Error{Status: 422, Message: "Resource validation failed", Code: "VALIDATION_FAILED", Details: details}
}
func gatewayError(err error) error {
	switch {
	case errors.Is(err, apisix.ErrNotFound), errors.Is(err, apisix.ErrPendingReconcile):
		return err
	default:
		return &Error{Status: 502, Message: "APISIX request failed: " + err.Error(), Code: "GATEWAY_ERROR"}
	}
}

type Actor struct {
	ID, Login, Name, RequestID, ClientIP string
}
type Reference struct {
	Type string `json:"type"`
	ID   string `json:"id"`
	Name string `json:"name"`
	Note string `json:"note,omitempty"`
}
type ResourceItem struct {
	ID               string         `json:"id"`
	Type             string         `json:"type,omitempty"`
	Value            map[string]any `json:"value"`
	Hash             string         `json:"hash"`
	ExternalDrift    bool           `json:"external_drift"`
	RefCount         *int           `json:"ref_count,omitempty"`
	References       *[]Reference   `json:"references,omitempty"`
	LastOperatorID   string         `json:"last_operator_id,omitempty"`
	LastOperatorName string         `json:"last_operator_name,omitempty"`
	LastOperatedAt   *time.Time     `json:"last_operated_at,omitempty"`
}
type Validation struct {
	Valid           bool           `json:"valid"`
	Errors          []string       `json:"errors"`
	Warnings        []string       `json:"warnings"`
	CurrentMasked   map[string]any `json:"current_masked"`
	CandidateMasked map[string]any `json:"candidate_masked"`
	CurrentHash     string         `json:"current_hash"`
	ExternalDrift   bool           `json:"external_drift"`
	ImpactedRefs    []Reference    `json:"impacted_refs"`
}

var referenceFields = map[string]string{
	"service_id": "services", "upstream_id": "upstreams", "plugin_config_id": "plugin_configs", "group_id": "consumer_groups",
	"proto_id": "protos", "client_cert_id": "ssls",
}
var referenceSources = []string{"routes", "stream_routes", "services", "upstreams", "plugin_configs", "consumer_groups", "consumers", "global_rules", "plugin_metadata", "ssls"}

type resourceKey struct{ kind, id string }

func dependencies(kind, id string, value map[string]any) map[resourceKey]string {
	out := map[resourceKey]string{}
	var visit func(any)
	visit = func(v any) {
		switch x := v.(type) {
		case map[string]any:
			for field, val := range x {
				if target := referenceFields[field]; target != "" {
					if ref := apisix.String(val); ref != "" {
						out[resourceKey{target, ref}] = field
					}
				}
				visit(val)
			}
		case []any:
			for _, val := range x {
				visit(val)
			}
		case string:
			if rest, ok := strings.CutPrefix(x, "$secret://"); ok {
				parts := strings.SplitN(rest, "/", 3)
				if len(parts) == 3 {
					out[resourceKey{"secrets", parts[0] + "/" + parts[1]}] = "secret reference"
				}
			}
		}
	}
	visit(value)
	if kind == "credentials" {
		username, _, _ := strings.Cut(id, "/")
		out[resourceKey{"consumers", username}] = "credential owner"
	}
	return out
}

func orderedDependencies(refs map[resourceKey]string) []resourceKey {
	keys := make([]resourceKey, 0, len(refs))
	for key := range refs {
		keys = append(keys, key)
	}
	sort.Slice(keys, func(i, j int) bool {
		if keys[i].kind == keys[j].kind {
			return keys[i].id < keys[j].id
		}
		return keys[i].kind < keys[j].kind
	})
	return keys
}

func nameOf(item apisix.RawItem) string {
	if name := apisix.String(item.Value["name"]); name != "" {
		return name
	}
	return item.ID
}

func BuildRefs(ctx context.Context, g apisix.GatewayClient) (map[resourceKey][]Reference, error) {
	type sourceResult struct {
		items []apisix.RawItem
		creds map[string][]apisix.RawItem
		err   error
	}
	list := g.List
	if fresh, ok := g.(interface {
		ListFresh(context.Context, string) ([]apisix.RawItem, error)
	}); ok {
		list = fresh.ListFresh
	}
	results := make([]sourceResult, len(referenceSources))
	var wg sync.WaitGroup
	for i, kind := range referenceSources {
		wg.Add(1)
		go func(idx int, k string) {
			defer wg.Done()
			items, err := list(ctx, k)
			if err != nil {
				results[idx].err = gatewayError(err)
				return
			}
			results[idx].items = items
			if k == "consumers" && len(items) > 0 {
				creds := make(map[string][]apisix.RawItem, len(items))
				for _, item := range items {
					cl, err := g.ListCredentials(ctx, item.ID)
					if err != nil {
						results[idx].err = gatewayError(err)
						return
					}
					creds[item.ID] = cl
				}
				results[idx].creds = creds
			}
		}(i, kind)
	}
	wg.Wait()

	index := map[resourceKey][]Reference{}
	for i, kind := range referenceSources {
		if results[i].err != nil {
			return nil, results[i].err
		}
		for _, item := range results[i].items {
			for target, note := range dependencies(kind, item.ID, item.Value) {
				if target == (resourceKey{kind, item.ID}) {
					continue
				}
				index[target] = append(index[target], Reference{kind, item.ID, nameOf(item), note})
			}
			if kind == "consumers" {
				for _, cred := range results[i].creds[item.ID] {
					for target, note := range dependencies("credentials", cred.ID, cred.Value) {
						index[target] = append(index[target], Reference{"credentials", cred.ID, nameOf(cred), note})
					}
				}
			}
		}
	}
	return index, nil
}

func refsFor(index map[resourceKey][]Reference, kind, id string) []Reference {
	refs := index[resourceKey{kind, id}]
	if refs == nil {
		return []Reference{}
	}
	return refs
}

func (s *Service) live(ctx context.Context, g apisix.GatewayClient, envID, kind, id string) (*apisix.RawItem, error) {
	current, err := g.Get(ctx, kind, id)
	if errors.Is(err, apisix.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, gatewayError(err)
	}
	if kind == "ssls" && !hasSSLKey(current.Value) {
		latest, err := s.latest(ctx, envID, kind, id)
		if err != nil {
			return nil, err
		}
		if latest != nil && latest.Status != "deleted" {
			saved, err := s.decrypt(*latest)
			if err != nil {
				return nil, err
			}
			if apisix.RecoverableSSLKey(saved) && apisix.SameSSLRevision(saved, current.Value) {
				current.Value["key"] = saved["key"]
				if keys, ok := saved["keys"]; ok {
					current.Value["keys"] = keys
				}
			}
		}
	}
	return current, nil
}

func hasSSLKey(v map[string]any) bool {
	key := apisix.String(v["key"])
	return key != "" && !strings.HasPrefix(key, "***REDACTED") && !strings.HasPrefix(key, "$ENC$")
}

func (s *Service) latest(ctx context.Context, env, kind, id string) (*store.ResourceSnapshot, error) {
	v, err := s.Repo.LatestSnapshot(ctx, env, kind, id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return &v, err
}

func drift(latest *store.ResourceSnapshot, current *apisix.RawItem) bool {
	if latest == nil {
		return false
	}
	if current == nil {
		return latest.Status != "deleted"
	}
	return latest.Status == "deleted" || latest.PayloadHash != crypto.NormalizedHash(current.Value)
}

func masked(value map[string]any) map[string]any { return crypto.MaskSecrets(value).(map[string]any) }

func dto(kind string, v apisix.RawItem, externalDrift bool) ResourceItem {
	id := v.ID
	if kind == "credentials" {
		_, id, _ = strings.Cut(id, "/")
	}
	return ResourceItem{ID: id, Value: v.Value, Hash: crypto.NormalizedHash(v.Value), ExternalDrift: externalDrift}
}

func applyLastOp(item *ResourceItem, op *store.ResourceLastOp) {
	if op == nil {
		return
	}
	item.LastOperatorID = op.OperatorID
	item.LastOperatorName = op.OperatorName
	t := op.OperatedAt
	item.LastOperatedAt = &t
}

func (s *Service) items(ctx context.Context, envID, kind string, raw []apisix.RawItem, refs map[resourceKey][]Reference) ([]ResourceItem, error) {
	lastOps, err := s.Repo.LatestResourceOps(ctx, envID, kind)
	if err != nil {
		return nil, err
	}
	latestHeads, err := s.Repo.LatestSnapshotHeads(ctx, envID, kind)
	if err != nil {
		return nil, err
	}
	out := make([]ResourceItem, 0, len(raw))
	for _, v := range raw {
		var last *store.ResourceSnapshot
		if snap, ok := latestHeads[v.ID]; ok {
			sCopy := snap
			last = &sCopy
		}
		item := dto(kind, v, drift(last, &v))
		if refs != nil || kind == "credentials" {
			count := len(refsFor(refs, kind, v.ID))
			item.RefCount = &count
		}
		if op, ok := lastOps[v.ID]; ok {
			applyLastOp(&item, &op)
		}
		out = append(out, item)
	}
	return out, nil
}

func (s *Service) ListResources(ctx context.Context, envID, kind string, includeRefs ...bool) ([]ResourceItem, error) {
	g, err := s.client(ctx, envID)
	if err != nil {
		return nil, err
	}
	items, err := g.List(ctx, kind)
	if err != nil {
		return nil, gatewayError(err)
	}
	var refs map[resourceKey][]Reference
	if len(includeRefs) == 0 || includeRefs[0] {
		refs, err = s.readRefs(ctx, envID)
		if err != nil {
			return nil, err
		}
	}
	return s.items(ctx, envID, kind, items, refs)
}

func (s *Service) ListCredentials(ctx context.Context, envID, username string) ([]ResourceItem, error) {
	g, err := s.client(ctx, envID)
	if err != nil {
		return nil, err
	}
	if _, err := g.Get(ctx, "consumers", username); err != nil {
		return nil, gatewayError(err)
	}
	items, err := g.ListCredentials(ctx, username)
	if err != nil {
		return nil, gatewayError(err)
	}
	return s.items(ctx, envID, "credentials", items, nil)
}

func (s *Service) GetResource(ctx context.Context, envID, kind, id string, includeRefs ...bool) (ResourceItem, error) {
	g, err := s.client(ctx, envID)
	if err != nil {
		return ResourceItem{}, err
	}
	v, err := s.live(ctx, g, envID, kind, id)
	if err != nil {
		return ResourceItem{}, err
	}
	if v == nil {
		return ResourceItem{}, apisix.ErrNotFound
	}
	last, err := s.latest(ctx, envID, kind, id)
	if err != nil {
		return ResourceItem{}, err
	}
	item := dto(kind, *v, drift(last, v))
	item.Type = kind
	if len(includeRefs) == 0 || includeRefs[0] {
		refs, err := s.readRefs(ctx, envID)
		if err != nil {
			return ResourceItem{}, err
		}
		list := append([]Reference{}, refsFor(refs, kind, id)...)
		item.References = &list
	}
	if lastOp, err := s.Repo.LatestResourceOp(ctx, envID, kind, id); err == nil && lastOp != nil {
		applyLastOp(&item, lastOp)
	}
	return item, nil
}

func preserve(kind, id string, value map[string]any, current *apisix.RawItem) map[string]any {
	candidate := apisix.WriteValue(kind, id, value)
	if current != nil {
		candidate = crypto.MergePreservedSecrets(candidate, current.Value).(map[string]any)
	}
	return candidate
}

func unresolved(v any) bool {
	switch x := v.(type) {
	case string:
		return strings.HasPrefix(x, "***REDACTED")
	case map[string]any:
		for _, child := range x {
			if unresolved(child) {
				return true
			}
		}
	case []any:
		for _, child := range x {
			if unresolved(child) {
				return true
			}
		}
	}
	return false
}

func checkDependencies(ctx context.Context, g apisix.GatewayClient, kind, id string, candidate map[string]any, overlay map[resourceKey]bool) ([]string, error) {
	out := []string{}
	refs := dependencies(kind, id, candidate)
	for _, ref := range orderedDependencies(refs) {
		if overlay[ref] {
			continue
		}
		if !apisix.ValidID(ref.kind, ref.id) {
			out = append(out, refs[ref]+" contains an invalid dependency ID")
			continue
		}
		_, err := g.Get(ctx, ref.kind, ref.id)
		if errors.Is(err, apisix.ErrNotFound) {
			out = append(out, fmt.Sprintf("Missing dependency %s/%s (%s)", ref.kind, ref.id, refs[ref]))
		} else if err != nil {
			return nil, gatewayError(err)
		}
	}
	return out, nil
}

func checkSchema(ctx context.Context, g apisix.GatewayClient, kind, id string, candidate map[string]any) ([]string, error) {
	checks := []string{}
	if unresolved(candidate) {
		checks = append(checks, "One or more redacted values require a secret")
	}
	if kind == "secrets" {
		if msg := apisix.ValidateProvider(id, candidate); msg != "" {
			checks = append(checks, msg)
		}
	}
	if plugins, exists := candidate["plugins"]; exists {
		if _, ok := plugins.(map[string]any); !ok {
			checks = append(checks, "plugins must be an object")
		}
	}
	if kind == "ssls" && !hasSSLKey(candidate) {
		checks = append(checks, "An SSL private key is required")
	}
	plugins, _ := candidate["plugins"].(map[string]any)
	if len(plugins) > 0 || kind == "credentials" || kind == "plugin_metadata" {
		catalog, err := g.ListPlugins(ctx)
		if err != nil {
			return nil, gatewayError(err)
		}
		checks = append(checks, apisix.PluginRules(kind, plugins, catalog)...)
		if kind == "plugin_metadata" {
			loaded := false
			for _, p := range catalog {
				if p.Name == id && p.Loaded && p.MetadataSchema != nil {
					loaded = true
					if msg := apisix.ValidateJSONSchema(p.MetadataSchema, candidate); msg != "" {
						checks = append(checks, msg)
					}
					break
				}
			}
			if !loaded {
				checks = append(checks, "Plugin metadata requires a loaded plugin with a metadata schema")
			}
			plugins = map[string]any{id: nil}
		}
		if real, ok := g.(interface {
			CheckPluginConsistency(context.Context, string, map[string]any) error
		}); ok {
			subsystem := "http"
			if kind == "stream_routes" {
				subsystem = "stream"
			}
			if err := real.CheckPluginConsistency(ctx, subsystem, plugins); err != nil {
				if errors.Is(err, apisix.ErrPluginInconsistent) {
					checks = append(checks, err.Error())
				} else {
					return nil, gatewayError(err)
				}
			}
		}
	}
	if len(checks) > 0 {
		return checks, nil
	}
	valid, message, err := g.ValidateSchema(ctx, kind, candidate)
	if err != nil {
		return nil, gatewayError(err)
	}
	if !valid {
		checks = append(checks, message)
	}
	return checks, nil
}

func (s *Service) validate(ctx context.Context, g apisix.GatewayClient, envID, kind, id string, candidate map[string]any, current *apisix.RawItem, refs map[resourceKey][]Reference, overlay map[resourceKey]bool) (Validation, error) {
	result := Validation{Errors: []string{}, Warnings: []string{}, CandidateMasked: candidate, ImpactedRefs: refsFor(refs, kind, id)}
	if current != nil {
		result.CurrentMasked = current.Value
		result.CurrentHash = crypto.NormalizedHash(current.Value)
	}
	last, err := s.latest(ctx, envID, kind, id)
	if err != nil {
		return result, err
	}
	result.ExternalDrift = drift(last, current)
	if result.ExternalDrift {
		result.Warnings = append(result.Warnings, "The live resource changed since its latest snapshot")
	}
	if kind == "ssls" && current != nil && !hasSSLKey(current.Value) {
		result.Errors = append(result.Errors, apisix.ErrSSLKeyUnavailable.Error())
	}
	schemaErrors, err := checkSchema(ctx, g, kind, id, candidate)
	if err != nil {
		return result, err
	}
	result.Errors = append(result.Errors, schemaErrors...)
	missing, err := checkDependencies(ctx, g, kind, id, candidate, overlay)
	if err != nil {
		return result, err
	}
	result.Errors = append(result.Errors, missing...)
	result.Valid = len(result.Errors) == 0
	return result, nil
}

func (s *Service) ValidateResource(ctx context.Context, envID, kind, id string, value map[string]any) (Validation, error) {
	g, err := s.client(ctx, envID)
	if err != nil {
		return Validation{}, err
	}
	current, err := s.live(ctx, g, envID, kind, id)
	if err != nil {
		return Validation{}, err
	}
	refs, err := BuildRefs(ctx, g)
	if err != nil {
		return Validation{}, err
	}
	return s.validate(ctx, g, envID, kind, id, preserve(kind, id, value, current), current, refs, nil)
}

// PreviewDelete takes a fresh read without validating the schema of a resource
// that is about to be removed. DeleteResource repeats the checks before writing.
func (s *Service) PreviewDelete(ctx context.Context, envID, kind, id string) (Validation, error) {
	g, err := s.client(ctx, envID)
	if err != nil {
		return Validation{}, err
	}
	current, err := s.live(ctx, g, envID, kind, id)
	if err != nil {
		return Validation{}, err
	}
	if current == nil {
		return Validation{}, apisix.ErrNotFound
	}
	refs, err := BuildRefs(ctx, g)
	if err != nil {
		return Validation{}, err
	}
	latest, err := s.latest(ctx, envID, kind, id)
	if err != nil {
		return Validation{}, err
	}
	return Validation{Valid: true, CurrentMasked: current.Value, CurrentHash: crypto.NormalizedHash(current.Value),
		ExternalDrift: drift(latest, current), ImpactedRefs: refsFor(refs, kind, id)}, nil
}

type Mutation struct {
	ResourceItem ResourceItem           `json:"item"`
	Snapshot     store.ResourceSnapshot `json:"snapshot"`
}

func (s *Service) UpsertResource(ctx context.Context, actor Actor, envID, kind, id string, value map[string]any, summary, expectedHash string) (Mutation, error) {
	return s.upsert(ctx, actor, envID, kind, id, value, summary, expectedHash, "")
}

func (s *Service) upsert(ctx context.Context, actor Actor, envID, kind, id string, value map[string]any, summary, expectedHash, action string) (Mutation, error) {
	gate := s.gate(envID)
	gate.RLock()
	defer gate.RUnlock()
	defer s.lock(envID, kind, id)()
	g, err := s.client(ctx, envID)
	if err != nil {
		return Mutation{}, err
	}
	if err := s.reconcile(ctx, g, envID, kind, id); err != nil {
		return Mutation{}, err
	}
	current, err := s.live(ctx, g, envID, kind, id)
	if err != nil {
		return Mutation{}, err
	}
	candidate := preserve(kind, id, value, current)
	result, err := s.validate(ctx, g, envID, kind, id, candidate, current, nil, nil)
	if err != nil {
		return Mutation{}, err
	}
	if expectedHash != "" && expectedHash != result.CurrentHash {
		return Mutation{}, conflict("HASH_MISMATCH", "The live configuration changed. Revalidate the resource before writing.")
	}
	if !result.Valid {
		return Mutation{}, validationError(result.Errors)
	}
	if action == "" {
		action = "create"
		if current != nil {
			action = "update"
		}
	}
	return s.apply(ctx, g, actor, envID, kind, id, action, summary, "", candidate, current)
}

func (s *Service) DeleteResource(ctx context.Context, actor Actor, envID, kind, id, summary, expectedHash string) (store.ResourceSnapshot, error) {
	defer s.LockEnvironment(envID)()
	defer s.lock(envID, kind, id)()
	g, err := s.client(ctx, envID)
	if err != nil {
		return store.ResourceSnapshot{}, err
	}
	if err := s.reconcile(ctx, g, envID, kind, id); err != nil {
		return store.ResourceSnapshot{}, err
	}
	current, err := s.live(ctx, g, envID, kind, id)
	if err != nil {
		return store.ResourceSnapshot{}, err
	}
	if expectedHash != "" && (current == nil || expectedHash != crypto.NormalizedHash(current.Value)) {
		return store.ResourceSnapshot{}, conflict("HASH_MISMATCH", "The live configuration changed. Revalidate the resource before deleting.")
	}
	if current == nil {
		return store.ResourceSnapshot{}, apisix.ErrNotFound
	}
	refs, err := BuildRefs(ctx, g)
	if err != nil {
		return store.ResourceSnapshot{}, err
	}
	if inbound := refsFor(refs, kind, id); len(inbound) > 0 {
		e := conflict("RESOURCE_REFERENCED", "Resource is still referenced")
		e.References = inbound
		return store.ResourceSnapshot{}, e
	}
	if kind == "ssls" && !hasSSLKey(current.Value) {
		return store.ResourceSnapshot{}, conflict("SSL_KEY_UNAVAILABLE", apisix.ErrSSLKeyUnavailable.Error())
	}
	mutation, err := s.apply(ctx, g, actor, envID, kind, id, "delete", summary, "", current.Value, current)
	return mutation.Snapshot, err
}

func (s *Service) createSnapshot(ctx context.Context, repo *store.Repo, v *store.ResourceSnapshot, value map[string]any) error {
	if err := s.fillSnapshot(v, value); err != nil {
		return err
	}
	return repo.CreateSnapshot(ctx, v)
}

func (s *Service) fillSnapshot(v *store.ResourceSnapshot, value map[string]any) error {
	body, err := json.Marshal(value)
	if err != nil {
		return err
	}
	v.PayloadEnc, err = s.Cipher.Encrypt(body)
	if err != nil {
		return err
	}
	v.PayloadMasked = value
	v.PayloadHash = crypto.NormalizedHash(value)
	v.ResourceName = nameOf(apisix.RawItem{ID: v.ResourceID, Value: value})
	return nil
}

func (s *Service) ListSnapshots(ctx context.Context, envID string, f store.SnapshotFilter) ([]store.ResourceSnapshot, error) {
	items, err := s.Repo.ListSnapshots(ctx, envID, f)
	if err != nil {
		return nil, err
	}
	for i := range items {
		if len(items[i].PayloadEnc) > 0 {
			if plain, err := s.decrypt(items[i]); err == nil {
				items[i].PayloadMasked = plain
			}
		}
	}
	return items, nil
}

func newSnapshot(actor Actor, envID, kind, id, action, status, summary, source string) store.ResourceSnapshot {
	operator := strings.TrimSpace(actor.Name)
	if operator == "" {
		operator = store.CleanLogin(actor.Login)
	}
	return store.ResourceSnapshot{ID: uuid.NewString(), EnvID: envID, ResourceType: kind, ResourceID: id, Action: action, Operator: operator, Status: status, Summary: summary, SourceSnapshotID: source, CreatedAt: time.Now().UTC()}
}

func (s *Service) prepare(ctx context.Context, g apisix.GatewayClient, actor Actor, envID, kind, id, action, summary, source string, candidate map[string]any, current *apisix.RawItem) (store.ResourceSnapshot, store.OperationLog, error) {
	next := newSnapshot(actor, envID, kind, id, action, "pending_reconcile", summary, source)
	mode := "real"
	if mock, ok := g.(interface{ IsMock() bool }); ok && mock.IsMock() {
		mode = "mock"
	}
	actorName := strings.TrimSpace(actor.Name)
	if actorName == "" {
		actorName = store.CleanLogin(actor.Login)
	}
	log := store.OperationLog{GatewayMode: mode, ID: uuid.NewString(), RequestID: actor.RequestID, EnvID: envID, ActorID: actor.ID, ActorLogin: actor.Login, ActorName: actorName, ClientIP: actor.ClientIP, ResourceType: kind, ResourceID: id, Action: action, AfterSnapshotID: next.ID, Result: "pending_reconcile", Summary: summary, CreatedAt: time.Now().UTC()}
	err := s.Repo.Transaction(ctx, func(tx *store.Repo) error {
		if current != nil {
			previous, err := tx.LatestSnapshot(ctx, envID, kind, id)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			if action != "delete" && (err != nil || previous.Status == "deleted" || previous.PayloadHash != crypto.NormalizedHash(current.Value) || action == "rollback") {
				previous = newSnapshot(actor, envID, kind, id, "pre-backup", "success", "Live configuration before "+action, "")
				if err := s.createSnapshot(ctx, tx, &previous, current.Value); err != nil {
					return err
				}
			}
			log.BeforeSnapshotID = previous.ID
		}
		if action == "delete" {
			next.Status = "deleted"
		}
		if err := s.createSnapshot(ctx, tx, &next, candidate); err != nil {
			return err
		}
		log.VersionLabel = store.VersionLabel(next.VersionNo)
		if action == "delete" && log.BeforeSnapshotID == "" {
			log.BeforeSnapshotID = next.ID
		}
		return tx.CreateLog(ctx, log)
	})
	return next, log, err
}

func (s *Service) finish(ctx context.Context, next *store.ResourceSnapshot, log store.OperationLog, current *apisix.RawItem) error {
	if current != nil {
		next.Status = "success"
		if err := s.fillSnapshot(next, current.Value); err != nil {
			return err
		}
	} else {
		next.Status = "deleted"
	}
	log.Result = "success"
	return s.Repo.Transaction(ctx, func(tx *store.Repo) error {
		if err := tx.UpdateSnapshot(ctx, *next); err != nil {
			return err
		}
		return tx.UpdateLog(ctx, log)
	})
}

func (s *Service) apply(ctx context.Context, g apisix.GatewayClient, actor Actor, envID, kind, id, action, summary, source string, candidate map[string]any, current *apisix.RawItem) (Mutation, error) {
	next, log, err := s.prepare(ctx, g, actor, envID, kind, id, action, summary, source, candidate, current)
	if err != nil {
		return Mutation{}, err
	}
	var writeErr error
	if action == "delete" {
		if kind == "credentials" {
			u, cred, _ := strings.Cut(id, "/")
			writeErr = g.DeleteCredential(ctx, u, cred)
		} else {
			writeErr = g.Delete(ctx, kind, id)
		}
	} else if kind == "credentials" {
		u, cred, _ := strings.Cut(id, "/")
		_, writeErr = g.PutCredential(ctx, u, cred, candidate)
	} else {
		_, writeErr = g.Put(ctx, kind, id, candidate)
	}

	// All resource, credential, rollback and import writes converge here.
	// Invalidate even on an indeterminate gateway response.
	s.InvalidateRefs(envID)
	finalCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
	defer cancel()
	if writeErr != nil && !errors.Is(writeErr, apisix.ErrPendingReconcile) && ctx.Err() == nil {
		log.Result = "failed"
		log.AfterSnapshotID = ""
		if log.BeforeSnapshotID == next.ID {
			log.BeforeSnapshotID = ""
		}
		err := s.Repo.Transaction(finalCtx, func(tx *store.Repo) error {
			if err := tx.UpdateLog(finalCtx, log); err != nil {
				return err
			}
			return tx.DeleteSnapshot(finalCtx, envID, next.ID)
		})
		if err != nil {
			return Mutation{}, err
		}
		return Mutation{}, gatewayError(writeErr)
	}
	if writeErr != nil {
		if next.Status == "deleted" {
			next.Status = "pending_reconcile"
			if err := s.Repo.UpdateSnapshot(finalCtx, next); err != nil {
				return Mutation{}, err
			}
		}
		return Mutation{}, apisix.ErrPendingReconcile
	}

	readback, err := g.Get(finalCtx, kind, id)
	if action == "delete" && errors.Is(err, apisix.ErrNotFound) {
		if err := s.finish(finalCtx, &next, log, nil); err != nil {
			return Mutation{}, err
		}
		return Mutation{Snapshot: next}, nil
	}
	if action == "delete" || err != nil {
		if next.Status == "deleted" {
			next.Status = "pending_reconcile"
			if err := s.Repo.UpdateSnapshot(finalCtx, next); err != nil {
				return Mutation{}, err
			}
		}
		return Mutation{}, apisix.ErrPendingReconcile
	}
	if kind == "ssls" && !hasSSLKey(readback.Value) {
		public := apisix.WriteValue(kind, id, candidate)
		delete(public, "key")
		delete(public, "keys")
		if !apisix.CompatibleReadback(public, readback.Value) {
			return Mutation{}, apisix.ErrPendingReconcile
		}
		readback.Value["key"] = candidate["key"]
		if keys, ok := candidate["keys"]; ok {
			readback.Value["keys"] = keys
		}
	}
	if !apisix.CompatibleReadback(apisix.WriteValue(kind, id, candidate), readback.Value) {
		return Mutation{}, apisix.ErrPendingReconcile
	}
	if err := s.finish(finalCtx, &next, log, readback); err != nil {
		return Mutation{}, err
	}
	return Mutation{ResourceItem: dto(kind, *readback, false), Snapshot: next}, nil
}

func (s *Service) reconcile(ctx context.Context, g apisix.GatewayClient, envID, kind, id string) error {
	log, err := s.Repo.PendingLog(ctx, envID, kind, id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	next, err := s.Repo.GetSnapshot(ctx, envID, log.AfterSnapshotID)
	if err != nil {
		return err
	}
	live, err := g.Get(ctx, kind, id)
	if log.Action == "delete" && errors.Is(err, apisix.ErrNotFound) {
		return s.finish(ctx, &next, log, nil)
	}
	if log.Action == "delete" || err != nil {
		return apisix.ErrPendingReconcile
	}
	intended, err := s.decrypt(next)
	if err != nil {
		return err
	}
	// An SSL read hides its private key, so an uncertain write cannot prove
	// key identity by reading public configuration alone.
	if !apisix.MatchesWrite(kind, id, intended, live.Value) {
		return apisix.ErrPendingReconcile
	}
	return s.finish(ctx, &next, log, live)
}

func (s *Service) RestoreMocks(ctx context.Context) error {
	envs, err := s.Repo.ListEnvironments(ctx)
	if err != nil {
		return err
	}
	for _, env := range envs {
		if env.Mode != "mock" {
			continue
		}
		snapshots, err := s.Repo.ConfirmedSnapshots(ctx, env.ID)
		if err != nil {
			return err
		}
		for _, snap := range snapshots {
			var value map[string]any
			if snap.Status != "deleted" {
				value, err = s.decrypt(snap)
				if err != nil {
					return err
				}
			}
			if err := s.Gateways.RestoreMockResource(env, snap.ResourceType, snap.ResourceID, value); err != nil {
				return err
			}
		}
	}
	return nil
}
