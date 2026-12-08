# OIDC SSO & RBAC Guide

APISIX Gateway Console works out of the box with built-in local accounts (Argon2id + environment-scoped RBAC), and optionally integrates with any standard **OpenID Connect (OIDC)** Identity Provider (Keycloak, Authentik, Okta, Authelia, Dex, etc.).

## Built-In RBAC Roles

| Role | Scope | Permissions |
|---|---|---|
| **Admin** | Global | Manage environments, users, OIDC settings, unmasked exports, and all gateway resources |
| **Operator** | Global or per-environment | Read/write/delete/rollback gateway resources and manage own plugin templates in granted environments |
| **Viewer** | Global or per-environment | Read-only access with all sensitive fields masked; cannot modify resources or export raw secrets |

## Enabling Standard OIDC SSO

### Prerequisites

1. Set `CONSOLE_PUBLIC_URL` to the exact external base URL of the console (e.g., `https://gateway-console.example.com`).
2. Create an OIDC Confidential Client in your Identity Provider with:
   - **Grant Type**: Authorization Code + PKCE (`S256`)
   - **Redirect URI**: `<CONSOLE_PUBLIC_URL>/api/v1/auth/oidc/callback`
   - **Post-Logout Redirect URI** (optional): `<CONSOLE_PUBLIC_URL>/login`
   - **Signing Algorithm**: `RS256` (published via `/.well-known/openid-configuration` & JWKS)

### Configuration in Console UI

1. Sign in as a local **Admin** and open **Settings → Auth & Users** (`/settings/users`).
2. Fill in the OIDC settings:
   - **Enable OIDC SSO**: `On`
   - **Display Name**: e.g., `Company SSO`
   - **Issuer**: exact OIDC issuer URL (without trailing slash)
   - **Client ID** & **Client Secret**: from your OIDC client
   - **Auth Portal URL** *(optional)*: if set, clicking the top-left console logo opens this URL in a new tab
   - Leave **External RBAC Sync URL** and **Machine Client** blank for standard OIDC mode.
3. Click **Test Connectivity** to verify Discovery and JWKS, then click **Save**.

### Role Assignment in Standard OIDC Mode

- First-time OIDC users are automatically provisioned with the safe default role **`Viewer`**.
- An Administrator can promote any OIDC user's global or per-environment role directly in **Settings → Auth & Users**.

## Automatic Break-Glass Fallback

To guarantee gateway accessibility during Identity Provider outages:
- If OIDC discovery health checks fail, the login page automatically switches to local username/password login.
- Administrators can also access `/login?local=1` directly for emergency break-glass login.
- Always keep at least one active local `Admin` account with a strong rotated password.

## Optional: External RBAC Sync Extension

Organizations with a centralized authorization service can optionally configure **External RBAC Sync URL** (`integration_base_url`) plus a `client_credentials` **Machine Client** (`scope=api`). When configured, the console synchronizes user roles, environment permissions (`apisix:env:<envId>:read|write`), and menu permissions (`apisix:menu:*`) from the external runtime session endpoint instead of local user roles.
