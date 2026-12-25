import { emitRendererEvent } from '../runtimeBus';
import { getDb, getVideoDb } from '../db';
import { getSettings } from '../settings';
import { logger } from '../logger';
import {
  CanonicalMetadataPatch,
  getMetadataProviders,
  MetadataDomain,
  MetadataProviderConfig,
  normalizeProviderPayload,
} from '../metadataProviders';

export const AUDIO_EXTENSIONS = new Set([
  '.mp3',
  '.flac',
  '.m4a',
  '.aac',
  '.ogg',
  '.opus',
  '.wav',
  '.aiff',
  '.aif',
  '.alac',
]);

export const VIDEO_EXTENSIONS = new Set(['.mp4', '.mkv', '.mov', '.avi', '.m4v', '.webm']);
export const COVER_FILENAMES = new Set([
  'cover.jpg',
  'cover.jpeg',
  'cover.png',
  'folder.jpg',
  'album.jpg',
  'front.jpg',
  'poster.jpg',
  'poster.png',
  'banner.jpg',
]);

export interface IndexProgress {
  running: boolean;
  phase: 'artists' | 'albums' | 'songs' | 'video' | 'metadata' | 'popularity' | 'remote_sync' | 'idle' | 'done' | 'error';
  processed: number;
  total: number;
  currentFile: string;
  artistsFound: number;
  albumsFound: number;
  audioAdded: number;
  videoAdded: number;
  metadataHydrated: number;
}

export interface HydrationProgress {
  status: 'running' | 'paused' | 'idle';
  paused: boolean;
  activeStep: 'idle' | 'id3' | 'cover_art' | 'lyrics' | 'popularity' | 'video_posters';
  currentItem: string;
  musicHydrated: number;
  musicTotal: number;
  lyricsImported: number;
  lyricsMissing: number;
  metadataFresh: number;
  metadataStale: number;
  metadataNotHydrated: number;
  metadataFreshnessDays: number;
  metadataFreshnessUnit?: MetadataFreshnessUnit;
  videosHydrated: number;
  videosTotal: number;
  failedCount: number;
  lastError: string | null;
  updatedAt: number;
}

export const indexerState = {
  currentProgress: {
    running: false,
    phase: 'done',
    processed: 0,
    total: 0,
    currentFile: '',
    artistsFound: 0,
    albumsFound: 0,
    audioAdded: 0,
    videoAdded: 0,
    metadataHydrated: 0,
  } as IndexProgress,
  cancelRequested: false,
  hydrationPaused: false,
  backgroundHydrationRunning: false,
  backgroundLyricImportRunning: false,
  videoPosterHydrationRunning: false,
  popularitySyncRunning: false,
  hydrationProgress: {
    status: 'idle',
    paused: false,
    activeStep: 'idle',
    currentItem: '',
    musicHydrated: 0,
    musicTotal: 0,
    lyricsImported: 0,
    lyricsMissing: 0,
    metadataFresh: 0,
    metadataStale: 0,
    metadataNotHydrated: 0,
    metadataFreshnessDays: 7,
    metadataFreshnessUnit: 'days',
    videosHydrated: 0,
    videosTotal: 0,
    failedCount: 0,
    lastError: null,
    updatedAt: 0,
  } as HydrationProgress,
  sonicScheduleTimer: null as ReturnType<typeof setTimeout> | null,
  lyricImportScheduleTimer: null as ReturnType<typeof setTimeout> | null,
  popularityScheduleTimer: null as ReturnType<typeof setTimeout> | null,
  lastBroadcastTime: 0,
  lastHydrationBroadcastTime: 0,
  lastHydrationCountRefreshTime: 0,
};
export const attemptedLyricTrackIds = new Set<number>();

const HYDRATION_EMIT_THROTTLE_MS = 250;
const HYDRATION_COUNT_REFRESH_MS = 2500;
const DAY_MS = 86_400_000;

export type MetadataFreshnessUnit = 'hours' | 'days' | 'weeks' | 'months';

const FRESHNESS_UNIT_MS: Record<MetadataFreshnessUnit, number> = {
  hours: 3_600_000,
  days: DAY_MS,
  weeks: 604_800_000,
  months: 30 * DAY_MS,
};

/**
 * Resolves the configured metadata freshness unit (`'hours' | 'days' | 'weeks' | 'months'`, default `'days'`).
 */
