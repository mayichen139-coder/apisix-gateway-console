package service

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strings"
	"time"

	"apisix-console/internal/apisix"
	"apisix-console/internal/crypto"
	"apisix-console/internal/store"
	"github.com/google/uuid"
)

type SyncedItem struct {
	ResourceType string `json:"resource_type"`
	ResourceID   string `json:"resource_id"`
	ResourceName string `json:"resource_name"`
	VersionNo    int    `json:"version_no"`
	SnapshotID   string `json:"snapshot_id"`
	Status       string `json:"status"`
}

type SyncDriftResult struct {
	Synced  []SyncedItem `json:"synced"`
	Skipped int          `json:"skipped"`
}

const defaultSyncSummary = "同步 APISIX 线上当前配置为新基线"

func (s *Service) SyncDrift(ctx context.Context, actor Actor, envID, kind, id, summary string) (SyncDriftResult, error) {
	if !apisix.IsResource(kind) || kind == "credentials" {
		return SyncDriftResult{}, &Error{Status: 400, Code: "UNKNOWN_RESOURCE", Message: "Unsupported resource type"}
	}
	if !apisix.ValidID(kind, id) {
		return SyncDriftResult{}, &Error{Status: 400, Code: "INVALID_REQUEST", Message: "Invalid resource ID"}
	}
	defer s.lock(envID, kind, id)()
	g, err := s.client(ctx, envID)
	if err != nil {
		return SyncDriftResult{}, err
	}
	live, err := s.live(ctx, g, envID, kind, id)
	if err != nil {
		return SyncDriftResult{}, err
	}
	latest, err := s.latest(ctx, envID, kind, id)
	if err != nil {
		return SyncDriftResult{}, err
	}
	if !drift(latest, live) {
		return SyncDriftResult{Synced: []SyncedItem{}, Skipped: 1}, nil
	}
	item, err := s.recordBaselineSync(ctx, g, actor, envID, kind, id, summary, latest, live)
	if err != nil {
		return SyncDriftResult{}, err
	}
	s.InvalidateRefs(envID)
	return SyncDriftResult{Synced: []SyncedItem{item}}, nil
}

func (s *Service) SyncEnvironmentDrift(ctx context.Context, actor Actor, envID string, kinds []string, summary string) (SyncDriftResult, error) {
	defer s.LockEnvironment(envID)()
	g, err := s.client(ctx, envID)
	if err != nil {
		return SyncDriftResult{}, err
	}
	targets := kinds
	if len(targets) == 0 {
		targets = apisix.ResourceTypes
	} else {
		filtered := make([]string, 0, len(targets))
		for _, k := range targets {
			if apisix.IsResource(k) && k != "credentials" && !slices.Contains(filtered, k) {
				filtered = append(filtered, k)
			}
		}
		if len(filtered) == 0 {
			return SyncDriftResult{}, &Error{Status: 400, Code: "UNKNOWN_RESOURCE", Message: "No supported resource types specified"}
		}
		targets = filtered
	}
	listFn := g.List
	if fresh, ok := g.(interface {
		ListFresh(context.Context, string) ([]apisix.RawItem, error)
	}); ok {
		listFn = fresh.ListFresh
	}
	result := SyncDriftResult{Synced: []SyncedItem{}}
	for _, kind := range targets {
		raw, err := listFn(ctx, kind)
		if err != nil {
			return SyncDriftResult{}, gatewayError(err)
		}
		heads, err := s.Repo.LatestSnapshotHeads(ctx, envID, kind)
		if err != nil {
			return SyncDriftResult{}, err
		}
		liveByID := make(map[string]apisix.RawItem, len(raw))
		for _, item := range raw {
			liveByID[item.ID] = item
		}
		// 1. Sync live items whose hash/status differs from the latest snapshot.
		for _, item := range raw {
			head, hasHead := heads[item.ID]
			if !hasHead {
				continue
			}
			h := head
			if !drift(&h, &item) {
				result.Skipped++
				continue
			}
			latest, err := s.latest(ctx, envID, kind, item.ID)
			if err != nil {
				return SyncDriftResult{}, err
			}
			if !drift(latest, &item) {
				result.Skipped++
				continue
			}
			liveCopy := item
			synced, err := s.recordBaselineSync(ctx, g, actor, envID, kind, item.ID, summary, latest, &liveCopy)
			if err != nil {
				return SyncDriftResult{}, err
			}
			result.Synced = append(result.Synced, synced)
		}
		// 2. Sync items tracked in snapshots that were deleted externally in APISIX.
		for id, head := range heads {
			if _, exists := liveByID[id]; exists || head.Status == "deleted" {
				continue
			}
			latest, err := s.latest(ctx, envID, kind, id)
			if err != nil {
				return SyncDriftResult{}, err
			}
			if !drift(latest, nil) {
				result.Skipped++
				continue
			}
			synced, err := s.recordBaselineSync(ctx, g, actor, envID, kind, id, summary, latest, nil)
			if err != nil {
				return SyncDriftResult{}, err
			}
			result.Synced = append(result.Synced, synced)
		}
	}
	if len(result.Synced) > 0 {
		s.InvalidateRefs(envID)
	}
	return result, nil
}

