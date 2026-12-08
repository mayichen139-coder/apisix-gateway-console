package crypto

import (
	"bytes"
	"reflect"
	"testing"
)

func TestAES256GCMRoundTripAndTamperDetection(t *testing.T) {
	cipher, err := NewCipher(bytes.Repeat([]byte{23}, 32))
	if err != nil {
		t.Fatal(err)
	}
	plaintext := []byte(`{"password":"synthetic-value","status":false,"nullable":null}`)
	first, err := cipher.Encrypt(plaintext)
	if err != nil {
		t.Fatal(err)
	}
	second, err := cipher.Encrypt(plaintext)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(first, second) || bytes.Contains(first, plaintext) {
		t.Fatal("expected distinct ciphertext without plaintext")
	}
	got, err := cipher.Decrypt(first)
	if err != nil || !bytes.Equal(got, plaintext) {
		t.Fatalf("round-trip failed: %v", err)
	}
	first[len(first)-1] ^= 1
	if _, err := cipher.Decrypt(first); err == nil {
		t.Fatal("tampered ciphertext decrypted")
	}
	if _, err := NewCipher([]byte("short")); err == nil {
		t.Fatal("short key accepted")
	}
}

func TestMergePreservedSecrets(t *testing.T) {
	original := map[string]any{"plugins": map[string]any{
		"custom-telemetry": map[string]any{"policy_key": "synthetic-policy", "ingest_key": "synthetic-ingest", "public_route": false},
		"example":           map[string]any{"accounts": []any{map[string]any{"token": "synthetic-token"}}},
	}, "keys": []any{"synthetic-private-key"}}
	masked := MaskSecrets(original).(map[string]any)
	config := masked["plugins"].(map[string]any)["custom-telemetry"].(map[string]any)
	if config["policy_key"] != RedactedPlaceholder || config["ingest_key"] != RedactedPlaceholder {
		t.Fatal("secrets were not masked")
	}
	config["ingest_key"] = ""
	got := MergePreservedSecrets(masked, original)
	if !reflect.DeepEqual(got, original) {
		t.Fatalf("preserved value differs: %#v", got)
	}
	config["ingest_key"] = "synthetic-rotated"
	merged := MergePreservedSecrets(masked, original).(map[string]any)
	if merged["plugins"].(map[string]any)["custom-telemetry"].(map[string]any)["ingest_key"] != "synthetic-rotated" {
		t.Fatal("explicit replacement was discarded")
	}
	if original["plugins"].(map[string]any)["custom-telemetry"].(map[string]any)["ingest_key"] != "synthetic-ingest" {
		t.Fatal("original mutated")
	}
}

func TestNormalizedHashPreservesConfigurationSemantics(t *testing.T) {
	before := map[string]any{"update_time": 1, "nodes": []any{"x", "y"}, "enabled": false}
	reordered := map[string]any{"enabled": false, "nodes": []any{"x", "y"}, "update_time": 2}
	if NormalizedHash(before) != NormalizedHash(reordered) {
		t.Fatal("server timestamps changed the hash")
	}
	reordered["nodes"] = []any{"y", "x"}
	if NormalizedHash(before) == NormalizedHash(reordered) {
		t.Fatal("array order did not change the hash")
	}
	reordered["nodes"] = before["nodes"]
	delete(reordered, "enabled")
	if NormalizedHash(before) == NormalizedHash(reordered) {
		t.Fatal("explicit false was treated as absent")
	}
}

func TestResourceSecretRedaction(t *testing.T) {
	const pem = "-----BEGIN PRIVATE KEY-----\nsynthetic"
	fields := []string{"client_key", "PRIVATE_KEY", "ssl_key", "secret_key", "access_key", "api_key", "ingest_key", "policy_key",
		"tls_key", "cert_key", "signing_key", "encryption_key", "pass", "password", "token", "secret", "key",
		"backend_SECRET", "refresh_TOKEN", "db_PASSWORD", "db_PASSWD", "pkcs_PASSPHRASE"}
	tls := map[string]any{"client_cert_id": "client-cert"}
	for _, field := range fields {
		tls[field] = pem
	}
	route := map[string]any{
		"upstream": map[string]any{"tls": tls},
		"plugins": map[string]any{
			"limit-count": map[string]any{"key": "remote_addr", "key_type": "var"},
			"limit-req":   map[string]any{"key": "http_x_client"},
			"limit-conn":  map[string]any{"key": pem},
		},
		"ssls": []any{map[string]any{"key": "synthetic-ssl-key"}},
	}
	masked := MaskSecrets(route).(map[string]any)
	maskedTLS := masked["upstream"].(map[string]any)["tls"].(map[string]any)
	for _, field := range fields {
		if maskedTLS[field] != RedactedPlaceholder {
			t.Errorf("%s was not masked", field)
		}
	}
	plugins := masked["plugins"].(map[string]any)
	count := plugins["limit-count"].(map[string]any)
	if maskedTLS["client_cert_id"] != "client-cert" || count["key"] != "remote_addr" || count["key_type"] != "var" ||
		plugins["limit-req"].(map[string]any)["key"] != "http_x_client" {
		t.Fatal("routing metadata was masked")
	}
	if plugins["limit-conn"].(map[string]any)["key"] != RedactedPlaceholder ||
		masked["ssls"].([]any)[0].(map[string]any)["key"] != RedactedPlaceholder {
		t.Fatal("private key was not masked")
	}
	if !reflect.DeepEqual(MergePreservedSecrets(masked, route), route) {
		t.Fatal("round-tripping masked configuration lost data")
	}
	count["key"] = RedactedPlaceholder // Export or DTO from an earlier console version.
	if !reflect.DeepEqual(MergePreservedSecrets(masked, route), route) {
		t.Fatal("legacy masked limit selector was not preserved")
	}
}
