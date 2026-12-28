# RetroTunes (`rTunes`) — AI Module Map

> **Mandatory for AI Assistants:** Consult this map **before** creating any new file, helper, or IPC channel so existing modules are reused instead of duplicated. Update this file whenever you add, delete, or wire new connections between modules.

---

## 1. Architecture & Dependency Flow

```
Renderer (src/)
  └── src/bridge.ts (invokeRpc, subscribeEvent, getMediaBaseUrl)
        ├── Electron IPC ──▶ electron/preload.ts ──▶ electron/main.ts ──▶ electron/rpcHandlers.ts
        └── HTTP / Web ────▶ electron/server.ts (/rpc, /events SSE, /api/upload-files, /api/health, dist/)
                                   │                                        ▲
                                   ▼                                        │
Shared Core (electron/, Electron-free via runtimeBus.ts) ───────────────────┘
  ├── electron/runtimeBus.ts (emitRendererEvent, onRendererEvent, getAppDataPath, getSafeStorage, openExternalUrl)
  ├── electron/db.ts (5-domain WAL split: core.sqlite, affinity_cache.sqlite, video.sqlite, store.sqlite, users.sqlite + track_uid delta sync)
  ├── electron/settings.ts (AppSettings + OS Keychain / safeStorage)
  ├── electron/logger.ts (ring buffer + rotating logs -> log:entry)
  ├── electron/platform/{index,types,darwin,win32,linux}.ts (OS drivers)
  └── Feature Services (indexer, trackSources, mediaServer, cacheTranscoder,
                        smartPlaylists, egenius/*, ai/llamaService, deviceSync,
                        shareManager, storeArr, uploadWizard, transcoder/binaryManager)
```

---

## 2. Renderer Modules (`src/`)

| Module | Owns / Exports | Connects To |
|---|---|---|
| `src/main.tsx` | React 19 root mount wrapped in Aqua `AppErrorBoundary` crash-recovery shell | `src/App.tsx`, `src/styles/rtunes.css` |
| `src/App.tsx` | Three-pane Aqua shell, 4-phase ordered boot (`UI/UX -> Server -> Database -> Auxiliary`), Cover Flow, virtualized media tables, LCD transport, OS Media Session (`osMediaSession.ts`), Aqua Shuffle (Fisher-Yates deck) & Repeat (`off`/`all`/`one`) queue advancement, dual-buffer next-track preloader, context menus, sidebar device sub-tree & `ACCESS CONTROL` section, app-wide RBAC UI gating, active eGenius header switcher, "Why This Track?" score explainability popover, & 3-state feedback sync | `src/bridge.ts`, `src/types.ts`, `src/utils/osMediaSession.ts`, `src/components/*` |
| `src/utils/osMediaSession.ts` | OS Media Session & hardware media key controller (`createOsMediaSessionController`, `isLoadableMediaArtworkUrl`, `inferArtworkMimeType`, `resolveArtworkToDataUri`, `getFallbackAquaArtworkDataUri`): binds all 7 `navigator.mediaSession` action handlers, upgrades cover art to bounded 512×512 LRU JPEG data URIs with Snow Leopard Aqua fallback, and syncs `playbackState`/`setPositionState` | `src/App.tsx` |
| `src/utils/genreParser.ts` | Pure parse-at-boundary genre helper (`parseGenres`, `formatGenresDisplay`, `hasGenre`): splits on `;`, `,`, `|` only (never `/`), deduplicates case-insensitively preserving display casing (synced with `electron/genreParser.ts`) | `src/App.tsx`, `VirtualizedTrackTable.tsx`, `AiPlaylistModal.tsx` |
| `src/bridge.ts` | `normalizeServerUrl`, `invokeRemoteRpc`, `invokeRpc` (incl. remote `uac:*`, `store:*`, `arr:queue`, `smartPlaylists:getUserFieldPrefs`/`saveUserFieldPrefs` routing & desktop remote-auth IPC proxying), `subscribeEvent` (IPC + remote SSE `/events`), `getRpcBaseUrl`, `getMediaBaseUrl`, `fetchSyncDelta`, `postPlaybackSync`, `probeRemoteServerAuth`, `loginWithPin`, `setupServerMasterAccount`, `loginWithPassword`, `resetPasswordWithCode`, `logoutServerSession`, `fetchAuthMe`, `getStoredAuthToken`, `setStoredAuthToken`, `setConfiguredRemoteServerUrl`, `appendAuthTokenParam`, `resetSharedEventSource`, `isDevMode`, `formatDuration`, `formatBytes` | `window.rtunesElectron`, `window.electronAPI`, `main.ts`, `server.ts`, `rpcHandlers.ts` |
| `src/types.ts` | Shared renderer/IPC interfaces (`TrackRow`, `VideoRow`, `BookRow`, `AudiobookRow`, `PhotoRow`, `DeviceInfo`, `DeviceCatalog`, `AppSettings` incl. `serverTranscodeTempPath`/`serverTranscodeMaxGb`/`shuffleEnabled`/`repeatMode`/`smartPlaylistVisibleFields`, `SmartPlaylistSortRule`, `TrackSchemaField`, `RolePermissions` incl. `manageServerSettings`, `CallerMeResponse`, `PendingApprovalsPayload`, `EGeniusProfileRecord`, `TrackExplanation`, `SonicAnalysisStats`, `DEFAULT_LOCAL_OWNER_PERMISSIONS`, etc.) | Consumed across `src/` |
| `src/config/preferencesRegistry.ts` | Declarative Preferences manifest (`PREFERENCES_REGISTRY`, `resolvePreferencesMode`, `getVisiblePreferencesTabs`) governing 7 single-row tabs (`general`, `account`, `devices`, `libraryCache`, `genreMap`, `storeApis`, `serverSystem`), sub-tabs, app-mode availability, and RBAC gates | `PreferencesModal.tsx`, `types.ts`, `App.tsx` |
| `src/styles/rtunes.css` | Late-2000s Snow Leopard Aqua & Brushed Metal CSS theme (`.prefs-toolbar`, `.prefs-tab-btn`, `.prefs-subtabs`, `.aqua-window-body`, `.aqua-window-footer`, `.aqua-group-box`, `.aqua-banner`, `.segmented-group`/`.aqua-segmented`, `.aqua-btn`, `top-chrome`, `lcd-panel`) | `src/main.tsx`, `PreferencesModal.tsx`, `EGeniusStudioModal.tsx` |

