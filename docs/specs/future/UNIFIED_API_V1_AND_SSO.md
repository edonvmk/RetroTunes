# Unified `/api/v1/*` & SSO Convergence Spec (v1.1+ Future)

> **Status:** Future Spec (`docs/specs/future/`)  
> **Target Milestone:** `v1.1+`

## Goal
Converge both the future **Android Companion App** and the **Desktop Remote Client** onto a single versioned REST + WebSocket/SSE API surface (`/api/v1/*`) backed by scoped `rtk_live_...` API keys (`electron/auth/apiKeys.ts`) and Authentik OIDC / Local Accounts SSO.

## Key Milestones
1. Consolidate `/rpc` + `/api/sync/*` + `/track` + `/artwork` into versioned `/api/v1/*` endpoints with OpenAPI/JSON schemas.
2. Support short-lived OAuth2 PKCE tokens and long-lived scoped `rtk_live_...` app keys uniformly across `/api/v1/*` and OpenSubsonic `/rest/*`.
3. Enable zero-login desktop-bridged USB pairing (`EPOD_SYNC_PROTOCOL.md`) and mobile companion offline caching against `/api/v1/*`.
