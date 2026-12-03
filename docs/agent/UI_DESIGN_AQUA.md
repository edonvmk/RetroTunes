# RetroTunes UI Design & Snow Leopard Aqua Contract

> **Context:** Read this doc when modifying `src/styles/rtunes.css`, `src/config/preferencesRegistry.ts`, `src/components/*`, or `src/App.tsx`.

---

## 1. Mandatory Visual Aesthetic & Brand Purity
- **Aesthetic Lock:** Late-2000s (2009 Mac OS X Snow Leopard / iTunes 9–10) skeuomorphic **Aqua & Brushed Metal** (`src/styles/rtunes.css`).
- **Required Visual Elements:**
  - Brushed-metal chrome titlebar (`top-chrome`) & unified transport header (`LcdPlaybackHeader.tsx`).
  - Inset green-yellow backlit **LCD status display** (`lcd-panel`) with diamond scrubbing, elapsed/remaining time, and track/sync status.
  - **3D Cover Flow** browser (`CoverFlowStage`) + virtualized **blue/white striped** media tables (`#ffffff` / `#eff4fa`) capable of smooth 100k+ scrolling.
  - Glossy Aqua blue pill buttons (`.aqua-btn.primary`), brushed-silver secondary buttons (`.aqua-btn`), segmented controls (`.segmented-group` / `.segmented-btn`), recessed group boxes (`.aqua-group-box`), and beveled banners (`.aqua-banner.info | warn | danger`).
- **Strictly Forbidden:**
  - Flat modern dark-mode drift or Tailwind utility dark cards.
  - Inline row button clutter inside table cells (keep track actions cleanly in the row context menu or dedicated columns such as `eGenius Score`).
  - Legacy trademarked names anywhere in `src/`, `electron/`, `native/`, `index.html`, `package.json`, or scripts (use **RetroTunes**, **rTunes**, **rTunes Store**, and **ePod**).

---

## 2. Single-Row Toolbars & 2-Level Preferences Hierarchy (`src/config/preferencesRegistry.ts`)
- **Single-Row Toolbar Rule:** Preferences top toolbar (`.prefs-toolbar` + `.prefs-tab-btn`) **must stay strictly on a single horizontal row** (`flex-wrap: nowrap`, `<= 7` compact tabs inside `900px` modal width).
- **2-Level Max Navigation:** Inner tab navigation uses centered `.prefs-subtabs` wrapping `.segmented-group` / `.segmented-btn` (never deeper than 2 levels).
- **Registry-Driven Placement:** All top-level Preferences tabs, allowed modes, scopes (`local_app`, `user_account`, `server_admin`), and RBAC permissions are declared in `src/config/preferencesRegistry.ts`. Never add ad-hoc tabs outside the registry.
- **Modal Footer Utilities:** `Live Logs & Diagnostics` (`viewServerLogs` gated) and `About & Credits` live as compact silver `.aqua-btn` utility triggers on the **bottom-left** of `.aqua-window-footer` (opposite `Cancel` & `Save Preferences`).

### Preferences Placement & App-Profile Visibility Matrix

| Tab ID | Label | Scope | Visible App Modes | Gating Rule | Sub-Tabs / Contents |
|---|---|---|---|---|---|
| `general` | `General` | `local_app` | All 4 modes | Always visible | App Profile/Source (in client/standalone modes), UI Scale, LCD Click Behavior, Feedback/Rating Coupling, 3-Profile Table Columns (`Library`, `Playlists`, `eGenius Playlists`) |
| `account` | `Account` | `user_account` | All 4 modes | Always visible | Remote Server Connection & Auth (`remote-client`), My Account & Profile, Personal ListenBrainz + Local Scrobble Queue (`uac:*`), Change Password |
| `devices` | `Devices` | `local_app` | All 4 modes *(1st-class priority)* | `featDevicesSync >= 1` & headless sidebar check | `Connected Players` (offline toggle, AutoPlay MTP, registered players, ready for `.rtunes-device.json` presets & Companion pairing) · `Sync & ePod Video` (`enableClientLocalTranscoding`, `hardwareAccelMode`) |
| `libraryCache` | `Library & Cache` / `Local Cache` | `local_app` | `standalone`, `remote-client` *(hidden on servers)* | `localCacheTier >= 1` (in server context) | *Standalone:* `Paths & Shares` (roots, shares, watchers, hydration, sonic) · `SSD Cache & Binaries` (SSD quota, FFmpeg/HandBrake). *Remote Client:* Local SSD quota + `Role Cache Quota` warn banner only |
| `genreMap` | `Genre Map` | `user_account` | All 4 modes | `featGenreMap >= 1` & server sidebar check | `<GenreMapTab />` (2D Subgenre Adjacency Matrix + Artist Scene Tester) |
| `storeApis` | `Store & APIs` | `server_admin` | All 4 modes | `manageApiKeys >= 1` | Server ListenBrainz Hydration Key, Lidarr/Radarr/Sonarr, TMDB/TVDB/Last.fm/TheAudioDB, Plex/ABS/Chaptarr/Immich (remote-saved via `invokeRemoteRpc` in remote desktop admin) |
| `serverSystem` | `Server & System` | `server_admin` | `desktop-server`, `headless-server`, `remote-client` (desktop only) | `manageServerSettings >= 1` (+ `hasElectronBridge` on `remote-client`) | `Host & Media` (HTTP Port/Docker-locked profile, Web UI, sidebar visibility, media roots, shares, watchers, hydration) · `Security & RBAC` · `Transcoder & Sonic` (`serverTranscodeTempPath`, `serverTranscodeMaxGb`, binaries, `bliss-rs`) · `Maintenance` |

---

## 3. Portable Hardware & FOSS Attribution Rules
- **Devices & Portable Players First-Class:** Keep `Devices` prominent in both the left Source Sidebar and Preferences so MTP/UMS/Rockbox/ePod sync stays effortless.
- **FOSS Credits Rule (`CREDITS.md` + `AboutCreditsModal.tsx`):** Adding any `npm` dependency, external CLI binary/sidecar, protocol library, firmware integration, or external API **MUST** update [`CREDITS.md`](../../CREDITS.md) and `src/components/AboutCreditsModal.tsx`.
