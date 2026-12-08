package auth

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestRevokeTokenAuthenticatesSignature(t *testing.T) {
	a := New(make([]byte, 32), nil)
	token := a.Issue("admin")
	other := a.Issue("admin")
	payload, _, _ := strings.Cut(token, ".")
	a.RevokeToken(payload + ".forged")
	if len(a.revoked) != 0 {
		t.Fatal("forged session was recorded as revoked")
	}
	if _, ok := a.verify(token); !ok {
		t.Fatal("valid session was affected by the forged session")
	}
	a.RevokeToken(token)
	if len(a.revoked) != 1 {
		t.Fatal("signed session was not recorded")
	}
	if _, ok := a.verify(token); ok {
		t.Fatal("revoked session was accepted")
	}
	if _, ok := a.verify(other); !ok {
		t.Fatal("revoking one session affected a second session for the same user")
	}
}

func TestSessionWatermarkIncludesLegacyAndSameSecondTokens(t *testing.T) {
	a := New(make([]byte, 32), nil)
	body, err := json.Marshal(claims{UserID: "admin", Expiry: time.Now().Add(SessionTTL).Unix(), ID: "legacy-jti"})
	if err != nil {
		t.Fatal(err)
	}
	payload := urlEncoding.EncodeToString(body)
	legacy := payload + "." + urlEncoding.EncodeToString(a.sign(payload))
	if _, ok := a.verify(legacy); !ok {
		t.Fatal("legacy session is incompatible")
	}
	older, other := a.Issue("admin"), a.Issue("operator")
	a.InvalidateUserSessions("admin")
	for _, token := range []string{older, legacy} {
		if _, ok := a.verify(token); ok {
			t.Error("invalidated session was accepted")
		}
	}
	for _, token := range []string{other, a.Issue("admin")} {
		if _, ok := a.verify(token); !ok {
			t.Error("unaffected or newly issued session was rejected")
		}
	}
}

func TestRevocationCapacityPreservesLogout(t *testing.T) {
	a := New(make([]byte, 32), nil)
	previouslyRevoked := a.Issue("admin")
	current := a.Issue("admin")
	a.RevokeToken(previouslyRevoked)
	expiry := time.Now().Add(SessionTTL).Unix()
	for i := 1; i < maxRevokedSessions; i++ {
		a.revoked[strconv.Itoa(i)] = expiry
	}
	a.RevokeToken(current)
	if len(a.revoked) > maxRevokedSessions {
		t.Fatal("revocation map exceeded its bound")
	}
	for _, token := range []string{previouslyRevoked, current} {
		if _, ok := a.verify(token); ok {
			t.Error("capacity handling reactivated a logged-out session")
		}
	}
	if _, ok := a.verify(a.Issue("admin")); !ok {
		t.Fatal("capacity handling blocked a new session")
	}
}
