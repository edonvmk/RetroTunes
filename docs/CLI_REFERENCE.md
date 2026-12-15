# RetroTunes (rTunes) — CLI & Headless Server Reference

> **Entrypoint:** `electron/cli.ts` (`dist-electron/cli.js`), invoked locally via `npm run cli -- <command>` or inside Docker via `node dist-electron/cli.js <command>`.

---

## 1. Headless Daemon Flags
- `--headless` / `--headless-server [--host <0.0.0.0>] [--port <3000>] [--no-open-browser]` — Boot authoritative `rTunes-Server` HTTP/SSE/RPC/OpenSubsonic daemon.
- `--headless-client [--host <127.0.0.1>] [--port <3000>] [--server <url>] [--no-open-browser] [--no-web-ui]` — Boot local companion client daemon + Web UI (or headless proxy-only with `--no-web-ui`).

---

## 2. Environment Variables
| Variable | Purpose |
|---|---|
| `RTUNES_MODE` | Override app profile (`headless-server`, `headless-client`, `desktop-server`, `client`) |
| `RTUNES_SERVER_URL` | Remote `rTunes-Server` URL for `client` / `headless-client` modes |
| `RTUNES_DATA_DIR` | SQLite & logs directory (Docker default: `/config`) |
| `RTUNES_MEDIA_DIR` | Default media root directory (Docker default: `/media`) |
| `RTUNES_API_PORT` | Secondary API/OpenSubsonic/media port (`apiPort !== lanServerPort`) |
| `RTUNES_SECRET_KEY` | External 32-byte master key for `AES-256-GCM` vault |
| `RTUNES_ADMIN_USER` / `RTUNES_ADMIN_PASS` | Auto-bootstrap initial `Label` admin account on fresh server |
| `DOCKER_CONTAINER` | Locks profile switcher UI when running in Docker |

---

## 3. CLI Subcommands (`electron/cli.ts`)
- **Diagnostics & Status:**
  - `doctor [--json]` — 5-domain SQLite WAL integrity check (`core`, `cache`, `video`, `store`, `users`)
  - `status [--json]` — Report `appMode`, remote server URL, DB sizes, user/session counts
- **Client & Auth:**
  - `auth setup` — Initialize master server account
  - `client login --server <url> --username <u> --password <p> [--json]`
  - `client logout [--json]`
  - `client sync [--server <url>] [--token <token>] [--json]`
  - `reset-password <username> [--password <newpass>] [--json]` — Set password directly or generate a 30-minute one-time reset code
- **User Access Control (UAC):**
  - `uac users [--json]` | `uac roles [--json]`
  - `uac suspend <username> [--json]` | `uac activate <username> [--json]`
  - `uac approvals [--json]` | `uac approve <upload|store> <id>` | `uac reject <upload|store> <id> [--reason <text>]`
  - *(Gap noted: `uac set-role <username> <role>` is not yet implemented as a CLI subcommand.)*
- **Database, Store, Devices, & Playlists:**
  - `db <stats|scan|rebuild|update-popularity|deduplicate|prune-out-of-scope|rebuild-genre-matrix>`
  - `store queue`
  - `store config status [--json]` — Print connected services, active root folders/profiles, and any schema drift warnings
  - `store config pull [--service lidarr|radarr|sonarr|all] [--json]` — Pull live `*arr` metadata and run schema drift validation
  - `store dry-run --service <lidarr|radarr|sonarr> --role <label|manager|band|roadie> --foreign-id <id> [--json]` — Print exact redacted outbound API payload
  - `device <list|sync>`
  - `playlist egenius --track-id <id> [--limit 5..500] [--mode hits|balanced|deep] [--profile-id <id>] [--offline] [--explain] [--json]`

---

## 4. `package.json` Scripts & Docker Examples
- **Verification & Build:** `npm run typecheck`, `npm run build:server`, `npx vite build`, `npm run test:smoke`, `npm run test:full`
- **Docker `exec` Examples:**
  ```bash
  docker exec -it retrotunes node dist-electron/cli.js doctor --json
  docker exec -it retrotunes node dist-electron/cli.js reset-password <username>
  docker exec -it retrotunes node dist-electron/cli.js uac users
  ```
