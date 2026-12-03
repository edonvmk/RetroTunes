# RetroTunes (rTunes) — Unified ePod Sync Protocol & Transport Spec (`v1`)

**Status:** Planned Architecture (Pre-Implementation RFC)  
**Target Subsystems:** `electron/deviceSync.ts` (ePod Engine Rebuild), `/api/v1/sync/*`, Future Android Companion App

---

## 1. Core Principle: One iTunes Workflow, Pluggable Transports

Dedicated MP3 players (Mass Storage and MTP) remain a primary target of RetroTunes alongside the future Android Companion App. Every device type shares **one Sync Planner**, **one UI**, and **one canonical manifest schema** so users get the exact same late-2000s iTunes workflow regardless of hardware:

* **Single UI Surface:** Every registered player appears under **Devices** in the left sidebar with the same Summary header, 4-segment capacity bar (`Audio` / `Video` / `Other` / `Free`), checked-playlist tree, transcode preset, and `eGenius` auto-refresh toggle.
* **Shared `ePodSyncPlanner`:** Computes `add[]`, `updateMetadata[]`, `remove[]`, playlist exports, and transcode queues purely from `core.sqlite` + the device's last-known ledger. It has zero knowledge of USB cables, MTP handles, or HTTP sockets.
* **Three Pluggable Transport Drivers:**

| Driver | Target Hardware | File & Metadata Transport | Feedback Ingestion (Device -> rTunes) |
| :--- | :--- | :--- | :--- |
| **`MassStorageDriver`** | Classic iPods (Rockbox), Y2Linux, SD cards, USB MSC DAPs | Direct filesystem I/O + `.m3u8` playlists + optional hidden `.rtunes-manifest.json` sidecar | Parses `AUDIOSCROBBLER/1.1` `.scrobbler.log` (`L` = play, `S` = early skip) and player favorites |
| **`MtpDriver`** | Stock MTP MP3 players, Walkman, non-app Android devices | Native MTP / WPD object transfers tracked against `core.sqlite` device ledger (`device_synced_tracks`) | Ledger diffing + optional `.scrobbler.log` pull when exposed in MTP storage |
| **`RTunesCompanionDriver`** | Android phones & Android DAPs running the `rTunes` app | HTTPS over LAN/WAN, `adb reverse` USB tunnel, or `AOA 2.0` USB bulk pipe | Structured JSON feedback queue (plays, skips, stars, 3-state Love/Dislike `1 / 0 / -1`, playlist edits) |

---

## 2. Unified Sync Manifest (`rtunes-sync-manifest/v1`)

The planner emits one canonical manifest per sync pass. `RTunesCompanionDriver` sends it directly as JSON; `MassStorageDriver` writes a compact copy to `<deviceRoot>/.rtunes-manifest.json` so subsequent USB 2.0 syncs diff in milliseconds instead of re-reading thousands of audio tags.

```json
{
  "schemaVersion": "rtunes-sync-manifest/v1",
  "syncId": "sync_01JFK8W9T3M7X2P4",
  "generatedAt": "2026-12-03T14:30:00Z",
  "source": {
    "serverId": "srv_macconnell_main",
    "mode": "remote-server",
    "userId": 1,
    "syncCursor": "2026-12-03T14:29:58Z"
  },
  "device": {
    "deviceId": "dev_9f4c2a1b",
    "displayName": "Ed's Pocket Player",
    "transport": "mass_storage",
    "clientMode": "epod_sync"
  },
  "storageBudget": {
    "totalBytes": 128000000000,
    "reservedFreeBytes": 2147483648,
    "rbacLimitBytes": null
  },
  "transcodePolicy": {
    "audioMode": "transcode_lossless_only",
    "targetAudioCodec": "opus",
    "targetAudioBitrateKbps": 192,
    "videoProfile": "epod_360p",
    "artworkMaxPx": 500
  },
  "operations": {
    "add": [
      {
        "trackUid": "trk_a81e4f09c2",
        "targetRelPath": "Music/Anti-Flag/For Blood and Empire/01 - The Press Corpse.opus",
        "sourceFormat": "flac",
        "transcodeRequired": true,
        "expectedSizeBytes": 4821904,
        "contentHash": "sha256:9c8d...",
        "downloadUrl": "/api/v1/music/tracks/trk_a81e4f09c2/stream?transcode=opus192",
        "metadata": {
          "title": "The Press Corpse",
          "artist": "Anti-Flag",
          "album": "For Blood and Empire",
          "trackNumber": 1,
          "durationSec": 209,
          "year": 2006,
          "genre": "Punk Rock",
          "rating": 5,
          "loved": 1,
          "artworkHash": "art_41f0b8"
        }
      }
    ],
    "updateMetadata": [
      {
        "trackUid": "trk_7b2210aa9e",
        "targetRelPath": "Music/Moneen/The Red Tree/02 - Sharks in Danger.mp3",
        "rating": 4,
        "loved": 1,
        "playCount": 14
      }
    ],
    "remove": [
      {
        "trackUid": "trk_00f18e99d1",
        "targetRelPath": "Music/Old Album/04 - Track.mp3"
      }
    ]
  },
  "playlists": [
    {
      "playlistId": "pl_egenius_42",
      "name": "eGenius: The Press Corpse",
      "fileName": "Playlists/eGenius - The Press Corpse.m3u8",
      "isEgenius": true,
      "autoRotateOnSync": true,
      "trackUids": ["trk_a81e4f09c2", "trk_7b2210aa9e"]
    }
  ]
}
```

