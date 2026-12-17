package service

import (
	"context"
	"time"
)

// A pending flight becomes the cached entry on success. Invalidating detaches
// it immediately, so completion of an old scan cannot repopulate the cache.
type referenceFlight struct {
	done    chan struct{}
	expires time.Time
	index   map[resourceKey][]Reference
	err     error
}

func (s *Service) InvalidateRefs(envID string) {
	s.mu.Lock()
	delete(s.refs, envID)
	s.mu.Unlock()
}

func (s *Service) readRefs(ctx context.Context, envID string) (map[resourceKey][]Reference, error) {
	s.mu.Lock()
	f := s.refs[envID]
	if f == nil || (!f.expires.IsZero() && !time.Now().Before(f.expires)) {
		f = &referenceFlight{done: make(chan struct{})}
		s.refs[envID] = f
		go s.scanRefs(context.WithoutCancel(ctx), envID, f)
	}
	s.mu.Unlock()
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-f.done:
		return f.index, f.err
	}
}

func (s *Service) scanRefs(ctx context.Context, envID string, f *referenceFlight) {
	g, err := s.client(ctx, envID)
	if err == nil {
		f.index, err = BuildRefs(ctx, g)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	f.err = err
	if err != nil && s.refs[envID] == f {
		delete(s.refs, envID)
	}
	f.expires = time.Now().Add(15 * time.Second)
	close(f.done)
}