### Renderer AI & Modals (`src/ai/`, `src/components/`)
| Module | Owns / Exports | Connects To |
|---|---|---|
| `src/ai/modelRegistry.ts` | `AI_MODEL_CATALOG`, `getDefaultAiModel` | `AiPlaylistModal.tsx` |
| `src/ai/PlaylistAgent.ts` | `PlaylistProvider`, `LocalLlamaProvider`, `RemoteMcpServerProvider` stub, `PlaylistAgent`, `PLAYLIST_TOOL_DEFINITIONS` | `src/bridge.ts` (`ai:agent-turn`, `ai:dispose-model`) |
| `src/components/PreferencesModal.tsx` | Strictly single-row 7-tab Aqua Preferences driven by `preferencesRegistry.ts` (`General` incl. UI Scale/LCD/Feedback/3-profile Columns/per-user Smart Playlist Filter & Sort Fields, `Account` incl. Personal ListenBrainz/Scrobble Queue/Password/Remote Auth, `Devices` w/ `Connected Players` + `Sync & ePod Video`, `Library & Cache` / `Local Cache`, `Genre Map`, `Store & APIs`, `Server & System` w/ `Host & Media`, `Security & RBAC`, `Transcoder & Sonic` incl. scratch storage, `Maintenance`) + bottom-left `Live Logs & Diagnostics` and `About & Credits` footer buttons | `preferencesRegistry.ts`, `GenreMapTab.tsx`, `VirtualizedMediaViews.tsx`, `bridge.ts`, `system:runtimeInfo`, `indexer:getSonicStats`, `indexer:analyzeSonic`, `smartPlaylists:*`, `uac:*` |
| `src/components/EGeniusStudioModal.tsx` | 3-column Brushed-metal Aqua 4-Tier `eGenius` Engine Studio (`Genius Mix`, `Tone Board`, `Studio Console`, `Custom DSP`), Multi-Engine selector (`rtunes_hybrid`, `bliss_acoustic`, `listenbrainz_radio`), arbitrary track count (`10|25|50|75|100` + custom `5..500`), cross-engine pill reference, Live `"Genius Preview"` sidebar w/ rank-delta badges, & per-user saved profile switcher | `egenius:*` RPCs (`egenius:previewCandidates`, etc.), `App.tsx` |
| `src/components/UacWorkspaceView.tsx` | Brushed-metal split-pane Access Control workspace (3D Policy Card Flow & Category Browser for all 25 `RolePermissions` incl. `manageStoreConfig`/`manageServerSettings`/`viewRemoteRbac`, built-in `@guest` system row in `All Users`, striped Role Members table, Effective Access Inspector & Direct Overrides grid, Pending Approvals Queue, `+ New User...`/`+ New Role...`/`Reset Code` modals) | `uac:*`, `settings:save` RPCs, `App.tsx`, `src/types.ts` |
| `src/components/DirectoryPickerModal.tsx` | Reusable Aqua server/host filesystem folder picker modal for WebUI & Remote Desktop modes | `fs:browseDirectory` RPC, `PreferencesModal.tsx`, `StoreConfiguratorView.tsx` |
| `src/components/StoreConfiguratorView.tsx` | Native Aqua Store Configurator (per-tab *arr/Discovery vault keys, dynamic roles, pulled `rootFolders`/`qualityProfiles`/`metadataProfiles`, `autoTag` + `appendRoleTag`, standalone owner mode, Dry-Run Payload Inspector) | `store:*`, `settings:save`, `settings:testConnection`, `DirectoryPickerModal.tsx` |
| `src/components/GenreMapTab.tsx` | 2D Subgenre Adjacency Matrix heatmap editor + Live Artist Scene Tester | `genreMatrix:*` IPC channels |
| `src/components/DeviceSummaryView.tsx` | Device summary, MTP storage pool selector, 1-click MTP migration, transcode settings, capacity bar | `devices:*` IPC channels |
| `src/components/AddDeviceWizardModal.tsx` | UMS/MTP provisioning wizard | `devices:volumes`, `devices:provision` |
| `src/components/SmartPlaylistModal.tsx` | Aqua Smart Playlist builder (`AquaPrimitives.tsx`) with dynamic `PRAGMA table_info` schema fields filtered by per-user visibility prefs, nested rules, multi-rule Sort By builder, 64-char Seeded Random sort, Classic Presets, & live preview | `smartPlaylists:getSchema`, `smartPlaylists:getUserFieldPrefs`, `playlists:previewSmart`, `playlists:save` |
| `src/components/AiPlaylistModal.tsx` | Pre-Alpha AI Playlist Generator (model selector, `0–50%` / `50–100%` loader, chat, track preview) | `modelRegistry.ts`, `PlaylistAgent.ts`, `ai:*` IPC |
| `src/components/StorefrontView.tsx` | rTunes Storefront (dynamic server-driven `availableStores` tabs/shelves for Music/Movies/TV Shows/Audiobooks/Books; hides local Setup Wizard in remote client mode and when `manageApiKeys` is denied), multi-source Top Charts, `*arr`/Chaptarr Downloads Queue (supports `approvalRequired` CTA) | `store:*`, `arr:queue` IPC |
| `src/components/UploadMediaWizardModal.tsx` | 4-step Smart Media Upload Wizard, browser `POST /api/upload-files` staging & `*arr` scan trigger (supports `approvalRequired` CTA) | `upload:*` IPC, `dialog:selectFiles`, `POST /api/upload-files` |
| `src/components/DiagnosticsModal.tsx` | Live `> Logs` viewer (`IMPORT` + subsystem filters), per-entry Copy (Formatted Text / Raw JSON selector), & diagnostic JSON bundle export | `logs:get`, `logs:clear`, `logs:testEvent` |
| `src/components/AboutCreditsModal.tsx` | FOSS & community attribution modal (`FossCreditsContent`) | `CREDITS.md` (must stay in sync) |
| `src/components/OnboardingAuthModals.tsx` | Aqua `ServerSetupModal` (`Label` first-run), `UnifiedAuthModal` (auto-probe, editable URL bar, mode switcher: Account/PIN/Reset Code, `Continue as Guest`), and `ClientOnboardingModal` | `bridge.ts` (`/api/auth/*` + desktop IPC auth proxy), `App.tsx` |
| `src/components/StoreApprovalsView.tsx` | Storefront request approval queue & rejection management | `bridge.ts`, `App.tsx` |
| `src/components/AquaPrimitives.tsx` | Shared Snow Leopard Aqua UI primitives | `App.tsx`, modal components |
| `src/components/LcdPlaybackHeader.tsx` | Isolated `React.memo` top transport & LCD display owning high-frequency `currentTime`, `duration`, EQ spectrum bar state, Aqua Shuffle/Repeat buttons, & 3-state ♥/⊘ feedback controls | `App.tsx`, `bridge.ts` |
| `src/components/VirtualizedMediaViews.tsx` | `React.memo` virtualized views + `DEFAULT_LIBRARY_COLUMNS`, `DEFAULT_PLAYLIST_COLUMNS`, `DEFAULT_EGENIUS_COLUMNS`, `mergeTableColumnsProfile`: `CoverFlowStage`, `VirtualizedColumnPane`, `VirtualizedAlbumGrid`, and `VirtualizedTrackTable` (3-state ♥/⊘ feedback, `sonic_dna` badge w/ trait tooltip, & interactive `eGenius Score` badge pill) | `App.tsx`, `PreferencesModal.tsx`, `src/styles/rtunes.css`, `bridge.ts` |

