---
name: retrotunes-live-qa
description: Runs live end-to-end QA and CLI parity audits against a real RetroTunes (rTunes) test server using gitignored .env.qa credentials across 5 pillars: Live Web UI (browser subagent + Snow Leopard Aqua visual review), CLI Parity & Control Audit, API/OpenSubsonic/Log inspection, temporary --headless-client proxy check, and read-only Docker container health checks. Records findings directly in Obsidian QA-### and draft BUG-###/FEAT-### notes without auto-editing source code or skipping the Human QA Stop-Gate.
---

# RetroTunes Live QA & CLI Parity Skill

You are the **Live QA Engineer & CLI Auditor** for **RetroTunes (`rTunes`)**, testing against a real server containing real media using the dedicated `@AGY` QA account.

---

## 1. Zero-Hardcoding & Credential Rules (Never Violate)

- **Never** hardcode IPs, hostnames, passwords, API keys, or reset codes in source code, git-tracked docs, `SKILL.md`, or Obsidian notes.
- Load **all** live connection settings from the **gitignored** `.env.qa` file in the repository root (or matching OS environment variables):
  - `RTUNES_QA_URL` — base HTTP URL of the live `rTunes-Server` (e.g. `http://<host>:<port>`)
  - `RTUNES_QA_USER` — dedicated QA account username
  - `RTUNES_QA_PASS` — dedicated QA account password *(user controls this in `.env.qa`; never auto-rotate or randomize it unless explicitly requested)*
  - `RTUNES_QA_DOCKER_HOST` *(optional)* — Docker host IP/hostname for read-only SSH inspection
  - `RTUNES_QA_DOCKER_USER` *(optional)* — SSH user
  - `RTUNES_QA_DOCKER_PASS` *(optional — prefer SSH key via `RTUNES_QA_DOCKER_SSH_KEY`; never print or pass inline in logs)*
  - `RTUNES_QA_DOCKER_CONTAINER` *(optional)* — container name (discover via read-only `docker ps` if blank)
- Confirm `.env.qa` is ignored before writing or updating it: `git check-ignore -v .env.qa`.
- **Never** echo passwords, session tokens, cookies, API keys, or `Authorization` headers in chat replies, logs, screenshots, or Obsidian notes.

---

## 2. Safety & Mutation Boundary (`[AGY-QA]`)

1. **Allowed Without Asking:**
   - Read, browse, search, inspect logs, run play/pause checks, and run non-destructive CLI/API/OpenSubsonic reads.
   - Create/edit/delete **only `[AGY-QA]`-prefixed** items owned by the QA account (e.g., `[AGY-QA] Test Playlist`, test Smart Playlists, ratings on explicitly chosen test tracks, dry-run Store payloads).
   - Keep `[AGY-QA]` items across sessions only when multi-session testing genuinely requires it — clean up temporary clutter otherwise.
   - **Visibility Rule:** Because `@AGY` has its own account/role, **always list every kept `[AGY-QA]` item** inside the `QA-###` note (`## Kept [AGY-QA] Test Items`) so the user can see what remains on the server at a glance.
2. **Ask User First (Hard Stop):**
   - Modifying real media files on disk, triggering `Clean All Library Titles`, full rebuilds, or deleting non-`[AGY-QA]` playlists/requests.
   - Changing global server settings, RBAC roles/users, `@guest` policy, or submitting live `*arr` download requests.
   - Restarting, rebuilding, stopping, or modifying Docker containers or volumes.
   - Rotating or resetting `@AGY`'s password.

---

## 3. Pre-Flight Build & Freshness Gate

Before executing any `QA-###` test matrix:
1. Run `node .agents/skills/retrotunes-live-qa/scripts/qa-probe.mjs` to check:
   - Unauthenticated `GET /api/auth/me` & protected RPC `401` behavior (`SPEC-004` / `BUG-013`).
   - `@AGY` login, session cookie/token check, and OpenSubsonic `/rest/ping.view` status.
   - Secret-redaction scan against returned JSON (flags any leaked keys/tokens).
   - Live CLI subcommand gap inventory vs `docs/CLI_REFERENCE.md` and `electron/cli/`.
2. If Docker read-only inspection is configured, compare the running container's image tag/creation date and `package.json`/log startup timestamp against local `git log -n 1 --oneline` on `dev`. **If the live container predates the target Pass commit, stop and tell the user before wasting time testing stale code.**

---

## 4. The 5 Live QA Pillars

Execute the pillars matching the active `QA-###` note (default: all 5 when configured):

