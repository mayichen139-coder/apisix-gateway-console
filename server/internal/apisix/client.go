package apisix

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"apisix-console/internal/crypto"
	"apisix-console/internal/store"
)

var (
	ErrNotFound           = errors.New("APISIX resource not found")
	ErrPendingReconcile   = errors.New("APISIX write outcome is pending reconciliation")
	ErrPluginInconsistent = errors.New("APISIX endpoints disagree about the plugin schema or availability")
	ErrSSLKeyUnavailable  = errors.New("APISIX did not return a recoverable SSL private key")
)

var schemaNames = map[string]string{
	"routes": "route", "stream_routes": "stream_route", "services": "service", "upstreams": "upstream",
	"protos": "proto", "consumers": "consumer", "credentials": "credential", "consumer_groups": "consumer_group",
	"plugin_configs": "plugin_config", "global_rules": "global_rule", "plugin_metadata": "plugin_metadata", "ssls": "ssl", "secrets": "secret",
}
var ResourceTypes = []string{"routes", "stream_routes", "services", "upstreams", "protos", "consumers", "consumer_groups", "plugin_configs", "global_rules", "plugin_metadata", "ssls", "secrets"}

func IsResource(kind string) bool { return schemaNames[kind] != "" }

func IDOf(kind string, value map[string]any) string {
	if kind == "consumers" {
		return String(value["username"])
	}
	return String(value["id"])
}
func String(v any) string {
	switch value := v.(type) {
	case string:
		return value
	case json.Number:
		return value.String()
	case float64:
		return fmt.Sprint(value)
	}
	return ""
}

var identifier = regexp.MustCompile(`^[a-zA-Z0-9_.@-]+$`)

func ValidID(kind, id string) bool {
	parts := strings.Split(id, "/")
	if kind == "secrets" || kind == "credentials" {
		if len(parts) != 2 {
			return false
		}
	} else if len(parts) != 1 {
		return false
	}
	for _, part := range parts {
		if len(part) > 256 || part == "." || part == ".." || !identifier.MatchString(part) {
			return false
		}
	}
	return true
}

func resourcePath(kind, id string) (string, error) {
	if !IsResource(kind) {
		return "", errors.New("unsupported resource type")
	}
	if id != "" && !ValidID(kind, id) {
		return "", errors.New("invalid APISIX resource ID")
	}
	parts := strings.Split(id, "/")
	if kind == "credentials" {
		return "consumers/" + url.PathEscape(parts[0]) + "/credentials/" + url.PathEscape(parts[1]), nil
	}
	if id == "" {
		return kind, nil
	}
	for i, part := range parts {
		parts[i] = url.PathEscape(part)
	}
	return kind + "/" + strings.Join(parts, "/"), nil
}

type RawItem struct {
	ID    string         `json:"id"`
	Value map[string]any `json:"value"`
}
type EndpointProbe struct {
	URL               string    `json:"url"`
	Alias             string    `json:"alias"`
	Status            string    `json:"status"`
	LatencyMS         int64     `json:"latency_ms"`
	PluginsHash       string    `json:"plugins_hash"`
	HTTPPluginCount   int       `json:"http_plugin_count"`
	StreamPluginCount int       `json:"stream_plugin_count"`
	Error             string    `json:"error"`
	CheckedAt         time.Time `json:"checked_at"`
}
type ProbeResult struct {
	EnvID         string          `json:"env_id"`
	APISIXVersion string          `json:"apisix_version"`
	Consistent    bool            `json:"consistent"`
	Endpoints     []EndpointProbe `json:"endpoints"`
}
type PluginCatalogItem struct {
	Name           string         `json:"name"`
	Subsystem      string         `json:"subsystem"`
	Category       string         `json:"category"`
	Priority       int            `json:"priority"`
	Loaded         bool           `json:"loaded"`
	Custom         bool           `json:"custom"`
	Phases         []string       `json:"phases"`
	Desc           string         `json:"desc"`
	Schema         map[string]any `json:"schema,omitempty"`
	MetadataSchema map[string]any `json:"metadata_schema,omitempty"`
	ConsumerSchema map[string]any `json:"consumer_schema,omitempty"`
	BoundCount     int            `json:"bound_count"`
}
type GatewayClient interface {
	Probe(context.Context) (*ProbeResult, error)
	List(context.Context, string) ([]RawItem, error)
	Get(context.Context, string, string) (*RawItem, error)
	Put(context.Context, string, string, map[string]any) (*RawItem, error)
	Delete(context.Context, string, string) error
	ValidateSchema(context.Context, string, map[string]any) (bool, string, error)
	ListPlugins(context.Context) ([]PluginCatalogItem, error)
	GetSchema(context.Context, string) (map[string]any, error)
	ListCredentials(context.Context, string) ([]RawItem, error)
	PutCredential(context.Context, string, string, map[string]any) (*RawItem, error)
	DeleteCredential(context.Context, string, string) error
}

