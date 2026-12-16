package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"

	"apisix-console/internal/apisix"
	"apisix-console/internal/crypto"
	"apisix-console/internal/store"
)

type RollbackCheck struct {
	Key     string `json:"key"`
	Status  string `json:"status"`
	Title   string `json:"title"`
	Message string `json:"message"`
}
type RollbackPreview struct {
	Snapshot          store.ResourceSnapshot `json:"snapshot"`
	CanRestore        bool                   `json:"can_restore"`
	IsDeletedResource bool                   `json:"is_deleted_resource"`
	LiveMasked        map[string]any         `json:"live_masked"`
	LiveHash          string                 `json:"live_hash"`
	ExternalDrift     bool                   `json:"external_drift"`
	Checks            []RollbackCheck        `json:"checks"`
}

func (s *Service) decrypt(snapshot store.ResourceSnapshot) (map[string]any, error) {
	body, err := s.Cipher.Decrypt(snapshot.PayloadEnc)
	if err != nil {
		return nil, errors.New("Snapshot cannot be authenticated or decrypted")
	}
	var value map[string]any
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.UseNumber()
	if err := decoder.Decode(&value); err != nil || value == nil || crypto.NormalizedHash(value) != snapshot.PayloadHash {
		return nil, errors.New("Snapshot payload failed its integrity check")
	}
	return value, nil
}

func (s *Service) PreviewRollback(ctx context.Context, envID, snapID string) (RollbackPreview, error) {
	snapshot, err := s.Repo.GetSnapshot(ctx, envID, snapID)
	if err != nil {
		return RollbackPreview{}, err
	}
	g, err := s.client(ctx, envID)
	if err != nil {
		return RollbackPreview{}, err
	}
	preview, _, _ := s.preview(ctx, g, snapshot)
	return preview, nil
}

func (s *Service) preview(ctx context.Context, g apisix.GatewayClient, snapshot store.ResourceSnapshot) (RollbackPreview, map[string]any, *apisix.RawItem) {
	envID, kind, id := snapshot.EnvID, snapshot.ResourceType, snapshot.ResourceID
	preview := RollbackPreview{Snapshot: snapshot, CanRestore: true}
	add := func(key, status, title, message string) {
		preview.Checks = append(preview.Checks, RollbackCheck{key, status, title, message})
		if status == "error" {
			preview.CanRestore = false
		}
	}
	current, liveErr := s.live(ctx, g, envID, kind, id)
	last, historyErr := s.latest(ctx, envID, kind, id)
	if liveErr == nil {
		preview.IsDeletedResource = current == nil
		if current != nil {
			preview.LiveMasked = current.Value
			preview.LiveHash = crypto.NormalizedHash(current.Value)
		}
	}
	if liveErr == nil && historyErr == nil {
		preview.ExternalDrift = drift(last, current)
	}
	switch {
	case snapshot.Status == "pending_reconcile":
		add("live_reread", "error", "1. 线上重读", "Snapshot contains a write awaiting reconciliation")
	case liveErr != nil || historyErr != nil:
		add("live_reread", "error", "1. 线上重读", "Could not verify the current resource and its latest snapshot")
	case current != nil && snapshot.Status == "deleted":
		add("live_reread", "error", "1. 线上重读", "A live resource already occupies the deleted resource’s ID")
	case kind == "ssls" && current != nil && !hasSSLKey(current.Value):
		add("live_reread", "error", "1. 线上重读", apisix.ErrSSLKeyUnavailable.Error())
	case preview.ExternalDrift:
		add("live_reread", "warn", "1. 线上重读", "The live state differs from the latest snapshot")
	case current == nil:
		add("live_reread", "ok", "1. 线上重读", "APISIX returned 404. Recovery will use the original ID")
	default:
		add("live_reread", "ok", "1. 线上重读", "Live resource read successfully")
	}
	value, decryptErr := s.decrypt(snapshot)
	if decryptErr != nil {
		add("dependencies", "error", "2. 关联依赖", "Dependencies could not be checked because the snapshot is unreadable")
		add("schema_dryrun", "error", "3. Schema Dry-Run", "Schema validation requires a readable snapshot")
		add("secret_integrity", "error", "4. 敏感字段无损还原", decryptErr.Error())
		return preview, nil, current
	}
	preview.Snapshot.PayloadMasked = value
	candidate := apisix.WriteValue(kind, id, value)
	missing, err := checkDependencies(ctx, g, kind, id, candidate, nil)
	if err != nil {
		missing = append(missing, err.Error())
	}
	if len(missing) > 0 {
		add("dependencies", "error", "2. 关联依赖", joinMessages(missing))
	} else {
		add("dependencies", "ok", "2. 关联依赖", "All referenced resources exist")
	}
	problems, err := checkSchema(ctx, g, kind, id, candidate)
	if err != nil {
		problems = append(problems, err.Error())
	}
	if len(problems) > 0 {
		add("schema_dryrun", "error", "3. Schema Dry-Run", joinMessages(problems))
	} else {
		add("schema_dryrun", "ok", "3. Schema Dry-Run", "Current schemas and plugin availability passed")
	}
	if unresolved(value) {
		add("secret_integrity", "error", "4. 敏感字段无损还原", "The snapshot contains an unresolved redaction")
	} else {
		add("secret_integrity", "ok", "4. 敏感字段无损还原", "AES-256-GCM authenticated and decrypted the original configuration in memory")
	}
	return preview, candidate, current
}

func (s *Service) ExecuteRollback(ctx context.Context, actor Actor, envID, snapID, summary, expectedHash string) (store.ResourceSnapshot, error) {
	gate := s.gate(envID)
	gate.RLock()
	defer gate.RUnlock()
	snapshot, err := s.Repo.GetSnapshot(ctx, envID, snapID)
	if err != nil {
		return store.ResourceSnapshot{}, err
	}
	kind, id := snapshot.ResourceType, snapshot.ResourceID
	defer s.lock(envID, kind, id)()
	g, err := s.client(ctx, envID)
	if err != nil {
		return store.ResourceSnapshot{}, err
	}
	if err := s.reconcile(ctx, g, envID, kind, id); err != nil {
		return store.ResourceSnapshot{}, err
	}
	snapshot, err = s.Repo.GetSnapshot(ctx, envID, snapID)
	if err != nil {
		return store.ResourceSnapshot{}, err
	}
	preview, candidate, current := s.preview(ctx, g, snapshot)
	if expectedHash != "" && expectedHash != preview.LiveHash {
		return store.ResourceSnapshot{}, conflict("HASH_MISMATCH", "The live configuration changed. Preview the rollback again.")
	}
	if !preview.CanRestore {
		e := conflict("ROLLBACK_BLOCKED", "Rollback checks failed")
		for _, check := range preview.Checks {
			if check.Status == "error" {
				e.Details = append(e.Details, check.Message)
			}
		}
		return store.ResourceSnapshot{}, e
	}
	result, err := s.apply(ctx, g, actor, envID, kind, id, "rollback", summary, snapID, candidate, current)
	return result.Snapshot, err
}
