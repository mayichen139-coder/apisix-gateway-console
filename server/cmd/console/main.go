package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"apisix-console/internal/api"
	"apisix-console/internal/apisix"
	"apisix-console/internal/auth"
	"apisix-console/internal/config"
	"apisix-console/internal/crypto"
	"apisix-console/internal/service"
	"apisix-console/internal/store"
	"apisix-console/webembed"
)

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	cfg := config.Load()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	repo, err := store.Open(cfg.DBPath)
	if err != nil {
		return err
	}
	defer repo.Close()
	cipher, err := crypto.NewCipher(cfg.MasterKey)
	if err != nil {
		return err
	}
	if err := repo.SeedIfEmpty(ctx, cfg, cipher, auth.HashPassword); err != nil {
		return err
	}
	svc := service.New(repo, cipher, apisix.NewFactory(cipher))
	if err := svc.RestoreMocks(ctx); err != nil {
		return err
	}
	sessions := auth.New(cfg.SessionSecret, repo)
	sessions.OIDC = auth.NewOIDCManager(repo, cipher, cfg.PublicURL)
	server := &http.Server{
		Addr: cfg.Addr, Handler: api.New(svc, sessions, webembed.Handler(), api.WithWatermark(cfg.WatermarkEnabled)),
		ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 60 * time.Second,
	}
	done := make(chan error, 1)
	go func() {
		log.Printf("APISIX Gateway Console listening on %s", cfg.Addr)
		done <- server.ListenAndServe()
	}()
	select {
	case err := <-done:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		return server.Shutdown(shutdown)
	}
	return nil
}
