# Runtime Profiles, Docker Deployment, Logging, & Automated Smoke Testing

> **Context:** Read this doc when modifying `electron/main.ts`, `electron/server.ts`, `electron/cli.ts`, `electron/runtimeBus.ts`, `BOOT_ORDER_MAP.md`, `Dockerfile`, or `scripts/smoke-test.mjs`.

---

## 1. Four Runtime Profiles (`resolveAppMode` in `electron/settings.ts`)
1. **`client` (`standalone` vs `remote-client`):** Electron Desktop App in either standalone local mode (`clientSource = 'local'`) or companion client mode (`clientSource = 'remote'`) syncing delta metadata over HTTP from an `rTunes-Server`.
2. **`desktop-server`:** Electron Desktop App hosting a local LAN HTTP + Web UI + `/rpc` + `/events` server (`lanServerPort`, `desktopServerWebUiEnabled`).
3. **`headless-client`:** Background local client daemon serving Web UI on `127.0.0.1` (`--headless-client [--host <127.0.0.1>] [--port <3000>] [--no-web-ui]`, `RTUNES_MODE=headless-client`, `RTUNES_SERVER_URL=<url>`).
4. **`headless-server`:** Authoritative Docker / NAS daemon (`DOCKER_CONTAINER=true` / `--headless-server`, `HOST=0.0.0.0`, `PORT=3000`, `RTUNES_DATA_DIR=/config`, `RTUNES_MEDIA_DIR=/media`, locks profile switcher UI).

---

## 2. Boot Order & Code Minimalism Contracts
- **Strict 4-Phase Boot Order:** Preserve `UI/UX First -> Server Connection -> Database -> Everything Else` per [`docs/architecture/BOOT_ORDER_MAP.md`](../architecture/BOOT_ORDER_MAP.md). Update `docs/architecture/BOOT_ORDER_MAP.md` whenever changing startup flow, background watchers, or renderer mount loading.
- **Structured Logging (`electron/logger.ts`):** All background workers must emit structured logs using the canonical `LogSubsystem` categories (`SYSTEM`, `DB`, `LIBRARY`, `PLAYBACK`, `CACHE`, `TRANSCODE`, `DEVICE_SYNC`, `AUTH_OIDC`, `API`, `IPC`, `INTEGRATIONS`) plus lowercase `component` sub-tags (`scanner`, `hydration`, `sonic`, `egenius`, `store_arr`, `listenbrainz`, `lrclib`, `opensubsonic`, `import`, `ai`) compatible with `DiagnosticsModal.tsx` (`> Logs`) and JSON export.
- **Code Minimalism:** Avoid speculative abstractions/classes for single implementations, prefer early returns (shallow nesting <= 2), trust internal TypeScript contracts (validate only at external I/O boundaries), and never duplicate logic across backend modules or UI cards.

---

## 3. CLI (`electron/cli.ts`) & Verification Gate (`scripts/smoke-test.mjs`)
- **CLI Usage (uses Electron Node ABI cleanly):**
  - `npm run cli -- doctor --json` (5-DB integrity check)
  - `npm run cli -- status` / `auth setup` / `client <login|logout|sync>`
  - `npm run cli -- uac <users|roles|suspend|activate|approvals|approve|reject>`
  - `npm run cli -- reset-password <username> [--password <newpass>]`
  - `npm run cli -- playlist egenius --track-id <id> [--limit 5..500] [--mode hits|balanced|deep]`
- **Mandatory Pre-Push Verification Commands:**
  - `npm run typecheck` (`tsc --noEmit && tsc -p tsconfig.electron.json --noEmit`)
  - `npm run build:server` (`tsc -p tsconfig.electron.json`)
  - `npx vite build`
  - `npm run test:smoke` (runs `scripts/smoke-test.mjs` against isolated temp dirs and ephemeral ports with `ELECTRON_RUN_AS_NODE=1` and Electron imports blocked — must exit `0` across all suites).
  - `npm run test:full` (runs `scripts/full-suite.mjs` — head-to-toe multi-mode CLI boot matrix, synthetic media indexing, `/track` byte-range streaming, Sonic pool & 3-engine + Tier 4 AST `eGenius`, 4-tier RBAC & vault isolation audit, and OpenSubsonic `/rest/*` compliance).
- **Smoke & Testing Sync Rule:** Every new backend RBAC permission, SQLite schema migration, vault/crypto rule, or settings isolation rule **must** add assertions to `scripts/smoke-test.mjs` and `scripts/full-suite.mjs`. See [`docs/testing/AI_TEST_SYNC_PROMPT.md`](../testing/AI_TEST_SYNC_PROMPT.md), [`docs/testing/BUG_LOG.md`](../testing/BUG_LOG.md), and [`docs/testing/HUMAN_QA_CHECKLIST.md`](../testing/HUMAN_QA_CHECKLIST.md).