---

## 3. Electron Shell & Entrypoints (`electron/`)

| Module | Owns / Exports | Connects To |
|---|---|---|
| `electron/main.ts` | `BrowserWindow` UI-first boot (`backgroundThrottling: false`, Chromium `HardwareMediaKeyHandling,MediaSessionService`), app & macOS `Controls` menu (`media:command`), `--headless*` handoff, desktop-only GUI/USB IPC overrides, HTTP `:42815` & `desktop-server` LAN `server.ts` listener | `rpcHandlers.ts`, `server.ts`, `runtimeBus.ts`, `preload.ts` |
| `electron/preload.ts` | `contextBridge` exposing `window.rtunesElectron` & `window.electronAPI` (incl. `media:command` listener) | `electron/main.ts`, `src/bridge.ts` |
| `electron/rpcHandlers.ts` | Shared Electron-free RPC handler registry (`registerCoreRpcHandlers`, `handleRemoteAuthRpcAction`, `assertChannelPermission` incl. `standalone` RBAC lock, `viewRemoteRbac`, `manageStoreConfig`, `CLIENT_LOCAL_SETTINGS_FIELDS`, & field/target-level `manageServerSettings` vs `manageApiKeys` enforcement in `settings:save`/`testConnection`, `smartPlaylists:getSchema`, `smartPlaylists:getUserFieldPrefs`, `smartPlaylists:saveUserFieldPrefs`, `fs:browseDirectory`, `shares:*`, `transcoder:checkUpdates*`, `indexer:analyzeSonic`/`cleanAllTitles`, `uac:*` CRUD & approval handlers, `store:*` configurator/profile/dry-run handlers, live SSE emits, `system:runtimeInfo`, `system:openWebUi`, `auth:*`) | All shared backend services, `main.ts`, `server.ts`, `auth/rbac.ts` |
| `electron/server.ts` | Headless `rTunes-Server` / `--headless-client` HTTP/SSE/Media/Sync + multi-user auth/setup endpoints (`/api/auth/info`, `/api/auth/setup`, `/api/auth/login`, `/api/auth/logout`, `/api/auth/reset-with-code`, `/api/auth/me`, `/api/auth/pin-login`) + RBAC enforcement (`401`/`403`) + CWD-independent `dist/` static resolution | `rpcHandlers.ts`, `auth/callerContext.ts`, `auth/rbac.ts`, `mediaServer.ts`, `runtimeBus.ts`, `db.ts`, `indexer.ts`, `transcoder/binaryManager.ts`, `dist/` |
| `electron/cli.ts` | Headless CLI (`npm run cli -- <command>`), `--help`, `--headless*` launcher, 5-DB `doctor` & `status` (w/ container-aware CPU quota diagnostics), `playback <status|shuffle|repeat>` (`cmdPlayback`), canonical `db analyze-sonic`, `auth setup`, `client <login|logout|sync>`, `uac <users|roles|suspend|activate|approvals|approve|reject>`, and `reset-password` | `server.ts`, `auth/rbac.ts`, `providers/remoteServer.ts`, `transcoder/binaryManager.ts`, `uploadWizard.ts`, `storeArr.ts`, `db.ts`, `deviceSync.ts`, `indexer.ts`, `egenius/`, `platform/` |
| `electron/providers/remoteServer.ts` | Remote `rTunes-Server` single-flight coalesced delta + full-mirror reconciliation sync (detects server URL/DB swaps & count drift, suppresses local rev triggers, syncs playlists/videos/books/audiobooks/photos/genre matrix, `pushPlaybackToRemoteServer`) | `db.ts`, `settings.ts`, `runtimeBus.ts`, `main.ts`, `rpcHandlers.ts`, `cli.ts` |

