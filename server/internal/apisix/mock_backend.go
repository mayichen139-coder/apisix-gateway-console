package apisix

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"apisix-console/internal/crypto"
	"apisix-console/internal/demo"
	"apisix-console/internal/store"
)

type mockState struct {
	mu        sync.RWMutex
	resources map[string]map[string]map[string]any
}
type mockClient struct {
	env   store.Environment
	state *mockState
}

var fixtures = demo.Load()

func (*mockClient) IsMock() bool { return true }

func clone(value map[string]any) map[string]any {
	body, _ := json.Marshal(value)
	var result map[string]any
	_ = decode(body, &result)
	return result
}

func newMock(env store.Environment) *mockClient {
	state := &mockState{resources: map[string]map[string]map[string]any{}}
	for kind, items := range fixtures.Environments[env.ID].Resources {
		state.resources[kind] = map[string]map[string]any{}
		for _, item := range items {
			id := IDOf(kind, item)
			value := clone(item)
			switch kind {
			case "routes":
				delete(value, "externalDrift")
			case "credentials":
				_, value["id"], _ = strings.Cut(id, "/")
			case "plugin_metadata":
				if config, ok := value["config"].(map[string]any); ok {
					config["id"], config["update_time"] = id, value["update_time"]
					value = config
				}
			}
			state.resources[kind][id] = value
		}
	}
	return &mockClient{env, state}
}

func (m *mockClient) Probe(ctx context.Context) (*ProbeResult, error) {
	res := &ProbeResult{EnvID: m.env.ID, APISIXVersion: "3.15.0", Consistent: len(m.env.Endpoints) > 0, Endpoints: []EndpointProbe{}}
	catalog := mockCatalog()
	hash := "sha256:" + crypto.NormalizedHash(catalog)
	var httpCount, streamCount int
	for _, p := range catalog {
		if !p.Loaded {
			continue
		}
		if p.Subsystem == "http" {
			httpCount++
		} else {
			streamCount++
		}
	}
	for i, ep := range m.env.Endpoints {
		var latency int64 = 5
		if seed := fixtures.Environments[m.env.ID].Endpoints; i < len(seed) && seed[i].URL == ep.URL {
			latency = int64(seed[i].LatencyMS)
		}
		res.Endpoints = append(res.Endpoints, EndpointProbe{URL: ep.URL, Alias: ep.Alias, Status: "ok", LatencyMS: latency, PluginsHash: hash, HTTPPluginCount: httpCount, StreamPluginCount: streamCount, CheckedAt: time.Now().UTC()})
	}
	return res, ctx.Err()
}

