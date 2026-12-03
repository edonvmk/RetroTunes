# Unified ePod Sync Protocol & Portable Device Architecture Specification

> **Scope:** Future reference specification for the ePod sync engine rebuild. **Read ONLY when modifying `electron/deviceSync.ts`, `src/components/DeviceSummaryView.tsx`, `src/components/AddDeviceWizardModal.tsx`, or implementing companion/firmware integrations.**

---

## 1. Persistent Hardware Identity & Device Presets (`.rtunes-device.json`)
- **Zero Server-Side Hardware Bloat:** Server databases (`core.sqlite`) never ship giant static lookup tables of third-party DAP SKUs. Instead, portable hardware behavior lives cleanly inside:
  1. SQLite `devices` table keyed by persistent `uuid` and/or USB/MTP `serial`, plus
  2. Portable **`.rtunes-device.json`** profile manifests stored directly on the player root (for UMS/SD players, Rockbox, Innioasis Y2 / Y2 Reborn, and Companion apps) so plugging a configured player into *any* RetroTunes desktop immediately recognizes its layout and capabilities.
- **Built-In Guided Onboarding Hardware Presets (`AddDeviceWizardModal.tsx`):**
  - **Classic ePod / UMS Mass Storage:** Standard `Root/Music/<Artist>/<Album>/<Track>`, `Root/Playlists/<Name>.m3u8` (POSIX paths, `../Music/...`), `Root/Videos/...`, `Root/Pictures/...`, `Root/Books/...`, `Root/Audiobooks/...`.
  - **Innioasis Y2 / Y2 Reborn (`y2-reborn`):** MTP/UMS hybrid preset targeting 360p/480p compatible video profiles, clean cover-art sizing (`500x500` JPEG), normalized ID3v2.3 tags, and `Root/Playlists/*.m3u8`.
  - **Rockbox DAP (`rockbox`):** UMS preset enabling `.scrobbler.log` delta play-count & timestamp reconciliation (`last_processed_scrobble_ts`), Rockbox database tag compatibility, and clean `.m3u8` relative POSIX paths.
  - **Android / Custom Companion App (`companion-app`):** Uses the Zero-Login Desktop-Bridged USB Pairing and HTTP/JSON manifest contracts below.
- **Device & Firmware Safety Lock (Non-Negotiable):**
  - Disconnected devices stay hidden in the sidebar by default (`showOfflineDevices` toggle in **Prefs -> Devices**) while preserving UUID, sync rules, and play-state deltas.
  - Play counts always reconcile via timestamped `.scrobbler.log` / `rtunes-device-feedback/v1` deltas (`device_play_state`) — **never** blindly overwritten.
  - Future firmware update tooling must enforce **strict same-branch OS locking** and **block writes** to critical bootloader/partition regions (`PRELOADER`, `PMT`, `SEC_RO`).

---

## 2. `rtunes-sync-manifest/v1` — Declarative Sync Contract
Describes the desired content state pushed from RetroTunes Desktop / Server to any connected player or Companion App so syncs are idempotent, resumable, and verifiable across MTP, UMS, or USB-bridged TCP:

```json
{
  "schema": "rtunes-sync-manifest/v1",
  "manifestId": "uuid-v4",
  "generatedAt": "2026-12-03T12:00:00.000Z",
  "serverInstanceId": "uuid-v4",
  "device": {
    "uuid": "device-persistent-uuid",
    "name": "Y2 Reborn",
    "presetId": "y2-reborn",
    "transportMode": "mtp | ums | usb-bridge",
    "storagePoolId": "external-sd"
  },
  "policy": {
    "transcodeAudio": "copy | aac-256 | mp3-320",
    "transcodeVideo": "epod-360p-h264",
    "deleteOrphans": true,
    "preservePathStyle": "posix-relative"
  },
  "tracks": [
    {
      "trackUid": "sha256-or-deterministic-uid",
      "deviceRelPath": "Music/Artist/Album/01 - Track.flac",
      "sizeBytes": 28419201,
      "mtimeMs": 1733184000000,
      "sha256Prefix": "optional-fast-hash",
      "syncRev": 4210
    }
  ],
  "videos": [
    {
      "videoUid": "deterministic-video-uid",
      "deviceRelPath": "Videos/Movies/Example (2009).mp4",
      "sizeBytes": 391204111
    }
  ],
  "playlists": [
    {
      "playlistUid": "playlist-12",
      "name": "eGenius: Midnight Mix",
      "deviceRelPath": "Playlists/eGenius - Midnight Mix.m3u8",
      "entries": ["../Music/Artist/Album/01 - Track.flac"]
    }
  ]
}
```