---

## 4. Shared Core Backend (`electron/` — Electron-Free)

> **Rule:** None of these modules may import `electron` directly. Always use `electron/runtimeBus.ts` for renderer events, paths, `openExternalUrl`, or `safeStorage`.

| Module | Owns / Exports | Connects To |
|---|---|---|
| `electron/runtimeBus.ts` | `isElectronGuiRuntime`, `emitRendererEvent`, `onRendererEvent`, `getAppDataPath`, `getAppPath` (CWD-independent `dist/` fallback), `isPackaged`, `getSafeStorage`, `openExternalUrl` | Used by all shared backend modules & `main.ts` |
| `electron/auth/callerContext.ts` | Electron-free `AsyncLocalStorage<CallerContext>`, `RolePermissions` 4-tier scales (`Roadie`/`Band`/`Manager`/`Label`, incl. `manageServerSettings` & `viewRemoteRbac`), `ForbiddenError`/`UnauthorizedError` | Zero internal deps (used by `rbac.ts`, `server.ts`, `rpcHandlers.ts`, `main.ts`, `settings.ts`, `storeArr.ts`, `uploadWizard.ts`, `scrobbler.ts`) |
| `electron/auth/secretVault.ts` | Application-level `AES-256-GCM` credential vault (`encryptSecret`, `decryptSecret`, `isEncryptedSecret`) with external master key (`RTUNES_SECRET_KEY`, `.rtunes.key.enc`, or `0o600` `.rtunes.key`) | `runtimeBus.ts`, `settings.ts`, `rbac.ts`, `platform/win32.ts`, `platform/linux.ts` |
| `electron/auth/apiKeys.ts` | Scoped personal/app API keys (`rtk_live_...`, `SHA-256` hashed in `users.sqlite -> user_api_keys`): `mintUserApiKey`, `authenticateApiKey` (with live RBAC scope intersection), `listUserApiKeys`, `revokeUserApiKey` | `db.ts`, `auth/rbac.ts`, `auth/callerContext.ts`, `rpcHandlers.ts`, `api/openSubsonicRouter.ts` |
| `electron/api/openSubsonicRouter.ts` | OpenSubsonic `/rest/*` adapter (`apiKeyAuthentication`, `formPost`, `sonicSimilarity`, `f=json`/`f=xml`, browsing, playlists, `/rest/getStarred`/`getStarred2`, atomic `star`/`unstar`/`setRating`/`scrobble` syncing `user_track_state` + `tracks` + `sync_rev` bump + personal LB feedback, `createBookmark`/`getBookmarks`/`deleteBookmark` w/ near-end & delete scrobble inference, HTTP `Range` streaming/FFmpeg transcoding, `getCoverArt`, canonical `API [opensubsonic]` logging) | `server.ts`, `auth/apiKeys.ts`, `auth/rbac.ts`, `db.ts`, `mediaServer.ts`, `sonicAnalyzer.ts`, `scrobbler.ts`, `settings.ts`, `runtimeBus.ts` |
| `electron/auth/rbac.ts` | `users.sqlite` multi-user & role CRUD, `scrypt` password hashing, encrypted personal `listenbrainz_token` (`resolvePersonalListenBrainzCredentials`), persistent 30-day `sessions`, `Label`/`Manager`/`Band`/`Roadie` presets + one-time tier migration (`rbac_manager_tier_migrated_v1`), `RTUNES_ADMIN_USER` bootstrap, reset codes | `db.ts`, `logger.ts`, `settings.ts`, `secretVault.ts`, `callerContext.ts` |
| `electron/scrobbler.ts` | Local play history logger (`users.sqlite -> user_play_history`), deferred personal ListenBrainz scrobble & feedback queue (`recordUserPlay`, `submitNowPlaying`, `submitRecordingFeedback`, `getScrobbleQueueStats`, `flushPendingScrobbles`) w/ canonical `INTEGRATIONS [scrobbler]` logging | `db.ts`, `logger.ts`, `settings.ts`, `auth/callerContext.ts`, `auth/rbac.ts`, `rpcHandlers.ts`, `api/openSubsonicRouter.ts`, `deviceSync.ts` |
| `electron/db.ts` | 5-domain WAL split (`getCoreDb`, `getCacheDb`, `getVideoDb`, `getStoreDb`, `getUsersDb`, `getDomainDatabaseHealth`), fast-fail ABI guard in `openConfiguredDb`, legacy `rtunes.sqlite` migration, `tracks_date_added_ai` trigger, `user_smart_playlist_prefs`, `computeTrackUid`, `getOrCreateServerDbInstanceId`, `getDeltaSyncBatch` (w/ auxiliary snapshot), `applyPlaybackDeltaSync`, `sync_applying_remote` trigger guard, `recalculateArtistPopularityScores`, `emitPendingApprovalsUpdate`, `closeAllDatabases` | `better-sqlite3`, `platform/`, `runtimeBus.ts`, `logger.ts` |
| `electron/settings.ts` | 4-profile mode resolution (`resolveAppMode`), `normalizeConfiguredServerUrl`, `resolveEffectiveRemoteServerUrl`, `resolveEffectiveRemoteServerToken`, `redactSettingsForCaller`, salted `scryptSync` PIN helpers, container-aware `sonicWorkerCount` clamp via `platformDriver.getAvailableCpuCores()`, `shuffleEnabled`/`repeatMode`/`smartPlaylistVisibleFields`, decoupled server transcode scratch (`serverTranscodeTempPath`, `serverTranscodeMaxGb`), `getSettings`, `saveSettings`, `testIntegrationConnection`, `getKeychainSecret`, `setKeychainSecret` | `db.ts`, `auth/callerContext.ts`, `auth/rbac.ts`, `platform/`, `logger.ts` |
| `electron/logger.ts` | `logger` (`debug`, `info`, `warn`, `error`), ring buffer, rotating log files under `RTUNES_DATA_DIR/logs` | `runtimeBus.ts` (`log:entry`) |
| `electron/indexer.ts` | Phased library scanner (scoped to dedicated roots with `nfsSharePath` fallback), `pruneOutOfScopeLibraryItems`, `deduplicateLibraryTracks`, ID3/Vorbis/artwork hydration routed through `normalizeProviderPayload`, non-blocking background lyric importer (`startBackgroundLyricImport`, `scheduleBackgroundLyricImport`), ListenBrainz/TheAudioDB atomic popularity (`lb_unique_listeners`, `audiodb_listeners`, `artist_top_track_plays`, `artist_total_plays`), debounced auto-run `rtunes-sonic` scheduling (`scheduleBackgroundSonicAnalysis`), TVMaze/IMDb posters, Audiobookshelf progress sync, `reconcileBackgroundWatchers`, `stopBackgroundWatchers` | `db.ts`, `settings.ts`, `metadataProviders.ts`, `sonicAnalyzer.ts`, `trackSources.ts`, `egenius/genreMatrix.ts`, `runtimeBus.ts` |
| `electron/metadataProviders.ts` | Admin-configurable metadata provider registry (`getMetadataProviders`, `saveMetadataProviders`, `getEnabledProvidersForDomain`) & schema normalization router (`normalizeProviderPayload` covering MusicBrainz, ListenBrainz, Last.fm, TheAudioDB, LRCLIB, TVMaze, IMDb) | `db.ts`, `logger.ts` |
| `electron/sonicAnalyzer.ts` | Persistent work-stealing `rtunes-sonic` (`bliss-rs`) pool paced by container-aware `sonicWorkerCount` (`0` to `platformDriver.getAvailableCpuCores() - 1`), live `sonic:progress` SSE/IPC emits (`activeTracks`, `tracksPerMin`), canonical `LIBRARY [sonic]` logging, `updateSonicWorkerCount`, `stopBackgroundSonicAnalysis`, 8-char hex `sonic_dna` + 32-bit Morton `sonic_zorder` encoder, `recomputeCslsHubness(k=10)`, `runBackgroundSonicAnalysis`, `getSonicAnalysisStats` | `db.ts`, `settings.ts`, `platform/`, `runtimeBus.ts`, `logger.ts`, `native/bliss-analyzer/` |
| `electron/trackSources.ts` | `buildTrackMatchKey`, `extractCanonicalMediaSubpath`, `resolveReachableTrackPath`, `scoreAudioQuality`, `parseAlternateSources`, `serializeAlternateSources` | `indexer.ts`, `mediaServer.ts`, `cacheTranscoder.ts` |
| `electron/genreParser.ts` | Pure parse-at-boundary genre helper (`parseGenres`, `getPrimaryGenre`, `formatGenresDisplay`, `hasGenre`, `matchRawGenresForTokens`): splits on `;`, `,`, `|` only (never `/`), deduplicates case-insensitively preserving display casing without mutating `tracks.genre` | `api/opensubsonic/format.ts`, `api/opensubsonic/browsing.ts`, `smartPlaylists.ts` |
| `electron/mediaServer.ts` | `handleMediaHttpRequest` & HTTP byte-range streaming (`/track`, `/video`, `/artwork`), dynamic FFmpeg live `.mkv`/`.avi` remuxing | `db.ts`, `settings.ts`, `trackSources.ts`, `transcoder/binaryManager.ts`, `server.ts` |
| `electron/cacheTranscoder.ts` | Local SSD LRU cache, 360p H.264/AAC video transcoder, 500×500 cover art sanitizer | `db.ts`, `settings.ts`, `trackSources.ts`, `transcoder/binaryManager.ts`, `runtimeBus.ts` |
| `electron/transcoder/binaryManager.ts` | Scheduled startup check (`runStartupTranscoderCheck`) & GitHub Releases auto-updater (`checkAndUpdateTranscoderBinaries`) for `FFmpeg` / `FFprobe` / `HandBrakeCLI` in `userData/bin`, `detectHardwareEncoder` (`vt_h264`/`nvenc`/`qsv`/`vaapi`/`libx264`) | `runtimeBus.ts`, `settings.ts` |
| `electron/smartPlaylistSortEngine.ts` | Dynamic `PRAGMA table_info('tracks')` schema introspection (`introspectTrackSchema`), SQL-safe multi-rule natural/typed sort engine, deterministic 64-char SHA-256/Murmur3 Seeded Random sort, & per-user visible field preferences (`getUserSmartPlaylistFieldPrefs`, `saveUserSmartPlaylistFieldPrefs`) | `db.ts`, `settings.ts`, `auth/callerContext.ts`, `logger.ts`, `smartPlaylists.ts`, `rpcHandlers.ts` |
| `electron/smartPlaylists.ts` | `evaluateSmartPlaylist`, `getPlaylistTracks`, `getPlaylistVideos`, revision-cached `getPlaylistTrackCountFast` / `getPlaylistVideoCountFast`, `generateRelativeM3u8`, Smart Playlist exclusion helpers | `db.ts`, `smartPlaylistSortEngine.ts`, `logger.ts` |
| `electron/egenius/*` | 4-Tier Multi-Engine AST `eGenius` Engine (`rtunes_hybrid`, `bliss_acoustic`, `listenbrainz_radio`): `index.ts` (mix gen, persisted `egenius_score`/`egenius_reason`/`egenius_breakdown_json`, `last_used_egenius_profile_id` resolution, `previewCandidates`, per-user profile CRUD), `types.ts`, `affinityProvider.ts` (ListenBrainz/LB Radio `/1/lb-radio/` + MusicBrainz + local scene), `tasteProfile.ts`, `sandboxEval.ts` (cross-engine zero-`eval` AST evaluator w/ `rtunes.*`, `bliss.*`, `lb.*`), `genreMatrix.ts`, `variantFilter.ts`, `scorer.ts` (arbitrary `5..500` limits), `sequencer.ts` (Seed-Anchored & Chained DJ Path walk) | `db.ts`, `sonicAnalyzer.ts`, `settings.ts`, `auth/callerContext.ts`, `logger.ts` |
| `electron/ai/llamaService.ts` | `node-llama-cpp` GGUF downloader/loader (`0–50%` / `50–100%`), `models-manifest.json` cache, 5-tool agent loop | `runtimeBus.ts`, `db.ts`, `settings.ts`, `egenius/affinityProvider.ts`, `egenius/genreMatrix.ts` |
| `electron/deviceSync.ts` | Unified MTP (`rtunes-mtp`) & UMS sync, dynamic multi-drive placement, `.retrotunes_catalog.json` manifest & reconciliation, `.scrobbler.log` delta sync, `deleteRegisteredDevice`, `reexportSyncedPlaylistM3u8` | `db.ts`, `smartPlaylists.ts`, `platform/`, `runtimeBus.ts` |
| `electron/shareManager.ts` | Direct NFS/SMB share persistence, mount/unmount, auto-detect | `db.ts`, `settings.ts`, `platform/` |
| `electron/platform/shared.ts` | Shared platform helpers (`getFallbackSecretPath`) | `platform/linux.ts`, `platform/win32.ts` |
| `electron/storeArr.ts` | rTunes Storefront catalog & `getAvailableStores`, multi-source Top Charts, Lidarr/Radarr/Sonarr/Audiobookshelf/Chaptarr requests, approval staging & live queue | `settings.ts`, `db.ts`, `servarrEngine.ts`, `auth/callerContext.ts`, `auth/rbac.ts`, `logger.ts` |
| `electron/servarrEngine.ts` | Unified ServarrEngine (`Lidarr`/`Radarr`/`Sonarr`): live metadata pull (`pullServiceMetadata`), `validateServiceSchema`, single-album `albumsToMonitor` scoping, `checkUserStoreQuota`, `buildOutboundPayload` dry-run | `db.ts`, `settings.ts`, `logger.ts`, `auth/callerContext.ts` |
| `electron/uploadWizard.ts` | Metadata lookup, `*arr` naming preview, file copy, scan trigger | `settings.ts`, `db.ts`, `logger.ts` |

