# RetroTunes (`v0.2.0` -> `v0.3.0`) Live Bug & Polish Log

> **Agent Instructions:** When asked to process this log, resolve `[OPEN]` items by severity (`[HIGH]` -> `[MED]` -> `[LOW]`), obey `docs/agent/UI_DESIGN_AQUA.md` and RBAC rules, verify with `npm run typecheck` + `npm run test:smoke`, and mark resolved items `[FIXED - <commit>]`.

## [OPEN] High-Level / Blockers (`[HIGH]`)


## [OPEN] Moderate Bugs & UX Friction (`[MED]`)


## [OPEN] Minor Aqua Polish & Cosmetic (`[LOW]`)


---

## [FIXED] Archive
- **[FIXED - Pass 9C]** *Local Cache expandable sidebar tree & cross-library filtering + Lidarr existing-album monitor promotion* (`src/App.tsx`, `electron/storeArr.ts`): Replaced the `LIBRARY` header dropdown with the `▶`/`▼` disclosure triangle on `Local Cache` (filtering `Music`, `Movies`, `TV Shows`, `Music Videos`, etc. to locally cached items), and promoted existing unmonitored Lidarr albums (`HTTP 400` `"already been added"`) via `PUT /api/v1/album/monitor` + `AlbumSearch`.
- **[FIXED - Pass 9B]** *Background metadata hydration not starting on boot/watcher reconcile & Store/Lidarr false "In Library" for 0-file entries* (`electron/indexer.ts`, `electron/storeArr.ts`): Triggered `startBackgroundMetadataTrickle()` from `reconcileBackgroundWatchers()` with `LIBRARY [hydration]` logging, and required `trackFileCount > 0` (Lidarr), `hasFile` (Radarr), or `episodeFileCount > 0` (Sonarr) before marking `alreadyInLibrary: true`.
- **[FIXED - Pass 9A]** *Symfonium cached/provider streams using `createBookmark`/`deleteBookmark` instead of `scrobble.view`* (`electron/db.ts`, `electron/api/openSubsonicRouter.ts`): Added `user_bookmarks` persistence and inferred completed-play scrobbling on `deleteBookmark` (with 120s dedupe window).
- **[FIXED - Pass 8B]** *Symfonium `/rest/scrobble` not updating `last_played` / Smart Playlist "Last Played" rules* (`electron/api/openSubsonicRouter.ts`, `electron/smartPlaylists.ts`): Added multi-`id`/`time` parsing, Unix ms/sec normalization, `tracks.last_played` + `user_track_state.last_played_at` updates, and per-user `user_track_state.last_played_at` resolution in `smartPlaylists.ts`.
-**[LOW] [Search]** When searching, after a period of time or scrolling and DB reloads Filter is cleared but search box stays populated. (Expected: Filter should stay applied until box is cleared or more has been typed) `[FIXED - 73994a9]`
- **[FIXED - Pass 7C]** *Unconnected playback/resume RPCs & dead `/api/v1/stream` stub* (`src/App.tsx`, `electron/server.ts`, `tsconfig.json`): Wired `tracks:nowPlaying` on audio track start, wired periodic (15s) + pause/ended `videos:updateProgress` and audiobook `-30s`/`+30s` `audiobooks:updateProgress` persistence, removed the unserved `/api/v1/stream` route check, purged dead exports/CSS, and enabled `noUnusedLocals: true` across renderer and Electron configs.
- **[FIXED - Pass 7B]** *Search filter cleared on background DB/library reload while search box stays populated* (`src/App.tsx`): Replaced stale-closure `searchQuery` captures inside the mount `useEffect` (`indexer:batchCommitted`, `indexer:progress`, `library:updated` -> `refreshAllData()`) with `searchQueryRef.current` and staleness guards in `runRefreshAllData` and the search debounce effect.