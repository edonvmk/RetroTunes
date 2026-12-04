# RetroTunes Human QA Checklist (Visual & Hardware)

Automated headless tests (`npm run test:smoke` & `npm run test:full`) verify CLI boot, DB integrity, RBAC, eGenius, and OpenSubsonic. Use this checklist for visual Aqua UI and physical hardware verification:

## 1. Late-2000s Snow Leopard Aqua Fidelity
- [ ] **Preferences Toolbar:** Single-row brushed-metal tab strip fits cleanly across `standalone`, `desktop-server`, `remote-client`, and `headless-server` WebUI without wrapping or clipping.
- [ ] **Cover Flow & Library Grid:** Smooth 3D album reflection, crisp album art, zero flat dark-mode Tailwind cards or inline row-level pill clutter.
- [ ] **LCD & UI Scaling:** Top brushed-metal LCD responds correctly to artist/album click behavior (`jump` vs `filter`), and `100%` / `125%` UI scale preserves layout proportions.

## 2. Live Search & Library Refresh Persistence
- [ ] Type a query in the top-right search box, scroll through results, and wait 10+ seconds or trigger a background library scan/watcher update.
- [ ] Confirm the filtered track list remains filtered until the search box is cleared or edited.

## 3. Physical MTP / UMS ePod Hardware Sync
- [ ] Plug in a physical MTP (`rtunes-mtp` / WPD) or Mass Storage / Rockbox / Y2 player.
- [ ] Confirm **Devices** appears in the sidebar with accurate capacity bar, playlist sync, and delta `.scrobbler.log` ingestion.

## 4. OpenSubsonic Mobile Client (Symfonium / Feishin / Tempo)
- [ ] Mint a scoped `rtk_live_...` API key in **Preferences -> Account -> Connected App API Keys**.
- [ ] Enable OpenSubsonic `/rest/*` in **Preferences -> Server & System -> Security & RBAC** and copy the endpoint URL.
- [ ] Connect Symfonium/Feishin using `apiKeyAuthentication`, browse artists/albums, stream audio, star/scrobble a track, and test **Similar Songs** (`sonicSimilarity`).