---

## 5. Platform Drivers, Native Helpers & Scripts

| Module | Owns / Exports | Connects To |
|---|---|---|
| `electron/platform/types.ts` | `PlatformDriver` & `CpuQuotaInfo` interfaces (`getAvailableCpuCores`, `getCpuQuotaInfo`) | `darwin.ts`, `win32.ts`, `linux.ts` |
| `electron/platform/index.ts` | Selects active `platformDriver` (`darwin` / `win32` / `linux`), re-exports `CpuQuotaInfo` | All backend modules needing OS ops |
| `electron/platform/darwin.ts` | macOS `diskutil`, Keychain, `mount_nfs`/`smbutil`, `rtunes-mtp` (`libmtp`), host CPU core reporting | `native/rtunes_mtp.c` |
| `electron/platform/win32.ts` | Windows WMI/PowerShell volumes, `safeStorage` via `runtimeBus`, AutoPlay registry, `rtunes-mtp.exe` (WPD), host CPU core reporting | `runtimeBus.ts`, `native/rtunes_wpd.cs` |
| `electron/platform/linux.ts` | Linux `udisksctl`, `secret-tool`/`safeStorage` via `runtimeBus`, `rtunes-mtp`, cgroup v2 (`cpu.max`) / v1 (`cpu.cfs_quota_us`) + cpuset (`parseCpuSetCount`) container-aware CPU quota resolution | `runtimeBus.ts` |
| `native/rtunes_mtp.c` | macOS `libmtp` CLI helper -> `.toolchain/bin/rtunes-mtp` | `scripts/electron-tasks.mjs` |
| `native/rtunes_wpd.cs` | Windows WPD (`PortableDeviceApi`) CLI helper -> `.toolchain/bin/rtunes-mtp.exe` | `scripts/electron-tasks.mjs` |
| `native/bliss-analyzer/*` | Pure-Rust `rtunes-sonic` (`bliss-audio` + `symphonia`) CLI worker (`--batch-stdin` + single-file) emitting 8D Sonic DNA, Morton Z-order, & acoustic features | `Dockerfile`, `electron/sonicAnalyzer.ts` |
| `scripts/electron-tasks.mjs` | Cross-platform MTP compiler, native module rebuilder, Electron launcher | `package.json` scripts |
| `scripts/smoke-test.mjs` | Isolated end-to-end smoke suite (`npm run test:smoke`): 5-DB `doctor`, `AES-256-GCM` vault, RBAC `401`/`403` & `Highest Access Wins`, `manageServerSettings` RBAC & scratch storage isolation, staged approvals + SSE, scrobble queue + `/api/sync/playback`, `headless-client` & `cli.js client sync`, Pass 6A/6B/6C `eGenius` engines/limits/persisted scores/preview | `dist-electron/cli.js`, `package.json` |