export function resolveMetadataFreshnessUnit(settings?: {
  metadataFreshnessUnit?: unknown;
}): MetadataFreshnessUnit {
  try {
    const src = settings ?? (getSettings() as { metadataFreshnessUnit?: unknown });
    const raw = src?.metadataFreshnessUnit;
    if (raw === 'hours' || raw === 'days' || raw === 'weeks' || raw === 'months') {
      return raw;
    }
    return 'days';
  } catch {
    return 'days';
  }
}

/**
 * Resolves the configured metadata freshness window in milliseconds using
 * `metadataFreshnessDays` (numeric value, default `7`, clamped `1..365`) and
 * `metadataFreshnessUnit` (`'hours' | 'days' | 'weeks' | 'months'`, default `'days'`).
 */
export function resolveMetadataFreshnessMs(settings?: {
  metadataFreshnessDays?: unknown;
  metadataFreshnessUnit?: unknown;
}): number {
  const unit = resolveMetadataFreshnessUnit(settings);
  let value = 7;
  try {
    const src = settings ?? (getSettings() as { metadataFreshnessDays?: unknown });
    const raw = Number(src?.metadataFreshnessDays);
    if (Number.isFinite(raw)) {
      value = Math.max(1, Math.min(365, Math.round(raw)));
    }
  } catch {
    value = 7;
  }
  return value * FRESHNESS_UNIT_MS[unit];
}

/**
 * Resolves the configured metadata freshness window in days (default `7`, clamped `1..365`).
 *
 * @returns Freshness window in whole days.
 * @calledBy refreshHydrationCounts, electron/indexer/popularity.ts
 * @calls getSettings
 */
export function resolveMetadataFreshnessDays(): number {
  try {
    const settings = getSettings() as { metadataFreshnessDays?: unknown };
    const raw = Number(settings?.metadataFreshnessDays);
    if (!Number.isFinite(raw)) return 7;
    return Math.max(1, Math.min(365, Math.round(raw)));
  } catch {
    return 7;
  }
}

function refreshHydrationCounts(force = false): void {
  const now = Date.now();
  if (
    !force &&
    indexerState.lastHydrationCountRefreshTime > 0 &&
    now - indexerState.lastHydrationCountRefreshTime < HYDRATION_COUNT_REFRESH_MS
  ) {
    return;
  }
  indexerState.lastHydrationCountRefreshTime = now;

  const freshnessDays = resolveMetadataFreshnessDays();
  const freshnessUnit = resolveMetadataFreshnessUnit();
  const freshCutoffMs = now - resolveMetadataFreshnessMs();
  indexerState.hydrationProgress.metadataFreshnessDays = freshnessDays;
  indexerState.hydrationProgress.metadataFreshnessUnit = freshnessUnit;

  try {
    const trackCounts = getDb()
      .prepare(
        `SELECT
           COUNT(*) AS musicTotal,
           COALESCE(SUM(CASE WHEN metadata_loaded = 1 THEN 1 ELSE 0 END), 0) AS musicHydrated,
           COALESCE(SUM(CASE WHEN lrc_path IS NOT NULL AND lrc_path != '' THEN 1 ELSE 0 END), 0) AS lyricsImported,
           COALESCE(SUM(CASE WHEN popularity_last_checked_at IS NULL THEN 1 ELSE 0 END), 0) AS metadataNotHydrated,
           COALESCE(SUM(CASE WHEN popularity_last_checked_at IS NOT NULL AND popularity_last_checked_at < ? THEN 1 ELSE 0 END), 0) AS metadataStale,
           COALESCE(SUM(CASE WHEN popularity_last_checked_at IS NOT NULL AND popularity_last_checked_at >= ? THEN 1 ELSE 0 END), 0) AS metadataFresh
         FROM tracks`
      )
      .get(freshCutoffMs, freshCutoffMs) as
      | {
          musicTotal: number;
          musicHydrated: number;
          lyricsImported: number;
          metadataNotHydrated: number;
          metadataStale: number;
          metadataFresh: number;
        }
      | undefined;

    if (trackCounts) {
      const musicTotal = Number(trackCounts.musicTotal) || 0;
      const musicHydrated = Number(trackCounts.musicHydrated) || 0;
      const lyricsImported = Number(trackCounts.lyricsImported) || 0;
      indexerState.hydrationProgress.musicTotal = musicTotal;
      indexerState.hydrationProgress.musicHydrated = musicHydrated;
      indexerState.hydrationProgress.lyricsImported = lyricsImported;
      indexerState.hydrationProgress.lyricsMissing = Math.max(0, musicTotal - lyricsImported);
      indexerState.hydrationProgress.metadataNotHydrated = Number(trackCounts.metadataNotHydrated) || 0;
      indexerState.hydrationProgress.metadataStale = Number(trackCounts.metadataStale) || 0;
      indexerState.hydrationProgress.metadataFresh = Number(trackCounts.metadataFresh) || 0;
    }
  } catch (err) {
    // Allow immediate retry on next poll so early startup never caches 0 / 0
    indexerState.lastHydrationCountRefreshTime = 0;
    logger.debug(
      'LIBRARY',
      'Unable to refresh track hydration counts from SQLite.',
      { error: err instanceof Error ? err.message : String(err) },
      undefined,
      'hydration'
    );
  }

  try {
    const videoCounts = getVideoDb()
      .prepare(
        `SELECT
           COUNT(*) AS videosTotal,
           COALESCE(SUM(CASE WHEN poster_path IS NOT NULL AND poster_path != '' THEN 1 ELSE 0 END), 0) AS videosHydrated
         FROM videos`
      )
      .get() as { videosTotal: number; videosHydrated: number } | undefined;

    if (videoCounts) {
      indexerState.hydrationProgress.videosTotal = Number(videoCounts.videosTotal) || 0;
      indexerState.hydrationProgress.videosHydrated = Number(videoCounts.videosHydrated) || 0;
    }
  } catch (err) {
    indexerState.lastHydrationCountRefreshTime = 0;
    logger.debug(
      'LIBRARY',
      'Unable to refresh video hydration counts from SQLite.',
      { error: err instanceof Error ? err.message : String(err) },
      undefined,
      'hydration'
    );
  }
}

