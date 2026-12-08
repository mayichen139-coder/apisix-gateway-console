package config

import (
	"crypto/rand"
	"encoding/base64"
	"log"
	"os"
	"path/filepath"
	"strings"
)

type Config struct {
	Addr             string
	PublicURL        string
	DBPath           string
	MasterKey        []byte
	SessionSecret    []byte
	SeedDemoEnvs     bool
	WatermarkEnabled bool
	DefaultAdminUser string
	DefaultAdminPass string
}

func Load() *Config {
	addr := envOr("CONSOLE_ADDR", ":8080")
	dbPath := envOr("CONSOLE_DB_PATH", "./data/console.db")
	if err := os.MkdirAll(filepath.Dir(dbPath), 0o750); err != nil {
		log.Fatalf("create data dir failed: %v", err)
	}

	masterKey := loadOrGenerateKey("CONSOLE_MASTER_KEY", filepath.Join(filepath.Dir(dbPath), ".master.key"))
	sessionSecret := loadOrGenerateKey("CONSOLE_SESSION_SECRET", filepath.Join(filepath.Dir(dbPath), ".session.key"))

	seedDemo := envOr("CONSOLE_SEED_DEMO", "true") != "false"
	watermarkEnabled := strings.EqualFold(strings.TrimSpace(envOr("CONSOLE_WATERMARK_ENABLED", "false")), "true")
	return &Config{
		Addr:             addr,
		PublicURL:        strings.TrimRight(strings.TrimSpace(os.Getenv("CONSOLE_PUBLIC_URL")), "/"),
		DBPath:           dbPath,
		MasterKey:        masterKey,
		SessionSecret:    sessionSecret,
		SeedDemoEnvs:     seedDemo,
		WatermarkEnabled: watermarkEnabled,
		DefaultAdminUser: envOr("CONSOLE_ADMIN_USER", "admin"),
		DefaultAdminPass: envOr("CONSOLE_ADMIN_PASSWORD", "Admin@123456"),
	}
}

func envOr(k, fallback string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return fallback
}

func loadOrGenerateKey(envKey, fallbackFile string) []byte {
	if raw := os.Getenv(envKey); raw != "" {
		if decoded, err := base64.StdEncoding.DecodeString(raw); err == nil && len(decoded) >= 32 {
			return decoded[:32]
		}
		if len(raw) >= 32 {
			return []byte(raw)[:32]
		}
		log.Fatalf("%s must provide at least 32 bytes", envKey)
	}

	readKey := func() ([]byte, error) {
		data, err := os.ReadFile(fallbackFile)
		if err != nil {
			return nil, err
		}
		key, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(data)))
		if err != nil || len(key) != 32 {
			log.Fatalf("invalid local key file %s", fallbackFile)
		}
		return key, nil
	}
	if key, err := readKey(); err == nil {
		return key
	} else if !os.IsNotExist(err) {
		log.Fatalf("read local key failed: %v", err)
	}

	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		log.Fatalf("generate random key failed: %v", err)
	}
	tmp, err := os.CreateTemp(filepath.Dir(fallbackFile), ".console-key-*")
	if err != nil {
		log.Fatalf("create local key file failed: %v", err)
	}
	defer os.Remove(tmp.Name())
	_, writeErr := tmp.WriteString(base64.StdEncoding.EncodeToString(key))
	closeErr := tmp.Close()
	if writeErr != nil || closeErr != nil {
		log.Fatalf("save local key file failed: %v %v", writeErr, closeErr)
	}
	if err := os.Link(tmp.Name(), fallbackFile); err != nil {
		if os.IsExist(err) {
			if existing, readErr := readKey(); readErr == nil {
				return existing
			}
		}
		log.Fatalf("publish local key file failed: %v", err)
	}
	log.Printf("INFO: generated local key at %s (for production, inject via %s env var)", fallbackFile, envKey)
	return key
}