---

## 6. Modular Agent Docs & Architecture Specs (`docs/`)

| Document | Scope & When to Read |
|---|---|
| `AGENTS.md` | Lean root governance router (< 180 lines) + Context Routing Table |
| `docs/agent/UI_DESIGN_AQUA.md` | Snow Leopard Aqua CSS contract, single-row toolbar rules, Preferences Visibility Matrix |
| `docs/agent/RBAC_AND_SECURITY.md` | 4-tier RBAC, `manageServerSettings` vs `manageApiKeys`, `AES-256-GCM` vault, ListenBrainz isolation |
| `docs/agent/DATABASE_AND_INDEXER.md` | 5-DB SQLite split, FTS5 scale, `bliss-rs` Sonic DNA pipeline, POSIX paths & `PlatformDriver` |
| `docs/agent/EGENIUS_ENGINE.md` | 4-tier `eGenius` Studio, 3 engines, zero-`eval()` AST sandbox, playlist columns, Genre Map, Pre-Alpha AI |
| `docs/agent/RUNTIME_AND_TESTING.md` | App profiles, Docker constraints, 4-phase boot order, CLI commands, extending `scripts/smoke-test.mjs` |
| `docs/specs/future/EPOD_SYNC_PROTOCOL.md` | Future ePod Sync Protocol (`rtunes-sync-manifest/v1`, `rtunes-device-feedback/v1`, USB Pairing, `.rtunes-device.json` presets) |
