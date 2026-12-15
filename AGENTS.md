# RetroTunes (rTunes) — AI Development Rules & Context Router

> **Module Map Rule:** Before creating any new file, helper, or IPC channel, consult [`docs/architecture/MODULE_MAP.md`](docs/architecture/MODULE_MAP.md). Whenever you add, delete, or wire new connections between modules, **update [`docs/architecture/MODULE_MAP.md`](docs/architecture/MODULE_MAP.md)** in the same change.
>
> **Boot Order Rule:** Startup must preserve the 4-phase order (`UI/UX First -> Server Connection -> Database -> Everything Else`). Update [`docs/architecture/BOOT_ORDER_MAP.md`](docs/architecture/BOOT_ORDER_MAP.md) whenever modifying startup flow or background boot timers.

---

## 1. Universal Non-Negotiables
1. **Git Branch Discipline:** Work on the branch tracking `origin/dev`. **Never** commit directly to or merge into `main`. Never commit `*.sqlite*`, `*.db`, `logs/`, `*.log`, `node_modules/`, `dist/`, `dist-electron/`, `.toolchain/`, or `.env*`.
2. **Electron Isolation Rule (Node / Docker / CLI Safety):** Never import `electron` (`app`, `BrowserWindow`, `ipcMain`, `dialog`, `Menu`, `shell`, `safeStorage`) inside shared backend modules (`db/*`, `indexer/*`, `sonicAnalyzer.ts`, `logger.ts`, `cacheTranscoder.ts`, `deviceSync.ts`, `shareManager.ts`, `smartPlaylists.ts`, `storeCatalog.ts`, `storeRequests.ts`, `uploadWizard.ts`, `mediaServer.ts`, `rpc/*`, `server.ts`, `scrobbler.ts`, `settings.ts`, `auth/*`, `egenius/*`, `ai/*`, `api/opensubsonic/*`, `transcoder/*`, `platform/*`, `cli/*`). Always use `electron/runtimeBus.ts`. Direct `electron` imports belong **exclusively** in `electron/main.ts` and `electron/preload.ts`.
3. **Zero Hardcoding:** Never hardcode LAN IPs, NAS hostnames, mount paths, user directories, or API keys in source code. Persist secrets via `secretVault.ts` / `safeStorage` and config in `AppSettings` (`electron/settings.ts`).
4. **MTP / Portable Player First-Class Target:** Portable ePod / MTP / UMS / Rockbox / Y2 players are a core product pillar. Never sideline or bury `Devices` UI, delta `.scrobbler.log` sync, or device safety locks.
5. **Late-2000s Snow Leopard Aqua UI & Brand Purity:** Follow 2009 Mac OS X Aqua & Brushed Metal styling (`src/styles/rtunes.css`). Strictly forbid flat Tailwind dark cards, inline row pill clutter, or legacy trademarked names anywhere in code/UI — always use **RetroTunes**, **rTunes**, **rTunes Store**, and **ePod**.
6. **Mandatory FOSS Credits Rule:** Any commit adding an `npm` package, external CLI sidecar, protocol library, or external API integration must update [`docs/CREDITS.md`](docs/CREDITS.md) and `src/components/AboutCreditsModal.tsx`.
7. **Verification Gate:** Before committing/pushing, verify `npm run typecheck`, `npm run build:server`, `npx vite build`, and `npm run test:smoke` all exit `0`.
8. **Mandatory Structured Logging Rule:** Every new background process, RPC handler, API route, or engine **must** emit structured logs via `electron/logger.ts` with redacted credentials and actionable state transitions, mapped to the 11 consolidated `LogSubsystem` categories (`SYSTEM`, `DB`, `LIBRARY`, `PLAYBACK`, `CACHE`, `TRANSCODE`, `DEVICE_SYNC`, `AUTH_OIDC`, `API`, `IPC`, `INTEGRATIONS`) plus a lowercase `component` sub-tag (e.g., `API` + `opensubsonic`, `LIBRARY` + `sonic`).
9. **Versioning & Release Governance (`main`-Only Version Bumps):**
   - `X.0.0` (Major): Major program changes, full UI overhauls, massive engine overhauls/rewrites, or major new features.
   - `0.X.0` (Minor): New features, major bug fixes, UI/UX changes, smaller engines, or smaller engine rewrites.
   - `0.0.X` (Patch): Hotfixes, patches, and targeted repairs.
   - **Strict Rule:** Version numbers (`package.json`, server version strings, and Git tags) are **NEVER** bumped on `dev` or feature branches — **only** when merging/pushing a verified milestone to `origin main`.