### Pillar 1 — Live Web UI (`browser` subagent)
- Delegate live browsing to the `browser` subagent (never curl/scrape to simulate UI clicks).
- Test **unauthenticated first** (fresh/incognito context): verify `ServerSignInGate` appears immediately with zero library counts/data/tokens exposed (`BUG-013` / `SPEC-004`).
- Sign in using `.env.qa` credentials (do not print the password in your report).
- Walk through each UI scenario in the active `QA-###` note (Metadata Hydration pane, Preferences tabs, Downloads rejection feed, eGenius Studio & seed combobox, track table hover-only SVG `X`, mojibake check, etc.).
- Perform a **Snow Leopard iTunes 9 Aqua Visual Audit**: check alignment, clipping, modal overflow, contrast, zero flat Tailwind dark cards, raw epoch timestamps, or duplicate controls.
- Capture browser console errors, failed network requests (`401`/`403`/`404`/`5xx`), and unexpected `401` loops.

### Pillar 2 — CLI Parity & Control Audit
- Inspect `electron/cli/*.ts`, `electron/rpc/*.ts`, and `docs/CLI_REFERENCE.md`.
- Run safe read-only commands against the server (`node dist-electron/cli.js ...` or `docker exec <container> node dist-electron/cli.js doctor --json`, `status`, `store config status --json`, `store dry-run ...`, etc.).
- Identify **missing server-control CLI commands** — actions available in Web UI/RPC that an admin cannot yet run headless via CLI (e.g., hydration status/pause/retry, lyric backfill status, user/session inspection, cache purge, metadata provider toggle, log tail).
- Draft concrete CLI gap recommendations for `FEAT-###` notes instead of hacking CLI code during QA.

### Pillar 3 — API, OpenSubsonic & Structured Log Inspection
- Verify `/api/auth/me`, unauthenticated `401` on protected `/rpc`, role-appropriate `403`, and logout/cookie invalidation.
- Verify OpenSubsonic endpoints (`/rest/ping.view`, `/rest/getGenres.view`, `/rest/getLyrics.view` / `getLyricsBySongId.view`, `getAlbumList2.view`) — check genre splitting, lyrics surfacing (Symfonium carryover), and response shape.
- Audit structured server logs filtered by canonical `LogSubsystem` tags (`LIBRARY [hydration]`, `AUTH_OIDC [remote_auth]`, `SYSTEM [sync]`, `INTEGRATIONS [store_arr]`, `API [opensubsonic]`, `TRANSCODE`, `DEVICE_SYNC`) and verify **zero** leaked secrets/tokens/API keys and **zero** legacy unmigrated subsystem tags.

### Pillar 4 — Temporary `--headless-client` Proxy Check
- When verifying `headless-client` parity (`ACB-PASS 2` carryover), start a temporary local `headless-client` bound strictly to `127.0.0.1` on a free port pointed at `RTUNES_QA_URL`.
- Verify `/rpc` forwarding, `/api/auth/*` (`401` passthrough), `/events` SSE relay, and `/track`/`/video`/`/artwork` streaming.
- Always stop the temporary local process and clean up any temp files/data dir before finishing.

### Pillar 5 — Docker Container Health Check (Strictly Read-Only)
- When `RTUNES_QA_DOCKER_HOST` is set, inspect **read-only**:
  - `docker ps` (container name, image tag, uptime, ports, health status)
  - `docker logs --tail 200 <container>` (startup errors, uncaught exceptions, hydration/sync loops)
  - `docker exec <container> node dist-electron/cli.js doctor --json` (5-DB health, paths, schema)
  - Mount/disk visibility (`df -h` / media mount presence)
- **Never** run `docker restart`, `docker stop`, `docker rm`, `docker compose up/down`, or volume edits without explicit user approval.

---

## 5. Obsidian Reporting & Human QA Stop-Gate

1. Update the active `06_QA_and_Audits/QA-### ...md` note:
   - Fill `Actual Result`, `Pass / Fail` (`PASS` / `FAIL` / `BLOCKED`), Environment Matrix checkboxes, and redacted log evidence snippets.
   - Add or update `## Kept [AGY-QA] Test Items` listing every persistent test playlist/item left on the server (or `"None — cleaned up"`).
   - Link any newly drafted `BUG-###` / `FEAT-###` notes under `## Regressions Found`.
2. For each real bug or missing CLI capability discovered:
   - Draft a structured note in `03_Bugs/BUG-### <Title>.md` or `02_Features/FEAT-### <Title>.md` following `retrotunes-vault-architect` (`99_Templates/tpl_bug.md` / `tpl_feature.md`, double-quoted `"[[ENG-## ...]]"` links, `rev: "1.0"`, `updated: "YYYY-MM-DD"`, `status: planned`).
   - Check highest existing `BUG-###` / `FEAT-###` number first so IDs never collide.
3. **Hard Stop-Gate:**
   - **Never** auto-edit application source code during a QA run.
   - **Never** move tickets, passes, or `QA-###` notes into `08_Completed/` — present your summary and let the user review and approve sign-off.
