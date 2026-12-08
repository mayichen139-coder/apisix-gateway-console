// Package demo exposes the anonymized prototype fixtures used by the mock gateway.
package demo

import (
	_ "embed"
	"encoding/json"
)

//go:embed baseline.json
var baseline []byte

type Endpoint struct {
	URL       string `json:"url"`
	Alias     string `json:"alias"`
	LatencyMS int    `json:"latency_ms"`
}

type Environment struct {
	Name        string
	Description string
	Endpoints   []Endpoint
	Resources   map[string][]map[string]any
	Snapshots   []struct {
		ID           string
		ResourceType string `json:"resource_type"`
		ResourceID   string `json:"resource_id"`
		ResourceName string `json:"resource_name"`
		VersionNo    int    `json:"version_no"`
		Action       string
		Operator     string
		CreatedAt    string `json:"created_at"`
		Status       string
		Summary      string
		Payload      map[string]any
	}
	Logs []struct {
		ID, Time, Operator, IP, Action, Version, Result, Note string
		ResourceType                                          string `json:"resource_type"`
		ResourceID                                            string `json:"resource_id"`
	}
}

type Dataset struct {
	Environments map[string]Environment
	Plugins      []map[string]any
	Templates    []struct {
		ID, Name, Plugin, Desc string
		Config                 map[string]any
	}
}

func Load() Dataset {
	var data Dataset
	if err := json.Unmarshal(baseline, &data); err != nil {
		panic(err)
	}
	return data
}
