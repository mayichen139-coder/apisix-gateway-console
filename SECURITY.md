# Security Policy

## Security Architecture

APISIX Gateway Console is designed with defense-in-depth for managing production API gateways:

- **Encryption at Rest**: APISIX Admin API keys, OIDC client secrets, and pre-change resource snapshots are encrypted using **AES-256-GCM** before storage in SQLite WAL.
- **Secret Masking**: Sensitive fields (`*_key`, `secret`, `password`, `token`, `tls.client_key`, etc.) are automatically redacted before leaving the backend API and restored losslessly only in memory during authorized edits or rollbacks.
- **Authentication & Sessions**: Local passwords are hashed with **Argon2id**. Session cookies are `HttpOnly`, `SameSite=Lax`, HMAC-SHA256 signed with per-token random `jti`, and revoked server-side on logout or password change. Login endpoints enforce per-IP/account rate limiting.
- **Zero Data-Plane Intrusion**: The console never accesses etcd directly and only communicates over the APISIX Admin API.

## Production Hardening Checklist

1. Set `CONSOLE_SEED_DEMO=false`.
2. Inject strong 32-byte Base64 secrets via `CONSOLE_MASTER_KEY` and `CONSOLE_SESSION_SECRET` (do not rely solely on auto-generated local key files in ephemeral containers).
3. Override `CONSOLE_ADMIN_PASSWORD` before first boot, or rotate the admin password immediately after first sign-in.
4. Place the console behind HTTPS (TLS termination via Nginx / Caddy / Ingress) and restrict Admin API network access to trusted management subnets.

## Reporting a Vulnerability

If you discover a security vulnerability, please **do not** open a public GitHub issue.
Instead, use GitHub **Private Vulnerability Reporting** (Security Advisories) in the repository, or contact the maintainers privately with reproduction steps and impact details. We will acknowledge reports promptly and coordinate a fix prior to public disclosure.