func (m *mockClient) List(ctx context.Context, kind string) ([]RawItem, error) {
	return m.list(ctx, kind, "")
}
func (m *mockClient) list(ctx context.Context, kind, prefix string) ([]RawItem, error) {
	if !IsResource(kind) {
		return nil, errors.New("unsupported resource type")
	}
	m.state.mu.RLock()
	defer m.state.mu.RUnlock()
	out := []RawItem{}
	for id, item := range m.state.resources[kind] {
		if strings.HasPrefix(id, prefix) {
			out = append(out, RawItem{id, clone(item)})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out, ctx.Err()
}
func (m *mockClient) Get(ctx context.Context, kind, id string) (*RawItem, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	m.state.mu.RLock()
	defer m.state.mu.RUnlock()
	if value := m.state.resources[kind][id]; value != nil {
		return &RawItem{id, clone(value)}, nil
	}
	return nil, ErrNotFound
}
func (m *mockClient) Put(ctx context.Context, kind, id string, payload map[string]any) (*RawItem, error) {
	if !ValidID(kind, id) {
		return nil, errors.New("invalid APISIX resource ID")
	}
	value := WriteValue(kind, id, clone(payload))
	if kind == "plugin_metadata" {
		value["id"] = id
	}
	if valid, msg, err := m.ValidateSchema(ctx, kind, value); !valid || err != nil {
		if err != nil {
			return nil, err
		}
		return nil, fmt.Errorf("mock schema rejected configuration: %s", msg)
	}
	m.state.mu.Lock()
	defer m.state.mu.Unlock()
	if kind == "credentials" {
		user, _, _ := strings.Cut(id, "/")
		if m.state.resources["consumers"][user] == nil {
			return nil, ErrNotFound
		}
	}
	items := m.state.resources[kind]
	if items == nil {
		items = map[string]map[string]any{}
		m.state.resources[kind] = items
	}
	now := time.Now().Unix()
	value["create_time"] = now
	if previous := items[id]; previous != nil && previous["create_time"] != nil {
		value["create_time"] = previous["create_time"]
	}
	value["update_time"] = now
	items[id] = value
	return &RawItem{id, clone(value)}, nil
}
func (m *mockClient) Delete(ctx context.Context, kind, id string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	m.state.mu.Lock()
	defer m.state.mu.Unlock()
	if m.state.resources[kind][id] == nil {
		return ErrNotFound
	}
	delete(m.state.resources[kind], id)
	return nil
}
func (m *mockClient) ListCredentials(ctx context.Context, username string) ([]RawItem, error) {
	if _, err := m.Get(ctx, "consumers", username); err != nil {
		return nil, err
	}
	return m.list(ctx, "credentials", username+"/")
}
func (m *mockClient) PutCredential(ctx context.Context, u, id string, v map[string]any) (*RawItem, error) {
	return m.Put(ctx, "credentials", u+"/"+id, v)
}
func (m *mockClient) DeleteCredential(ctx context.Context, u, id string) error {
	return m.Delete(ctx, "credentials", u+"/"+id)
}

func (m *mockClient) ListPlugins(ctx context.Context) ([]PluginCatalogItem, error) {
	return mockCatalog(), ctx.Err()
}

func mockCatalog() []PluginCatalogItem {
	out := make([]PluginCatalogItem, 0, len(fixtures.Plugins))
	for _, row := range fixtures.Plugins {
		body, _ := json.Marshal(row)
		var p PluginCatalogItem
		_ = json.Unmarshal(body, &p)
		if row["hasMetadataSchema"] == true {
			p.MetadataSchema = objectSchema()
		}
		if row["hasConsumerSchema"] == true {
			switch p.Name {
			case "jwt-auth":
				p.ConsumerSchema = withStrings([]string{"key"}, "key", "secret", "algorithm")
			case "key-auth":
				p.ConsumerSchema = withStrings([]string{"key"}, "key")
			case "basic-auth":
				p.ConsumerSchema = withStrings([]string{"username", "password"}, "username", "password")
			case "hmac-auth":
				p.ConsumerSchema = withStrings([]string{"key_id", "secret_key"}, "key_id", "secret_key")
			}
		}
		out = append(out, p)
	}

	return out
}

func (m *mockClient) GetSchema(ctx context.Context, resource string) (map[string]any, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if name, ok := strings.CutPrefix(resource, "plugins/"); ok {
		for _, p := range mockCatalog() {
			if p.Name == name {
				return p.Schema, nil
			}
		}
		return nil, ErrNotFound
	}
	if schemaNames[resource] == "" {
		for plural, singular := range schemaNames {
			if resource == singular {
				resource = plural
				break
			}
		}
	}
	if !IsResource(resource) {
		return nil, ErrNotFound
	}
	return resourceSchema(resource), nil
}

func (m *mockClient) ValidateSchema(ctx context.Context, kind string, value map[string]any) (bool, string, error) {
	if err := ctx.Err(); err != nil {
		return false, "", err
	}
	if !IsResource(kind) {
		return false, "unsupported resource type", nil
	}
	schema := resourceSchema(kind)
	if kind == "secrets" {
		provider, _, _ := strings.Cut(String(value["id"]), "/")
		schema = providerSchema(provider)
		if schema == nil {
			return false, "unsupported secret provider", nil
		}
	}
	if kind == "routes" || kind == "stream_routes" {
		if apisixTargetMissing(value) {
			return false, "route requires an upstream or service", nil
		}
	}
	if msg := ValidateJSONSchema(schema, value); msg != "" {
		return false, msg, nil
	}
	plugins, _ := value["plugins"].(map[string]any)
	checks := PluginRules(kind, plugins, mockCatalog())
	if len(checks) > 0 {
		return false, strings.Join(checks, "; "), nil
	}
	return true, "", nil
}

func apisixTargetMissing(value map[string]any) bool {
	upstream, _ := value["upstream"].(map[string]any)
	return len(upstream) == 0 && String(value["upstream_id"]) == "" && String(value["service_id"]) == ""
}

func objectSchema() map[string]any { return map[string]any{"type": "object"} }
func withStrings(required []string, fields ...string) map[string]any {
	properties := map[string]any{}
	for _, name := range fields {
		properties[name] = map[string]any{"type": "string", "minLength": 1}
	}
	schema := map[string]any{"type": "object", "properties": properties}
	if len(required) > 0 {
		schema["required"] = required
	}
	return schema
}

func resourceSchema(kind string) map[string]any {
	s := withStrings(nil, "name")
	properties := s["properties"].(map[string]any)
	switch kind {
	case "routes":
		properties["uri"] = map[string]any{"type": "string", "minLength": 1}
		properties["uris"] = map[string]any{"type": "array", "minItems": 1, "items": map[string]any{"type": "string", "minLength": 1}}
		properties["status"] = map[string]any{"enum": []int{0, 1}}
		s["allOf"] = []any{
			map[string]any{"anyOf": requiredAlternatives("uri", "uris")},
			map[string]any{"anyOf": requiredAlternatives("upstream", "upstream_id", "service_id")},
		}
	case "stream_routes":
		s["anyOf"] = requiredAlternatives("upstream", "upstream_id", "service_id")
	case "consumers":
		properties["username"] = map[string]any{"type": "string", "minLength": 1}
		s["required"] = []string{"username"}
	case "credentials", "global_rules", "plugin_configs":
		s["required"] = []string{"plugins"}
	case "protos":
		return withStrings([]string{"content"}, "content")
	case "upstreams":
		s["anyOf"] = requiredAlternatives("nodes", "service_name")
		properties["nodes"] = map[string]any{"type": []string{"array", "object"}}
		properties["type"] = map[string]any{"enum": []string{"roundrobin", "chash", "ewma", "least_conn"}}
	case "ssls":
		return withStrings([]string{"cert", "key"}, "cert", "key")
	case "secrets":
		return secretSchema()
	}
	for _, k := range []string{"upstream", "plugins"} {
		properties[k] = objectSchema()
	}
	for _, k := range []string{"service_id", "upstream_id", "group_id", "plugin_config_id"} {
		properties[k] = map[string]any{"type": []string{"string", "integer"}}
	}
	return s
}

func requiredAlternatives(names ...string) []any {
	out := make([]any, 0, len(names))
	for _, name := range names {
		out = append(out, map[string]any{"required": []string{name}})
	}
	return out
}

func providerSchema(name string) map[string]any {
	switch name {
	case "vault":
		return withStrings([]string{"uri", "prefix", "token"}, "uri", "prefix", "token", "namespace")
	case "aws":
		return withStrings([]string{"access_key_id", "secret_access_key"}, "access_key_id", "secret_access_key", "session_token", "region", "endpoint_url")
	case "gcp":
		s := withStrings(nil, "auth_file")
		s["properties"].(map[string]any)["auth_config"] = withStrings([]string{"client_email", "private_key", "project_id"}, "client_email", "private_key", "project_id", "token_uri", "entries_uri")
		s["oneOf"] = requiredAlternatives("auth_config", "auth_file")
		return s
	}
	return nil
}

func secretSchema() map[string]any {
	return map[string]any{"type": "object", "oneOf": []any{providerSchema("vault"), providerSchema("aws"), providerSchema("gcp")}}
}

// ValidateProvider checks the built-in APISIX 3.15.0 provider schema selected by the secret ID.
func ValidateProvider(id string, value map[string]any) string {
	provider, _, _ := strings.Cut(id, "/")
	s := providerSchema(provider)
	if s == nil {
		return "unsupported secret provider"
	}
	if msg := ValidateJSONSchema(s, value); msg != "" {
		return msg
	}
	for _, field := range []string{"uri", "endpoint_url"} {
		if uri := String(value[field]); uri != "" && !httpURL(uri) {
			return field + " must be an HTTP(S) URL"
		}
	}
	return ""
}

func httpURL(value string) bool {
	u, err := url.Parse(value)
	return err == nil && u.Host != "" && u.User == nil && (u.Scheme == "http" || u.Scheme == "https")
}

func PluginRules(kind string, plugins map[string]any, catalog []PluginCatalogItem) []string {
	subsystem := "http"
	if kind == "stream_routes" {
		subsystem = "stream"
	}
	available := map[string]PluginCatalogItem{}
	for _, p := range catalog {
		if p.Subsystem == subsystem && p.Loaded {
			available[p.Name] = p
		}
	}
	names := make([]string, 0, len(plugins))
	for name := range plugins {
		names = append(names, name)
	}
	sort.Strings(names)
	out := []string{}
	if kind == "credentials" && len(plugins) == 0 {
		out = append(out, "credential requires an authentication plugin")
	}
	for _, name := range names {
		p, ok := available[name]
		if !ok {
			out = append(out, fmt.Sprintf("plugin %s is not loaded in %s", name, subsystem))
			continue
		}
		value, ok := plugins[name].(map[string]any)
		if !ok {
			out = append(out, "plugin "+name+" requires an object")
			continue
		}
		if kind == "consumers" || kind == "credentials" {
			if p.ConsumerSchema == nil {
				out = append(out, "plugin "+name+" has no consumer authentication schema")
				continue
			}
			if msg := ValidateJSONSchema(p.ConsumerSchema, value); msg != "" {
				out = append(out, name+": "+msg)
			}
		} else if msg := ValidateJSONSchema(p.Schema, value); msg != "" {
			out = append(out, name+": "+msg)
		}
		switch name {
		case "cors":
			if value["allow_credential"] == true {
				for _, field := range []string{"allow_origins", "allow_methods", "allow_headers", "expose_headers"} {
					v := String(value[field])
					if (v == "" && field != "expose_headers") || v == "*" {
						out = append(out, "cors "+field+" cannot use * with allow_credential")
					}
				}
			}
		case "forward-auth":
			if !httpURL(String(value["uri"])) {
				out = append(out, "forward-auth uri must be an HTTP(S) URL")
			}
		}
	}
	return out
}

// RestoreMockResource hydrates confirmed console changes after a restart.
func (f *Factory) RestoreMockResource(env store.Environment, kind, id string, value map[string]any) error {
	client, err := f.Client(env)
	if err != nil {
		return err
	}
	mock, ok := client.(*mockClient)
	if !ok {
		return errors.New("only mock environments can be hydrated from snapshots")
	}
	mock.state.mu.Lock()
	defer mock.state.mu.Unlock()
	items := mock.state.resources[kind]
	if items == nil {
		items = map[string]map[string]any{}
		mock.state.resources[kind] = items
	}
	if value == nil {
		delete(items, id)
	} else {
		items[id] = clone(value)
	}
	return nil
}