function resolveHydrationStatus(explicitStatus?: HydrationProgress['status']): HydrationProgress['status'] {
  if (explicitStatus) return explicitStatus;
  if (indexerState.hydrationPaused) return 'paused';
  if (
    indexerState.backgroundHydrationRunning ||
    indexerState.backgroundLyricImportRunning ||
    indexerState.videoPosterHydrationRunning ||
    indexerState.popularitySyncRunning
  ) {
    return 'running';
  }
  return 'idle';
}

/**
 * Merges a partial update into live hydration progress, refreshes SQLite aggregate
 * counts on a polite interval, and broadcasts a throttled `hydration:progress` event.
 *
 * @param patch - Partial `HydrationProgress` fields to update.
 * @param force - Bypass emit throttle (used on state transitions, pause, cancel, and errors).
 * @returns Shallow snapshot of the current `HydrationProgress`.
 * @calledBy electron/indexer/hydration.ts, electron/indexer/lyrics.ts, electron/indexer/popularity.ts, electron/indexer/videoPosters.ts, electron/rpc/library.ts, cancelLibraryScan, setHydrationPaused
 * @calls refreshHydrationCounts, resolveHydrationStatus, emitRendererEvent
 */
export function emitHydrationProgress(
  patch?: Partial<HydrationProgress>,
  force = false
): HydrationProgress {
  const now = Date.now();
  const nextStatus = resolveHydrationStatus(patch?.status);
  const nextActiveStep =
    patch?.activeStep ?? (nextStatus === 'idle' ? 'idle' : indexerState.hydrationProgress.activeStep);

  indexerState.hydrationProgress = {
    ...indexerState.hydrationProgress,
    ...(patch || {}),
    paused: indexerState.hydrationPaused,
    status: nextStatus,
    activeStep: nextActiveStep,
    updatedAt: now,
  };

  refreshHydrationCounts(false);

  if (!force && now - indexerState.lastHydrationBroadcastTime < HYDRATION_EMIT_THROTTLE_MS) {
    return { ...indexerState.hydrationProgress };
  }
  indexerState.lastHydrationBroadcastTime = now;

  const snapshot = { ...indexerState.hydrationProgress };
  emitRendererEvent('hydration:progress', snapshot);
  return snapshot;
}

/**
 * Returns a fresh `HydrationProgress` snapshot backed by live SQLite counts.
 *
 * @calledBy electron/rpc/library.ts (`hydration:getStatus`)
 * @calls refreshHydrationCounts, resolveHydrationStatus
 */