type Factory struct {
	mu     sync.Mutex
	cipher *crypto.Cipher
	http   *http.Client
	mocks  map[string]*mockClient
	reals  map[string]*realClient
}

func NewFactory(cipher *crypto.Cipher) *Factory {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.MaxIdleConns = 128
	transport.MaxIdleConnsPerHost = 32
	transport.IdleConnTimeout = 90 * time.Second
	return &Factory{
		cipher: cipher,
		http:   &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
		mocks:  map[string]*mockClient{},
		reals:  map[string]*realClient{},
	}
}
func (f *Factory) Client(env store.Environment) (GatewayClient, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if env.Mode == "mock" {
		m := f.mocks[env.ID]
		if m == nil {
			m = newMock(env)
			f.mocks[env.ID] = m
		}
		return &mockClient{env: env, state: m.state}, nil
	}
	if c := f.reals[env.ID]; c != nil && c.env.UpdatedAt.Equal(env.UpdatedAt) {
		return c, nil
	}
	key, err := f.cipher.Decrypt(env.AdminKeyEnc)
	if err != nil {
		return nil, errors.New("could not decrypt APISIX Admin Key")
	}
	c := &realClient{
		env: env, key: string(key), http: f.http,
		cache: map[string]cacheEntry{}, listCache: map[string]listCacheEntry{},
		cacheInflight: map[string]*cacheFlight{}, listInflight: map[string]*listFlight{},
	}
	f.reals[env.ID] = c
	return c, nil
}

func (f *Factory) Forget(envID string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.mocks, envID)
	delete(f.reals, envID)
}

type cacheEntry struct {
	body    []byte
	expires time.Time
}
type listCacheEntry struct {
	items   []RawItem
	expires time.Time
}
type cacheFlight struct {
	done chan struct{}
	body []byte
	err  error
}
type listFlight struct {
	done  chan struct{}
	items []RawItem
	err   error
}
type realClient struct {
	env           store.Environment
	key           string
	http          *http.Client
	mu            sync.Mutex
	cache         map[string]cacheEntry
	listCache     map[string]listCacheEntry
	cacheInflight map[string]*cacheFlight
	listInflight  map[string]*listFlight
	listGen       uint64
}
type upstreamError struct {
	status          int
	emptyCollection bool
	streamDisabled  bool
}

func (e upstreamError) Error() string { return fmt.Sprintf("APISIX returned HTTP %d", e.status) }
func (e upstreamError) Unwrap() error {
	if e.status == 404 {
		return ErrNotFound
	}
	return nil
}

func (c *realClient) request(ctx context.Context, index int, method, path string, payload map[string]any) ([]byte, http.Header, error) {
	timeout := time.Duration(c.env.TimeoutMs) * time.Millisecond
	if timeout <= 0 {
		timeout = 5 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	var body io.Reader
	if payload != nil {
		data, err := json.Marshal(payload)
		if err != nil {
			return nil, nil, err
		}
		body = bytes.NewReader(data)
	}
	base := strings.TrimRight(c.env.Endpoints[index].URL, "/")
	if !strings.HasSuffix(base, "/apisix/admin") {
		base += "/apisix/admin"
	}
	req, err := http.NewRequestWithContext(ctx, method, base+"/"+path, body)
	if err != nil {
		return nil, nil, errors.New("invalid APISIX request URL")
	}
	req.Header.Set("X-API-KEY", c.key)
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, nil, errors.New("APISIX connection failed or timed out")
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		failure := upstreamError{status: resp.StatusCode}
		if resp.StatusCode == 400 || resp.StatusCode == 404 {
			var details struct {
				ErrorCode int    `json:"errorCode"`
				ErrorMsg  string `json:"error_msg"`
			}
			if json.NewDecoder(io.LimitReader(resp.Body, 8192)).Decode(&details) == nil {
				failure.emptyCollection = details.ErrorCode == 100
				failure.streamDisabled = details.ErrorMsg == "stream mode is disabled, can not add stream routes"
			}
		}
		return nil, resp.Header, failure
	}
	const maxResponse = 32 << 20
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxResponse+1))
	if err != nil || len(data) > maxResponse {
		return nil, resp.Header, errors.New("failed to read APISIX response")
	}
	return data, resp.Header, nil
}