### Transport Compatibility Rules
* **`downloadUrl`** is used only by `RTunesCompanionDriver`; `MassStorageDriver` and `MtpDriver` resolve source bytes directly from local storage / local SSD cache and copy to `targetRelPath`.
* **`updateMetadata[]`** updates the companion app's local SQLite row without re-transferring audio bytes; on Mass Storage/MTP, tag re-writes are skipped unless the user explicitly enables *"Write Star Ratings to File Tags."*
* **`rbacLimitBytes`** enforces `localCacheLimitMb` from `users.sqlite` when syncing against a multi-user `rTunes-Server`.

---

## 3. Bidirectional Feedback Payload (`rtunes-device-feedback/v1`)

Before `ePodSyncPlanner` calculates what to copy *to* a device, every driver pulls accumulated listening events *off* the device so `eGenius` playlists can rotate using up-to-date plays, skips, and ratings.

```json
{
  "schemaVersion": "rtunes-device-feedback/v1",
  "deviceId": "dev_9f4c2a1b",
  "submittedAt": "2026-12-03T14:29:50Z",
  "events": [
    {
      "eventId": "evt_01JFK8V1A9",
      "type": "play",
      "trackUid": "trk_a81e4f09c2",
      "playedAt": 1796298120,
      "durationPlayedSec": 204,
      "source": "companion_offline"
    },
    {
      "eventId": "evt_01JFK8V4C2",
      "type": "skip",
      "trackUid": "trk_3d91b401e8",
      "playedAt": 1796298340,
      "durationPlayedSec": 14,
      "source": "scrobbler_log"
    },
    {
      "eventId": "evt_01JFK8V8F0",
      "type": "feedback",
      "trackUid": "trk_7b2210aa9e",
      "rating": 4,
      "loved": 1,
      "modifiedAt": "2026-12-03T12:10:00Z"
    }
  ]
}
```

