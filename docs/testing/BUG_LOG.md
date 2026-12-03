# RetroTunes Bug Log

## [OPEN]
*(None)*

## [LOW]
*(Non-blocking edge cases & polish items)*

## [FIXED] Archive
- **[FIXED - Pass 7B]** *Search filter cleared on background DB/library reload while search box stays populated* (`src/App.tsx`): Replaced stale-closure `searchQuery` captures inside the mount `useEffect` (`indexer:batchCommitted`, `indexer:progress`, `library:updated` -> `refreshAllData()`) with `searchQueryRef.current` and staleness guards in `runRefreshAllData` and the search debounce effect.
