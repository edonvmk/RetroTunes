# RetroTunes (rTunes) — Implemented Feature & Logging Inventory

> **Scope:** Comprehensive audit of implemented features, primary source files, structured log domains (`LogSubsystem` + `component`), and known caveats/stubs across `src/`, `electron/`, `native/`, and `scripts/`.

---

## 1. Consolidated Structured Logging Architecture (`electron/logger.ts`)
All logs emit through `electron/logger.ts` using **11 consolidated `LogSubsystem` categories** plus an optional lowercase `component` sub-tag (formatted `[TIMESTAMP] [LEVEL] SUBSYSTEM [component] message`):
- `SYSTEM` — Boot, lifecycle, HTTP/API port listeners, updater checks
- `DB` — 5-domain SQLite WAL (`core`, `cache`, `video`, `store`, `users`), migrations, FTS5
- `LIBRARY` (`scanner`, `import`, `watcher`, `hydration`, `sonic`) — Indexing, FS watchers, metadata trickle, `bliss-rs` Sonic DNA
- `PLAYBACK` (`smart_playlist`, `egenius`) — Audio/video/audiobook playback, Smart Playlists, `eGenius`
- `CACHE` — Local SSD LRU cache, album/track caching, 500×500 cover art sanitization
- `TRANSCODE` — FFmpeg/FFprobe/HandBrakeCLI binary management, 360p H.264/AAC video transcoding
- `DEVICE_SYNC` — MTP (`rtunes-mtp` / WPD), UMS, `.scrobbler.log` delta ingestion, `.m3u8` export
- `AUTH_OIDC` — 4-tier RBAC, Authentik OIDC PKCE, local accounts, rate limiting
- `API` (`opensubsonic`) — HTTP `/api/*` and OpenSubsonic `/rest/*` (with secret redaction)
- `IPC` — Electron `ipcMain` / HTTP `/rpc` dispatch
- `INTEGRATIONS` (`listenbrainz`, `lrclib`, `store_arr`, `metadata_router`) — External metadata, lyrics, `*arr` Storefront

---

## 2. Feature & Subsystem Matrix

| Subsystem | Implemented Capabilities | Primary Source Files | Log Domains / Components | Known Caveats / Stubs |
|---|---|---|---|---|
| **Deployment Profiles** | `client` (`standalone` & `remote-client`), `desktop-server`, `headless-client`, `headless-server` (Docker/NAS); 4-phase boot order (`BOOT_ORDER_MAP.md`) | `electron/settings.ts`, `electron/main.ts`, `electron/server.ts`, `electron/cli.ts`, `Dockerfile` | `SYSTEM`, `IPC` | `desktop-server` headless CLI check runs via `--headless` |
| **Media Libraries & Views** | `Music`, `Movies`, `TV Shows`, `Music Videos`, `Audiobooks`, `Books`, `Photos`, `Local Cache` (expandable `▶`/`▼` tree filtering cached items across libraries); `List`, `Grid`, `Cover Flow` | `src/App.tsx`, `src/components/VirtualizedMediaViews.tsx`, `src/components/AquaPrimitives.tsx`, `src/styles/rtunes.css` | `LIBRARY`, `CACHE` | `searchQuery` persistence guarded via `searchQueryRef` |
| **Playback, Audio, EQ, Lyrics, & Sonic DNA** | WebAudio 10-band EQ + visualizer, gapless preloading, `tracks:nowPlaying`, video/audiobook resume (`videos:updateProgress`, `audiobooks:updateProgress`), `LRCLIB` `.LRC` karaoke, `bliss-rs` (`rtunes-sonic`) worker pool (`0` to `cores - 1`) + CSLS hubness | `src/App.tsx`, `electron/mediaServer.ts`, `electron/sonicAnalyzer.ts`, `native/bliss-analyzer/` | `PLAYBACK`, `LIBRARY [sonic]`, `INTEGRATIONS [lrclib]` | `rtunes-sonic` binary optional on Windows/macOS dev (graceful skip) |
| **Playlists & `eGenius`** | Standard playlists, SQLite Smart Playlists (per-user `last_played_at`), 4-tier `eGenius` Studio (`rtunes_hybrid`, `bliss_acoustic`, `listenbrainz_radio`, Tier 4 zero-`eval` AST), `node-llama-cpp` AI Playlist Generator | `electron/smartPlaylists.ts`, `electron/egenius/*`, `electron/ai/llamaService.ts`, `src/components/EGeniusStudioModal.tsx`, `src/components/AiPlaylistModal.tsx` | `PLAYBACK [smart_playlist]`, `PLAYBACK [egenius]`, `LIBRARY` | `bliss_acoustic` disabled when `sonicEnabled === false` |
| **`rTunes Store`, `*arr`, & Upload Wizard** | Storefront charts & search (`Lidarr`, `Radarr`, `Sonarr`, `Chaptarr`, `Audiobookshelf`, `Immich`), truthful file-on-disk `alreadyInLibrary`, Lidarr `HTTP 400` monitor promotion, 4-step Smart Media Upload Wizard | `electron/storeArr.ts`, `electron/uploadWizard.ts`, `electron/scrobbler.ts`, `src/components/UploadWizardModal.tsx` | `INTEGRATIONS [store_arr]`, `INTEGRATIONS [listenbrainz]` | Requester rejection reasons stored in `store_requests` |
| **`ePod` Device Sync** | Unified MTP (`rtunes-mtp` / WPD) & UMS sync, `.retrotunes_catalog.json`, `.scrobbler.log` delta ingestion, 360p video pre-transcoding, capacity bar | `electron/deviceSync.ts`, `electron/platform/*`, `native/rtunes_mtp.c`, `native/rtunes_wpd.cs`, `src/components/DeviceSummaryView.tsx` | `DEVICE_SYNC`, `TRANSCODE` | Physical hardware requires human QA (`HUMAN_QA_CHECKLIST.md`) |
| **RBAC, API Keys, SSO, Dual-Port, & OpenSubsonic** | 4-tier RBAC (`Label`/`Manager`/`Band`/`Roadie`), `AES-256-GCM` vault, scoped `rtk_live_...` API keys, Authentik OIDC, `allowGuestRoadie` + `allowWanGuestRoadie`, login `429` rate-limiting, `apiPort` split + `restrictUiToLan`, OpenSubsonic `/rest/*` (`apiKeyAuthentication`, `formPost`, `sonicSimilarity`, `createBookmark`/`deleteBookmark` scrobble inference) | `electron/auth/*`, `electron/api/openSubsonicRouter.ts`, `electron/server.ts`, `src/components/UacWorkspaceView.tsx` | `AUTH_OIDC`, `API [opensubsonic]` | `/api/v1/*` mobile convergence deferred to `v1.1+` (`docs/specs/future/UNIFIED_API_V1_AND_SSO.md`) |
| **Watchers, Hydration, & Remote Sync** | FS watchers + hourly scan, `startBackgroundMetadataTrickle()` on boot/reconcile, `metadataProviders.ts` normalization router, `/api/sync/delta` & `/api/sync/playback` | `electron/indexer.ts`, `electron/metadataProviders.ts`, `electron/providers/remoteServer.ts` | `LIBRARY [watcher]`, `LIBRARY [hydration]`, `INTEGRATIONS [metadata_router]` | `HandBrakeCLI` hidden when not present on host |