- **Path Discipline:** Every `deviceRelPath` and playlist entry uses strict POSIX forward slashes (`path.posix`); Windows backslashes (`\`) are forbidden.
- **Reconciliation Engine:** Compares `tracks[]` + `videos[]` against the device's persisted `.retrotunes_catalog.json` / Companion inventory to compute minimal `upload[]`, `skip[]`, and `prune[]` operations without re-copying unchanged files.

---

## 3. `rtunes-device-feedback/v1` — Bidirectional Scrobble, Rating, & Playback Delta Contract
Captures offline listening activity, 3-state ♥/⊘ feedback (`loved: -1 | 0 | 1`), star ratings, and audiobook/video bookmarks recorded on the portable hardware while disconnected:

```json
{
  "schema": "rtunes-device-feedback/v1",
  "deviceUuid": "device-persistent-uuid",
  "userId": 1,
  "exportedAt": "2026-12-03T15:30:00.000Z",
  "lastProcessedEventTs": 1764775800,
  "events": [
    {
      "eventId": "device-monotonic-or-uuid",
      "trackUid": "deterministic-track-uid",
      "deviceRelPath": "Music/Artist/Album/01 - Track.flac",
      "type": "play | feedback | progress",
      "playedAt": 1764775612,
      "playCountDelta": 1,
      "loved": 1,
      "starRating": 4.5,
      "positionSec": 0
    }
  ]
}
```

- **Idempotency & Scrobbler Integration:**
  - Server/Desktop tracks `lastProcessedEventTs` per `deviceUuid` in `device_play_state` so re-plugging or retrying after an interrupted USB transfer never double-counts listens.
  - Verified `play` events write into `user_play_history` (`electron/scrobbler.ts`) with strict user-key isolation (`users.listenbrainz_token`, never the server catalog hydration key).
  - Verified `feedback` (`loved: -1 | 0 | 1`) updates `user_track_state` (and global fallback for single-owner setups) and invalidates `tasteProfile.ts` centroids (`user.taste_likeliness`).

---

## 4. Zero-Login Desktop-Bridged USB Pairing (3-Mode Companion App Architecture)
Allows an offline portable DAP or Android Companion App (including Y2 Reborn Android firmware) to pair and sync with a user's `rTunes-Server` or Desktop library over USB without typing server URLs, passwords, or OIDC logins on tiny hardware controls:

1. **Mode 1 — USB-Bridged Desktop Companion (Zero-Login):**
   - Desktop RetroTunes detects the device over USB (ADB reverse port forward, USB-NCM local link, or MTP/UMS drop-box directory `.rtunes-bridge/`).
   - Desktop acts as an authenticated proxy using the user's already-signed-in Desktop session token -> streams `rtunes-sync-manifest/v1` diffs, transcodes missing 360p videos locally (or fetches pre-transcoded streams from server), writes files + playlists, and ingests `rtunes-device-feedback/v1` back upstream.
   - Zero credentials, TLS certs, or server hostnames are stored on the handheld unless explicitly promoted to LAN/Remote mode.
2. **Mode 2 — Direct LAN Wi-Fi Companion:**
   - Optional 1-click **"Pair Wi-Fi Companion (QR / USB Provision)"** from **Prefs -> Devices**: pushes a scoped device-pairing bearer token + `serverUrl` + user identity directly onto `.rtunes-device.json` over USB so the player can pull delta playlists or push feedback over home Wi-Fi without on-device keyboard typing.
3. **Mode 3 — Offline Portable Storage Fallback (UMS / MTP Only):**
   - When no Companion service runs on the player (classic Rockbox, stock Y2, stock MTP players), Desktop writes standard `.m3u8` + `.retrotunes_catalog.json` + media files directly via `rtunes-mtp` / UMS and parses `.scrobbler.log` / `.retrotunes_plays.json` on reconnect.

---

## 5. Phased Implementation Plan (Future Milestones)
- **Phase A (UMS/MTP Cleanups & Presets):** Add `.rtunes-device.json` read/write and hardware preset selector (`Classic ePod`, `Y2 Reborn`, `Rockbox`, `Companion App`) inside `AddDeviceWizardModal.tsx` and `DeviceSummaryView.tsx`.
- **Phase B (`rtunes-sync-manifest/v1` + `rtunes-device-feedback/v1` Core):** Extract deterministic diff planner & idempotent feedback ingester in `electron/deviceSync.ts` feeding `scrobbler.ts` + `user_track_state`.
- **Phase C (USB-Bridged Companion Daemon):** Optional lightweight loopback/USB-serial/ADB bridge channel managed behind `electron/platform/` drivers (keeping `deviceSync.ts` platform-agnostic).
