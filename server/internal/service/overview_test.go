package service

import (
	"testing"

	"apisix-console/internal/apisix"
)

func TestOverviewIssuesDistinguishesMissingFromUnavailable(t *testing.T) {
	ctx, svc, _ := fixture(t)
	const env = "prod"
	inventory := map[string][]apisix.RawItem{
		"routes": {{ID: "route-drift-sample", Value: map[string]any{
			"name": "Drifted route", "service_id": "missing-service", "upstream_id": "unavailable-upstream",
		}}},
		"services": {},
	}
	pending, err := svc.Repo.GetSnapshot(ctx, env, "snap-p-105")
	if err != nil {
		t.Fatal(err)
	}
	pending.ID, pending.Status, pending.VersionNo = "pending-overview-test", "pending_reconcile", 0
	if err := svc.Repo.CreateSnapshot(ctx, &pending); err != nil {
		t.Fatal(err)
	}
	issues, err := svc.OverviewIssues(ctx, env, inventory)
	if err != nil {
		t.Fatal(err)
	}
	var drifted, broken, needsReview bool
	for _, issue := range issues {
		switch {
		case issue.Kind == "drift" && issue.Resource.ID == "route-drift-sample":
			drifted = true
		case issue.Kind == "pending" && issue.Version == pending.ID:
			needsReview = true
		case issue.Kind == "broken_reference":
			if issue.Target == nil || issue.Target.Type != "services" || issue.Target.ID != "missing-service" {
				t.Fatalf("reference to an unavailable collection was incorrectly reported as missing: %#v", issue)
			}
			broken = true
		}
	}
	if !drifted || !broken || !needsReview {
		t.Fatalf("overview did not include drift, broken reference, and pending reconciliation: %#v", issues)
	}
}
