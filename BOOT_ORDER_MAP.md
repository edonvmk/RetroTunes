# RetroTunes (rTunes) — Boot Order Map

> **Authoritative Startup Sequence:** RetroTunes enforces a strict 4-phase boot order across both the Electron Main Process (`electron/main.ts`) and the React Renderer (`src/main.tsx` -> `src/App.tsx`):
>
> **Phase 1: UI/UX First** → **Phase 2: Server Connection** → **Phase 3: Database** → **Phase 4: Everything Else**

---

## 1. Visual Boot Flow (Main Process + Renderer)

```mermaid
flowchart TD
    Start(["App Launch (electron/main.ts)"]) --> HeadlessCheck{"CLI --headless* flag?"}
    HeadlessCheck -- Yes --> BootHeadless["bootHeadlessServer()"]
    HeadlessCheck -- No --> M1["Phase 1 (Main): registerAllHandlers() + setupApplicationMenu() + createMainWindow()"]

    M1 --> YieldMain["Yield macrotask (setImmediate) so Chromium renders Aqua shell"]
    YieldMain --> M2["Main Core Init: initDatabase() + ensureRbacSeeded()"]
    M2 --> SavedHeadless{"Saved appMode is headless?"}
    SavedHeadless -- Yes --> CloseWin["Close windows -> bootHeadlessServer()"]
    SavedHeadless -- No --> M3["initAuthentikAuth(true) + startMediaServer() + startHttpFallbackAndOptionalLanServer()"]
    M3 --> M4["Phase 4 (Main, +3.5s): USB poller, FS watchers, share auto-mounts, transcoder check, standalone hydration"]

    M1 -. "Loads index.html / Vite" .-> R1["Phase 1 (Renderer): AppErrorBoundary -> App mounts immediately (no blur overlay)"]
    R1 --> R2A["Step A: media:port, settings:get, system:runtimeInfo, auth:getState"]
    R2A --> R2B{"Remote Client Mode?"}
    R2B -- Yes --> R2Conn["Phase 2 (Renderer): Sync URL/token -> probeRemoteServerAuth() + refreshUacState()"]
    R2B -- No --> R2Local["Phase 2 (Renderer): refreshUacState() (local-owner)"]
    R2Conn --> R3["Phase 3 (Renderer): Load playlists:list + tracks:search (200k)"]
    R2Local --> R3
    R3 --> R4Yield["Yield 40ms for UI paint"]
    R4Yield --> R4["Phase 4 (Renderer): videos, books, audiobooks, photos, devices, cache:stats, +3s arr:queue, sync:remoteDelta"]
```

---

## 2. Startup Sequence Timeline

```mermaid
sequenceDiagram
    participant Main as Electron Main (main.ts)
    participant DB as SQLite (db.ts)
    participant UI as Renderer (App.tsx)
    participant Server as Remote rTunes-Server

    Note over Main,UI: Phase 1 — UI/UX First
    Main->>Main: registerAllHandlers() & setupApplicationMenu()
    Main->>UI: createMainWindow()
    Main-->>Main: await setImmediate() (Chromium begins painting)
    UI->>UI: Mount AppErrorBoundary + Aqua Shell (bootStatus="Initializing UI...")

    Note over Main,DB: Core Backend Init (non-blocking to window creation)
    Main->>DB: initDatabase() + ensureRbacSeeded()
    Main->>Main: initAuthentikAuth() + startMediaServer() + HTTP fallback

    Note over UI,Server: Phase 2 — Server Connection
    UI->>Main: media:port, settings:get, system:runtimeInfo, auth:getState
    alt Remote Client Mode
        UI->>Server: probeRemoteServerAuth(/api/auth/info) + uac:getMe
        Server-->>UI: Auth mode, needsSetup, Guest/User permissions
    end

    Note over UI,DB: Phase 3 — Database
    UI->>DB: playlists:list + tracks:search (200,000)
    DB-->>UI: Populate Cover Flow & Virtualized Track Table

    Note over Main,Server: Phase 4 — Everything Else
    UI-->>UI: Yield 40ms for paint
    UI->>DB: videos, books, audiobooks, photos, devices, cache:stats
    UI->>Server: Background sync:remoteDelta (if reachable & unlocked)
    UI->>Server: Deferred arr:queue poller (+3.0s)
    Main->>Main: Deferred USB poller, watchers, share mounts, transcoder (+3.5s)
```

---

## 3. Phase Reference

| Phase | Owner | File / Function | Responsibility |
|---|---|---|---|
| **1. UI/UX First** | Main | `electron/main.ts` (`app.whenReady`) | Register IPC handlers, set app menu, open `BrowserWindow`, yield `setImmediate` before sync DB init. |
| **1. UI/UX First** | Renderer | `src/main.tsx` (`AppErrorBoundary`), `src/App.tsx` | Mount Aqua shell immediately (`initialLoading = false`), show `bootStatus` in LCD, guard StrictMode double-boot via `hasStartedBootRef`. |
| **2. Server Connection** | Renderer | `src/App.tsx` (`runOrderedStartup` Step B) | Load `settings:get` + `auth:getState`, sync `localStorage` URL/token, probe `/api/auth/info` and `uac:getMe` before DB queries. |
| **3. Database** | Main | `electron/db.ts` (`initDatabase`) | Open 5 domain WAL SQLite DBs (`core`, `affinity_cache`, `video`, `store`, `users`); `combined_plays_backfilled_v1` skips full-table scan after first run. |
| **3. Database** | Renderer | `src/App.tsx` (`runOrderedStartup` Step C) | Load `playlists:list` and `tracks:search` so music library & Cover Flow are interactive immediately. |
| **4. Everything Else** | Renderer | `src/App.tsx` (`runOrderedStartup` Step D) | After 40ms paint yield: load videos, books, audiobooks, photos, devices, `cache:stats`, defer `arr:queue` (+3s), and trigger background `sync:remoteDelta`. |
| **4. Everything Else** | Main | `electron/main.ts` (`setTimeout(..., 3500)`) | Start MTP USB poller, FS watchers, NFS/SMB auto-mount, transcoder binary check, and standalone-only checkpoint/artwork/Plex hydration. |
