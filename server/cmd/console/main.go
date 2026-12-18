package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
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
	listEnvs := flag.Bool("list-envs", false, "print configured environments and exit")
	syncDriftEnv := flag.String("sync-drift-env", "", "sync drifted resources in the given environment ID into new baseline snapshots and exit")
	syncDriftTypes := flag.String("sync-drift-types", "", "comma-separated resource types for -sync-drift-env (default: all)")
	syncDriftSummary := flag.String("sync-drift-summary", "", "snapshot summary for -sync-drift-env")
	flag.Parse()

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
	if *listEnvs {
		envs, err := repo.ListEnvironments(ctx)
		if err != nil {
			return err
		}
		for _, env := range envs {
			fmt.Printf("%s\t%s\t%s\t%s\n", env.ID, env.EnvType, env.Mode, env.Name)
		}
		return nil
	}
	if id := strings.TrimSpace(*syncDriftEnv); id != "" {
		var kinds []string
		for _, part := range strings.Split(*syncDriftTypes, ",") {
			if p := strings.TrimSpace(part); p != "" {
				kinds = append(kinds, p)
			}
		}
		who := service.Actor{Login: "system", Name: "系统基线同步", ClientIP: "127.0.0.1", RequestID: "cli-sync-drift"}
		res, err := svc.SyncEnvironmentDrift(ctx, who, id, kinds, *syncDriftSummary)
		if err != nil {
			return err
		}
		out, _ := json.MarshalIndent(res, "", "  ")
		fmt.Println(string(out))
		return nil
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
