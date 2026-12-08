package apisix

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"

	"github.com/santhosh-tekuri/jsonschema/v5"
)

// ValidateJSONSchema deliberately returns only the schema location. Validation
// diagnostics from upstream and the compiler may echo sensitive input values.
func ValidateJSONSchema(schema, value map[string]any) string {
	if len(schema) == 0 {
		return ""
	}
	body, err := json.Marshal(schema)
	if err != nil {
		return "invalid JSON schema"
	}
	const uri = "https://console.invalid/resource.json"
	c := jsonschema.NewCompiler()
	c.LoadURL = func(string) (io.ReadCloser, error) {
		return nil, errors.New("external JSON schema references are disabled")
	}
	if c.AddResource(uri, bytes.NewReader(body)) != nil {
		return "invalid JSON schema"
	}
	compiled, err := c.Compile(uri)
	if err != nil {
		return "unsupported JSON schema"
	}
	if err := compiled.Validate(value); err != nil {
		var v *jsonschema.ValidationError
		if errors.As(err, &v) {
			for len(v.Causes) == 1 {
				v = v.Causes[0]
			}
			return fmt.Sprintf("schema check failed at %s (%s)", location(v.InstanceLocation), location(v.KeywordLocation))
		}
		return "schema check failed"
	}
	return ""
}

func location(path string) string {
	if path == "" {
		return "/"
	}
	return path
}
