package crypto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"regexp"
	"sort"
	"strings"
)

const RedactedPlaceholder = "***REDACTED***"

var sensitiveKeyRE = regexp.MustCompile(`(password|secret|token|authorization|api[_-]?key|^pass$|^cookie$|^keys?$|_(key|passwd|passphrase)$)`)

func isSensitiveKey(parent, key string, value any) bool {
	key = strings.ToLower(key)
	switch strings.ToLower(parent) {
	case "limit-count", "limit-req", "limit-conn":
		if key == "key" {
			s, _ := value.(string)
			return strings.HasPrefix(strings.TrimSpace(s), "-----BEGIN") || strings.HasPrefix(s, "$secret://")
		}
	}
	return sensitiveKeyRE.MatchString(key)
}

type Cipher struct {
	aead cipher.AEAD
}

func NewCipher(key32 []byte) (*Cipher, error) {
	if len(key32) != 32 {
		return nil, errors.New("AES-256-GCM requires a 32-byte master key")
	}
	block, err := aes.NewCipher(key32)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &Cipher{aead: aead}, nil
}

func (c *Cipher) Encrypt(plaintext []byte) ([]byte, error) {
	nonce := make([]byte, c.aead.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, err
	}
	return c.aead.Seal(nonce, nonce, plaintext, nil), nil
}

func (c *Cipher) Decrypt(ciphertext []byte) ([]byte, error) {
	ns := c.aead.NonceSize()
	if len(ciphertext) < ns {
		return nil, errors.New("ciphertext too short")
	}
	nonce, data := ciphertext[:ns], ciphertext[ns:]
	return c.aead.Open(nil, nonce, data, nil)
}

// MaskSecrets returns a deep-copied structure with sensitive string values replaced for UI/Diff display.
func MaskSecrets(v any) any {
	return maskSecrets(v, "")
}

func maskSecrets(v any, parent string) any {
	switch val := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(val))
		for k, child := range val {
			if isSensitiveKey(parent, k, child) && child != nil && child != "" {
				out[k] = RedactedPlaceholder
			} else {
				out[k] = maskSecrets(child, k)
			}
		}
		return out
	case []any:
		out := make([]any, len(val))
		for i, item := range val {
			out[i] = maskSecrets(item, parent)
		}
		return out
	default:
		return v
	}
}

// MergePreservedSecrets copies existing secret values back when the client submits the redacted placeholder
// or leaves a previously-existing sensitive field blank, preventing accidental secret destruction.
func MergePreservedSecrets(incoming, existing any) any {
	return mergePreservedSecrets(incoming, existing, "")
}

func mergePreservedSecrets(incoming, existing any, parent string) any {
	if incomingList, ok := incoming.([]any); ok {
		oldList, _ := existing.([]any)
		out := make([]any, len(incomingList))
		for i, value := range incomingList {
			if i < len(oldList) {
				out[i] = mergePreservedSecrets(value, oldList[i], parent)
			} else {
				out[i] = value
			}
		}
		return out
	}
	inMap, okIn := incoming.(map[string]any)
	exMap, okEx := existing.(map[string]any)
	if !okIn || !okEx {
		return incoming
	}
	out := make(map[string]any, len(inMap))
	for k, v := range inMap {
		if s, ok := v.(string); ok && (isSensitiveKey(parent, k, exMap[k]) ||
			(strings.EqualFold(k, "key") && strings.HasPrefix(s, "***REDACTED"))) {
			if s == "" || s == RedactedPlaceholder || strings.HasPrefix(s, "***REDACTED") {
				if oldVal, exists := exMap[k]; exists {
					out[k] = oldVal
					continue
				}
			}
		}
		if oldChild, exists := exMap[k]; exists {
			out[k] = mergePreservedSecrets(v, oldChild, k)
		} else {
			out[k] = v
		}
	}
	return out
}

// NormalizedHash computes a deterministic SHA-256 hash ignoring APISIX server-maintained fields
// (create_time, update_time) and object key ordering, while preserving array order, explicit false, and nulls.
func NormalizedHash(v any) string {
	cleaned := stripServerMeta(v)
	b, _ := json.Marshal(canonicalize(cleaned))
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func stripServerMeta(v any) any {
	m, ok := v.(map[string]any)
	if !ok {
		return v
	}
	out := make(map[string]any, len(m))
	for k, val := range m {
		if k == "create_time" || k == "update_time" || k == "node_version" {
			continue
		}
		out[k] = val
	}
	return out
}

func canonicalize(v any) any {
	switch val := v.(type) {
	case map[string]any:
		keys := make([]string, 0, len(val))
		for k := range val {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		// Go json.Marshal sorts map keys deterministically, recurse for nested maps/slices
		out := make(map[string]any, len(val))
		for _, k := range keys {
			out[k] = canonicalize(val[k])
		}
		return out
	case []any:
		out := make([]any, len(val))
		for i, item := range val {
			out[i] = canonicalize(item)
		}
		return out
	default:
		return v
	}
}
