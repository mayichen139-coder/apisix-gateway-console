package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"apisix-console/internal/apisix"
	"apisix-console/internal/auth"
	"apisix-console/internal/config"
	"apisix-console/internal/crypto"
	"apisix-console/internal/service"
	"apisix-console/internal/store"
	"apisix-console/webembed"
)

func testAPI(t *testing.T) http.Handler {
	t.Helper()
	app, _ := testAPIWithRepo(t)
	return app
}

func testAPIWithRepo(t *testing.T) (http.Handler, *store.Repo) {
	t.Helper()
	repo, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = repo.Close() })
	key := bytes.Repeat([]byte{42}, 32)
	cipher, err := crypto.NewCipher(key)
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.SeedIfEmpty(context.Background(), &config.Config{SeedDemoEnvs: true}, cipher, auth.HashPassword); err != nil {
		t.Fatal(err)
	}
	return New(service.New(repo, cipher, apisix.NewFactory(cipher)), auth.New(key, repo), webembed.Handler()), repo
}

func call(t *testing.T, app http.Handler, method, path, body, token string, status int) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	app.ServeHTTP(w, req)
	if w.Code != status {
		t.Fatalf("%s %s: got %d, wanted %d. Body: %s", method, path, w.Code, status, w.Body.String())
	}
	if w.Header().Get("X-Request-ID") == "" {
		t.Fatal("request ID missing")
	}
	return w
}

func signIn(t *testing.T, app http.Handler, login, password string) (string, *http.Cookie) {
	t.Helper()
	payload, _ := json.Marshal(map[string]string{"login": login, "password": password})
	res := call(t, app, "POST", "/api/v1/auth/login", string(payload), "", 200)
	var response struct {
		Token string     `json:"token"`
		User  store.User `json:"user"`
	}
	if err := json.Unmarshal(res.Body.Bytes(), &response); err != nil || response.User.Login != login || response.Token == "" || !strings.Contains(response.Token, ".") {
		t.Fatalf("login did not return user and token: %v", err)
	}
	cookies := res.Result().Cookies()
	if len(cookies) != 1 || cookies[0].Name != auth.CookieName || !cookies[0].HttpOnly || cookies[0].SameSite != http.SameSiteLaxMode {
		t.Fatalf("wrong login cookie attributes: %v", cookies)
	}
	return response.Token, cookies[0]
}