export function getHydrationProgressSnapshot(): HydrationProgress {
  refreshHydrationCounts(true);
  const status = resolveHydrationStatus();
  indexerState.hydrationProgress = {
    ...indexerState.hydrationProgress,
    paused: indexerState.hydrationPaused,
    status,
    activeStep: status === 'idle' ? 'idle' : indexerState.hydrationProgress.activeStep,
    updatedAt: Date.now(),
  };
  return { ...indexerState.hydrationProgress };
}

/**
 * Updates `indexerState.hydrationPaused`, clears pending lyric scheduling when pausing,
 * logs the transition, and broadcasts an immediate `hydration:progress` update.
 *
 * @param paused - Whether background hydration workers should pause.
 * @returns Updated `HydrationProgress` snapshot.
 * @calledBy electron/rpc/library.ts (`hydration:setPaused`, `hydration:runNow`)
 * @calls emitHydrationProgress, logger.info
 */
export function setHydrationPaused(paused: boolean): HydrationProgress {
  indexerState.hydrationPaused = paused;
  if (paused && indexerState.lyricImportScheduleTimer) {
    clearTimeout(indexerState.lyricImportScheduleTimer);
    indexerState.lyricImportScheduleTimer = null;
  }
  if (paused && indexerState.popularityScheduleTimer) {
    clearTimeout(indexerState.popularityScheduleTimer);
    indexerState.popularityScheduleTimer = null;
  }
  logger.info(
    'LIBRARY',
    paused
      ? 'Background metadata hydration paused by user.'
      : 'Background metadata hydration resumed by user.',
    { paused },
    undefined,
    'hydration'
  );
  return emitHydrationProgress(
    {
      paused,
      status: paused ? 'paused' : resolveHydrationStatus(),
      currentItem: paused ? 'Paused by user' : '',
    },
    true
  );
}

export function broadcastProgress(update: Partial<IndexProgress>, force = false) {
  indexerState.currentProgress = { ...indexerState.currentProgress, ...update };
  const now = Date.now();
  if (!force && now - indexerState.lastBroadcastTime < 120) return;
  indexerState.lastBroadcastTime = now;

  emitRendererEvent('indexer:progress', indexerState.currentProgress);
}

export function broadcastBatchCommitted() {
  emitRendererEvent('indexer:batchCommitted', indexerState.currentProgress);
}

export function getIndexProgress(): IndexProgress {
  return indexerState.currentProgress;
}

/**
 * Cancels any active library scan, background hydration trickle, lyric importer,
 * and pending debounced sonic/lyric background timers.
 *
 * @calledBy electron/rpcHandlers.ts (`indexer:cancel`)
 * @calls clearIndexCheckpoint, emitHydrationProgress, logger.info
 */
export function cancelLibraryScan(): void {
  indexerState.cancelRequested = true;
  indexerState.backgroundHydrationRunning = false;
  indexerState.backgroundLyricImportRunning = false;
  indexerState.videoPosterHydrationRunning = false;
  indexerState.popularitySyncRunning = false;
  if (indexerState.sonicScheduleTimer) {
    clearTimeout(indexerState.sonicScheduleTimer);
    indexerState.sonicScheduleTimer = null;
  }
  if (indexerState.lyricImportScheduleTimer) {
    clearTimeout(indexerState.lyricImportScheduleTimer);
    indexerState.lyricImportScheduleTimer = null;
  }
  if (indexerState.popularityScheduleTimer) {
    clearTimeout(indexerState.popularityScheduleTimer);
    indexerState.popularityScheduleTimer = null;
  }
  clearIndexCheckpoint();
  emitHydrationProgress({ activeStep: 'idle', currentItem: '' }, true);
  logger.info('LIBRARY', 'User requested cancellation of active scan / background hydration.', undefined, undefined, 'hydration');
}

export function resolveMetadataProviderMap(): Map<string, MetadataProviderConfig> {
  return new Map(getMetadataProviders().map((p) => [p.id, p]));
}

export function isProviderEnabled(providerMap: Map<string, MetadataProviderConfig>, providerId: string): boolean {
  const cfg = providerMap.get(providerId);
  return cfg ? cfg.enabled : true;
}

export function getProviderDelayMs(
  providerMap: Map<string, MetadataProviderConfig>,
  providerId: string,
  fallbackMs: number
): number {
  const cfg = providerMap.get(providerId);
  const raw = cfg?.rateLimitMs ?? fallbackMs;
  return Number.isFinite(raw) ? Math.max(100, Math.round(raw)) : fallbackMs;
}