func (s *Service) recordBaselineSync(ctx context.Context, g apisix.GatewayClient, actor Actor, envID, kind, id, summary string, latest *store.ResourceSnapshot, live *apisix.RawItem) (SyncedItem, error) {
	note := strings.TrimSpace(summary)
	if note == "" {
		note = defaultSyncSummary
	}
	status := "success"
	var payload map[string]any
	if live != nil {
		payload = live.Value
	} else {
		status = "deleted"
		if latest != nil {
			payload = latest.PayloadMasked
		}
		if payload == nil {
			payload = map[string]any{}
		}
	}
	snap := newSnapshot(actor, envID, kind, id, "sync", status, note, "")
	mode := "real"
	if mock, ok := g.(interface{ IsMock() bool }); ok && mock.IsMock() {
		mode = "mock"
	}
	actorName := strings.TrimSpace(actor.Name)
	if actorName == "" {
		actorName = store.CleanLogin(actor.Login)
	}
	beforeID := ""
	if latest != nil {
		beforeID = latest.ID
	}
	opLog := store.OperationLog{
		GatewayMode:      mode,
		ID:               uuid.NewString(),
		RequestID:        actor.RequestID,
		EnvID:            envID,
		ActorID:          actor.ID,
		ActorLogin:       actor.Login,
		ActorName:        actorName,
		ClientIP:         actor.ClientIP,
		ResourceType:     kind,
		ResourceID:       id,
		Action:           "sync",
		BeforeSnapshotID: beforeID,
		AfterSnapshotID:  snap.ID,
		Result:           "success",
		Summary:          note,
		CreatedAt:        time.Now().UTC(),
	}
	err := s.Repo.Transaction(ctx, func(tx *store.Repo) error {
		if err := s.createSnapshot(ctx, tx, &snap, payload); err != nil {
			return err
		}
		opLog.VersionLabel = store.VersionLabel(snap.VersionNo)
		if err := tx.CreateLog(ctx, opLog); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		return nil
	})
	if err != nil {
		return SyncedItem{}, err
	}
	// Sanity verification: payload hash matches live value when present.
	if live != nil && snap.PayloadHash != crypto.NormalizedHash(live.Value) {
		return SyncedItem{}, errors.New("baseline snapshot hash mismatch")
	}
	return SyncedItem{
		ResourceType: kind,
		ResourceID:   id,
		ResourceName: snap.ResourceName,
		VersionNo:    snap.VersionNo,
		SnapshotID:   snap.ID,
		Status:       snap.Status,
	}, nil
}
