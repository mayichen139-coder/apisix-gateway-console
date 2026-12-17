package webembed

import (
	"embed"
	"io/fs"
	"net/http"
	"path"
	"strings"
)

//go:embed dist
var embedded embed.FS

func Handler() http.Handler {
	dist, err := fs.Sub(embedded, "dist")
	if err != nil {
		panic(err)
	}
	files := http.FileServer(http.FS(dist))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		clean := path.Clean("/" + r.URL.Path)
		if clean != "/" {
			info, err := fs.Stat(dist, strings.TrimPrefix(clean, "/"))
			if err != nil || info.IsDir() {
				if strings.HasPrefix(clean, "/assets/") || (path.Ext(clean) != "" && !strings.Contains(r.Header.Get("Accept"), "text/html")) {
					http.NotFound(w, r)
					return
				}
				r = r.Clone(r.Context())
				r.URL.Path, r.URL.RawPath = "/", ""
			}
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		switch {
		case strings.HasPrefix(clean, "/assets/"):
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		case clean == "/favicon.svg":
			w.Header().Set("Cache-Control", "public, max-age=86400")
		default:
			w.Header().Set("Cache-Control", "no-cache")
		}
		files.ServeHTTP(w, r)
	})
}