func retryable(err error) bool {
	var upstream upstreamError
	return !errors.As(err, &upstream) || upstream.status >= 500
}
func (c *realClient) read(ctx context.Context, method, path string, payload map[string]any) ([]byte, error) {
	var err error = errors.New("no APISIX endpoints configured")
	for i := range c.env.Endpoints {
		var body []byte
		body, _, err = c.request(ctx, i, method, path, payload)
		if err == nil || !retryable(err) {
			return body, err
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
	}
	return nil, err
}

func (c *realClient) cached(ctx context.Context, index int, path string) ([]byte, error) {
	key := fmt.Sprintf("%d:%s", index, path)
	c.mu.Lock()
	if entry, ok := c.cache[key]; ok && time.Now().Before(entry.expires) {
		c.mu.Unlock()
		return entry.body, nil
	}
	if flight, ok := c.cacheInflight[key]; ok {
		c.mu.Unlock()
		select {
		case <-flight.done:
			return flight.body, flight.err
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	flight := &cacheFlight{done: make(chan struct{})}
	c.cacheInflight[key] = flight
	c.mu.Unlock()

	fetchCtx := context.WithoutCancel(ctx)
	var data []byte
	var err error
	if index < 0 {
		data, err = c.read(fetchCtx, http.MethodGet, path, nil)
	} else {
		data, _, err = c.request(fetchCtx, index, http.MethodGet, path, nil)
	}

	c.mu.Lock()
	if err == nil {
		if len(c.cache) >= 256 {
			var oldest string
			var expiry time.Time
			for id, entry := range c.cache {
				if oldest == "" || entry.expires.Before(expiry) {
					oldest, expiry = id, entry.expires
				}
			}
			delete(c.cache, oldest)
		}
		c.cache[key] = cacheEntry{data, time.Now().Add(2 * time.Minute)}
	}
	flight.body, flight.err = data, err
	delete(c.cacheInflight, key)
	close(flight.done)
	c.mu.Unlock()
	if ctx.Err() != nil && err != nil {
		return nil, ctx.Err()
	}
	return data, err
}

func decode(body []byte, out any) error {
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.UseNumber()
	if err := decoder.Decode(out); err != nil {
		return errors.New("invalid APISIX JSON response")
	}
	return nil
}

type wireItem struct {
	Key   string         `json:"key"`
	Value map[string]any `json:"value"`
}

func normalizeItem(kind, id string, item wireItem) (RawItem, error) {
	if item.Value == nil {
		return RawItem{}, errors.New("APISIX returned an empty resource")
	}
	if id == "" {
		id = IDOf(kind, item.Value)
		if kind == "credentials" || kind == "secrets" || id == "" {
			switch kind {
			case "credentials":
				_, parts, ok := strings.Cut(item.Key, "/consumers/")
				username, cred, split := strings.Cut(parts, "/credentials/")
				if ok && split {
					id = username + "/" + cred
				}
			case "secrets":
				if _, suffix, ok := strings.Cut(item.Key, "/secrets/"); ok {
					id = suffix
				}
			default:
				if slash := strings.LastIndex(item.Key, "/"); slash >= 0 {
					id = item.Key[slash+1:]
				}
			}
		}
	}
	if id == "" {
		return RawItem{}, errors.New("APISIX resource is missing an ID")
	}
	return RawItem{id, item.Value}, nil
}

func decodeItem(kind, id string, body []byte) (*RawItem, error) {
	var wire wireItem
	if err := decode(body, &wire); err != nil {
		return nil, err
	}
	item, err := normalizeItem(kind, id, wire)
	return &item, err
}

func (c *realClient) listPath(ctx context.Context, kind, path string, paginate bool) ([]RawItem, error) {
	out := []RawItem{}
	seen := map[string]bool{}
	total := -1
	for page := 1; ; page++ {
		target := path
		if paginate {
			target += fmt.Sprintf("?page=%d&page_size=500", page)
		}
		body, err := c.read(ctx, http.MethodGet, target, nil)
		if err != nil {
			var failure upstreamError
			if page == 1 && errors.As(err, &failure) && (failure.emptyCollection || (kind == "stream_routes" && failure.streamDisabled)) {
				return out, nil
			}
			return nil, err
		}
		var response struct {
			Total *int            `json:"total"`
			List  json.RawMessage `json:"list"`
		}
		if err := decode(body, &response); err != nil {
			return nil, err
		}
		if response.Total == nil {
			return nil, errors.New("APISIX list response is missing total")
		}
		if total == -1 {
			total = *response.Total
		}
		if total != *response.Total {
			return nil, errors.New("APISIX resource list changed during pagination")
		}
		var wires []wireItem
		listBody := bytes.TrimSpace(response.List)
		if len(listBody) > 0 && !bytes.Equal(listBody, []byte("{}")) {
			if err := decode(listBody, &wires); err != nil {
				return nil, err
			}
		}
		for _, wire := range wires {
			item, err := normalizeItem(kind, "", wire)
			if err != nil {
				return nil, err
			}
			if seen[item.ID] {
				return nil, errors.New("APISIX returned duplicate resources during pagination")
			}
			seen[item.ID] = true
			out = append(out, item)
		}
		if len(out) == total {
			return out, nil
		}
		if !paginate || len(wires) == 0 || len(out) > total {
			return nil, errors.New("APISIX returned an incomplete resource list")
		}
	}
}

func (c *realClient) invalidateLists() {
	c.mu.Lock()
	c.listGen++
	clear(c.listCache)
	clear(c.listInflight)
	c.mu.Unlock()
}

// ListFresh bypasses both completed and in-flight reads for authoritative reference scans.
func (c *realClient) ListFresh(ctx context.Context, kind string) ([]RawItem, error) {
	path, err := resourcePath(kind, "")
	if err != nil {
		return nil, err
	}
	return c.listPath(ctx, kind, path, kind != "plugin_metadata")
}

func (c *realClient) List(ctx context.Context, kind string) ([]RawItem, error) {
	if kind == "credentials" {
		return nil, errors.New("credentials require a consumer username")
	}
	c.mu.Lock()
	if entry, ok := c.listCache[kind]; ok && time.Now().Before(entry.expires) {
		out := append([]RawItem(nil), entry.items...)
		c.mu.Unlock()
		return out, nil
	}
	if flight, ok := c.listInflight[kind]; ok {
		c.mu.Unlock()
		select {
		case <-flight.done:
			if flight.err != nil {
				return nil, flight.err
			}
			return append([]RawItem(nil), flight.items...), nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	gen := c.listGen
	flight := &listFlight{done: make(chan struct{})}
	c.listInflight[kind] = flight
	c.mu.Unlock()

	items, err := c.ListFresh(context.WithoutCancel(ctx), kind)

	c.mu.Lock()
	if err == nil && c.listGen == gen {
		c.listCache[kind] = listCacheEntry{items: append([]RawItem(nil), items...), expires: time.Now().Add(15 * time.Second)}
	}
	flight.items, flight.err = items, err
	if c.listInflight[kind] == flight {
		delete(c.listInflight, kind)
	}
	close(flight.done)
	c.mu.Unlock()
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, err
	}
	return items, nil
}
func (c *realClient) Get(ctx context.Context, kind, id string) (*RawItem, error) {
	path, err := resourcePath(kind, id)
	if err != nil {
		return nil, err
	}
	body, err := c.read(ctx, http.MethodGet, path, nil)
	if err != nil {
		return nil, err
	}
	item, err := decodeItem(kind, id, body)
	if err != nil || kind != "ssls" {
		return item, err
	}
	if RecoverableSSLKey(item.Value) {
		return item, nil
	}
	// Single-resource reads intentionally omit this field. Some gateways expose
	// it in the collection. Only accept replayable key formats from the same revision.
	delete(item.Value, "key")
	delete(item.Value, "keys")
	items, err := c.List(ctx, "ssls")
	if err == nil {
		for _, candidate := range items {
			if candidate.ID == id && RecoverableSSLKey(candidate.Value) && SameSSLRevision(item.Value, candidate.Value) {
				item.Value["key"] = candidate.Value["key"]
				if keys, ok := candidate.Value["keys"]; ok {
					item.Value["keys"] = keys
				}
				break
			}
		}
	}
	return item, nil
}

func RecoverableSSLKey(value map[string]any) bool {
	canReplay := func(key any) bool {
		s := String(key)
		return strings.HasPrefix(s, "-----BEGIN ") || strings.HasPrefix(s, "$ENV://") || strings.HasPrefix(s, "$secret://")
	}
	if !canReplay(value["key"]) {
		return false
	}
	if keys, ok := value["keys"].([]any); ok {
		for _, key := range keys {
			if !canReplay(key) {
				return false
			}
		}
	}
	return true
}

func SameSSLRevision(a, b map[string]any) bool {
	if timestamp := String(a["update_time"]); timestamp == "" || timestamp != String(b["update_time"]) {
		return false
	}
	public := func(v map[string]any) map[string]any {
		out := WriteValue("ssls", String(v["id"]), v)
		delete(out, "key")
		delete(out, "keys")
		return out
	}
	return crypto.NormalizedHash(public(a)) == crypto.NormalizedHash(public(b))
}

func WriteValue(kind, id string, value map[string]any) map[string]any {
	out := make(map[string]any, len(value))
	for k, v := range value {
		switch k {
		case "create_time", "update_time", "node_version":
			continue
		}
		out[k] = v
	}
	switch kind {
	case "consumers":
		out["username"] = id
		delete(out, "id")
		delete(out, "credentials")
	case "plugin_metadata":
		delete(out, "id")
	case "secrets":
		delete(out, "manager")
		out["id"] = id
	case "credentials":
		_, cred, _ := strings.Cut(id, "/")
		out["id"] = cred
	default:
		out["id"] = id
	}
	return out
}

func CompatibleReadback(expected, actual map[string]any) bool {
	for k, v := range expected {
		got, ok := actual[k]
		if !ok {
			return false
		}
		switch want := v.(type) {
		case map[string]any:
			if nested, ok := got.(map[string]any); !ok || !CompatibleReadback(want, nested) {
				return false
			}
		default:
			if crypto.NormalizedHash(v) != crypto.NormalizedHash(got) {
				return false
			}
		}
	}
	return true
}

// MatchesWrite confirms the complete writable state after an uncertain write.
// A subset would treat an old object with removed fields as a committed PUT.
func MatchesWrite(kind, id string, expected, actual map[string]any) bool {
	return crypto.NormalizedHash(WriteValue(kind, id, expected)) == crypto.NormalizedHash(WriteValue(kind, id, actual))
}

func (c *realClient) write(ctx context.Context, method, kind, id string, payload map[string]any) (*RawItem, error) {
	path, err := resourcePath(kind, id)
	if err != nil {
		return nil, err
	}
	if len(c.env.Endpoints) == 0 {
		return nil, errors.New("no APISIX endpoints configured")
	}
	body, _, err := c.request(ctx, 0, method, path, payload)
	if err == nil {
		if method == http.MethodDelete {
			return nil, nil
		}
		if item, e := decodeItem(kind, id, body); e == nil {
			return item, nil
		}
		item, err := c.Get(context.WithoutCancel(ctx), kind, id)
		if err != nil {
			return nil, ErrPendingReconcile
		}
		return item, nil
	}
	if !retryable(err) {
		return nil, err
	}
	// Never replay a potentially committed write. Read the exact path on the
	// next reachable endpoint, using a fresh request budget even on disconnect.
	reconcile, cancel := context.WithTimeout(context.WithoutCancel(ctx), max(time.Duration(c.env.TimeoutMs)*time.Millisecond, 5*time.Second))
	defer cancel()
	for offset := 1; offset <= len(c.env.Endpoints); offset++ {
		index := offset % len(c.env.Endpoints)
		data, _, getErr := c.request(reconcile, index, http.MethodGet, path, nil)
		if getErr != nil {
			if method == http.MethodDelete && errors.Is(getErr, ErrNotFound) {
				return nil, nil
			}
			if retryable(getErr) {
				continue
			}
			break
		}
		if method == http.MethodPut {
			item, e := decodeItem(kind, id, data)
			if e == nil && MatchesWrite(kind, id, payload, item.Value) {
				return item, nil
			}
		}
		break
	}
	return nil, ErrPendingReconcile
}
func (c *realClient) Put(ctx context.Context, kind, id string, value map[string]any) (*RawItem, error) {
	defer c.invalidateLists()
	return c.write(ctx, http.MethodPut, kind, id, WriteValue(kind, id, value))
}
func (c *realClient) Delete(ctx context.Context, kind, id string) error {
	defer c.invalidateLists()
	_, err := c.write(ctx, http.MethodDelete, kind, id, nil)
	return err
}
func (c *realClient) ListCredentials(ctx context.Context, username string) ([]RawItem, error) {
	if !ValidID("consumers", username) {
		return nil, errors.New("invalid consumer username")
	}
	items, err := c.listPath(ctx, "credentials", "consumers/"+url.PathEscape(username)+"/credentials", false)
	if errors.Is(err, ErrNotFound) {
		if _, parentErr := c.Get(ctx, "consumers", username); parentErr != nil {
			return nil, parentErr
		}
		return []RawItem{}, nil
	}
	return items, err
}
func (c *realClient) PutCredential(ctx context.Context, u, id string, v map[string]any) (*RawItem, error) {
	return c.Put(ctx, "credentials", u+"/"+id, v)
}
func (c *realClient) DeleteCredential(ctx context.Context, u, id string) error {
	return c.Delete(ctx, "credentials", u+"/"+id)
}

func (c *realClient) ValidateSchema(ctx context.Context, kind string, value map[string]any) (bool, string, error) {
	if !IsResource(kind) {
		return false, "unsupported resource type", nil
	}
	_, err := c.read(ctx, http.MethodPost, "schema/validate/"+kind, value)
	if err == nil {
		return true, "", nil
	}
	var e upstreamError
	if errors.As(err, &e) && (e.status == 400 || e.status == 404 || e.status == 405) {
		// These handlers select their schemas from the URL or plugin catalog.
		if kind == "secrets" || kind == "plugin_metadata" {
			return true, "", nil
		}
		return false, "APISIX schema dry-run rejected the configuration", nil
	}
	return false, "", err
}

func schemaPath(resource string) (string, error) {
	if singular := schemaNames[resource]; singular != "" {
		resource = singular
	}
	parts := strings.Split(resource, "/")
	if len(parts) == 2 && parts[0] == "plugins" && ValidID("routes", parts[1]) {
		return "schema/plugins/" + url.PathEscape(parts[1]), nil
	}
	if !ValidID("routes", resource) {
		return "", errors.New("invalid schema resource")
	}
	return "schema/" + url.PathEscape(resource), nil
}

func (c *realClient) GetSchema(ctx context.Context, resource string) (map[string]any, error) {
	if resource == "secret" || resource == "secrets" {
		return secretSchema(), nil
	}
	if resource == "plugin_metadata" {
		return objectSchema(), nil
	}
	path, err := schemaPath(resource)
	if err != nil {
		return nil, err
	}
	body, err := c.cached(ctx, -1, path)
	if err != nil {
		return nil, err
	}
	var value map[string]any
	err = decode(body, &value)
	return value, err
}

func pluginPath(subsystem string) string {
	if subsystem == "stream" {
		return "plugins?all=true&subsystem=stream"
	}
	return "plugins?all=true"
}

func (c *realClient) pluginList(ctx context.Context, index int, subsystem string, probe bool) ([]PluginCatalogItem, string, error) {
	var body []byte
	var header http.Header
	var err error
	path := pluginPath(subsystem)
	if probe {
		body, header, err = c.request(ctx, index, http.MethodGet, path, nil)
	} else {
		body, err = c.cached(ctx, index, path)
	}
	if err != nil {
		return nil, "", err
	}
	var items map[string]PluginCatalogItem
	if err = decode(body, &items); err != nil {
		var empty []any
		if decode(body, &empty) != nil || len(empty) != 0 {
			return nil, "", err
		}
	}
	out := make([]PluginCatalogItem, 0, len(items))
	known := mockCatalog()
	for name, p := range items {
		p.Name, p.Subsystem, p.Loaded = name, subsystem, true
		p.Phases = []string{}
		for _, m := range known {
			if m.Name == name && m.Subsystem == subsystem {
				p.Category, p.Desc, p.Phases, p.Custom = m.Category, m.Desc, m.Phases, m.Custom
				break
			}
		}
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	version := ""
	if product := header.Get("Server"); strings.HasPrefix(strings.ToLower(product), "apisix/") {
		if parts := strings.Fields(product[len("apisix/"):]); len(parts) > 0 {
			version = parts[0]
		}
	}
	return out, version, nil
}

func (c *realClient) ListPlugins(ctx context.Context) ([]PluginCatalogItem, error) {
	out := []PluginCatalogItem{}
	for _, sub := range []string{"http", "stream"} {
		items, _, err := c.pluginList(ctx, -1, sub, false)
		if err != nil {
			return nil, err
		}
		loaded := map[string]bool{}
		for _, p := range items {
			loaded[p.Name] = true
		}
		out = append(out, items...)
		for _, p := range mockCatalog() {
			if p.Subsystem == sub && !loaded[p.Name] {
				p.Loaded = false
				out = append(out, p)
			}
		}
	}
	return out, nil
}

func canonicalSchema(v any) any {
	switch x := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, val := range x {
			c := canonicalSchema(val)
			if arr, ok := c.([]any); ok && (k == "enum" || k == "required" || k == "anyOf" || k == "oneOf") {
				cp := append([]any(nil), arr...)
				sort.Slice(cp, func(i, j int) bool {
					return crypto.NormalizedHash(cp[i]) < crypto.NormalizedHash(cp[j])
				})
				c = cp
			}
			out[k] = c
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, item := range x {
			out[i] = canonicalSchema(item)
		}
		return out
	default:
		return v
	}
}

func pluginFingerprintItem(p PluginCatalogItem) map[string]any {
	return map[string]any{
		"name":            p.Name,
		"subsystem":       p.Subsystem,
		"priority":        p.Priority,
		"loaded":          p.Loaded,
		"schema":          canonicalSchema(p.Schema),
		"metadata_schema": canonicalSchema(p.MetadataSchema),
		"consumer_schema": canonicalSchema(p.ConsumerSchema),
	}
}

func pluginListHash(items []PluginCatalogItem) string {
	out := make([]any, len(items))
	for i, p := range items {
		out[i] = pluginFingerprintItem(p)
	}
	return crypto.NormalizedHash(out)
}

func (c *realClient) CheckPluginConsistency(ctx context.Context, subsystem string, names map[string]any) error {
	if len(names) == 0 || len(c.env.Endpoints) < 2 {
		return nil
	}
	fingerprints := map[string]string{}
	for i := range c.env.Endpoints {
		plugins, _, err := c.pluginList(ctx, i, subsystem, false)
		if err != nil {
			if retryable(err) {
				continue
			}
			return err
		}
		found := map[string]PluginCatalogItem{}
		for _, p := range plugins {
			found[p.Name] = p
		}
		for name := range names {
			hash := crypto.NormalizedHash(pluginFingerprintItem(found[name]))
			if prior, ok := fingerprints[name]; ok && prior != hash {
				return ErrPluginInconsistent
			}
			fingerprints[name] = hash
		}
	}
	return nil
}

func (c *realClient) Probe(ctx context.Context) (*ProbeResult, error) {
	out := &ProbeResult{EnvID: c.env.ID, APISIXVersion: "3.15.0", Consistent: len(c.env.Endpoints) > 0, Endpoints: make([]EndpointProbe, len(c.env.Endpoints))}
	versions := make([]string, len(c.env.Endpoints))
	var wg sync.WaitGroup
	for i, ep := range c.env.Endpoints {
		wg.Go(func() {
			start := time.Now()
			p := EndpointProbe{URL: ep.URL, Alias: ep.Alias, Status: "ok"}
			httpItems, version, err := c.pluginList(ctx, i, "http", true)
			if err == nil {
				var stream []PluginCatalogItem
				stream, _, err = c.pluginList(ctx, i, "stream", true)
				if err == nil {
					p.HTTPPluginCount, p.StreamPluginCount = len(httpItems), len(stream)
					p.PluginsHash = "sha256:" + pluginListHash(append(httpItems, stream...))
				}
			}
			if err != nil {
				p.Status, p.Error = "error", err.Error()
			}
			p.CheckedAt = time.Now().UTC()
			p.LatencyMS = time.Since(start).Milliseconds()
			versions[i], out.Endpoints[i] = version, p
		})
	}
	wg.Wait()
	baseline := ""
	for i, ep := range out.Endpoints {
		if ep.Status == "error" {
			out.Consistent = false
			continue
		}
		if baseline == "" {
			baseline = ep.PluginsHash
			if versions[i] != "" {
				out.APISIXVersion = versions[i]
			}
		}
		if ep.PluginsHash != baseline || (versions[i] != "" && versions[i] != out.APISIXVersion) {
			out.Consistent = false
		}
	}
	c.mu.Lock()
	clear(c.cache)
	c.mu.Unlock()
	return out, nil
}