export function routeProviderPayload(
  providerId: string,
  mediaType: MetadataDomain,
  rawPayload: unknown,
  context: Record<string, unknown> = {},
  options?: { silentOnNull?: boolean }
): CanonicalMetadataPatch | null {
  const patch = normalizeProviderPayload(providerId, mediaType, rawPayload);
  if (!patch && !options?.silentOnNull) {
    logger.warn(
      'LIBRARY',
      `Isolated malformed or unexpected metadata payload from provider "${providerId}".`,
      {
        providerId,
        mediaType,
        payloadType: rawPayload === null ? 'null' : Array.isArray(rawPayload) ? 'array' : typeof rawPayload,
        ...context,
      },
      undefined,
      'hydration'
    );
  }
  return patch;
}

export function formatLrcTimestamp(ms: number): string {
  const safeMs = Math.max(0, Math.round(ms));
  const totalSec = Math.floor(safeMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const centis = Math.floor((safeMs % 1000) / 10);
  return `[${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centis).padStart(2, '0')}]`;
}

export function extractEmbeddedLyricsText(
  lyrics?: Array<{ text?: string; syncText?: Array<{ text: string; timestamp?: number }> }>
): string | null {
  if (!Array.isArray(lyrics) || lyrics.length === 0) return null;
  for (const tag of lyrics) {
    if (Array.isArray(tag.syncText) && tag.syncText.length > 0) {
      const lines = tag.syncText
        .filter((line) => typeof line.text === 'string' && line.text.trim().length > 0)
        .map((line) =>
          typeof line.timestamp === 'number' && Number.isFinite(line.timestamp)
            ? `${formatLrcTimestamp(line.timestamp)} ${line.text.trim()}`
            : line.text.trim()
        );
      if (lines.length > 0) return lines.join('\n');
    }
  }
  for (const tag of lyrics) {
    if (typeof tag.text === 'string' && tag.text.trim().length > 0) {
      return tag.text.trim();
    }
  }
  return null;
}

/**
 * Debounced, guarded auto-scheduler for `runBackgroundSonicAnalysis`.
 * Coalesces repeated scan/import/watcher triggers so sonic analysis never double-runs
 * and respects `sonicEnabled`, `sonicWorkerCount`, binary availability, and remote-client mode.
 *
 * @calledBy runLibraryScan, reconcileBackgroundWatchers
 * @calls getSettings, getSonicAnalysisStats, runBackgroundSonicAnalysis, logger.info, logger.debug, logger.error
 */

export interface IndexerCheckpoint {
  inProgress: boolean;
  isRebuild?: boolean;
  completedDirs: string[];
  totalDirs: number;
  audioAdded: number;
  videoAdded: number;
  albumsFound: number;
  updatedAt: number;
}

const CHECKPOINT_KEY = 'indexer_scan_checkpoint';
const CHECKPOINT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function readIndexCheckpoint(): IndexerCheckpoint | null {
  try {
    const row = getDb()
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get(CHECKPOINT_KEY) as { value: string } | undefined;
    if (!row) return null;
    const parsed = JSON.parse(row.value) as IndexerCheckpoint;
    if (!parsed.inProgress || Date.now() - (parsed.updatedAt || 0) > CHECKPOINT_MAX_AGE_MS) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function writeIndexCheckpoint(cp: IndexerCheckpoint): void {
  try {
    getDb()
      .prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))")
      .run(CHECKPOINT_KEY, JSON.stringify(cp));
  } catch {
    // ignore checkpoint write failures
  }
}

export function clearIndexCheckpoint(): void {
  try {
    getDb().prepare('DELETE FROM settings WHERE key = ?').run(CHECKPOINT_KEY);
  } catch {
    // ignore
  }
}

export function hasPendingIndexCheckpoint(): boolean {
  return Boolean(readIndexCheckpoint());
}

export const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Fast filename & directory hierarchy parser so Phase 3 ("Build directory of songs")
 * can index thousands of tracks on an NFS/SMB share in seconds WITHOUT opening files!
 * Handles *arr / Lidarr naming patterns such as:
 * - "01 - Song"
 * - "01-02 - Song"
 * - "Artist - Album - 01 - Song"
 * - "Artist_Album_01-02_Song"
 */
