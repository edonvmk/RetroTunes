import { emitRendererEvent } from '../runtimeBus';
import { getDb } from '../db';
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
  backgroundHydrationRunning: false,
  backgroundLyricImportRunning: false,
  sonicScheduleTimer: null as ReturnType<typeof setTimeout> | null,
  lyricImportScheduleTimer: null as ReturnType<typeof setTimeout> | null,
  lastBroadcastTime: 0,
};
export const attemptedLyricTrackIds = new Set<number>();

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
 * @calls clearIndexCheckpoint, logger.info
 */
export function cancelLibraryScan(): void {
  indexerState.cancelRequested = true;
  indexerState.backgroundHydrationRunning = false;
  indexerState.backgroundLyricImportRunning = false;
  if (indexerState.sonicScheduleTimer) {
    clearTimeout(indexerState.sonicScheduleTimer);
    indexerState.sonicScheduleTimer = null;
  }
  if (indexerState.lyricImportScheduleTimer) {
    clearTimeout(indexerState.lyricImportScheduleTimer);
    indexerState.lyricImportScheduleTimer = null;
  }
  clearIndexCheckpoint();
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
