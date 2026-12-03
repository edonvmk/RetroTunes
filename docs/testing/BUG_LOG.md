# RetroTunes Bug Log

## [OPEN]
*(None)*

## [LOW]
*(Non-blocking edge cases & polish items)*

## [FIXED] Archive
- **[FIXED - Pass 7C]** *Unconnected playback/resume RPCs & dead `/api/v1/stream` stub* (`src/App.tsx`, `electron/server.ts`, `tsconfig.json`): Wired `tracks:nowPlaying` on audio track start, wired periodic (15s) + pause/ended `videos:updateProgress` and audiobook `-30s`/`+30s` `audiobooks:updateProgress` persistence, removed the unserved `/api/v1/stream` route check, purged dead exports/CSS, and enabled `noUnusedLocals: true` across renderer and Electron configs.
- **[FIXED - Pass 7B]** *Search filter cleared on background DB/library reload while search box stays populated* (`src/App.tsx`): Replaced stale-closure `searchQuery` captures inside the mount `useEffect` (`indexer:batchCommitted`, `indexer:progress`, `library:updated` -> `refreshAllData()`) with `searchQueryRef.current` and staleness guards in `runRefreshAllData` and the search debounce effect.