### Merge & Idempotency Rules
1. **Zero Double-Counting:** Every event carries a deterministic `eventId` (UUID on Companion App; `sha256(deviceId + timestamp + trackUid)` for `.scrobbler.log` lines). `rTunes` records processed IDs so re-plugging a device never double-counts plays or scrobbles.
2. **Unified Pipeline:** Completed plays (`type: "play"`) increment `core.sqlite -> user_track_state.play_count` and append to `users.sqlite -> user_play_history` (respecting the user's personal ListenBrainz scrobble setting). Early skips (`durationPlayedSec < 30`) feed `user.taste_likeliness` negatively without altering star ratings.
3. **Rating & 3-State Feedback (`-1 | 0 | 1`):** Merged via last-write-wins (`modifiedAt`), preserving independent Stars vs. Love/Dislike unless the user enabled optional coupling rules in Preferences.

---

## 4. Zero-Login Desktop-Bridged USB Pairing (Android Companion App)

Allows users to plug an Android phone or DAP running `rTunes` into an already signed-in desktop `rTunes` client and auto-sync without manually typing server URLs or passwords.

### Step-by-Step Handshake
1. **Physical Detection & Channel Setup:**
   * *Tier A (`adb reverse` — initial USB transport):* Desktop detects device via ADB, establishes `adb reverse tcp:<localPort> tcp:<pairingPort>`, and opens local loopback HTTP over USB.
   * *Tier B (`AOA 2.0` — zero-Developer-Mode upgrade):* Desktop sends USB accessory descriptors (`Manufacturer: RetroTunes`, `Model: ePodSync`); Android wakes the companion app and opens a direct USB bulk pipe.
   * *Tier C (USB Serial -> LAN Fallback):* Desktop reads the standard USB serial number, pings the paired device over local mDNS, and syncs over Wi-Fi while charging.
2. **`HELLO` Exchange:**
   * Desktop sends `{ hostName, serverUrl, serverMode: "remote" | "standalone", accountLabel, pairingCode6Digit }`.
   * Phone replies `{ deviceId, model, osVersion, appVersion, isPaired, clientMode: "stream" | "offline" | "epod_sync" }`.
3. **First-Time Trust Confirmation ("Trust This Computer"):**
   * Both desktop and phone display the same 6-digit verification code and ask the user to tap **Trust & Pair** (prevents silent pairing if plugged into an untrusted PC).
4. **Scoped Token Provisioning (RBAC-Bounded):**
   * Once confirmed, desktop calls `rTunes-Server` (`POST /api/v1/auth/device-tokens`) using its active authenticated session to mint a revocable device token (`rtk_epod_...`) restricted strictly to `["music:read", "music:stream", "music:scrobble", "sync:epod"]` and capped by the user's RBAC role (`Label` / `Manager` / `Band` / `Roadie`).
   * In Standalone Desktop mode, desktop mints a local pairing token valid only against that desktop host.
   * Desktop sends `{ serverUrl, deviceId, deviceToken, userDisplayName }` over the USB channel. The phone stores `deviceToken` in Android Keystore.
5. **Subsequent Plug-Ins (Zero-Click Auto-Sync):**
   * Desktop recognizes `deviceId` -> verifies challenge HMAC against stored token hash -> automatically pulls `rtunes-device-feedback/v1` -> refreshes checked `eGenius` mixes -> executes `rtunes-sync-manifest/v1`.

### Companion App 3-Mode Behavior
* **Stream Mode <-> Offline Mode:** One-tap toggle in the player header (with optional automatic drop to Offline Mode when the server times out in cellular dead zones).
* **ePod Sync Mode:** Explicit switch in mobile Settings. Never streams over cellular; updates local library exclusively on manual **Sync Now**, overnight Wi-Fi/charging schedule, or desktop USB plug-in.

---

## 5. Device Onboarding, Portable Profiles, & Shareable Hardware Presets

To keep the daily sync screen Apple-simple while accommodating wildly different player firmwares, first-time device setup splits into two clean paths:

### Path A: Mass Storage & MTP Devices (Guided "Set Up New ePod" Flow)
* **Template Picker:** On first plug-in (or **`+ Add ePod`**), the user picks a built-in hardware preset—such as **Y2 Reborn**, **Rockbox Classic**, **Generic Mass Storage**, or **Generic MTP**—or imports a community `.rtunes-device.json` file.
* **High-Level Configuration Scope:** Target directories (Music, Video, Playlists), playlist file format & relative/absolute path rules, folder/filename naming pattern, album artwork sizing/embedding, audio/video transcode preset, and optional `.scrobbler.log` location. Once saved, daily syncs stay one-click unless the user explicitly edits the device's Settings tab.
* **Storage & Multi-PC Portability (Zero Server Bloat):**
  * Hardware configs are **not** stored on `rTunes-Server`.
  * Each profile saves both to the **local PC** (for offline inspection and MTP devices with restricted root writes) and directly onto the **device itself** (`.rtunes-device.json` + `.rtunes-manifest.json`).
  * Plugging an already-configured device into a different PC running `rTunes` automatically detects the on-device JSON, restores its hardware profile without re-running setup, and grants access to whatever media/playlists the active user's RBAC role allows.
* **Shareable Presets:** Device profiles support 1-click **Export / Import JSON** so users and maintainers can maintain drop-in hardware presets in the repository.

### Path B: Android Companion App (Zero-Config Popups)
* Skips the folder/format wizard completely. Connecting over USB or Wi-Fi presents only the matching **Trust & Pair** confirmation popups, first-launch mode picker (**Stream** / **Offline** / **ePod Sync**), and automatic scoped credential handoff.

### Desktop Mode Branching
* **Standalone Desktop (`client` + `local`):** Configures and syncs devices directly against the local library, local FFmpeg transcoder, and local `core.sqlite` ledger; pairs Android apps locally with no remote server URL.
* **Remote Client (`client` + `remote`):** Enforces the signed-in user's RBAC permissions (`featDevicesSync`, cache limits), routes media pulls through local cache / `rTunes-Server`, and mints a revocable RBAC-bounded server token for Android Companion Apps.
