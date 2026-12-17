package service

import (
	"context"
	"sort"

	"apisix-console/internal/apisix"
	"apisix-console/internal/store"
)

type OverviewIssue struct {
	Kind     string     `json:"kind"`
	Resource Reference  `json:"resource"`
	Target   *Reference `json:"target,omitempty"`
	Version  string     `json:"version,omitempty"`
}

// OverviewIssues uses the same inventory as the overview counters. An
// unavailable collection cannot establish that a resource is missing.
func (s *Service) OverviewIssues(ctx context.Context, envID string, inventory map[string][]apisix.RawItem) ([]OverviewIssue, error) {
	issues := []OverviewIssue{}
	live := make(map[string]map[string]bool, len(inventory))
	for kind, items := range inventory {
		live[kind] = make(map[string]bool, len(items))
		for _, item := range items {
			live[kind][item.ID] = true
		}
	}
	for _, kind := range append(append([]string{}, apisix.ResourceTypes...), "credentials") {
		items, available := inventory[kind]
		if !available {
			continue
		}
		heads, err := s.Repo.LatestSnapshotHeads(ctx, envID, kind)
		if err != nil {
			return nil, err
		}
		for _, item := range items {
			resource := Reference{Type: kind, ID: item.ID, Name: nameOf(item)}
			if head, ok := heads[item.ID]; ok && drift(&head, &item) {
				issues = append(issues, OverviewIssue{Kind: "drift", Resource: resource})
			}
			refs := dependencies(kind, item.ID, item.Value)
			for _, target := range orderedDependencies(refs) {
				if ids, available := live[target.kind]; available && !ids[target.id] {
					issues = append(issues, OverviewIssue{
						Kind: "broken_reference", Resource: resource,
						Target: &Reference{Type: target.kind, ID: target.id, Note: refs[target]},
					})
				}
			}
		}
		for id, head := range heads {
			if !live[kind][id] && drift(&head, nil) {
				issues = append(issues, OverviewIssue{Kind: "missing_live", Resource: Reference{Type: kind, ID: id}})
			}
		}
	}
	pending, err := s.Repo.ListSnapshots(ctx, envID, store.SnapshotFilter{Status: "pending_reconcile"})
	if err != nil {
		return nil, err
	}
	for _, snapshot := range pending {
		issues = append(issues, OverviewIssue{Kind: "pending", Version: snapshot.ID, Resource: Reference{
			Type: snapshot.ResourceType, ID: snapshot.ResourceID, Name: snapshot.ResourceName,
		}})
	}
	sort.SliceStable(issues, func(i, j int) bool {
		a, b := issues[i], issues[j]
		if a.Kind != b.Kind {
			return a.Kind < b.Kind
		}
		if a.Resource.Type != b.Resource.Type {
			return a.Resource.Type < b.Resource.Type
		}
		return a.Resource.ID < b.Resource.ID
	})
	return issues, nil
}