---

## 2. Subsystem Context Routing Table

> **Agent Instruction:** Do **NOT** load all documentation files into context at once. Read **ONLY** the `docs/agent/*.md` file(s) matching the subsystem you are actively modifying.

| Subsystem / Task | Read Before Editing | Key Source Paths |
|---|---|---|
| **Aqua CSS, Preferences, UI Components, Layout** | [`docs/agent/UI_DESIGN_AQUA.md`](docs/agent/UI_DESIGN_AQUA.md) | `src/styles/rtunes.css`, `src/config/preferencesRegistry.ts`, `src/components/PreferencesModal.tsx`, `src/App.tsx` |
| **RBAC Permissions, Vault Crypto, Auth, Scrobbler** | [`docs/agent/RBAC_AND_SECURITY.md`](docs/agent/RBAC_AND_SECURITY.md) | `electron/auth/*`, `electron/settings.ts`, `electron/rpcHandlers.ts`, `electron/scrobbler.ts`, `src/components/UacWorkspaceView.tsx` |
| **SQLite Domains, Indexer, Sonic DNA, Shares, OS Drivers** | [`docs/agent/DATABASE_AND_INDEXER.md`](docs/agent/DATABASE_AND_INDEXER.md) | `electron/db.ts`, `electron/indexer.ts`, `electron/sonicAnalyzer.ts`, `electron/shareManager.ts`, `electron/platform/*` |
| **`eGenius` Studio, AST Engine, Genre Map, AI Playlists** | [`docs/agent/EGENIUS_ENGINE.md`](docs/agent/EGENIUS_ENGINE.md) | `electron/egenius/*`, `electron/ai/*`, `src/components/EGeniusStudioModal.tsx`, `src/components/GenreMapTab.tsx` |
| **App Modes, Headless/Docker Server, CLI, Smoke Suite** | [`docs/agent/RUNTIME_AND_TESTING.md`](docs/agent/RUNTIME_AND_TESTING.md) | `electron/main.ts`, `electron/server.ts`, `electron/cli.ts`, `BOOT_ORDER_MAP.md`, `scripts/smoke-test.mjs` |

---

## 3. Future Architecture Specs

> **Agent Instruction:** Read **ONLY** when modifying `electron/deviceSync.ts`, device onboarding/UI components, or implementing the future ePod protocol rebuild.

| Spec Document | Purpose |
|---|---|
| [`docs/specs/future/EPOD_SYNC_PROTOCOL.md`](docs/specs/future/EPOD_SYNC_PROTOCOL.md) | Unified `rtunes-sync-manifest/v1`, `rtunes-device-feedback/v1`, Zero-Login Desktop-Bridged USB Pairing (3-Mode Companion App), & Portable `.rtunes-device.json` Hardware Presets (`Y2 Reborn`, `Rockbox`, etc.) |
| [`docs/specs/future/UNIFIED_API_V1_AND_SSO.md`](docs/specs/future/UNIFIED_API_V1_AND_SSO.md) | `v1.1+` convergence of Android Companion App & Desktop Remote Client onto `/api/v1/*` + SSO + scoped `rtk_live_...` keys |

---

## 4. Testing & Debug Docs (`docs/testing/`)
- **Automated Suites:** `npm run test:smoke` ([`scripts/smoke-test.mjs`](scripts/smoke-test.mjs)) & `npm run test:full` ([`scripts/full-suite.mjs`](scripts/full-suite.mjs))
- **Test-Sync Prompt & QA:** [`docs/testing/AI_TEST_SYNC_PROMPT.md`](docs/testing/AI_TEST_SYNC_PROMPT.md), [`docs/testing/HUMAN_QA_CHECKLIST.md`](docs/testing/HUMAN_QA_CHECKLIST.md), [`docs/testing/BUG_LOG.md`](docs/testing/BUG_LOG.md)
- **Spec Lifecycle:** Active future specs live in `docs/specs/future/`; implemented specs move to `docs/specs/completed/`.
