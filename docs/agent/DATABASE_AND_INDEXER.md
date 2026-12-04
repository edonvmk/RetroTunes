# Database Architecture, Path Discipline, & Indexer Pipeline

> **Context:** Read this doc when modifying `electron/db.ts`, `electron/indexer.ts`, `electron/sonicAnalyzer.ts`, `electron/shareManager.ts`, `electron/smartPlaylists.ts`, `electron/trackSources.ts`, `electron/cacheTranscoder.ts`, or `electron/platform/*`.

---

## 1. Five-Domain WAL SQLite Split (`electron/db.ts`)
All databases live in `RTUNES_DATA_DIR` (`core.sqlite`, `affinity_cache.sqlite`, `video.sqlite`, `store.sqlite`, `users.sqlite`), opened with synchronous `better-sqlite3` + WAL + `openConfiguredDb` ABI guard:
1. **`core.sqlite` (`getCoreDb()` / `getDb()`):** `tracks` (w/ deterministic `track_uid`, `sync_rev`, `lb_unique_listeners`, `audiodb_listeners`, `artist_top_track_plays`, `artist_total_plays`, `sonic_dna`, `sonic_zorder`, `sonic_features_json`, `csls_r_k`, `sonic_analyzed_at`), `tracks_fts`, `playlists`, `playlist_tracks` (w/ `egenius_score`, `egenius_reason`, `egenius_breakdown_json`), `user_track_state`, `smart_playlists` view, `smart_playlist_exclusions`, `artist_genre_weights`, `subgenre_affinity_matrix`, `settings`, `network_shares`, `devices`, `device_play_state`, `sync_tombstones`.
2. **`affinity_cache.sqlite` (`getCacheDb()`):** `artist_affinity_cache`, `track_affinity_cache`, `external_metadata_cache`.
3. **`video.sqlite` (`getVideoDb()`):** `videos`, `videos_fts`, `playlist_videos`, `tv_episodes`, `books`, `audiobooks`, `photos`, `cache_jobs` (`transcode_jobs` view), `watch_progress`, `user_video_progress`, `user_audiobook_progress`.
4. **`store.sqlite` (`getStoreDb()`):** `store_requests` (with approval staging), `arr_sync_cache`, `upload_history`.
5. **`users.sqlite` (`getUsersDb()`):** `users` (w/ `last_used_egenius_profile_id`), `roles`, `user_roles`, `user_permission_overrides`, `sessions`, `password_reset_tokens`, `user_play_history`, `user_egenius_profiles`.

All schema evolution uses idempotent `ALTER TABLE` / `CREATE INDEX IF NOT EXISTS` migrations so existing databases upgrade cleanly in place.

---

## 2. Scale, Performance, & Indexer Scoping (`electron/indexer.ts`)
- **Zero Live Storage Scans on UI Typing/Queries:** Search (`tracks:search` default limit `200000` via FTS5) and Smart Playlists (`smartPlaylists.ts`) query indexed SQLite exclusively.
- **Dedicated Media Root Scoping:** Library scanning scans only configured media roots (`musicRootPath`, `videoRootPath`, `tvRootPath`, `musicVideosRootPath`, `booksRootPath`, `audiobooksRootPath`, `photosRootPath`) with `nfsSharePath` as explicit fallback. `pruneOutOfScopeLibraryItems` & `deduplicateLibraryTracks` maintain clean paths without dropping playlist entries.
- **Multi-Source Popularity & Bayesian Baseline (`recalculateArtistPopularityScores`):** Personal `play_count` is isolated from global counts (`global_listen_count` LB + `lastfm_plays` + `audiodb_plays`). Normalized metrics (`Rel. Score`, `Rarity Mult.`, `Final Score`) are bounded relative to each artist's Bayesian-smoothed studio baseline.
- **Server Transcode Scratch Separation (`electron/settings.ts`):** Server FFmpeg temporary/transcode storage uses `serverTranscodeTempPath` / `serverTranscodeMaxGb`, strictly decoupled from desktop client SSD cache (`localCachePath` / `cacheMaxSizeGb`).

---

## 3. Pure-Rust `bliss-rs` Sonic DNA Pipeline (`native/bliss-analyzer/`, `electron/sonicAnalyzer.ts`)
- **`rtunes-sonic`** runs via persistent `--batch-stdin` work-stealing workers (`symphonia` 0.6 all-codecs + `ffmpeg` WAV fallback) outputting an 8-float acoustic vector `[0..1]`, 8-character uppercase hex `sonic_dna`, and 32-bit interleaved Morton `sonic_zorder`.
- **Worker Concurrency Limiter (`sonicWorkerCount` `0` to `CPU cores - 1`) & Subsystem Toggles (`sonicEnabled`, `transcoderEnabled`):** Scales active `rtunes-sonic` worker processes dynamically from `AppSettings.sonicWorkerCount` (`0` = paused/off, default `Math.min(2, cores - 1)`), auto-running on boot and after scans when `sonicEnabled === true`. Setting `sonicEnabled = false` stops active workers and disables acoustic similarity in `eGenius` (`bliss_acoustic`) and OpenSubsonic (`getSimilarSongs2`); setting `transcoderEnabled = false` disables FFmpeg bitrate transcoding. Unreadable/corrupt audio decode attempts stamp `sonic_analyzed_at` so they do not stall future runs indefinitely; CSLS hubness (`recomputeCslsHubness(k=10)`) updates every `500` tracks and at completion.
- Missing `rtunes-sonic` binary on local Windows/macOS dev environments must degrade gracefully without failing library scans.

---

## 4. "Bi-Lingual" Path Discipline & Platform Driver Separation
- **Local OS FS Paths:** Always use `path.join` / `path.resolve`.
- **SQLite Keys, Share Subpaths, & Portable Device Paths:** Always use strict POSIX forward slashes (`path.posix`) and never leak Windows `\` into SQLite keys, MTP commands, or `.m3u8` exports (`../Music/...`).
- **Platform Drivers (`electron/platform/{darwin,win32,linux}.ts`):** All OS volume enumeration, unmount/rename, credential store, NFS/SMB mounting, and native MTP binary invocations belong behind `PlatformDriver` — forbid inline `process.platform === ...` branching in shared UI, DB, or sync logic.