func TestLoginAndViewerRBAC(t *testing.T) {
	app := testAPI(t)
	call(t, app, "GET", "/api/v1/auth/me", "", "", 401)
	call(t, app, "POST", "/api/v1/auth/login", `{"login":"admin","password":"wrong"}`, "", 401)
	token, cookie := signIn(t, app, "viewer", "Viewer@123456")
	req := httptest.NewRequest("GET", "/api/v1/auth/me", nil)
	req.AddCookie(cookie)
	w := httptest.NewRecorder()
	app.ServeHTTP(w, req)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"global_role":"Viewer"`) {
		t.Fatalf("cookie authentication failed: %d %s", w.Code, w.Body)
	}
	for _, route := range []struct{ method, path string }{
		{"PUT", "/api/v1/envs/prod/resources/routes/test"},
		{"DELETE", "/api/v1/envs/prod/resources/routes/auth-public-api"},
		{"POST", "/api/v1/envs/prod/snapshots/snap-p-102/rollback"},
		{"PUT", "/api/v1/envs/test/consumers/consumer_orders/credentials/cred-orders-jwt-01"},
		{"POST", "/api/v1/envs/prod/import/execute"},
		{"POST", "/api/v1/templates"},
		{"GET", "/api/v1/users"},
	} {
		call(t, app, route.method, route.path, `{}`, token, 403)
	}
	call(t, app, "GET", "/api/v1/envs/prod/resources/routes", "", ""+token, 200)
	logout := call(t, app, "POST", "/api/v1/auth/logout", "", token, 200).Result().Cookies()
	if len(logout) != 1 || logout[0].MaxAge >= 0 {
		t.Fatal("logout did not clear the cookie")
	}
}

func TestDeleteReferencedUpstreamReturnsConflict(t *testing.T) {
	app := testAPI(t)
	token, _ := signIn(t, app, "operator", "Operator@123456")
	res := call(t, app, "DELETE", "/api/v1/envs/test/resources/upstreams/upstream-orders-app", "", token, 409)
	var conflict struct {
		Code       string
		References []service.Reference
	}
	if err := json.Unmarshal(res.Body.Bytes(), &conflict); err != nil || conflict.Code != "RESOURCE_REFERENCED" {
		t.Fatalf("invalid conflict response: %s", res.Body)
	}
	kinds := map[string]bool{}
	for _, ref := range conflict.References {
		kinds[ref.Type] = true
	}
	if !kinds["routes"] || !kinds["services"] {
		t.Fatalf("missing references: %#v", conflict.References)
	}
	call(t, app, "GET", "/api/v1/envs/test/resources/upstreams/upstream-orders-app", "", token, 200)
}

func TestDemoContractAndResourceMutations(t *testing.T) {
	app := testAPI(t)
	token, _ := signIn(t, app, "admin", "Admin@123456")
	for _, path := range []string{
		"/envs", "/envs/prod/overview", "/envs/test/overview", "/envs/test/plugins", "/envs/test/schema/route",
		"/envs/test/schema/plugins/cors", "/envs/test/logs?action=UPDATE", "/envs/prod/snapshots?status=deleted",
		"/envs/test/consumers/consumer_orders/credentials", "/templates", "/users",
	} {
		call(t, app, "GET", "/api/v1"+path, "", token, 200)
	}
	overview := call(t, app, "GET", "/api/v1/envs/prod/overview", "", token, 200)
	if !strings.Contains(overview.Body.String(), `"loaded_http_plugins":42`) || !strings.Contains(overview.Body.String(), `"loaded_stream_plugins":5`) || !strings.Contains(overview.Body.String(), `"routes":7`) {
		t.Fatalf("demo counts differ: %s", overview.Body)
	}
	probe := call(t, app, "POST", "/api/v1/envs/prod/probe", "", token, 200)
	if !strings.Contains(probe.Body.String(), `"consistent":true`) {
		t.Fatal(probe.Body.String())
	}

	for _, suffix := range []string{"vault/test-gateway-keys", "vault%2Ftest-gateway-keys", "item?id=vault%2Ftest-gateway-keys"} {
		res := call(t, app, "GET", "/api/v1/envs/test/resources/secrets/"+suffix, "", token, 200)
		if !strings.Contains(res.Body.String(), "demo-vault-token-placeholder") {
			t.Fatalf("expected raw secret value, got: %s", res.Body.String())
		}
	}
	secretPath := "/api/v1/envs/test/resources/secrets/item?id=vault%2Fapi-test"
	call(t, app, "PUT", secretPath, `{"value":{"uri":"https://vault.example.test","prefix":"/test","token":"synthetic-api-token"}}`, token, 200)
	call(t, app, "DELETE", secretPath, "", token, 200)

	routePath := "/api/v1/envs/test/resources/routes/api-test"
	payload := `{"value":{"uris":["/console-test/*"],"upstream_id":"upstream-orders-app"}}`
	call(t, app, "PUT", routePath, payload, token, 200)
	call(t, app, "PUT", routePath, `{"value":{"uris":["/changed"],"upstream_id":"upstream-orders-app"},"expected_hash":"stale"}`, token, 409)
	validation := call(t, app, "POST", "/api/v1/envs/test/resources/routes/validate", `{"id":"api-test","value":{"uris":["/invalid"],"upstream_id":"upstream-orders-app","plugins":{"cors":{"allow_origins":"*","allow_credential":true},"ai-proxy":{}}}}`, token, 200)
	if !strings.Contains(validation.Body.String(), `"valid":false`) || !strings.Contains(validation.Body.String(), "not loaded") || !strings.Contains(validation.Body.String(), "allow_credential") {
		t.Fatalf("invalid config accepted: %s", validation.Body)
	}
	deleted := call(t, app, "DELETE", routePath+"?summary=cleanup", "", token, 200)
	var result struct{ Snapshot store.ResourceSnapshot }
	if err := json.Unmarshal(deleted.Body.Bytes(), &result); err != nil || result.Snapshot.Status != "deleted" {
		t.Fatalf("missing delete snapshot: %v %s", err, deleted.Body)
	}
	snapshotPath := "/api/v1/envs/test/snapshots/" + result.Snapshot.ID
	call(t, app, "GET", snapshotPath+"/preview-rollback", "", token, 200)
	call(t, app, "POST", snapshotPath+"/rollback", `{"summary":"restore"}`, token, 200)
	call(t, app, "GET", routePath, "", token, 200)

	credential := "/api/v1/envs/test/consumers/consumer_orders/credentials/api-test-key"
	res := call(t, app, "PUT", credential, `{"value":{"plugins":{"key-auth":{"key":"synthetic-api-key"}}}}`, token, 200)
	if !strings.Contains(res.Body.String(), "synthetic-api-key") {
		t.Fatalf("expected raw credential value, got: %s", res.Body.String())
	}
	call(t, app, "DELETE", credential, "", token, 200)

	bundle := call(t, app, "POST", "/api/v1/envs/test/export", `{"types":["upstreams","services","routes"],"mask_secrets":true}`, token, 200)
	body := `{"bundle":` + bundle.Body.String() + `}`
	call(t, app, "POST", "/api/v1/envs/test/import/preview", body, token, 200)
	execute := call(t, app, "POST", "/api/v1/envs/test/import/execute", body, token, 200)
	if !strings.Contains(execute.Body.String(), `"failed":null`) {
		t.Fatalf("reimporting the masked demo bundle failed: %s", execute.Body)
	}
}

func TestAdministrationAndSPAFallback(t *testing.T) {
	app := testAPI(t)
	token, _ := signIn(t, app, "admin", "Admin@123456")
	u := call(t, app, "POST", "/api/v1/users", `{"login":"test_user","password":"synthetic-user-password","global_role":"Viewer","env_roles":{"test":"Operator"}}`, token, 200)
	var user struct{ User store.User }
	if err := json.Unmarshal(u.Body.Bytes(), &user); err != nil || user.User.ID == "" {
		t.Fatal("user missing from result")
	}
	call(t, app, "PUT", "/api/v1/users/"+user.User.ID, `{"status":"disabled"}`, token, 200)
	call(t, app, "POST", "/api/v1/auth/login", `{"login":"test_user","password":"synthetic-user-password"}`, "", 401)
	created := call(t, app, "POST", "/api/v1/envs", `{"id":"temporary","name":"Temporary","admin_key":"synthetic-admin-key"}`, token, 200)
	if strings.Contains(created.Body.String(), "synthetic-admin-key") {
		t.Fatal("Admin Key leaked")
	}
	call(t, app, "PUT", "/api/v1/envs/temporary", `{"description":"new","admin_key":"***REDACTED***"}`, token, 200)
	call(t, app, "DELETE", "/api/v1/envs/temporary", "", token, 200)
	template := call(t, app, "POST", "/api/v1/templates", `{"name":"Temporary","plugin_name":"key-auth","config":{"key":"synthetic-template-key"}}`, token, 200)
	var tmp struct{ Item store.PluginTemplate }
	if err := json.Unmarshal(template.Body.Bytes(), &tmp); err != nil || tmp.Item.Config["key"] != "synthetic-template-key" {
		t.Fatalf("expected raw template key, got: %v %s", err, template.Body.String())
	}
	call(t, app, "DELETE", "/api/v1/templates/"+tmp.Item.ID, "", token, 200)
	spa := call(t, app, "GET", "/env/test/routes", "", "", 200)
	if !strings.Contains(spa.Body.String(), "APISIX Gateway Console") {
		t.Fatal("embedded SPA fallback missing")
	}
	call(t, app, "GET", "/assets/missing.js", "", "", 404)
	call(t, app, "GET", "/api/v1/unknown", "", token, 404)
	req := httptest.NewRequest("OPTIONS", "/api/v1/auth/login", nil)
	req.Header.Set("Origin", "http://localhost:5173")
	w := httptest.NewRecorder()
	app.ServeHTTP(w, req)
	if w.Code != 204 || w.Header().Get("Access-Control-Allow-Origin") != "http://localhost:5173" {
		t.Fatalf("dev CORS failed: %d %v", w.Code, w.Header())
	}
}

func TestLocalLoginThrottleAndAudit(t *testing.T) {
	app, repo := testAPIWithRepo(t)
	const path = "/api/v1/auth/login"
	failure := `{"login":"operator","password":"wrong"}`
	for range maxLoginFailures - 1 {
		call(t, app, "POST", path, failure, "", 401)
	}
	signIn(t, app, "operator", "Operator@123456")
	for range maxLoginFailures {
		call(t, app, "POST", path, failure, "", 401)
	}
	res := call(t, app, "POST", path, `{"login":"  OPERATOR  ","password":"Operator@123456"}`, "", 429)
	if !strings.Contains(res.Body.String(), `"code":"RATE_LIMITED"`) || res.Header().Get("Retry-After") != "300" {
		t.Fatalf("unexpected rate limit response: %s", res.Body)
	}
	req := httptest.NewRequest("POST", path, strings.NewReader(`{"login":"operator","password":"Operator@123456"}`))
	req.RemoteAddr = "192.0.2.20:30443"
	w := httptest.NewRecorder()
	app.ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatalf("different IP was rate limited: %d", w.Code)
	}
	signIn(t, app, "viewer", "Viewer@123456")
	ctx := context.Background()
	failed, err := repo.ListLogs(ctx, "", "operator", "local_login_failed")
	if err != nil || len(failed) != 2*maxLoginFailures-1 || failed[0].Result != "failed" {
		t.Fatalf("missing failure audit entries: %d %v", len(failed), err)
	}
	success, err := repo.ListLogs(ctx, "", "operator", "local_login")
	if err != nil || len(success) != 2 || success[0].Result != "success" {
		t.Fatalf("missing success audit entries: %d %v", len(success), err)
	}
}

func TestLoginLimiterExpiresFailuresIndividually(t *testing.T) {
	var limiter loginLimiter
	key := loginKey{ip: "192.0.2.20", login: "test"}
	start := time.Now()
	for i := range maxLoginFailures {
		now := start.Add(time.Duration(i) * time.Second)
		if !limiter.begin(key, now) {
			t.Fatal("attempt below the threshold was blocked")
		}
		limiter.finish(key, now, true, false)
	}
	if limiter.begin(key, start.Add(loginWindow-time.Millisecond)) {
		t.Fatal("rate limit expired before the first failure left the window")
	}
	next := start.Add(loginWindow)
	if !limiter.begin(key, next) {
		t.Fatal("expected one available attempt when the first failure expired")
	}
	limiter.finish(key, next, true, false)
	if limiter.begin(key, next) {
		t.Fatal("other failures must stay in the window")
	}
}

func TestCredentialChangesInvalidateExistingSessions(t *testing.T) {
	app := testAPI(t)
	admin, _ := signIn(t, app, "admin", "Admin@123456")
	old, _ := signIn(t, app, "operator", "Operator@123456")
	other, _ := signIn(t, app, "operator", "Operator@123456")
	const user = "/api/v1/users/u-operator"
	const me = "/api/v1/auth/me"
	call(t, app, "PUT", user, `{"password":"synthetic-rotated-password"}`, admin, 200)
	call(t, app, "GET", me, "", old, 401)
	call(t, app, "GET", me, "", other, 401)
	call(t, app, "POST", "/api/v1/auth/login", `{"login":"operator","password":"Operator@123456"}`, "", 401)
	current, _ := signIn(t, app, "operator", "synthetic-rotated-password")
	call(t, app, "GET", me, "", current, 200)
	call(t, app, "PUT", user, `{"status":"disabled"}`, admin, 200)
	call(t, app, "PUT", user, `{"status":"active"}`, admin, 200)
	call(t, app, "GET", me, "", current, 401)
	call(t, app, "GET", me, "", admin, 200)
}

func TestExportMaskOption(t *testing.T) {
	app := testAPI(t)
	admin, _ := signIn(t, app, "admin", "Admin@123456")
	operator, _ := signIn(t, app, "operator", "Operator@123456")
	call(t, app, "PUT", "/api/v1/envs/test/resources/upstreams/test-mtls", `{"value":{"type":"roundrobin","nodes":{"127.0.0.1:8443":1},"tls":{"client_key":"synthetic-export-mtls-key","client_cert":"synthetic-cert"}},"summary":"synthetic"}`, admin, 200)
	for _, tc := range []struct {
		token string
		body  string
		mask  bool
	}{
		{operator, `{"types":["upstreams"]}`, false},
		{operator, `{"types":["upstreams"],"mask_secrets":true}`, true},
		{admin, `{"types":["upstreams"],"mask_secrets":false}`, false},
	} {
		res := call(t, app, "POST", "/api/v1/envs/test/export", tc.body, tc.token, 200)
		var bundle service.Bundle
		if err := json.Unmarshal(res.Body.Bytes(), &bundle); err != nil || bundle.MaskSecrets != tc.mask {
			t.Fatalf("unexpected export mask policy, want mask=%t: %v", tc.mask, err)
		}
		if exposed := strings.Contains(res.Body.String(), "synthetic-export-mtls-key"); exposed == tc.mask {
			t.Fatalf("incorrect export key visibility, masked=%t", tc.mask)
		}
	}
}

func TestTemplateOwnerOrAdminCanDeleteAndAudits(t *testing.T) {
	app, repo := testAPIWithRepo(t)
	admin, _ := signIn(t, app, "admin", "Admin@123456")
	operator, _ := signIn(t, app, "operator", "Operator@123456")
	ctx := context.Background()
	if err := repo.CreateUser(ctx, store.User{ID: "other-operator", Login: "other_operator", DisplayName: "Other",
		PasswordHash: dummyHash, AuthSource: "local", Status: "active", GlobalRole: "Operator"}); err != nil {
		t.Fatal(err)
	}
	// Mint the second operator's session directly to keep the test focused on template authorization.
	other := auth.New(bytes.Repeat([]byte{42}, 32), repo).Issue("other-operator")
	create := func() string {
		t.Helper()
		res := call(t, app, "POST", "/api/v1/templates", `{"name":"Template audit fixture","plugin_name":"cors","config":{}}`, operator, 200)
		var out struct{ Item store.PluginTemplate }
		if err := json.Unmarshal(res.Body.Bytes(), &out); err != nil || out.Item.ID == "" || out.Item.OwnerID != "u-operator" {
			t.Fatalf("invalid template owner or ID: %v", err)
		}
		return out.Item.ID
	}
	owned := create()
	path := "/api/v1/templates/"
	call(t, app, "DELETE", path+owned, "", other, 403)
	call(t, app, "DELETE", path+owned, "", operator, 200)
	override := create()
	call(t, app, "DELETE", path+override, "", admin, 200)
	for id, wantDeleteActor := range map[string]string{owned: "u-operator", override: "u-admin"} {
		for action, wantActor := range map[string]string{"create_template": "u-operator", "delete_template": wantDeleteActor} {
			logs, err := repo.ListLogs(ctx, "", id, action)
			if err != nil || len(logs) != 1 || logs[0].ActorID != wantActor || logs[0].ResourceID != id || logs[0].Result != "success" {
				t.Fatalf("unexpected %s audit logs for %s: %+v %v", action, id, logs, err)
			}
		}
	}
}

func TestLastOperatorMetadataAndAuditLogs(t *testing.T) {
	app, repo := testAPIWithRepo(t)
	ctx := context.Background()
	u, err := repo.UserByLogin(ctx, "operator")
	if err != nil {
		t.Fatal(err)
	}
	u.ExternalUserID = "10086"
	u.DisplayName = "李明"
	if err := repo.UpdateUser(ctx, u); err != nil {
		t.Fatal(err)
	}
	operator, _ := signIn(t, app, "operator", "Operator@123456")

	call(t, app, "PUT", "/api/v1/envs/test/resources/routes/audit-op-route",
		`{"value":{"name":"audit-op-route","uri":"/api/audit-op/*","upstream":{"type":"roundrobin","nodes":{"127.0.0.1:8080":1}}},"summary":"记录最后操作人测试"}`,
		operator, 200)

	// 1. List endpoint returns last_operator_id (external_user_id), last_operator_name, last_operated_at
	listRes := call(t, app, "GET", "/api/v1/envs/test/resources/routes", "", operator, 200)
	var listOut struct {
		Items []service.ResourceItem `json:"items"`
	}
	if err := json.Unmarshal(listRes.Body.Bytes(), &listOut); err != nil {
		t.Fatal(err)
	}
	var found *service.ResourceItem
	for i := range listOut.Items {
		if listOut.Items[i].ID == "audit-op-route" {
			found = &listOut.Items[i]
			break
		}
	}
	if found == nil {
		t.Fatal("created route missing from list")
	}
	if found.LastOperatorID != "10086" || found.LastOperatorName != "李明" || found.LastOperatedAt == nil {
		t.Fatalf("list missing last operator metadata: %+v", found)
	}

	// 2. Detail endpoint returns matching metadata
	detailRes := call(t, app, "GET", "/api/v1/envs/test/resources/routes/audit-op-route", "", operator, 200)
	var detailOut service.ResourceItem
	if err := json.Unmarshal(detailRes.Body.Bytes(), &detailOut); err != nil {
		t.Fatal(err)
	}
	if detailOut.LastOperatorID != "10086" || detailOut.LastOperatorName != "李明" || detailOut.LastOperatedAt == nil {
		t.Fatalf("detail missing last operator metadata: %+v", detailOut)
	}

	// 3. Audit log endpoint returns actor_name & actor_external_id and supports searching by name/external ID
	logRes := call(t, app, "GET", "/api/v1/envs/test/logs?q=10086", "", operator, 200)
	var logOut struct {
		Items []store.OperationLog `json:"items"`
	}
	if err := json.Unmarshal(logRes.Body.Bytes(), &logOut); err != nil {
		t.Fatal(err)
	}
	if len(logOut.Items) == 0 || logOut.Items[0].ActorName != "李明" || logOut.Items[0].ActorExternalID != "10086" {
		t.Fatalf("audit logs missing actor_name/actor_external_id: %+v", logOut.Items)
	}
}

func TestAuthInfoWatermarkToggle(t *testing.T) {
	app, repo := testAPIWithRepo(t)
	res := call(t, app, "GET", "/api/v1/auth/info", "", "", 200)
	if !strings.Contains(res.Body.String(), `"watermark_enabled":false`) {
		t.Fatalf("expected watermark disabled by default, got: %s", res.Body.String())
	}
	key := bytes.Repeat([]byte{42}, 32)
	cipher, err := crypto.NewCipher(key)
	if err != nil {
		t.Fatal(err)
	}
	enabledApp := New(service.New(repo, cipher, apisix.NewFactory(cipher)), auth.New(key, repo), webembed.Handler(), WithWatermark(true))
	res2 := call(t, enabledApp, "GET", "/api/v1/auth/info", "", "", 200)
	if !strings.Contains(res2.Body.String(), `"watermark_enabled":true`) {
		t.Fatalf("expected watermark enabled with option, got: %s", res2.Body.String())
	}
}

func TestPerformanceCompressionCachingAndSlimPlugins(t *testing.T) {
	app := testAPI(t)
	token, _ := signIn(t, app, "admin", "Admin@123456")

	// 1. Default /plugins omits bulky schemas; single-plugin lookup includes schema
	slim := call(t, app, "GET", "/api/v1/envs/test/plugins", "", token, 200)
	if strings.Contains(slim.Body.String(), `"schema":`) {
		t.Fatal("default /plugins response should omit schemas")
	}
	single := call(t, app, "GET", "/api/v1/envs/test/plugins?name=cors&include_schema=1", "", token, 200)
	if !strings.Contains(single.Body.String(), `"name":"cors"`) || !strings.Contains(single.Body.String(), `"schema":`) {
		t.Fatalf("single-plugin schema query failed: %s", single.Body.String())
	}

	// 2. Gzip compression activates when client accepts gzip
	req := httptest.NewRequest("GET", "/api/v1/envs/test/plugins", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept-Encoding", "gzip")
	w := httptest.NewRecorder()
	app.ServeHTTP(w, req)
	if w.Code != 200 || w.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzipped API response, got code=%d encoding=%q", w.Code, w.Header().Get("Content-Encoding"))
	}

	// 3. Index SPA returns no-cache
	idx := call(t, app, "GET", "/", "", "", 200)
	if idx.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("expected index Cache-Control=no-cache, got %q", idx.Header().Get("Cache-Control"))
	}
}

func TestDeleteExpectedHash(t *testing.T) {
	app := testAPI(t)
	token, _ := signIn(t, app, "operator", "Operator@123456")
	const path = "/api/v1/envs/test/resources/routes/delete-version"
	readHash := func() string {
		t.Helper()
		var item service.ResourceItem
		r := call(t, app, "GET", path, "", token, 200)
		if err := json.Unmarshal(r.Body.Bytes(), &item); err != nil || item.Hash == "" {
			t.Fatalf("missing live hash: %v", err)
		}
		return item.Hash
	}
	call(t, app, "PUT", path, `{"value":{"uri":"/first","upstream_id":"upstream-orders-app"}}`, token, 200)
	old := readHash()
	call(t, app, "PUT", path, `{"value":{"uri":"/second","upstream_id":"upstream-orders-app"}}`, token, 200)
	current := readHash()
	for _, input := range []struct{ query, body string }{
		{"?expected_hash=" + old, ""},
		{"", `{"expected_hash":"` + old + `"}`},
	} {
		res := call(t, app, "DELETE", path+input.query, input.body, token, 409)
		if !strings.Contains(res.Body.String(), "HASH_MISMATCH") || readHash() != current {
			t.Fatal("stale delete did not preserve the current version")
		}
	}
	call(t, app, "DELETE", path, `{"summary":"remove","expected_hash":"`+current+`"}`, token, 200)
	call(t, app, "GET", path, "", token, 404)
	call(t, app, "DELETE", path+"?expected_hash="+current, "", token, 409)
	call(t, app, "DELETE", path, "", token, 404)
}

func TestResourcesIncludeRefsOptOutAndDefault(t *testing.T) {
	app := testAPI(t)
	token, _ := signIn(t, app, "viewer", "Viewer@123456")
	const base = "/api/v1/envs/prod/resources/"
	for _, check := range []struct{ path, field string }{
		{"routes", "ref_count"},
		{"routes/auth-public-api", "references"},
	} {
		full := call(t, app, "GET", base+check.path, "", token, 200).Body.String()
		lite := call(t, app, "GET", base+check.path+"?include_refs=0", "", token, 200).Body.String()
		field := `"` + check.field + `":`
		if !strings.Contains(full, field) || strings.Contains(lite, field) || !strings.Contains(lite, `"value":`) {
			t.Fatalf("unexpected %s reference fields", check.path)
		}
	}
}
