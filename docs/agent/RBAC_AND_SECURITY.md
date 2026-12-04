# RBAC Permissions, Secret Vault, & Remote Security

> **Context:** Read this doc when modifying `electron/auth/*`, `electron/settings.ts`, `electron/rpcHandlers.ts`, `electron/server.ts`, `electron/scrobbler.ts`, or `src/components/UacWorkspaceView.tsx`.

---

## 1. Four-Tier RBAC Model ("Highest Access Wins")
Defined in `electron/auth/callerContext.ts` and persisted in `users.sqlite` (`electron/auth/rbac.ts`):
- **`Label`** (`is_super_admin = 1`): Full host, RBAC, approval queue, transcoder, and API key administration.
- **`Manager`** (`is_super_admin = 0`): Library curation/editing (`lib* = 2`), direct requests/uploads (`mediaUpload = 2`, `storeRequest = 2`), moderation (`approveUploads = 1`, `approveStore = 1`), `rescanLibrary = 1`, `viewServerLogs = 1`; **no** `manageServerSettings`, `manageApiKeys`, `rebuildDb`, `manageUac`, or `viewRemoteRbac` by default.
- **`Band`**: Streaming (`lib* = 1`), unlimited SSD cache (`localCacheTier = 2`), approval-staged uploads & store requests (`mediaUpload = 1`, `storeRequest = 1`), full `featEgenius = 2`.
- **`Roadie` / Guest LAN**: Read-only playback (`lib* = 1`), `localCacheTier = 1` capped at `2048 MB`, `featEgenius = 1`; **no** uploads, store requests, or admin privileges.

### `manageServerSettings` vs. `manageApiKeys`
- **`manageServerSettings: 0 | 1`** (`Label = 1`, `Manager / Band / Roadie = 0`):
  - Gates host/daemon RPCs: `shares:*`, `transcoder:checkUpdates`, `transcoder:checkUpdateBinaries`, `indexer:analyzeSonic`, `indexer:cleanAllTitles`, `settings:testConnection` (`paths` & `binaries`), and host-level keys in `settings:save` (media roots, `appMode`, HTTP port/Web UI, server sidebar visibility, `serverTranscodeTempPath`, `serverTranscodeMaxGb`, binary paths, `hardwareAccelMode`, `metadataHydrationMode`, auth gate/OIDC/PIN config).
- **`manageApiKeys: 0 | 1`** (`Label = 1`, `Manager / Band / Roadie = 0`):
  - Gates third-party/Store API keys (`listenbrainzToken`, `lastfmApiKey`, `theAudioDbApiKey`, `plex*`, `lidarr*`, `radarr*`, `sonarr*`, `chaptarr*`, `audiobookshelf*`, `immich*`, `tmdbApiKey`, `tvdbApiKey`) in `settings:save` and `settings:testConnection` API targets.
- **Client-Local Settings:** UI scale, LCD click behavior, table column profiles (`tableColumnsJson`, `playlistColumnsJson`, `egeniusPlaylistColumnsJson`), client local cache quota/path, feedback coupling rules, and `clientSource` / `dockerServerUrl` remain writable by authenticated clients without triggering `403`.
- **Standalone RBAC Lock:** In `authMode: 'standalone'`, Access Control UI and `uac:list*` / mutating `uac:*` RPCs are locked out cleanly.
- **Remote RBAC Gate (`viewRemoteRbac`):** Remote desktop/WebUI sessions cannot inspect or mutate UAC roles/users without `viewRemoteRbac >= 1`.

---

## 2. Cryptographic Credential Vault (`electron/auth/secretVault.ts`) & Redaction
- **No Plaintext Secrets in SQLite:** All keys in `SECRET_KEYS` (`settings.ts`) and per-user `users.listenbrainz_token` (`rbac.ts`) are encrypted with application-level **`AES-256-GCM`** (`enc:v1:<iv>:<tag>:<ciphertext>`) before writing to SQLite.
- **External 32-Byte Master Key Precedence:** `RTUNES_SECRET_KEY` env var -> Electron `safeStorage` sealed `.rtunes.key.enc` -> `0o600` `.rtunes.key` inside `RTUNES_DATA_DIR`.
- **Non-Secret-Wiping `settings:save` & Redaction (`redactSettingsForCaller`):** Secret keys are stripped for callers without `manageApiKeys >= 1`, and omitted/empty fields never accidentally clear stored credentials on save unless explicitly updated.

---

## 3. Strict Server vs. Personal ListenBrainz Key Isolation (`electron/scrobbler.ts`)
- **Two Completely Isolated Keys:**
  1. Server catalog hydration key (`settings.listenbrainzToken`) is used **exclusively** for global popularity & metadata hydration.
  2. Personal user key (`users.listenbrainz_token` / `settings.personalListenbrainzToken`) is used **exclusively** for personal listens & two-way love/dislike sync (`uac:updateMyProfile`, `uac:testMyListenBrainzToken`).
- **Deferred Local Scrobble Queue:** `tracks:recordPlay` always logs plays locally to `users.sqlite -> user_play_history` (`scrobbled_to_lb = 0` when no personal token exists) — **never** falling back to the server hydration key. Clicking `Sync Queued Plays` (`uac:syncPendingScrobbles`) flushes queued plays chronologically once a personal token is saved.
- **Auth Propagation:** Local `CallerContext` (`AsyncLocalStorage` in `callerContext.ts`) propagates identity across `ipcMain`, HTTP `/rpc`, `/events` SSE, media range endpoints, and `/api/sync/*`.

---

## 4. Scoped App API Keys (`electron/auth/apiKeys.ts`) & OpenSubsonic `/rest/*` (`electron/api/openSubsonicRouter.ts`)
- **Hashed App Keys (`users.sqlite -> user_api_keys`):** Users mint scoped `rtk_live_<64-hex>` keys (`apikeys:createMine`, `apikeys:listMine`, `apikeys:revokeMine`). Only `key_hash` (`SHA-256`) and a 10-char `key_prefix` are persisted; plaintext is returned once at creation.
- **Live RBAC Intersection:** `authenticateApiKey()` resolves the owning user's live `RolePermissions`, strips server/UAC/admin privileges, and intersects key scopes (`music:read`, `music:stream`, `music:scrobble`, `opensubsonic`, `playlists:write`; `Roadie` is capped to read/stream/scrobble/opensubsonic).
- **OpenSubsonic `/rest/*` Adapter:** Controlled by `AppSettings.openSubsonicEnabled` (default `true` on server profiles, `manageServerSettings >= 1`). Supports `apiKeyAuthentication` (`?apiKey=` / `Authorization: Bearer`) and `u+p` fallback, `f=json` / `f=xml`, `formPost`, `ping`, `getLicense`, `getOpenSubsonicExtensions`, browsing/search, playlists, per-user `star`/`setRating`/`scrobble`, HTTP `Range` streaming/transcoding, `getCoverArt`, and `sonicSimilarity` (`getSimilarSongs`/`getSimilarSongs2`).
- **Dual-Port Split & LAN-Only Web UI (`apiPort`, `restrictUiToLan`):** Setting `apiPort !== lanServerPort` spins up a secondary listener on `apiPort` serving only `/rest/*`, `/track`, `/video`, `/artwork`, `/events`, and `/api/health` (returning `404` for `/` and `/rpc`). Enabling `restrictUiToLan` restricts Web UI & `/rpc` on `lanServerPort` to private/loopback/Tailscale (`100.64.0.0/10`) IPs (`403` for WAN).
