# `eGenius` 4-Tier Multi-Engine AST System, Genre Map, & AI Playlist Rules

> **Context:** Read this doc when modifying `electron/egenius/*`, `electron/ai/*`, `src/components/EGeniusStudioModal.tsx`, `src/components/GenreMapTab.tsx`, or playlist UI/columns in `src/App.tsx` / `VirtualizedMediaViews.tsx`.

---

## 1. Headless 4-Tier Multi-Engine Core (`electron/egenius/`)
Zero `BrowserWindow` dependencies; shared cleanly across desktop IPC, Web UI `/rpc`, and CLI (`npm run cli -- playlist egenius`):
- **Three Native Scoring Engines (`engine: 'rtunes_hybrid' | 'bliss_acoustic' | 'listenbrainz_radio'`):**
  1. **`rtunes_hybrid` (Default):** Combines `bliss-rs` 8D Sonic DNA (w/ CSLS hubness + Z-score zoom), Asymmetric Cosine / PMI genre matrix, ListenBrainz/MusicBrainz scene graph, era proximity, Bayesian relative depth, and `user.taste_likeliness`.
  2. **`bliss_acoustic`:** Pure acoustic `bliss-rs` generator supporting `blissMode: 'seed_anchored' | 'chained_path'` (greedy step-by-step DJ path $A \rightarrow B \rightarrow C$) and `blissMetric: 'cosine' | 'euclidean'`.
  3. **`listenbrainz_radio`:** Queries `/1/lb-radio/` (`easy | medium | hard`) with 24h `external_metadata_cache` caching, intersected against owned SQLite tracks.
- **Arbitrary Track Counts (`5..500`) & Dynamic Anti-Clumping (`scorer.ts`, `sequencer.ts`):** Presets `10 | 25 | 50 | 75 | 100` plus custom `5..500`. Dynamically scales SQL candidate limits, top pool (`max(120, limit * 4)`), and artist caps (`maxOtherArtistTracks = max(1, ceil(limit / 25))`) with `minArtistGap` sliding window.
- **Persisted Mix Telemetry (`core.sqlite -> playlist_tracks`):** Stores `egenius_score`, `egenius_reason`, and `egenius_breakdown_json` per track so score breakdowns open instantaneously from SQLite and survive restarts.
- **Profile Resolution Precedence (`electron/egenius/index.ts`):** (1) Signed-in user's explicit `is_default = 1` custom profile -> (2) `users.last_used_egenius_profile_id` -> (3) Built-in `Balanced Discovery` (`id: -1`).

---

## 2. Zero-`eval()` Sandboxed AST Evaluator (`electron/egenius/sandboxEval.ts`)
- Never use `eval()`, `new Function()`, or dynamic code execution.
- Custom formulas (Stage 3) and DSP scripts (Stage 4) compile to a validated AST (max 500 AST nodes & eval steps; blocked `__proto__`/`constructor`/global access) against read-only namespaces:
  - `rtunes.*` (`composite`, `scene`, `era`, `variant_sim`)
  - `bliss.*` (`euclidean_sim`, `cosine_sim`, `chain_step_sim`, `hex_match`, `csls`, `z_sim`, `bpm_ratio`)
  - `sonic.*` (8D normalized traits, `csls`, `sim`, `z_sim`, `bpm_ratio`, `hex_match`)
  - `genre.*` (`raw`, `pmi`, `asym_cosine`)
  - `lb.*` (`radio_score`, `similar_artist`, `track_plays`, `track_listeners`, `artist_top_plays`, `artist_total_plays`, `replay_ratio`)
  - `pop.*` (`relative`, `log_ratio`, `rarity`), `track.*`, `user.*` (`loved`, `rating`, `play_count`, `taste_likeliness`).
- `tasteProfile.ts` builds cached per-user positive/negative Sonic DNA centroids from 3-state feedback (`-1 | 0 | 1`). Disliked (`loved = -1`) tracks are hard-excluded by default.

---

## 3. 4-Tier Studio UI, Live Preview Sidebar, & Playlist Columns
- **`EGeniusStudioModal.tsx`:** 3-column Brushed-Metal Aqua modal (`[Saved Profiles] | [1. Genius Mix / 2. Tone Board / 3. Studio Console / 4. Custom DSP] | [Live "Genius Preview" Sidebar]`). Tabs 1–3 auto-debounce `egenius:previewCandidates` (200ms, read-only); Tab 4 requires explicit `Refresh Preview` / `Ctrl+Enter` and tracks rank-delta badges (`▲ +N`, `▼ -N`, `NEW`).
- **3 Separate Table Column Profiles:** `tableColumnsJson` (Library), `playlistColumnsJson` (Standard/Smart Playlists: hides popularity/format/cache clutter by default), and `egeniusPlaylistColumnsJson` (adds interactive `eGenius Score` badge pill). Track rows have zero inline `Why?` pill buttons; clicking the `eGenius Score` badge opens the persisted breakdown popover.

---

## 4. Self-Tuning Genre Map (`electron/egenius/genreMatrix.ts`) & Pre-Alpha AI Generator
- **Genre Map:** Indexes 100% of artists & multi-value genres into `artist_genre_weights` + symmetric `subgenre_affinity_matrix` (Method 1 local Ochiai + optional Method 2 Last.fm similarity; preserves `is_user_locked = 1`), evaluated on-the-fly in memory without persisting an artist-to-artist table.
- **Pre-Alpha AI Generator (`electron/ai/llamaService.ts`):** Zero install/startup GGUF downloads; downloads only when user clicks Continue; strict `0%–50%` download / `50%–100%` RAM load progress bar w/ `AbortController` cancel and context disposal on close; tool-only catalog queries (`search_local_catalog`, `query_by_scene_matrix`, etc.).
