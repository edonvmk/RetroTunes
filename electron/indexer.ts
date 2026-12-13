import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { emitRendererEvent } from './runtimeBus';
import {
  backfillTrackUids,
  computeTrackUid,
  getCoreDb,
  getDb,
  getVideoDb,
  recalculateArtistPopularityScores,
  TrackRow,
} from './db';
import { AppProfile, getSettings, isServerProfile } from './settings';
import { logger } from './logger';
import { rebuildGenreMatrix } from './egenius/genreMatrix';
import { getSonicAnalysisStats, runBackgroundSonicAnalysis } from './sonicAnalyzer';
import {
  CanonicalMetadataPatch,
  getEnabledProvidersForDomain,
  getMetadataProviders,
  MetadataDomain,
  MetadataProviderConfig,
  normalizeProviderPayload,
} from './metadataProviders';
import {
  buildTrackMatchKey,
  extractCanonicalMediaSubpath,
  parseAlternateSources,
  resolveReachableTrackPath,
  scoreAudioQuality,
  serializeAlternateSources,
  TrackAlternateSource,
} from './trackSources';

const AUDIO_EXTENSIONS = new Set([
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

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mkv', '.mov', '.avi', '.m4v', '.webm']);
const COVER_FILENAMES = new Set([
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

let currentProgress: IndexProgress = {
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
};

let cancelRequested = false;
let backgroundHydrationRunning = false;
let backgroundLyricImportRunning = false;
let sonicScheduleTimer: ReturnType<typeof setTimeout> | null = null;
let lyricImportScheduleTimer: ReturnType<typeof setTimeout> | null = null;
const attemptedLyricTrackIds = new Set<number>();
let lastBroadcastTime = 0;

function broadcastProgress(update: Partial<IndexProgress>, force = false) {
  currentProgress = { ...currentProgress, ...update };
  const now = Date.now();
  if (!force && now - lastBroadcastTime < 120) return;
  lastBroadcastTime = now;

  emitRendererEvent('indexer:progress', currentProgress);
}

function broadcastBatchCommitted() {
  emitRendererEvent('indexer:batchCommitted', currentProgress);
}

export function getIndexProgress(): IndexProgress {
  return currentProgress;
}

/**
 * Cancels any active library scan, background hydration trickle, lyric importer,
 * and pending debounced sonic/lyric background timers.
 *
 * @calledBy electron/rpcHandlers.ts (`indexer:cancel`)
 * @calls clearIndexCheckpoint, logger.info
 */
export function cancelLibraryScan(): void {
  cancelRequested = true;
  backgroundHydrationRunning = false;
  backgroundLyricImportRunning = false;
  if (sonicScheduleTimer) {
    clearTimeout(sonicScheduleTimer);
    sonicScheduleTimer = null;
  }
  if (lyricImportScheduleTimer) {
    clearTimeout(lyricImportScheduleTimer);
    lyricImportScheduleTimer = null;
  }
  clearIndexCheckpoint();
  logger.info('LIBRARY', 'User requested cancellation of active scan / background hydration.', undefined, undefined, 'hydration');
}

function resolveMetadataProviderMap(): Map<string, MetadataProviderConfig> {
  return new Map(getMetadataProviders().map((p) => [p.id, p]));
}

function isProviderEnabled(providerMap: Map<string, MetadataProviderConfig>, providerId: string): boolean {
  const cfg = providerMap.get(providerId);
  return cfg ? cfg.enabled : true;
}

function getProviderDelayMs(
  providerMap: Map<string, MetadataProviderConfig>,
  providerId: string,
  fallbackMs: number
): number {
  const cfg = providerMap.get(providerId);
  const raw = cfg?.rateLimitMs ?? fallbackMs;
  return Number.isFinite(raw) ? Math.max(100, Math.round(raw)) : fallbackMs;
}

function routeProviderPayload(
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

function formatLrcTimestamp(ms: number): string {
  const safeMs = Math.max(0, Math.round(ms));
  const totalSec = Math.floor(safeMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const centis = Math.floor((safeMs % 1000) / 10);
  return `[${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centis).padStart(2, '0')}]`;
}

function extractEmbeddedLyricsText(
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
export function scheduleBackgroundSonicAnalysis(
  reason: string,
  options: { delayMs?: number; newTracksAdded?: number } = {}
): boolean {
  if (cancelRequested) return false;
  const settings = getSettings();
  const allowLocalWork = isServerProfile(settings.appMode) || settings.clientSource !== 'remote';
  if (!allowLocalWork) {
    logger.debug(
      'LIBRARY',
      `Skipped scheduling sonic analysis (${reason}): remote client mode active.`,
      { reason, appMode: settings.appMode, clientSource: settings.clientSource },
      undefined,
      'sonic'
    );
    return false;
  }
  if (settings.sonicEnabled === false) {
    logger.debug(
      'LIBRARY',
      `Skipped scheduling sonic analysis (${reason}): sonic analysis disabled in settings.`,
      { reason },
      undefined,
      'sonic'
    );
    return false;
  }
  if ((settings.sonicWorkerCount ?? 2) <= 0) {
    logger.debug(
      'LIBRARY',
      `Skipped scheduling sonic analysis (${reason}): worker limit is 0.`,
      { reason },
      undefined,
      'sonic'
    );
    return false;
  }

  const stats = getSonicAnalysisStats();
  if (!stats.binaryAvailable) {
    logger.debug(
      'LIBRARY',
      `Skipped scheduling sonic analysis (${reason}): rtunes-sonic binary unavailable.`,
      { reason, pendingTracks: stats.pendingTracks },
      undefined,
      'sonic'
    );
    return false;
  }
  if (stats.running) {
    logger.debug(
      'LIBRARY',
      `Skipped scheduling sonic analysis (${reason}): worker pool already active.`,
      { reason, activeWorkers: stats.activeWorkers, pendingTracks: stats.pendingTracks },
      undefined,
      'sonic'
    );
    return false;
  }
  const newTracksAdded = options.newTracksAdded ?? 0;
  if (stats.pendingTracks <= 0 && newTracksAdded <= 0) {
    logger.debug(
      'LIBRARY',
      `Skipped scheduling sonic analysis (${reason}): 0 pending tracks.`,
      { reason, totalTracks: stats.totalTracks, analyzedTracks: stats.analyzedTracks },
      undefined,
      'sonic'
    );
    return false;
  }

  if (sonicScheduleTimer) {
    clearTimeout(sonicScheduleTimer);
    sonicScheduleTimer = null;
  }

  const delayMs = Math.max(250, options.delayMs ?? 1500);
  sonicScheduleTimer = setTimeout(() => {
    sonicScheduleTimer = null;
    if (cancelRequested) return;
    const liveSettings = getSettings();
    if (liveSettings.sonicEnabled === false || (liveSettings.sonicWorkerCount ?? 2) <= 0) return;
    const liveStats = getSonicAnalysisStats();
    if (!liveStats.binaryAvailable || liveStats.running || liveStats.pendingTracks <= 0) return;

    logger.info(
      'LIBRARY',
      `Auto-triggering background sonic analysis (${reason}): ${liveStats.pendingTracks} pending track(s).`,
      {
        reason,
        newTracksAdded,
        pendingTracks: liveStats.pendingTracks,
        workerLimit: liveStats.workerLimit,
      },
      undefined,
      'sonic'
    );

    void runBackgroundSonicAnalysis({ continuous: true }).catch((err) => {
      logger.error(
        'LIBRARY',
        `Auto-triggered sonic analysis failed (${reason}).`,
        { reason, error: err instanceof Error ? err.message : String(err) },
        undefined,
        'sonic'
      );
    });
  }, delayMs);

  if (sonicScheduleTimer.unref) sonicScheduleTimer.unref();
  return true;
}

export interface BackgroundLyricImportResult {
  checked: number;
  imported: number;
  localLinked: number;
  skipped: number;
  failed: number;
}

/**
 * Asynchronous, non-blocking background lyric importer that checks for local sidecar `.lrc`
 * files and fetches missing synchronized/plain lyrics via enabled `lyrics` providers (`LRCLIB`),
 * routing all external payloads through `normalizeProviderPayload` with polite yielding and throttling.
 *
 * @calledBy scheduleBackgroundLyricImport
 * @calls getSettings, getEnabledProvidersForDomain, getDb, resolveReachableTrackPath, routeProviderPayload, broadcastBatchCommitted, logger.info, logger.warn, logger.debug
 */
export async function startBackgroundLyricImport(
  options: { limit?: number; force?: boolean; allowOnDemand?: boolean } = {}
): Promise<BackgroundLyricImportResult> {
  if (backgroundLyricImportRunning || currentProgress.running) {
    logger.debug(
      'LIBRARY',
      'Background lyric importer skipped (already running or library scan active).',
      { backgroundLyricImportRunning, scanRunning: currentProgress.running },
      undefined,
      'hydration'
    );
    return { checked: 0, imported: 0, localLinked: 0, skipped: 0, failed: 0 };
  }

  const initialSettings = getSettings();
  if (!isServerProfile(initialSettings.appMode) && initialSettings.clientSource === 'remote') {
    logger.info(
      'LIBRARY',
      'Background lyric importer skipped (remote client mode).',
      { reason: 'client-remote' },
      undefined,
      'hydration'
    );
    return { checked: 0, imported: 0, localLinked: 0, skipped: 0, failed: 0 };
  }
  if (!options.allowOnDemand && initialSettings.metadataHydrationMode === 'on_demand') {
    logger.info(
      'LIBRARY',
      'Background lyric importer paused (on_demand hydration mode).',
      { reason: 'on_demand' },
      undefined,
      'hydration'
    );
    return { checked: 0, imported: 0, localLinked: 0, skipped: 0, failed: 0 };
  }

  const enabledLyricProviders = getEnabledProvidersForDomain('lyrics');
  const lrclibProvider = enabledLyricProviders.find((p) => p.id === 'lrclib');
  if (!lrclibProvider) {
    logger.info(
      'LIBRARY',
      'Background lyric importer skipped (LRCLIB provider disabled in registry).',
      { domain: 'lyrics', enabledProviders: enabledLyricProviders.map((p) => p.id) },
      undefined,
      'hydration'
    );
    return { checked: 0, imported: 0, localLinked: 0, skipped: 0, failed: 0 };
  }

  backgroundLyricImportRunning = true;
  const start = Date.now();
  const rateLimitMs = Math.max(250, lrclibProvider.rateLimitMs || 300);
  const batchLimit = Math.max(1, Math.min(500, options.limit ?? 50));
  const db = getDb();

  let checked = 0;
  let imported = 0;
  let localLinked = 0;
  let skipped = 0;
  let failed = 0;

  try {
    if (options.force || attemptedLyricTrackIds.size > 20_000) {
      attemptedLyricTrackIds.clear();
    }

    const candidates = db
      .prepare(
        `SELECT id, title, artist, album, duration, remote_nfs_path, local_cache_path, alternate_paths
         FROM tracks
         WHERE (lrc_path IS NULL OR lrc_path = '')
           AND artist IS NOT NULL AND artist != '' AND artist != 'Unknown Artist'
           AND title IS NOT NULL AND title != ''
         ORDER BY is_loved DESC, artist_relative_popularity_score DESC, id ASC
         LIMIT ?`
      )
      .all(batchLimit * 3) as Array<
      Pick<
        TrackRow,
        'id' | 'title' | 'artist' | 'album' | 'duration' | 'remote_nfs_path' | 'local_cache_path' | 'alternate_paths'
      >
    >;

    const pending = candidates
      .filter((t) => options.force || !attemptedLyricTrackIds.has(t.id))
      .slice(0, batchLimit);

    if (pending.length === 0) {
      logger.debug(
        'LIBRARY',
        'Background lyric importer found 0 pending tracks without lyrics.',
        { attemptedCacheSize: attemptedLyricTrackIds.size },
        undefined,
        'hydration'
      );
      return { checked: 0, imported: 0, localLinked: 0, skipped: 0, failed: 0 };
    }

    logger.info(
      'LIBRARY',
      `Background lyric importer started for ${pending.length} track(s).`,
      { candidates: pending.length, provider: lrclibProvider.id, rateLimitMs },
      undefined,
      'hydration'
    );

    const lyricsDir = path.join(initialSettings.localCachePath, 'lyrics');
    const updateLrcStmt = db.prepare('UPDATE tracks SET lrc_path = ? WHERE id = ?');

    for (const track of pending) {
      if (!backgroundLyricImportRunning || cancelRequested) break;
      const liveSettings = getSettings();
      if (!options.allowOnDemand && liveSettings.metadataHydrationMode === 'on_demand') {
        logger.info(
          'LIBRARY',
          'Background lyric importer paused (switched to on_demand mode).',
          { checked, imported, localLinked },
          Date.now() - start,
          'hydration'
        );
        break;
      }
      if (!isServerProfile(liveSettings.appMode) && liveSettings.clientSource === 'remote') {
        break;
      }

      await yieldToEventLoop();
      checked++;
      attemptedLyricTrackIds.add(track.id);

      // 1. Check asynchronously for a local sidecar .lrc next to the audio file first
      try {
        const audioPath = resolveReachableTrackPath(track);
        const sidecarLrc = audioPath.replace(/\.[^/.]+$/, '.lrc');
        if (sidecarLrc !== audioPath) {
          await fsp.access(sidecarLrc, fs.constants.R_OK);
          updateLrcStmt.run(sidecarLrc, track.id);
          localLinked++;
          if ((imported + localLinked) % 10 === 0) {
            broadcastBatchCommitted();
          }
          continue;
        }
      } catch {
        // Sidecar does not exist; fall through to LRCLIB
      }

      // 2. Fetch from LRCLIB asynchronously with timeout + normalization router
      let lyricsText: string | null = null;
      try {
        const params = new URLSearchParams({
          track_name: track.title,
          artist_name: track.artist,
        });
        if (track.album && track.album !== 'Unknown Album') {
          params.set('album_name', track.album);
        }
        if (track.duration && track.duration > 0) {
          params.set('duration', String(Math.round(track.duration)));
        }

        const getRes = await fetch(`https://lrclib.net/api/get?${params.toString()}`, {
          signal: AbortSignal.timeout(4000),
          headers: {
            'User-Agent': 'RetroTunes/1.0.0 ( https://retrotunes.local )',
            Accept: 'application/json',
          },
        });

        if (getRes.ok) {
          const rawGet: unknown = await getRes.json().catch(() => null);
          const isValidObject = rawGet !== null && typeof rawGet === 'object' && !Array.isArray(rawGet);
          const patch = routeProviderPayload(
            'lrclib',
            'lyrics',
            rawGet,
            { stage: 'get', trackId: track.id, artist: track.artist, title: track.title },
            { silentOnNull: isValidObject }
          );
          if (patch?.syncedLyrics) {
            lyricsText = patch.syncedLyrics;
          }
        }

        if (!lyricsText && !cancelRequested && backgroundLyricImportRunning) {
          await new Promise((r) => setTimeout(r, rateLimitMs));
          const searchRes = await fetch(
            `https://lrclib.net/api/search?track_name=${encodeURIComponent(track.title)}&artist_name=${encodeURIComponent(track.artist)}`,
            {
              signal: AbortSignal.timeout(4000),
              headers: {
                'User-Agent': 'RetroTunes/1.0.0 ( https://retrotunes.local )',
                Accept: 'application/json',
              },
            }
          );
          if (searchRes.ok) {
            const rawList: unknown = await searchRes.json().catch(() => null);
            if (!Array.isArray(rawList)) {
              logger.warn(
                'LIBRARY',
                'Isolated malformed LRCLIB search response (expected JSON array).',
                { providerId: 'lrclib', stage: 'search', trackId: track.id, payloadType: typeof rawList },
                undefined,
                'hydration'
              );
            } else if (rawList.length > 0) {
              const preferred =
                rawList.find(
                  (item) =>
                    item &&
                    typeof item === 'object' &&
                    typeof (item as Record<string, unknown>).syncedLyrics === 'string' &&
                    ((item as Record<string, unknown>).syncedLyrics as string).trim().length > 0
                ) ?? rawList[0];
              const isValidCandidate =
                preferred !== null && typeof preferred === 'object' && !Array.isArray(preferred);
              const patch = routeProviderPayload(
                'lrclib',
                'lyrics',
                preferred,
                { stage: 'search', trackId: track.id, artist: track.artist, title: track.title },
                { silentOnNull: isValidCandidate }
              );
              if (patch?.syncedLyrics) {
                lyricsText = patch.syncedLyrics;
              }
            }
          }
        }

        if (lyricsText) {
          await fsp.mkdir(lyricsDir, { recursive: true });
          const cachedLrcPath = path.join(lyricsDir, `${track.id}.lrc`);
          await fsp.writeFile(cachedLrcPath, lyricsText, 'utf8');
          updateLrcStmt.run(cachedLrcPath, track.id);
          imported++;
          if ((imported + localLinked) % 10 === 0) {
            broadcastBatchCommitted();
          }
        } else {
          skipped++;
        }
      } catch (err) {
        failed++;
        logger.warn(
          'LIBRARY',
          `Background lyric import failed for "${track.artist} - ${track.title}".`,
          { trackId: track.id, providerId: 'lrclib', error: err instanceof Error ? err.message : String(err) },
          undefined,
          'hydration'
        );
      }

      if (checked % 20 === 0) {
        logger.debug(
          'LIBRARY',
          `Background lyric importer progress: ${checked}/${pending.length} checked, ${imported} fetched, ${localLinked} local linked.`,
          { checked, total: pending.length, imported, localLinked, skipped, failed },
          Date.now() - start,
          'hydration'
        );
      }

      await new Promise((r) => setTimeout(r, rateLimitMs));
    }

    logger.info(
      'LIBRARY',
      `Background lyric importer finished: ${imported} fetched, ${localLinked} local linked, ${skipped} unmatched, ${failed} failed (${checked} checked).`,
      { checked, imported, localLinked, skipped, failed },
      Date.now() - start,
      'hydration'
    );

    return { checked, imported, localLinked, skipped, failed };
  } finally {
    backgroundLyricImportRunning = false;
    if (imported > 0 || localLinked > 0) {
      broadcastBatchCommitted();
    }
  }
}

/**
 * Debounced, non-blocking background scheduler for `startBackgroundLyricImport`.
 * Guarantees lyric fetching never blocks foreground IPC/indexing and never double-runs.
 *
 * @calledBy runLibraryScan, reconcileBackgroundWatchers
 * @calls getSettings, startBackgroundLyricImport, logger.warn, logger.debug
 */
export function scheduleBackgroundLyricImport(
  reason: string,
  options: { delayMs?: number; limit?: number } = {}
): boolean {
  if (cancelRequested || backgroundLyricImportRunning) return false;
  const settings = getSettings();
  const allowLocalWork = isServerProfile(settings.appMode) || settings.clientSource !== 'remote';
  if (!allowLocalWork || settings.metadataHydrationMode === 'on_demand') {
    return false;
  }

  if (lyricImportScheduleTimer) {
    clearTimeout(lyricImportScheduleTimer);
    lyricImportScheduleTimer = null;
  }

  const delayMs = Math.max(500, options.delayMs ?? 2500);
  lyricImportScheduleTimer = setTimeout(() => {
    lyricImportScheduleTimer = null;
    if (cancelRequested || backgroundLyricImportRunning || currentProgress.running) return;
    logger.debug(
      'LIBRARY',
      `Triggering deferred background lyric import (${reason}).`,
      { reason, limit: options.limit ?? 50 },
      undefined,
      'hydration'
    );
    void startBackgroundLyricImport({ limit: options.limit }).catch((err) => {
      logger.warn(
        'LIBRARY',
        `Deferred background lyric import error (${reason}).`,
        { reason, error: err instanceof Error ? err.message : String(err) },
        undefined,
        'hydration'
      );
    });
  }, delayMs);

  if (lyricImportScheduleTimer.unref) lyricImportScheduleTimer.unref();
  return true;
}

interface IndexerCheckpoint {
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

function readIndexCheckpoint(): IndexerCheckpoint | null {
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

function writeIndexCheckpoint(cp: IndexerCheckpoint): void {
  try {
    getDb()
      .prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))")
      .run(CHECKPOINT_KEY, JSON.stringify(cp));
  } catch {
    // ignore checkpoint write failures
  }
}

function clearIndexCheckpoint(): void {
  try {
    getDb().prepare('DELETE FROM settings WHERE key = ?').run(CHECKPOINT_KEY);
  } catch {
    // ignore
  }
}

export function hasPendingIndexCheckpoint(): boolean {
  return Boolean(readIndexCheckpoint());
}

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Fast filename & directory hierarchy parser so Phase 3 ("Build directory of songs")
 * can index thousands of tracks on an NFS/SMB share in seconds WITHOUT opening files!
 * Handles Plex / Lidarr naming patterns such as:
 * - "01 - Song"
 * - "01-02 - Song"
 * - "Artist - Album - 01 - Song"
 * - "Artist_Album_01-02_Song"
 */
export function parseTrackFromHierarchy(
  filePath: string,
  rootPath: string
): {
  title: string;
  artist: string;
  album: string;
  year: number | null;
  trackNum: number | null;
  discNum: number;
  format: string;
} {
  const ext = path.extname(filePath);
  const format = ext.replace('.', '').toUpperCase() || 'AUDIO';
  const rawBase = path.basename(filePath, ext);

  const rel = rootPath ? path.relative(rootPath, filePath) : filePath;
  const parts = rel.split(path.sep).filter(Boolean);

  let artist = 'Unknown Artist';
  let rawAlbumFolder = 'Unknown Album';

  // Detect if path includes /Music/<Artist>/<Album>/...
  const musicIdx = parts.findIndex((p) => /^(music|audio|audiobooks)$/i.test(p));
  if (musicIdx >= 0 && parts.length - musicIdx >= 4) {
    artist = parts[musicIdx + 1];
    rawAlbumFolder = parts[parts.length - 2];
  } else if (parts.length >= 3) {
    artist = parts[0];
    rawAlbumFolder = parts[parts.length - 2];
  } else if (parts.length === 2) {
    artist = parts[0];
    rawAlbumFolder = 'Singles';
  }

  // Extract (YYYY) or [YYYY] from album folder name: e.g., "Echoes In Eternity (2025)"
  let year: number | null = null;
  let album = rawAlbumFolder;
  const albumYearMatch = rawAlbumFolder.match(/^(.*?)\s*[([](19\d{2}|20\d{2})[)\]]\s*$/);
  if (albumYearMatch) {
    album = albumYearMatch[1].trim() || rawAlbumFolder;
    year = parseInt(albumYearMatch[2], 10);
  }

  let candidate = rawBase.trim();

  // Strip repeated leading Artist and/or Album prefixes in filenames:
  // e.g. "Aerosmith - Done With Mirrors - 01 - Let the Music Do the Talking"
  // or "Aerosmith_A Little South of Sanity_01-01_Eat the Rich"
  const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (artist && artist !== 'Unknown Artist') {
    const artistRe = new RegExp(`^${escapeRegex(artist)}\\s*[-_]+\\s*`, 'i');
    candidate = candidate.replace(artistRe, '');
  }
  if (album && album !== 'Unknown Album') {
    const albumRe = new RegExp(`^${escapeRegex(album)}\\s*[-_]+\\s*`, 'i');
    candidate = candidate.replace(albumRe, '');
  }
  if (rawAlbumFolder && rawAlbumFolder !== album) {
    const rawAlbumRe = new RegExp(`^${escapeRegex(rawAlbumFolder)}\\s*[-_]+\\s*`, 'i');
    candidate = candidate.replace(rawAlbumRe, '');
  }

  // Extract disc & track number from remaining filename: e.g. "01-01_Eat the Rich", "01 - Way of War", "1-04 - Song"
  let discNum = 1;
  let trackNum: number | null = null;
  let title = candidate;

  const discTrackMatch = candidate.match(/^(\d{1,2})[-.](\d{1,3})\s*[-._)\s]+\s*(.+)$/);
  if (discTrackMatch) {
    discNum = parseInt(discTrackMatch[1], 10);
    trackNum = parseInt(discTrackMatch[2], 10);
    title = discTrackMatch[3].trim();
  } else {
    const trackMatch = candidate.match(/^(\d{1,3})\s*[-._)\s]+\s*(.+)$/);
    if (trackMatch) {
      trackNum = parseInt(trackMatch[1], 10);
      title = trackMatch[2].trim();
    } else {
      // Fallback: if filename still had "Something - Something - 01 - Title"
      const trailingNumbered = candidate.match(/^(?:.+?[-_]\s*)+(\d{1,2})-(\d{1,3})\s*[-_.\s]+\s*(.+)$/);
      if (trailingNumbered) {
        discNum = parseInt(trailingNumbered[1], 10);
        trackNum = parseInt(trailingNumbered[2], 10);
        title = trailingNumbered[3].trim();
      } else {
        const trailingSingle = candidate.match(/^(?:.+?[-_]\s*)+(\d{1,3})\s*[-_.\s]+\s*(.+)$/);
        if (trailingSingle) {
          trackNum = parseInt(trailingSingle[1], 10);
          title = trailingSingle[2].trim();
        }
      }
    }
  }

  return {
    title: title || rawBase,
    artist,
    album,
    year,
    trackNum,
    discNum,
    format,
  };
}

export function cleanReleaseGroupNoise(str: string): string {
  return str
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(
      /\(\s*(?:2160p|1080p|720p|480p|360p|240p|4k|webdl|web-dl|webrip|bluray|bdrip|remux|hdtv|dvdrip|x264|x265|h264|h265|hevc)[^)]*\)/gi,
      ' '
    )
    .replace(
      /\b(2160p|1080p|720p|480p|360p|240p|4k|webdl|web-dl|webrip|bluray|bdrip|brrip|remux|hdtv|dvdrip|sdtv|x264|x265|h264|h265|hevc|avc|eac3|ac3|atmos|truehd|dts|aac|10bit|hdr|dv|proper|repack)\b.*/i,
      ''
    )
    // Strip trailing Sonarr/Radarr release group tags like "-iVy", "-PSA", "-NTb", "-FLUX", "-RARBG", "-Seed"
    .replace(/(?:\s+|\b)-(?:[A-Za-z0-9]{2,12})\s*$/, '')
    .replace(/[-._\s]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseVideoFilename(filePath: string, rootPath?: string): {
  title: string;
  type: 'movie' | 'tv';
  showName: string | null;
  season: number | null;
  episode: number | null;
  year: number | null;
  tvdbId: string | null;
  tmdbId: string | null;
  imdbId: string | null;
} {
  const base = path.basename(filePath, path.extname(filePath));
  const fullNormalized = filePath.split(path.sep).join('/');

  // Detect Plex / Sonarr TV Shows hierarchy:
  // e.g. /Volumes/PVE-Media/TV Shows/Bridgerton (2020) {tvdb-366668}/Season 1/...
  // or /Volumes/PVE-Media/TV Shows/Ed, Edd n Eddy (1999) {tvdb-77466}/Specials (2002-09)/...
  // or /Volumes/PVE-Media/TV Shows/Ed, Edd n Eddy (1999) {tvdb-77466}/EXTRAS/...
  let isUnderTvRoot = false;
  let folderShowName: string | null = null;
  let folderSeasonNum: number | null = null;
  let folderYear: number | null = null;
  let tvdbId: string | null = null;
  let tmdbId: string | null = null;
  let imdbId: string | null = null;

  const tvdbMatch = fullNormalized.match(/\{tvdb-(\d+)\}/i);
  if (tvdbMatch) {
    tvdbId = tvdbMatch[1];
    isUnderTvRoot = true;
  }
  const tmdbMatch = fullNormalized.match(/\{tmdb-(\d+)\}/i);
  if (tmdbMatch) {
    tmdbId = tmdbMatch[1];
  }
  const imdbMatch = fullNormalized.match(/\{imdb-(tt\d+)\}/i);
  if (imdbMatch) {
    imdbId = imdbMatch[1];
  }

  const segments = fullNormalized.split('/').filter(Boolean);
  const tvRootIdx = segments.findIndex((seg) =>
    /^(tv shows|tv|television|series|shows|anime)$/i.test(seg)
  );

  if (tvRootIdx >= 0) {
    isUnderTvRoot = true;
    if (segments.length > tvRootIdx + 1) {
      const rawShowFolder = segments[tvRootIdx + 1];
      const cleanedShow = rawShowFolder
        .replace(/\{[^}]*\}/g, '')
        .replace(/\[[^\]]*\]/g, '')
        .replace(/^Star Wars\s*-\s*/i, '')
        .trim();
      const ym = cleanedShow.match(/\((\d{4})\)/);
      if (ym) folderYear = parseInt(ym[1], 10);
      folderShowName = cleanedShow;
    }
    if (segments.length > tvRootIdx + 2) {
      const rawSeasonFolder = segments[tvRootIdx + 2];
      if (/^(specials|extras|bonus|tv movies|ova|movies|season\s*0+)$/i.test(rawSeasonFolder) || /^(specials|extras)/i.test(rawSeasonFolder)) {
        folderSeasonNum = 0;
      } else {
        const sm = rawSeasonFolder.match(/season\s*(\d{1,4})/i);
        if (sm) folderSeasonNum = parseInt(sm[1], 10);
      }
    }
  } else if (rootPath) {
    const rel = path.relative(rootPath, filePath);
    const parts = rel.split(path.sep).filter(Boolean);
    if (parts.length >= 2) {
      let candidateShow = parts[0];
      if (/^(tv|tv shows|series|shows)$/i.test(candidateShow) && parts.length >= 3) {
        isUnderTvRoot = true;
        candidateShow = parts[1];
      }
      if (!/^season\s*\d+/i.test(candidateShow)) {
        const cleanedShow = candidateShow
          .replace(/\{[^}]*\}/g, '')
          .replace(/\[[^\]]*\]/g, '')
          .replace(/^Star Wars\s*-\s*/i, '')
          .trim();
        const ym = cleanedShow.match(/\((\d{4})\)/);
        if (ym) folderYear = parseInt(ym[1], 10);
        folderShowName = cleanedShow;
      }
      const subFolder = parts[1] || '';
      if (/^(specials|extras|bonus|tv movies)/i.test(subFolder)) {
        isUnderTvRoot = true;
        folderSeasonNum = 0;
      } else if (/^season\s*\d+/i.test(subFolder)) {
        isUnderTvRoot = true;
        const sm = subFolder.match(/season\s*(\d{1,4})/i);
        if (sm) folderSeasonNum = parseInt(sm[1], 10);
      }
    }
  }

  // Match S01E01, S05 E23, S00E04, S2003E01, or 1x01
  const tvMatch =
    base.match(/^(.*?)[.\s_-]+[Ss](\d{1,4})\s*[Ee](\d{1,3})(?:[.\s_-]+(.*))?$/) ||
    base.match(/^(.*?)[.\s_-]+(\d{1,2})x(\d{1,3})(?:[.\s_-]+(.*))?$/);

  if (tvMatch) {
    const parsedShow = tvMatch[1]
      .replace(/[._]/g, ' ')
      .replace(/\{[^}]*\}/g, '')
      .replace(/^Star Wars\s*-\s*/i, '')
      .trim();
    const showName = folderShowName || parsedShow || 'Unknown Show';
    const season = parseInt(tvMatch[2], 10);
    const episode = parseInt(tvMatch[3], 10);
    const rawEp = tvMatch[4]
      ? tvMatch[4].replace(/^\s*-\s*/, '').replace(/[._]/g, ' ').trim()
      : `Episode ${episode}`;
    const epTitle = cleanReleaseGroupNoise(rawEp) || `Episode ${episode}`;
    const ym = showName.match(/\((\d{4})\)/);
    const year = folderYear || (ym ? parseInt(ym[1], 10) : null);
    return {
      title: epTitle,
      type: 'tv',
      showName,
      season,
      episode,
      year,
      tvdbId,
      tmdbId,
      imdbId,
    };
  }

  // If the file is inside a TV Shows directory (e.g., Specials / EXTRAS / TV Movies without SxxExx in filename),
  // keep it in TV Shows under Season 0 (Specials / Extras) instead of misclassifying it as a Movie!
  if (isUnderTvRoot && folderShowName) {
    const cleanShowPrefix = folderShowName.replace(/\(\d{4}\)/g, '').trim();
    let rawTitle = base.replace(/[._]/g, ' ').trim();
    if (cleanShowPrefix) {
      const prefixRe = new RegExp(`^${cleanShowPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[-_]+\\s*`, 'i');
      rawTitle = rawTitle.replace(prefixRe, '');
    }
    rawTitle = rawTitle.replace(/^EXTRA\s*[-_]+\s*/i, '');
    const epTitle = cleanReleaseGroupNoise(rawTitle) || base;
    return {
      title: epTitle,
      type: 'tv',
      showName: folderShowName,
      season: folderSeasonNum ?? 0,
      episode: 1,
      year: folderYear,
      tvdbId,
      tmdbId,
      imdbId,
    };
  }

  const movieMatch = base.match(/^(.*?)[.\s([_-]+(19\d{2}|20\d{2})[)\].\s_-]*/);
  if (movieMatch) {
    const cleanTitle = cleanReleaseGroupNoise(movieMatch[1].replace(/[._]/g, ' '));
    const year = parseInt(movieMatch[2], 10);
    return {
      title: cleanTitle || base,
      type: 'movie',
      showName: null,
      season: null,
      episode: null,
      year,
      tvdbId: null,
      tmdbId,
      imdbId,
    };
  }

  return {
    title: cleanReleaseGroupNoise(base.replace(/[._]/g, ' ')) || base,
    type: 'movie',
    showName: null,
    season: null,
    episode: null,
    year: null,
    tvdbId: null,
    tmdbId,
    imdbId,
  };
}

interface DiscoveredAlbumDir {
  rootPath: string;
  artistName: string;
  dirPath: string;
  audioFiles: string[];
  videoFiles: string[];
  lrcFiles: Set<string>;
  folderCoverPath: string | null;
}

interface ScanRootConfig {
  rootPath: string;
  allowAudio: boolean;
  allowVideo: boolean;
}

function normalizeRootComparisonPath(p: string): string {
  const trimmed = (p || '').trim();
  if (!trimmed) return '';
  let normalized = path.resolve(trimmed).replace(/\\/g, '/');
  if (normalized.length > 1 && !/^[a-zA-Z]:\/$/.test(normalized)) {
    normalized = normalized.replace(/\/+$/, '');
  }
  return /^[a-zA-Z]:\//.test(normalized) ? normalized.toLowerCase() : normalized;
}

function isPathWithinRoot(filePath: string, rootDir: string): boolean {
  const normFile = normalizeRootComparisonPath(filePath);
  const normRoot = normalizeRootComparisonPath(rootDir);
  if (!normFile || !normRoot) return false;
  if (normRoot === '/') return normFile.startsWith('/');
  if (/^[a-z]:\/$/.test(normRoot)) return normFile.startsWith(normRoot);
  return normFile === normRoot || normFile.startsWith(`${normRoot}/`);
}

function isPathWithinAnyRoot(filePath: string, roots: string[]): boolean {
  return roots.some((r) => isPathWithinRoot(filePath, r));
}

/**
 * Multi-Phase Non-Blocking Directory Scanner:
 * Phase 1: Scan top-level Artist / Show directories
 * Phase 2: Scan Album directories inside each Artist
 * Phase 3: Build Song & Video catalog from filenames/hierarchy in fast SQLite batches
 * Phase 4: Hydrate detailed ID3/Vorbis tags, lyrics, & Sonic DNA via non-blocking background workers
 *
 * @calledBy electron/rpcHandlers.ts (`indexer:scan`, `db:rebuild`), electron/main.ts, electron/server.ts, electron/cli.ts, reconcileBackgroundWatchers
 * @calls getSettings, getCoreDb, getVideoDb, parseTrackFromHierarchy, parseVideoFilename, backfillTrackUids, hydrateVideoArtwork, scanExtendedMediaSections, rebuildGenreMatrix, startBackgroundMetadataTrickle, scheduleBackgroundLyricImport, scheduleBackgroundSonicAnalysis
 */
export async function runLibraryScan(
  customPaths?: string[],
  options?: { resume?: boolean }
): Promise<{
  audioAdded: number;
  videoAdded: number;
  totalAudioScanned: number;
  totalVideoScanned: number;
}> {
  const isCustomImport = Boolean(customPaths && customPaths.length > 0);
  const scanLogSubsystem = isCustomImport ? 'IMPORT' : 'INDEXER';

  if (currentProgress.running) {
    logger.warn(scanLogSubsystem, 'Library scan requested while another scan is already running.');
    return { audioAdded: 0, videoAdded: 0, totalAudioScanned: 0, totalVideoScanned: 0 };
  }

  cancelRequested = false;
  const start = Date.now();
  const settings = getSettings();
  const scanRoots = new Map<string, ScanRootConfig>();

  const addScanRoot = (rawPath: string | undefined, allowAudio: boolean, allowVideo: boolean) => {
    const trimmed = (rawPath || '').trim();
    if (!trimmed || !fs.existsSync(trimmed)) return;
    const key = normalizeRootComparisonPath(trimmed);
    const existing = scanRoots.get(key);
    if (existing) {
      existing.allowAudio = existing.allowAudio || allowAudio;
      existing.allowVideo = existing.allowVideo || allowVideo;
    } else {
      scanRoots.set(key, { rootPath: trimmed, allowAudio, allowVideo });
    }
  };

  if (isCustomImport && customPaths) {
    for (const p of customPaths) {
      addScanRoot(p, true, true);
    }
  } else {
    addScanRoot(settings.musicRootPath, true, false);
    addScanRoot(settings.videoRootPath, false, true);
    addScanRoot(settings.tvRootPath, false, true);
    // Only fall back to scanning the master NFS/SMB share root if no dedicated
    // Music, Movies, or TV Shows root is configured/accessible. Otherwise scanning
    // nfsSharePath (e.g. /media) pulls in unrelated sibling folders like /media/SLSKD.
    if (scanRoots.size === 0) {
      addScanRoot(settings.nfsSharePath, true, true);
    }
  }

  if (scanRoots.size === 0) {
    logger.warn(scanLogSubsystem, 'No valid Music, Video, or Share directories exist to scan.');
    return { audioAdded: 0, videoAdded: 0, totalAudioScanned: 0, totalVideoScanned: 0 };
  }

  broadcastProgress(
    {
      running: true,
      phase: 'artists',
      processed: 0,
      total: 0,
      currentFile: 'Phase 1: Building directory of artists & shows...',
      artistsFound: 0,
      albumsFound: 0,
      audioAdded: 0,
      videoAdded: 0,
      metadataHydrated: 0,
    },
    true
  );

  logger.info(
    scanLogSubsystem,
    isCustomImport
      ? 'Starting custom folder import scan'
      : 'Starting phased non-blocking media scan',
    {
      roots: Array.from(scanRoots.values()).map((r) => ({
        path: r.rootPath,
        audio: r.allowAudio,
        video: r.allowVideo,
      })),
    }
  );

  try {
    // =========================================================================
    // PHASE 1: BUILD DIRECTORY OF ARTISTS / TOP-LEVEL FOLDERS
    // =========================================================================
    const artistDirs: {
      rootPath: string;
      artistName: string;
      dirPath: string;
      allowAudio: boolean;
      allowVideo: boolean;
    }[] = [];
    const rootLevelAlbumDirs: DiscoveredAlbumDir[] = [];

    for (const { rootPath, allowAudio, allowVideo } of scanRoots.values()) {
      if (cancelRequested) break;
      let entries: fs.Dirent[] = [];
      try {
        entries = await fsp.readdir(rootPath, { withFileTypes: true });
      } catch (err) {
        logger.warn(scanLogSubsystem, `Cannot read root directory: ${rootPath}`, { error: String(err) });
        continue;
      }

      const rootAudio: string[] = [];
      const rootVideo: string[] = [];
      const rootLrc = new Set<string>();
      let rootCover: string | null = null;

      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const fullPath = path.join(rootPath, entry.name);
        if (entry.isDirectory()) {
          artistDirs.push({ rootPath, artistName: entry.name, dirPath: fullPath, allowAudio, allowVideo });
          broadcastProgress({
            phase: 'artists',
            artistsFound: artistDirs.length,
            currentFile: `Artist: ${entry.name}`,
          });
        } else if (entry.isFile()) {
          const lower = entry.name.toLowerCase();
          const ext = path.extname(lower);
          if (allowAudio && AUDIO_EXTENSIONS.has(ext)) rootAudio.push(fullPath);
          else if (allowVideo && VIDEO_EXTENSIONS.has(ext)) rootVideo.push(fullPath);
          else if (ext === '.lrc') rootLrc.add(fullPath);
          else if (COVER_FILENAMES.has(lower) && !rootCover) rootCover = fullPath;
        }
      }

      if (rootAudio.length > 0 || rootVideo.length > 0) {
        rootLevelAlbumDirs.push({
          rootPath,
          artistName: path.basename(rootPath),
          dirPath: rootPath,
          audioFiles: rootAudio,
          videoFiles: rootVideo,
          lrcFiles: rootLrc,
          folderCoverPath: rootCover,
        });
      }
      await yieldToEventLoop();
    }

    logger.info(scanLogSubsystem, `Phase 1 complete: discovered ${artistDirs.length} artist/show directories.`);

    // =========================================================================
    // PHASE 2 & 3: BUILD DIRECTORY OF ALBUMS & FAST-INDEX SONGS INCREMENTALLY
    // =========================================================================
    const db = getCoreDb();
    const videoDb = getVideoDb();
    const fastInsertTrack = db.prepare(`
      INSERT INTO tracks (
        track_uid, remote_nfs_path, alternate_paths, title, artist, album, year,
        track_num, disc_num, format, cover_art_path, lrc_path, metadata_loaded
      ) VALUES (
        @track_uid, @remote_nfs_path, '[]', @title, @artist, @album, @year,
        @track_num, @disc_num, @format, @cover_art_path, @lrc_path, 0
      )
      ON CONFLICT(remote_nfs_path) DO UPDATE SET
        track_uid = COALESCE(tracks.track_uid, excluded.track_uid),
        cover_art_path = COALESCE(tracks.cover_art_path, excluded.cover_art_path),
        lrc_path = COALESCE(tracks.lrc_path, excluded.lrc_path)
    `);
    const updateTrackAltsStmt = db.prepare(
      'UPDATE tracks SET alternate_paths = ? WHERE id = ?'
    );
    const promoteTrackSourceStmt = db.prepare(`
      UPDATE tracks SET
        remote_nfs_path = ?,
        alternate_paths = ?,
        format = ?,
        metadata_loaded = 0,
        cover_art_path = COALESCE(cover_art_path, ?),
        lrc_path = COALESCE(lrc_path, ?)
      WHERE id = ?
    `);

    interface ExistingTrackIndexEntry {
      id: number;
      track_uid?: string | null;
      remote_nfs_path: string;
      alternate_paths: string | null;
      format: string;
      bitrate: number;
      file_size: number;
    }
    const existingByPath = new Map<string, ExistingTrackIndexEntry>();
    const existingBySubpath = new Map<string, ExistingTrackIndexEntry>();
    const existingByMatchKey = new Map<string, ExistingTrackIndexEntry>();
    const seenTrackUids = new Set<string>();
    for (const row of db
      .prepare(
        'SELECT id, track_uid, remote_nfs_path, alternate_paths, artist, album, title, format, bitrate, file_size FROM tracks'
      )
      .all() as (ExistingTrackIndexEntry & { artist: string; album: string; title: string })[]) {
      if (row.track_uid) seenTrackUids.add(row.track_uid);
      existingByPath.set(row.remote_nfs_path, row);
      const sub = extractCanonicalMediaSubpath(row.remote_nfs_path);
      if (sub && !existingBySubpath.has(sub)) existingBySubpath.set(sub, row);
      const mk = buildTrackMatchKey(row.artist, row.album, row.title);
      if (mk && !existingByMatchKey.has(mk)) existingByMatchKey.set(mk, row);
      for (const alt of parseAlternateSources(row.alternate_paths)) {
        if (alt.path && !existingByPath.has(alt.path)) {
          existingByPath.set(alt.path, row);
        }
      }
    }

    const fastInsertVideo = videoDb.prepare(`
      INSERT INTO videos (
        remote_nfs_path, title, type, show_name, season, episode, year, tvdb_id, tmdb_id, imdb_id, format, poster_path
      ) VALUES (
        @remote_nfs_path, @title, @type, @show_name, @season, @episode, @year, @tvdb_id, @tmdb_id, @imdb_id, @format, @poster_path
      )
      ON CONFLICT(remote_nfs_path) DO UPDATE SET
        title = excluded.title,
        type = excluded.type,
        show_name = COALESCE(excluded.show_name, videos.show_name),
        season = COALESCE(excluded.season, videos.season),
        episode = COALESCE(excluded.episode, videos.episode),
        tvdb_id = COALESCE(excluded.tvdb_id, videos.tvdb_id),
        tmdb_id = COALESCE(excluded.tmdb_id, videos.tmdb_id),
        imdb_id = COALESCE(excluded.imdb_id, videos.imdb_id),
        poster_path = COALESCE(videos.poster_path, excluded.poster_path)
    `);

    let albumsFound = rootLevelAlbumDirs.length;
    let audioAdded = 0;
    let newAudioInserted = 0;
    let videoAdded = 0;

    const commitAlbumBatch = db.transaction((albumObj: DiscoveredAlbumDir) => {
      for (const audioPath of albumObj.audioFiles) {
        const parsed = parseTrackFromHierarchy(audioPath, albumObj.rootPath);
        const potentialLrc = audioPath.replace(/\.[^/.]+$/, '.lrc');
        const lrcPath = albumObj.lrcFiles.has(potentialLrc) ? potentialLrc : null;
        const artistName = parsed.artist || albumObj.artistName;

        const existing = existingByPath.get(audioPath);
        if (existing) {
          if (existing.remote_nfs_path !== audioPath) {
            continue;
          }
        } else {
          const subpath = extractCanonicalMediaSubpath(audioPath);
          const matchKey = buildTrackMatchKey(artistName, parsed.album, parsed.title);
          const matched =
            (subpath ? existingBySubpath.get(subpath) : undefined) ||
            (matchKey ? existingByMatchKey.get(matchKey) : undefined);

          if (matched) {
            const alts = parseAlternateSources(matched.alternate_paths);
            const newScore = scoreAudioQuality(parsed.format, 0, 0);
            const oldScore = scoreAudioQuality(matched.format, matched.bitrate, matched.file_size);
            const oldReachable = fs.existsSync(matched.remote_nfs_path);

            if (newScore > oldScore || (newScore === oldScore && !oldReachable)) {
              alts.push({
                path: matched.remote_nfs_path,
                format: matched.format,
                bitrate: matched.bitrate,
                file_size: matched.file_size,
              });
              const serialized = serializeAlternateSources(alts, audioPath);
              promoteTrackSourceStmt.run(
                audioPath,
                serialized,
                parsed.format,
                albumObj.folderCoverPath,
                lrcPath,
                matched.id
              );
              matched.remote_nfs_path = audioPath;
              matched.format = parsed.format;
              matched.bitrate = 0;
              matched.file_size = 0;
              matched.alternate_paths = serialized;
            } else {
              alts.push({ path: audioPath, format: parsed.format });
              const serialized = serializeAlternateSources(alts, matched.remote_nfs_path);
              updateTrackAltsStmt.run(serialized, matched.id);
              matched.alternate_paths = serialized;
            }
            existingByPath.set(audioPath, matched);
            continue;
          }
        }

        let uid = existing?.track_uid || computeTrackUid({
          artist: artistName,
          album: parsed.album,
          disc_num: parsed.discNum,
          track_num: parsed.trackNum,
          title: parsed.title,
          duration: 0,
        });
        if (!existing?.track_uid) {
          if (seenTrackUids.has(uid)) {
            uid = crypto.createHash('sha256').update(`${uid}|${audioPath}`).digest('hex').slice(0, 32);
          }
          seenTrackUids.add(uid);
          if (existing) existing.track_uid = uid;
        }

        const info = fastInsertTrack.run({
          track_uid: uid,
          remote_nfs_path: audioPath,
          title: parsed.title,
          artist: artistName,
          album: parsed.album,
          year: parsed.year,
          track_num: parsed.trackNum,
          disc_num: parsed.discNum,
          format: parsed.format,
          cover_art_path: albumObj.folderCoverPath,
          lrc_path: lrcPath,
        });
        if (!existing) {
          newAudioInserted++;
          const insertedId = Number(info.lastInsertRowid);
          const entry: ExistingTrackIndexEntry = {
            id: insertedId,
            track_uid: uid,
            remote_nfs_path: audioPath,
            alternate_paths: '[]',
            format: parsed.format,
            bitrate: 0,
            file_size: 0,
          };
          existingByPath.set(audioPath, entry);
          const subpath = extractCanonicalMediaSubpath(audioPath);
          if (subpath && !existingBySubpath.has(subpath)) existingBySubpath.set(subpath, entry);
          const matchKey = buildTrackMatchKey(artistName, parsed.album, parsed.title);
          if (matchKey && !existingByMatchKey.has(matchKey)) existingByMatchKey.set(matchKey, entry);
        }
        audioAdded++;
      }

      for (const videoPath of albumObj.videoFiles) {
        const ext = path.extname(videoPath).replace('.', '').toUpperCase();
        const parsedV = parseVideoFilename(videoPath, albumObj.rootPath);
        fastInsertVideo.run({
          remote_nfs_path: videoPath,
          title: parsedV.title,
          type: parsedV.type,
          show_name: parsedV.showName,
          season: parsedV.season,
          episode: parsedV.episode,
          year: parsedV.year,
          tvdb_id: parsedV.tvdbId,
          tmdb_id: parsedV.tmdbId,
          imdb_id: parsedV.imdbId,
          format: ext,
          poster_path: albumObj.folderCoverPath,
        });
        videoAdded++;
      }
    });

    for (const rootAlb of rootLevelAlbumDirs) {
      commitAlbumBatch(rootAlb);
    }

    // Walk each artist directory asynchronously (yielding every folder so UI never freezes!)
    const scanAlbumTree = async (
      rootPath: string,
      artistName: string,
      dirPath: string,
      depth: number,
      allowAudio: boolean,
      allowVideo: boolean
    ) => {
      if (cancelRequested || depth > 5) return;
      await yieldToEventLoop();

      let entries: fs.Dirent[] = [];
      try {
        entries = await fsp.readdir(dirPath, { withFileTypes: true });
      } catch {
        return;
      }

      const subDirs: string[] = [];
      const audioFiles: string[] = [];
      const videoFiles: string[] = [];
      const lrcFiles = new Set<string>();
      let folderCoverPath: string | null = null;

      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(dirPath, entry.name);
        if (entry.isDirectory()) {
          subDirs.push(full);
        } else if (entry.isFile()) {
          const lower = entry.name.toLowerCase();
          const ext = path.extname(lower);
          if (allowAudio && AUDIO_EXTENSIONS.has(ext)) {
            audioFiles.push(full);
          } else if (allowVideo && VIDEO_EXTENSIONS.has(ext)) {
            videoFiles.push(full);
          } else if (ext === '.lrc') {
            lrcFiles.add(full);
          } else if (COVER_FILENAMES.has(lower) && !folderCoverPath) {
            folderCoverPath = full;
          }
        }
      }

      if (audioFiles.length > 0 || videoFiles.length > 0) {
        albumsFound++;
        commitAlbumBatch({
          rootPath,
          artistName,
          dirPath,
          audioFiles,
          videoFiles,
          lrcFiles,
          folderCoverPath,
        });

        broadcastProgress({
          phase: 'songs',
          albumsFound,
          audioAdded,
          videoAdded,
          currentFile: `${artistName} — ${path.basename(dirPath)} (${audioAdded} songs)`,
        });

        // Notify UI every 10 albums so table & Cover Flow update live during scan!
        if (albumsFound % 10 === 0) {
          broadcastBatchCommitted();
        }
      }

      for (const sub of subDirs) {
        if (cancelRequested) break;
        await scanAlbumTree(rootPath, artistName, sub, depth + 1, allowAudio, allowVideo);
      }
    };

    const checkpoint = options?.resume ? readIndexCheckpoint() : null;
    const completedSet = new Set<string>(checkpoint?.completedDirs || []);
    const completedList = [...completedSet];
    if (checkpoint) {
      albumsFound = Math.max(albumsFound, checkpoint.albumsFound || 0);
      audioAdded = Math.max(audioAdded, checkpoint.audioAdded || 0);
      videoAdded = Math.max(videoAdded, checkpoint.videoAdded || 0);
      logger.info(scanLogSubsystem, `Resuming interrupted library scan (${completedSet.size}/${artistDirs.length} directories already indexed).`);
    } else {
      writeIndexCheckpoint({
        inProgress: true,
        isRebuild: false,
        completedDirs: [],
        totalDirs: artistDirs.length,
        audioAdded,
        videoAdded,
        albumsFound,
        updatedAt: Date.now(),
      });
    }

    for (let i = 0; i < artistDirs.length; i++) {
      if (cancelRequested) break;
      const item = artistDirs[i];
      if (completedSet.has(item.dirPath)) {
        continue;
      }
      broadcastProgress({
        phase: 'albums',
        processed: i + 1,
        total: artistDirs.length,
        currentFile: `Scanning ${item.artistName}...`,
      });
      await scanAlbumTree(item.rootPath, item.artistName, item.dirPath, 1, item.allowAudio, item.allowVideo);
      completedSet.add(item.dirPath);
      completedList.push(item.dirPath);
      if (completedList.length % 5 === 0 || i === artistDirs.length - 1) {
        writeIndexCheckpoint({
          inProgress: true,
          isRebuild: checkpoint?.isRebuild ?? false,
          completedDirs: completedList,
          totalDirs: artistDirs.length,
          audioAdded,
          videoAdded,
          albumsFound,
          updatedAt: Date.now(),
        });
      }
    }

    if (!cancelRequested) {
      clearIndexCheckpoint();
    }
    backfillTrackUids();

    broadcastProgress(
      {
        running: false,
        phase: 'done',
        processed: artistDirs.length,
        total: artistDirs.length,
        albumsFound,
        audioAdded,
        videoAdded,
        currentFile: `Indexed ${audioAdded} songs across ${albumsFound} albums.`,
      },
      true
    );
    broadcastBatchCommitted();

    logger.info(
      scanLogSubsystem,
      `${isCustomImport ? 'Custom folder import' : 'Phased directory scan'} finished in ${Date.now() - start}ms: ${artistDirs.length} artists, ${albumsFound} albums, ${audioAdded} songs, ${videoAdded} videos.`,
      { artists: artistDirs.length, albumsFound, audioAdded, videoAdded },
      Date.now() - start
    );

    // Hydrate TV & Movie poster artwork in the background
    void hydrateVideoArtwork();

    // Scan extended media sections (Music Videos, Books, Audiobooks, Photos)
    await scanExtendedMediaSections();

    // Rebuild 2D Subgenre Adjacency Matrix from updated artist tags
    rebuildGenreMatrix();

    // Kick off gentle background metadata trickle & lyric importer if hybrid mode is enabled and not in remote client mode
    const allowLocalTrickle = isServerProfile(settings.appMode) || settings.clientSource !== 'remote';
    if (settings.metadataHydrationMode === 'hybrid' && !cancelRequested && allowLocalTrickle) {
      void startBackgroundMetadataTrickle();
      scheduleBackgroundLyricImport(isCustomImport ? 'custom-import' : 'library-scan', {
        delayMs: 2500,
      });
    }
    if (allowLocalTrickle && !cancelRequested) {
      const sonicStats = getSonicAnalysisStats();
      if (newAudioInserted > 0 || sonicStats.pendingTracks > 0) {
        scheduleBackgroundSonicAnalysis(isCustomImport ? 'custom-import' : 'library-scan', {
          delayMs: 1500,
          newTracksAdded: newAudioInserted,
        });
      }
    }

    return {
      audioAdded,
      videoAdded,
      totalAudioScanned: audioAdded,
      totalVideoScanned: videoAdded,
    };
  } catch (err) {
    broadcastProgress(
      {
        running: false,
        phase: 'error',
        currentFile: String(err),
      },
      true
    );
    logger.error(
      scanLogSubsystem,
      isCustomImport ? 'Custom folder import error' : 'Phased library scan error',
      err,
      Date.now() - start
    );
    throw err;
  }
}

/**
 * Hydrates full ID3/Vorbis/FLAC tags, duration, bitrate, MBID, embedded cover art, and embedded lyrics
 * for a single track on-demand (e.g. when played or selected) or during background trickle.
 *
 * @calledBy electron/rpcHandlers.ts (`tracks:hydrate`, `tracks:recordPlay`), hydrateAlbumMetadata, startBackgroundMetadataTrickle
 * @calls getDb, getSettings, resolveReachableTrackPath, extractEmbeddedLyricsText, logger.debug
 */
export async function hydrateTrackMetadata(
  trackId: number,
  extractCoverIfMissing = true
): Promise<TrackRow | null> {
  const db = getDb();
  const track = db.prepare('SELECT * FROM tracks WHERE id = ?').get(trackId) as TrackRow | undefined;
  if (!track) return null;
  const activeSettings = getSettings();
  if (!isServerProfile(activeSettings.appMode) && activeSettings.clientSource === 'remote') {
    return track;
  }
  if (track.metadata_loaded === 1 && track.duration > 0) return track;

  const filePath = resolveReachableTrackPath(track);
  try {
    const stat = await fsp.stat(filePath);
    const mm = await import('music-metadata');
    const settings = getSettings();
    const artworkDir = path.join(settings.localCachePath, 'artwork');

    // Only parse embedded cover art if the track/album doesn't already have a cover_art_path!
    const needCover = extractCoverIfMissing && !track.cover_art_path;
    const metadata = await mm.parseFile(filePath, {
      duration: true,
      skipCovers: !needCover,
      skipPostHeaders: true,
    });

    const common = metadata.common;
    const format = metadata.format;
    let coverArtPath = track.cover_art_path;
    let lrcPath = track.lrc_path;

    if (needCover && common.picture && common.picture.length > 0) {
      const pic = common.picture[0];
      const hash = crypto
        .createHash('md5')
        .update(`${common.artist || track.artist}-${common.album || track.album}`)
        .digest('hex');
      const artFile = path.join(artworkDir, `${hash}.jpg`);
      if (!fs.existsSync(artFile)) {
        await fsp.mkdir(artworkDir, { recursive: true });
        await fsp.writeFile(artFile, pic.data);
      }
      coverArtPath = artFile;

      // Apply this newly extracted cover art to all tracks on the same album!
      db.prepare(
        'UPDATE tracks SET cover_art_path = ? WHERE artist = ? AND album = ? AND cover_art_path IS NULL'
      ).run(artFile, track.artist, track.album);
    }

    if (!lrcPath) {
      const embeddedLyrics = extractEmbeddedLyricsText(common.lyrics);
      if (embeddedLyrics) {
        const lyricsDir = path.join(settings.localCachePath, 'lyrics');
        const lrcFile = path.join(lyricsDir, `${track.id}.lrc`);
        await fsp.mkdir(lyricsDir, { recursive: true });
        await fsp.writeFile(lrcFile, embeddedLyrics, 'utf8');
        lrcPath = lrcFile;
      }
    }

    db.prepare(`
      UPDATE tracks SET
        title = COALESCE(?, title),
        artist = COALESCE(?, artist),
        album = COALESCE(?, album),
        genre = CASE WHEN ? != '' THEN ? ELSE genre END,
        year = COALESCE(?, year),
        track_num = COALESCE(?, track_num),
        disc_num = COALESCE(?, disc_num),
        duration = CASE WHEN ? > 0 THEN ? ELSE duration END,
        bitrate = CASE WHEN ? > 0 THEN ? ELSE bitrate END,
        file_size = ?,
        cover_art_path = COALESCE(?, cover_art_path),
        lrc_path = COALESCE(?, lrc_path),
        mbid_recording = COALESCE(?, mbid_recording),
        mbid_artist = COALESCE(?, mbid_artist),
        mbid_release = COALESCE(?, mbid_release),
        mbid_release_group = COALESCE(?, mbid_release_group),
        isrc = COALESCE(?, isrc),
        metadata_loaded = 1
      WHERE id = ?
    `).run(
      common.title || null,
      common.artist || common.albumartist || null,
      common.album || null,
      common.genre?.[0] || '',
      common.genre?.[0] || '',
      common.year || null,
      common.track?.no || null,
      common.disk?.no || null,
      format.duration || 0,
      format.duration || 0,
      format.bitrate ? Math.round(format.bitrate / 1000) : 0,
      format.bitrate ? Math.round(format.bitrate / 1000) : 0,
      stat.size,
      coverArtPath,
      lrcPath,
      common.musicbrainz_recordingid || common.musicbrainz_trackid || null,
      common.musicbrainz_artistid?.[0] || null,
      common.musicbrainz_albumid || null,
      common.musicbrainz_releasegroupid || null,
      common.isrc?.[0] || null,
      track.id
    );

    return db.prepare('SELECT * FROM tracks WHERE id = ?').get(trackId) as TrackRow;
  } catch (err) {
    // Mark metadata_loaded = -1 so a missing/offline network file isn't retried endlessly
    db.prepare('UPDATE tracks SET metadata_loaded = -1 WHERE id = ?').run(track.id);
    logger.debug('LIBRARY', `Skipped tag hydration for ${filePath}`, { error: String(err) }, undefined, 'hydration');
    return track;
  }
}

/**
 * On-demand hydration for an entire album when the user views it in Cover Flow, Grid, or Column Browser.
 */
export async function hydrateAlbumMetadata(artist: string, album: string): Promise<TrackRow[]> {
  const db = getDb();
  const albumTracks = db
    .prepare('SELECT * FROM tracks WHERE artist = ? AND album = ? ORDER BY disc_num ASC, track_num ASC')
    .all(artist, album) as TrackRow[];

  const activeSettings = getSettings();
  if (!isServerProfile(activeSettings.appMode) && activeSettings.clientSource === 'remote') {
    return albumTracks;
  }

  let firstCoverExtracted = false;
  for (const t of albumTracks) {
    if (t.metadata_loaded === 0) {
      await hydrateTrackMetadata(t.id, !firstCoverExtracted);
      firstCoverExtracted = true;
      await yieldToEventLoop();
    }
  }

  return db
    .prepare('SELECT * FROM tracks WHERE artist = ? AND album = ? ORDER BY disc_num ASC, track_num ASC')
    .all(artist, album) as TrackRow[];
}

/**
 * Gentle background trickle worker that hydrates remaining unhydrated tracks
 * without saturating the SMB/NFS network share or blocking the UI.
 *
 * @calledBy runLibraryScan, cleanAndHydrateAllLibraryTitles, reconcileBackgroundWatchers, electron/main.ts
 * @calls getSettings, getDb, hydrateTrackMetadata, broadcastBatchCommitted, logger.info, logger.warn
 */
export async function startBackgroundMetadataTrickle(): Promise<void> {
  if (backgroundHydrationRunning || currentProgress.running) return;
  const initialSettings = getSettings();
  if (!isServerProfile(initialSettings.appMode) && initialSettings.clientSource === 'remote') {
    logger.info('LIBRARY', 'Background metadata hydration skipped (remote client mode).', { reason: 'client-remote' }, undefined, 'hydration');
    return;
  }
  if (initialSettings.metadataHydrationMode === 'on_demand') {
    logger.info('LIBRARY', 'Background metadata hydration paused (on_demand mode).', { reason: 'on_demand' }, undefined, 'hydration');
    return;
  }
  backgroundHydrationRunning = true;
  logger.info('LIBRARY', 'Background metadata hydration worker started.', { mode: initialSettings.metadataHydrationMode }, undefined, 'hydration');

  const db = getDb();
  let hydratedCount = 0;
  let consecutiveMisses = 0;

  try {
    while (backgroundHydrationRunning && !cancelRequested) {
      const settings = getSettings();
      if (settings.metadataHydrationMode === 'on_demand') {
        logger.info('LIBRARY', 'Background metadata hydration paused (switched to on_demand).', { hydratedCount }, undefined, 'hydration');
        break;
      }
      if (!isServerProfile(settings.appMode) && settings.clientSource === 'remote') {
        break;
      }

      // Grab next 10 unhydrated tracks, prioritizing one track per album first so album covers populate quickly!
      const batch = db
        .prepare(
          `SELECT id, artist, album FROM tracks
           WHERE metadata_loaded = 0
           GROUP BY artist, album
           LIMIT 10`
        )
        .all() as { id: number; artist: string; album: string }[];

      const targetBatch =
        batch.length > 0
          ? batch
          : (db
              .prepare('SELECT id, artist, album FROM tracks WHERE metadata_loaded = 0 LIMIT 10')
              .all() as { id: number; artist: string; album: string }[]);

      if (targetBatch.length === 0) {
        logger.info('LIBRARY', 'Background metadata hydration complete (0 unhydrated tracks remaining).', { hydratedCount }, undefined, 'hydration');
        break;
      }

      for (const item of targetBatch) {
        if (!backgroundHydrationRunning || cancelRequested) break;
        const updated = await hydrateTrackMetadata(item.id, true);
        if (updated?.metadata_loaded === 1) {
          hydratedCount++;
          consecutiveMisses = 0;
          if (hydratedCount % 250 === 0) {
            broadcastBatchCommitted();
          }
        } else {
          consecutiveMisses++;
          if (consecutiveMisses >= 15) {
            logger.warn(
              'LIBRARY',
              'Paused background metadata trickle: 15 consecutive files unreachable (share may be unmounted or path changed).',
              { hydratedCount, consecutiveMisses },
              undefined,
              'hydration'
            );
            backgroundHydrationRunning = false;
            break;
          }
        }
        // Polite 60ms pause between network files so SMB/NFS share never chokes
        await new Promise((r) => setTimeout(r, 60));
      }
    }
  } finally {
    backgroundHydrationRunning = false;
    if (hydratedCount > 0) {
      broadcastBatchCommitted();
    }
  }
}

function normalizeSongTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/\((feat|ft|with|remaster|live|acoustic|bonus|deluxe|version|edit)[^)]*\)/gi, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}

/**
 * Queries ListenBrainz & MusicBrainz APIs to populate global_listen_count
 * and mbid_recording for indexed tracks, then recalculates Artist-Relative
 * Median Popularity scores (Section 5).
 */
async function fetchJsonWithBackoff(url: string, init?: RequestInit, retries = 3): Promise<any | null> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, init);
      if (res.status === 429 && attempt < retries) {
        const waitMs = Math.min(8000, 600 * Math.pow(2, attempt));
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      if (!res.ok) return null;
      return await res.json();
    } catch {
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
        continue;
      }
      return null;
    }
  }
  return null;
}

/**
 * Queries enabled music metadata providers (`ListenBrainz`, `MusicBrainz`, `Last.fm`, `TheAudioDB`)
 * via the canonical metadata provider registry (`getMetadataProviders`) and normalization router
 * (`normalizeProviderPayload`), then recalculates Artist-Relative Median Popularity scores.
 *
 * @calledBy electron/rpcHandlers.ts (`indexer:syncPopularity`), electron/cli.ts (`db sync-popularity`)
 * @calls getDb, getSettings, resolveMetadataProviderMap, routeProviderPayload, recalculateArtistPopularityScores, rebuildGenreMatrix, broadcastProgress, broadcastBatchCommitted, logger.info, logger.warn
 */
export async function syncListenBrainzPopularity(options: {
  force?: boolean;
  limit?: number;
} = {}): Promise<{
  tracksChecked: number;
  mbidsResolved: number;
  popularityUpdated: number;
  artistsNormalized: number;
}> {
  const start = Date.now();
  const db = getDb();
  const settings = getSettings();
  const providerMap = resolveMetadataProviderMap();
  const listenbrainzEnabled = isProviderEnabled(providerMap, 'listenbrainz');
  const musicbrainzEnabled = isProviderEnabled(providerMap, 'musicbrainz');
  const lastfmEnabled = isProviderEnabled(providerMap, 'lastfm');
  const audiodbEnabled = isProviderEnabled(providerMap, 'theaudiodb');
  const mbRateLimitMs = getProviderDelayMs(providerMap, 'musicbrainz', 1100);
  const lbRateLimitMs = getProviderDelayMs(providerMap, 'listenbrainz', 350);
  const totalTracksCount = (db.prepare('SELECT COUNT(*) as c FROM tracks').get() as { c: number }).c;

  if (totalTracksCount === 0) {
    logger.info('LIBRARY', 'No tracks in database to fetch popularity metadata for.', undefined, undefined, 'hydration');
    return { tracksChecked: 0, mbidsResolved: 0, popularityUpdated: 0, artistsNormalized: 0 };
  }

  broadcastProgress(
    {
      running: true,
      phase: 'popularity',
      processed: 0,
      total: totalTracksCount,
      currentFile: 'Fetching ListenBrainz global listen counts for known MBIDs...',
    },
    true
  );

  logger.info(
    'LIBRARY',
    `Starting multi-provider popularity hydration for ${totalTracksCount} tracks.`,
    {
      enabledProviders: {
        musicbrainz: musicbrainzEnabled,
        listenbrainz: listenbrainzEnabled,
        lastfm: lastfmEnabled,
        theaudiodb: audiodbEnabled,
      },
    },
    undefined,
    'hydration'
  );

  let mbidsResolved = 0;
  let popularityUpdated = 0;

  const updateListenCountByMbid = db.prepare(
    'UPDATE tracks SET global_listen_count = ?, lb_unique_listeners = COALESCE(?, lb_unique_listeners) WHERE mbid_recording = ?'
  );

  // STEP 1: Immediately batch-query all tracks that already have mbid_recording in SQLite (100 MBIDs per request!)
  const tracksWithMbid = db
    .prepare("SELECT DISTINCT mbid_recording FROM tracks WHERE mbid_recording IS NOT NULL AND mbid_recording != ''")
    .all() as { mbid_recording: string }[];

  if (listenbrainzEnabled && tracksWithMbid.length > 0) {
    const mbidList = tracksWithMbid.map((t) => t.mbid_recording);
    const batchSize = 100;
    for (let i = 0; i < mbidList.length; i += batchSize) {
      if (cancelRequested) break;
      const batch = mbidList.slice(i, i + batchSize);
      try {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        };
        if (settings.listenbrainzToken) {
          headers.Authorization = `Token ${settings.listenbrainzToken.trim()}`;
        }
        const res = await fetch('https://api.listenbrainz.org/1/popularity/recording', {
          method: 'POST',
          headers,
          body: JSON.stringify({ recording_mbids: batch }),
        });

        if (res.ok) {
          const rawPopData: unknown = await res.json().catch(() => null);
          if (!Array.isArray(rawPopData)) {
            logger.warn(
              'LIBRARY',
              'Isolated malformed ListenBrainz batch popularity payload (expected JSON array).',
              { providerId: 'listenbrainz', stage: 'recording-batch', payloadType: typeof rawPopData },
              undefined,
              'hydration'
            );
          } else {
            const tx = db.transaction(() => {
              for (const item of rawPopData) {
                const patch = routeProviderPayload('listenbrainz', 'music', item, {
                  stage: 'recording-batch',
                });
                const recordingMbid = patch?.externalIds?.mbid_recording;
                if (recordingMbid && typeof patch.globalPlays === 'number') {
                  const listeners =
                    typeof patch.popularityScore === 'number' ? patch.popularityScore : null;
                  const info = updateListenCountByMbid.run(patch.globalPlays, listeners, recordingMbid);
                  popularityUpdated += info.changes;
                }
              }
            });
            tx();
          }
        }
      } catch (err) {
        logger.warn(
          'LIBRARY',
          'ListenBrainz popularity batch fetch error',
          { providerId: 'listenbrainz', error: String(err) },
          undefined,
          'hydration'
        );
      }
      broadcastProgress({
        phase: 'popularity',
        processed: Math.min(mbidList.length, i + batchSize),
        total: mbidList.length,
        currentFile: `Updated ${popularityUpdated} tracks from recording MBIDs...`,
      });
    }
    recalculateArtistPopularityScores();
    broadcastBatchCommitted();
  }

  // STEP 2: Artist-level bulk resolution via ListenBrainz top-recordings-for-artist
  // Resolves entire artist catalogs (all songs at once) instead of 1 track per second!
  const artistsToSync = listenbrainzEnabled
    ? (db
        .prepare(
          `SELECT artist, MAX(mbid_artist) as mbid_artist, COUNT(*) as cnt
           FROM tracks
           WHERE artist IS NOT NULL AND artist != '' AND artist != 'Unknown Artist'
             AND global_listen_count = 0
           GROUP BY artist
           ORDER BY (CASE WHEN MAX(mbid_artist) IS NOT NULL AND MAX(mbid_artist) != '' THEN 0 ELSE 1 END), cnt DESC
           LIMIT 60`
        )
        .all() as { artist: string; mbid_artist: string | null; cnt: number }[])
    : [];

  const setArtistMbidStmt = db.prepare('UPDATE tracks SET mbid_artist = ? WHERE artist = ?');
  const getArtistTracksStmt = db.prepare(
    'SELECT id, title, mbid_recording, global_listen_count FROM tracks WHERE artist = ?'
  );
  const updateTrackPopAndMbid = db.prepare(
    `UPDATE tracks
     SET global_listen_count = ?,
         lb_unique_listeners = COALESCE(?, lb_unique_listeners),
         mbid_recording = COALESCE(mbid_recording, ?),
         mbid_artist = COALESCE(mbid_artist, ?)
     WHERE id = ?`
  );
  const updateArtistTotalsStmt = db.prepare(
    `UPDATE tracks
     SET artist_top_track_plays = MAX(COALESCE(artist_top_track_plays, 0), ?),
         artist_total_plays = MAX(COALESCE(artist_total_plays, 0), ?)
     WHERE artist = ?`
  );

  for (let idx = 0; idx < artistsToSync.length; idx++) {
    if (cancelRequested) break;
    const artRow = artistsToSync[idx];
    let artistMbid = artRow.mbid_artist;

    broadcastProgress({
      phase: 'popularity',
      processed: idx + 1,
      total: artistsToSync.length,
      currentFile: `Syncing artist catalog: ${artRow.artist} (${idx + 1}/${artistsToSync.length})`,
    });

    // Resolve artist MBID via MusicBrainz if missing & enabled
    if (!artistMbid && musicbrainzEnabled) {
      try {
        const mbUrl = `https://musicbrainz.org/ws/2/artist/?query=artist:${encodeURIComponent(`"${artRow.artist.replace(/"/g, '')}"`)}&limit=1&fmt=json`;
        const mbRes = await fetch(mbUrl, {
          headers: {
            'User-Agent': 'RetroTunes/1.0.0 ( https://retrotunes.local )',
            Accept: 'application/json',
          },
        });
        if (mbRes.ok) {
          const mbRaw: unknown = await mbRes.json().catch(() => null);
          const mbArtists =
            mbRaw && typeof mbRaw === 'object' && !Array.isArray(mbRaw)
              ? (mbRaw as { artists?: unknown }).artists
              : undefined;
          if (!Array.isArray(mbArtists)) {
            logger.warn(
              'LIBRARY',
              'Isolated malformed MusicBrainz artist search payload (missing artists array).',
              { providerId: 'musicbrainz', stage: 'artist-search', artist: artRow.artist },
              undefined,
              'hydration'
            );
          } else if (mbArtists.length > 0) {
            const mbPatch = routeProviderPayload('musicbrainz', 'music', mbArtists[0], {
              stage: 'artist-search',
              artist: artRow.artist,
            });
            const resolvedId = mbPatch?.externalIds?.mbid_artist || mbPatch?.externalIds?.mbid_recording;
            if (resolvedId) {
              artistMbid = resolvedId;
              setArtistMbidStmt.run(artistMbid, artRow.artist);
            }
          }
        }
        await new Promise((r) => setTimeout(r, mbRateLimitMs));
      } catch (err) {
        logger.debug(
          'LIBRARY',
          `MusicBrainz artist lookup skipped for ${artRow.artist}`,
          { providerId: 'musicbrainz', error: String(err) },
          undefined,
          'hydration'
        );
      }
    }

    if (!artistMbid) continue;

    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (settings.listenbrainzToken) {
        headers.Authorization = `Token ${settings.listenbrainzToken.trim()}`;
      }
      const lbRes = await fetch(
        `https://api.listenbrainz.org/1/popularity/top-recordings-for-artist/${artistMbid}`,
        { headers }
      );
      if (lbRes.ok) {
        const rawRecordings: unknown = await lbRes.json().catch(() => null);
        if (!Array.isArray(rawRecordings)) {
          logger.warn(
            'LIBRARY',
            'Isolated malformed ListenBrainz artist top-recordings payload (expected JSON array).',
            { providerId: 'listenbrainz', stage: 'artist-top-recordings', artist: artRow.artist },
            undefined,
            'hydration'
          );
        } else if (rawRecordings.length > 0) {
          const normMap = new Map<string, { mbid: string | null; count: number; listeners: number | null }>();
          let artistTopTrackPlays = 0;
          let artistTotalPlays = 0;
          for (const rec of rawRecordings) {
            const patch = routeProviderPayload('listenbrainz', 'music', rec, {
              stage: 'artist-top-recordings',
              artist: artRow.artist,
            });
            if (!patch || typeof patch.globalPlays !== 'number') continue;
            artistTopTrackPlays = Math.max(artistTopTrackPlays, patch.globalPlays);
            artistTotalPlays += patch.globalPlays;
            if (!patch.title) continue;
            const key = normalizeSongTitle(patch.title);
            if (!key) continue;
            const existing = normMap.get(key);
            const listeners = typeof patch.popularityScore === 'number' ? patch.popularityScore : null;
            if (!existing || patch.globalPlays > existing.count) {
              normMap.set(key, {
                mbid: patch.externalIds?.mbid_recording || null,
                count: patch.globalPlays,
                listeners,
              });
            }
          }

          const localTracks = getArtistTracksStmt.all(artRow.artist) as {
            id: number;
            title: string;
            mbid_recording: string | null;
            global_listen_count: number;
          }[];

          const tx = db.transaction(() => {
            if (artistTopTrackPlays > 0 || artistTotalPlays > 0) {
              updateArtistTotalsStmt.run(artistTopTrackPlays, artistTotalPlays, artRow.artist);
            }
            for (const lt of localTracks) {
              const normTitle = normalizeSongTitle(lt.title);
              const matched = normMap.get(normTitle);
              if (matched) {
                updateTrackPopAndMbid.run(
                  matched.count,
                  matched.listeners,
                  matched.mbid,
                  artistMbid,
                  lt.id
                );
                popularityUpdated++;
                if (!lt.mbid_recording && matched.mbid) mbidsResolved++;
              }
            }
          });
          tx();
        }
      }
      await new Promise((r) => setTimeout(r, lbRateLimitMs));
    } catch (err) {
      logger.debug(
        'LIBRARY',
        `Artist popularity fetch skipped for ${artRow.artist}`,
        { providerId: 'listenbrainz', error: String(err) },
        undefined,
        'hydration'
      );
    }

    if ((idx + 1) % 5 === 0) {
      recalculateArtistPopularityScores();
      broadcastBatchCommitted();
    }
  }

  // STEP 3: Multi-Source Global Plays (Last.fm track.getInfo + TheAudioDB searchtrack.php/track-mb.php)
  const nowSec = Math.floor(Date.now() / 1000);
  const ttlCutoff = nowSec - 30 * 24 * 60 * 60;
  const trackBatchLimit = Math.max(1, Math.min(500, options.limit ?? 120));
  let lastfmKey = lastfmEnabled ? settings.lastfmApiKey?.trim() || '' : '';
  const audiodbKey = settings.theAudioDbApiKey?.trim() || '123';
  let lastfmDisabledReasonLogged = false;
  const step3Providers = getEnabledProvidersForDomain('music')
    .filter((p) => p.id === 'lastfm' || p.id === 'theaudiodb')
    .map((p) => p.id);
  const step3DelayMs = Math.max(
    150,
    Math.min(
      getProviderDelayMs(providerMap, 'lastfm', 250),
      getProviderDelayMs(providerMap, 'theaudiodb', 500)
    )
  );

  const tracksToHydrate =
    step3Providers.length > 0
      ? (db
          .prepare(
            options.force
              ? `SELECT id, title, artist, mbid_recording, global_listen_count, lastfm_plays, audiodb_plays, COALESCE(audiodb_listeners, 0) as audiodb_listeners
                 FROM tracks
                 WHERE artist IS NOT NULL AND artist != '' AND title IS NOT NULL AND title != ''
                 ORDER BY artist_relative_popularity_score DESC, id ASC
                 LIMIT ?`
              : `SELECT id, title, artist, mbid_recording, global_listen_count, lastfm_plays, audiodb_plays, COALESCE(audiodb_listeners, 0) as audiodb_listeners
                 FROM tracks
                 WHERE artist IS NOT NULL AND artist != '' AND title IS NOT NULL AND title != ''
                   AND COALESCE(popularity_updated_at, 0) < ?
                 ORDER BY COALESCE(popularity_updated_at, 0) ASC, id ASC
                 LIMIT ?`
          )
          .all(...(options.force ? [trackBatchLimit] : [ttlCutoff, trackBatchLimit])) as {
          id: number;
          title: string;
          artist: string;
          mbid_recording: string | null;
          global_listen_count: number;
          lastfm_plays: number;
          audiodb_plays: number;
          audiodb_listeners: number;
        }[])
      : [];

  const updateMultiSourceStmt = db.prepare(`
    UPDATE tracks
    SET lastfm_plays = ?,
        audiodb_plays = ?,
        audiodb_listeners = ?,
        combined_global_plays = COALESCE(global_listen_count, 0) + ? + ?,
        popularity_updated_at = ?
    WHERE id = ?
  `);

  const CONCURRENCY = 4;
  for (let i = 0; i < tracksToHydrate.length; i += CONCURRENCY) {
    if (cancelRequested) break;
    const chunk = tracksToHydrate.slice(i, i + CONCURRENCY);
    await Promise.all(
      chunk.map(async (tr) => {
        let lfmPlays = tr.lastfm_plays || 0;
        let adbPlays = tr.audiodb_plays || 0;
        let adbListeners = tr.audiodb_listeners || 0;

        for (const providerId of step3Providers) {
          if (providerId === 'lastfm' && lastfmKey) {
            const lfmUrl = tr.mbid_recording
              ? `https://ws.audioscrobbler.com/2.0/?method=track.getInfo&mbid=${encodeURIComponent(
                  tr.mbid_recording
                )}&api_key=${encodeURIComponent(lastfmKey)}&format=json`
              : `https://ws.audioscrobbler.com/2.0/?method=track.getInfo&artist=${encodeURIComponent(
                  tr.artist
                )}&track=${encodeURIComponent(tr.title)}&autocorrect=1&api_key=${encodeURIComponent(
                  lastfmKey
                )}&format=json`;
            try {
              const lfmRes = await fetch(lfmUrl, { headers: { Accept: 'application/json' } });
              const lfmRaw: unknown = await lfmRes.json().catch(() => null);
              const lfmErrCode =
                lfmRaw && typeof lfmRaw === 'object' ? (lfmRaw as { error?: unknown }).error : undefined;
              if (lfmRes.status === 403 || lfmErrCode === 33) {
                lastfmKey = '';
                if (!lastfmDisabledReasonLogged) {
                  lastfmDisabledReasonLogged = true;
                  logger.warn(
                    'LIBRARY',
                    'Last.fm API returned Error 33 (Pro Required); skipping Last.fm track lookups for this pass.',
                    { providerId: 'lastfm' },
                    undefined,
                    'hydration'
                  );
                }
              } else if (lfmRes.ok) {
                const lfmPatch = routeProviderPayload('lastfm', 'music', lfmRaw, {
                  stage: 'track-info',
                  trackId: tr.id,
                  artist: tr.artist,
                  title: tr.title,
                });
                if (typeof lfmPatch?.globalPlays === 'number' && lfmPatch.globalPlays >= 0) {
                  lfmPlays = lfmPatch.globalPlays;
                }
              }
            } catch {
              // ignore transient Last.fm error
            }
          }

          if (providerId === 'theaudiodb' && audiodbEnabled) {
            let adbRaw: unknown = null;
            if (tr.mbid_recording) {
              adbRaw = await fetchJsonWithBackoff(
                `https://www.theaudiodb.com/api/v1/json/${encodeURIComponent(
                  audiodbKey
                )}/track-mb.php?i=${encodeURIComponent(tr.mbid_recording)}`
              );
            }
            const firstTracks =
              adbRaw && typeof adbRaw === 'object' && !Array.isArray(adbRaw)
                ? (adbRaw as { track?: unknown }).track
                : undefined;
            if (!Array.isArray(firstTracks) || firstTracks.length === 0) {
              adbRaw = await fetchJsonWithBackoff(
                `https://www.theaudiodb.com/api/v1/json/${encodeURIComponent(
                  audiodbKey
                )}/searchtrack.php?s=${encodeURIComponent(tr.artist)}&t=${encodeURIComponent(tr.title)}`
              );
            }
            if (adbRaw !== null) {
              if (typeof adbRaw !== 'object' || Array.isArray(adbRaw)) {
                logger.warn(
                  'LIBRARY',
                  'Isolated malformed TheAudioDB response (expected JSON object).',
                  { providerId: 'theaudiodb', trackId: tr.id, payloadType: typeof adbRaw },
                  undefined,
                  'hydration'
                );
              } else {
                const adbTrackList = (adbRaw as { track?: unknown }).track;
                if (adbTrackList !== null && adbTrackList !== undefined && !Array.isArray(adbTrackList)) {
                  logger.warn(
                    'LIBRARY',
                    'Isolated malformed TheAudioDB track field (expected array or null).',
                    { providerId: 'theaudiodb', trackId: tr.id, fieldType: typeof adbTrackList },
                    undefined,
                    'hydration'
                  );
                } else if (Array.isArray(adbTrackList) && adbTrackList.length > 0) {
                  const adbPatch = routeProviderPayload('theaudiodb', 'music', adbTrackList[0], {
                    stage: 'track-lookup',
                    trackId: tr.id,
                    artist: tr.artist,
                    title: tr.title,
                  });
                  if (typeof adbPatch?.globalPlays === 'number' && adbPatch.globalPlays >= 0) {
                    adbPlays = adbPatch.globalPlays;
                  }
                  if (typeof adbPatch?.popularityScore === 'number' && adbPatch.popularityScore >= 0) {
                    adbListeners = adbPatch.popularityScore;
                  }
                }
              }
            }
          }
        }

        updateMultiSourceStmt.run(lfmPlays, adbPlays, adbListeners, lfmPlays, adbPlays, nowSec, tr.id);
        if (
          lfmPlays > (tr.lastfm_plays || 0) ||
          adbPlays > (tr.audiodb_plays || 0) ||
          adbListeners > (tr.audiodb_listeners || 0)
        ) {
          popularityUpdated++;
        }
      })
    );

    broadcastProgress({
      phase: 'popularity',
      processed: Math.min(tracksToHydrate.length, i + CONCURRENCY),
      total: tracksToHydrate.length,
      currentFile: `Hydrating Last.fm & TheAudioDB plays (${Math.min(
        tracksToHydrate.length,
        i + CONCURRENCY
      )}/${tracksToHydrate.length})`,
    });
    await new Promise((r) => setTimeout(r, step3DelayMs));
  }

  const norm = recalculateArtistPopularityScores();
  rebuildGenreMatrix();

  broadcastProgress(
    {
      running: false,
      phase: 'done',
      processed: artistsToSync.length,
      total: artistsToSync.length,
      currentFile: `Updated ${popularityUpdated} tracks across ${norm.artistsUpdated} artists.`,
    },
    true
  );
  broadcastBatchCommitted();

  logger.info(
    'LIBRARY',
    `Multi-provider popularity sync finished: ${mbidsResolved} MBIDs resolved, ${popularityUpdated} listen counts updated, ${norm.artistsUpdated} artists normalized.`,
    { mbidsResolved, popularityUpdated, artistsNormalized: norm.artistsUpdated },
    Date.now() - start,
    'hydration'
  );

  return {
    tracksChecked: totalTracksCount,
    mbidsResolved,
    popularityUpdated,
    artistsNormalized: norm.artistsUpdated,
  };
}

/**
 * Hydrates missing poster artwork for TV Shows and Movies from TVMaze API (for TV shows)
 * or IMDb suggestion API (for Movies), routing all payloads through `normalizeProviderPayload`
 * and respecting the `video` domain provider registry (`getMetadataProviders`).
 *
 * @calledBy runLibraryScan, cleanAndHydrateAllLibraryTitles, electron/main.ts, electron/rpcHandlers.ts (`videos:hydrateArtwork`)
 * @calls getVideoDb, getSettings, getEnabledProvidersForDomain, routeProviderPayload, broadcastBatchCommitted, logger.info, logger.warn
 */
export async function hydrateVideoArtwork(): Promise<number> {
  const enabledVideoProviders = getEnabledProvidersForDomain('video');
  if (enabledVideoProviders.length === 0) {
    logger.info(
      'LIBRARY',
      'Video artwork hydration skipped (video metadata providers disabled in registry).',
      { domain: 'video' },
      undefined,
      'hydration'
    );
    return 0;
  }

  const db = getVideoDb();
  const settings = getSettings();
  const artworkDir = path.join(settings.localCachePath, 'artwork');
  await fsp.mkdir(artworkDir, { recursive: true });
  const rateLimitMs = Math.max(150, enabledVideoProviders[0]?.rateLimitMs ?? 250);

  let updated = 0;

  // 1. Hydrate TV Shows grouped by show_name
  const missingShows = db
    .prepare(
      `SELECT DISTINCT show_name FROM videos
       WHERE type = 'tv' AND show_name IS NOT NULL AND show_name != ''
         AND (poster_path IS NULL OR poster_path = '')`
    )
    .all() as { show_name: string }[];

  for (const { show_name } of missingShows) {
    if (cancelRequested) break;
    await yieldToEventLoop();
    try {
      const cleanName = show_name.replace(/\(\d{4}\)/g, '').replace(/\{[^}]+\}/g, '').trim();
      const res = await fetch(
        `https://api.tvmaze.com/singlesearch/shows?q=${encodeURIComponent(cleanName)}`
      );
      if (res.ok) {
        const rawData: unknown = await res.json().catch(() => null);
        const patch = routeProviderPayload('tvmaze', 'video', rawData, {
          stage: 'tv-poster',
          showName: show_name,
        });
        const imgUrl = patch?.coverUrl;
        if (imgUrl) {
          const hash = crypto.createHash('md5').update(`tv-${show_name}`).digest('hex');
          const targetFile = path.join(artworkDir, `tv_${hash}.jpg`);
          if (!fs.existsSync(targetFile)) {
            const imgRes = await fetch(imgUrl);
            if (imgRes.ok) {
              const buf = Buffer.from(await imgRes.arrayBuffer());
              await fsp.writeFile(targetFile, buf);
            }
          }
          if (fs.existsSync(targetFile)) {
            db.prepare('UPDATE videos SET poster_path = ? WHERE show_name = ?').run(
              targetFile,
              show_name
            );
            updated++;
          }
        }
      }
      await new Promise((r) => setTimeout(r, rateLimitMs));
    } catch {
      // ignore
    }
  }

  // 2. Hydrate Movies missing poster_path
  const missingMovies = db
    .prepare(
      `SELECT id, title, year FROM videos
       WHERE type = 'movie' AND (poster_path IS NULL OR poster_path = '')
       LIMIT 40`
    )
    .all() as { id: number; title: string; year: number | null }[];

  for (const mov of missingMovies) {
    if (cancelRequested) break;
    await yieldToEventLoop();
    try {
      const cleanTitle = mov.title.replace(/\(\d{4}\)/g, '').trim();
      const firstChar = (cleanTitle[0] || 'a').toLowerCase().replace(/[^a-z0-9]/, 'a');
      const res = await fetch(
        `https://v3.sg.media-imdb.com/suggestion/${firstChar}/${encodeURIComponent(cleanTitle)}.json`
      );
      if (res.ok) {
        const rawData: unknown = await res.json().catch(() => null);
        const entries =
          rawData && typeof rawData === 'object' && !Array.isArray(rawData)
            ? (rawData as { d?: unknown }).d
            : undefined;
        if (!Array.isArray(entries)) {
          logger.warn(
            'LIBRARY',
            'Isolated malformed IMDb suggestion payload (missing d array).',
            { providerId: 'imdb', stage: 'movie-poster', videoId: mov.id, title: mov.title },
            undefined,
            'hydration'
          );
        } else {
          const typedEntries = entries.filter(
            (e): e is { l?: string; y?: number; i?: { imageUrl?: string } } =>
              Boolean(e) && typeof e === 'object' && !Array.isArray(e)
          );
          const match =
            typedEntries.find((d) => d.i?.imageUrl && (!mov.year || d.y === mov.year)) ||
            typedEntries.find((d) => d.i?.imageUrl);
          if (match) {
            const patch = routeProviderPayload('imdb', 'video', match, {
              stage: 'movie-poster',
              videoId: mov.id,
              title: mov.title,
            });
            const imgUrl = patch?.coverUrl;
            if (imgUrl) {
              const hash = crypto.createHash('md5').update(`mov-${mov.id}-${mov.title}`).digest('hex');
              const targetFile = path.join(artworkDir, `mov_${hash}.jpg`);
              if (!fs.existsSync(targetFile)) {
                const imgRes = await fetch(imgUrl);
                if (imgRes.ok) {
                  const buf = Buffer.from(await imgRes.arrayBuffer());
                  await fsp.writeFile(targetFile, buf);
                }
              }
              if (fs.existsSync(targetFile)) {
                db.prepare('UPDATE videos SET poster_path = ? WHERE id = ?').run(targetFile, mov.id);
                updated++;
              }
            }
          }
        }
      }
      await new Promise((r) => setTimeout(r, rateLimitMs));
    } catch {
      // ignore
    }
  }

  if (updated > 0) {
    broadcastBatchCommitted();
  }
  return updated;
}

/**
 * Cleans and normalizes all existing Track and Video titles in SQLite (even offline without NAS access),
 * reclassifies TV Shows / Specials / Extras that were mistakenly tagged as Movies, strips Sonarr/Radarr
 * release group suffixes (-iVy, -PSA, etc.), and optionally kicks off background ID3 tag hydration.
 */
export async function cleanAndHydrateAllLibraryTitles(triggerTagSweep = true): Promise<{
  tracksCleaned: number;
  videosCleaned: number;
  tvReclassified: number;
}> {
  const start = Date.now();
  const db = getDb();
  const settings = getSettings();

  logger.info('INDEXER', 'Starting full library title & hierarchy cleanup pass across SQLite...');

  broadcastProgress(
    {
      running: true,
      phase: 'metadata',
      processed: 0,
      total: 100,
      currentFile: 'Cleaning track titles, stripping artist/album prefixes & extracting track numbers...',
    },
    true
  );

  // 1. Clean all Track rows
  const allTracks = db
    .prepare('SELECT id, remote_nfs_path, title, artist, album, track_num, disc_num, year FROM tracks')
    .all() as {
    id: number;
    remote_nfs_path: string;
    title: string;
    artist: string;
    album: string;
    track_num: number | null;
    disc_num: number | null;
    year: number | null;
  }[];

  const updateTrackCleanStmt = db.prepare(`
    UPDATE tracks
    SET title = ?,
        track_num = COALESCE(track_num, ?),
        disc_num = COALESCE(disc_num, ?),
        year = COALESCE(year, ?)
    WHERE id = ?
  `);

  let tracksCleaned = 0;
  const CHUNK_SIZE = 2500;
  for (let i = 0; i < allTracks.length; i += CHUNK_SIZE) {
    await yieldToEventLoop();
    const slice = allTracks.slice(i, i + CHUNK_SIZE);
    const tx = db.transaction(() => {
      for (const t of slice) {
        const parsed = parseTrackFromHierarchy(t.remote_nfs_path, settings.musicRootPath || '');
        if (parsed.title !== t.title || (t.track_num === null && parsed.trackNum !== null)) {
          updateTrackCleanStmt.run(
            parsed.title,
            parsed.trackNum,
            parsed.discNum,
            parsed.year,
            t.id
          );
          tracksCleaned++;
        }
      }
    });
    tx();
    broadcastProgress({
      running: true,
      phase: 'metadata',
      processed: Math.min(allTracks.length, i + CHUNK_SIZE),
      total: Math.max(1, allTracks.length),
      currentFile: `Cleaned ${tracksCleaned} song titles (${Math.min(allTracks.length, i + CHUNK_SIZE).toLocaleString()}/${allTracks.length.toLocaleString()})...`,
    });
  }

  // 2. Clean all Video rows & reclassify TV Specials/Extras
  const videoDb = getVideoDb();
  const allVideos = videoDb
    .prepare('SELECT id, remote_nfs_path, title, type, show_name, season, episode, year, tvdb_id FROM videos')
    .all() as {
    id: number;
    remote_nfs_path: string;
    title: string;
    type: 'movie' | 'tv';
    show_name: string | null;
    season: number | null;
    episode: number | null;
    year: number | null;
    tvdb_id: string | null;
  }[];

  const updateVideoCleanStmt = videoDb.prepare(`
    UPDATE videos
    SET title = ?,
        type = ?,
        show_name = ?,
        season = ?,
        episode = ?,
        year = COALESCE(year, ?),
        tvdb_id = COALESCE(tvdb_id, ?)
    WHERE id = ?
  `);

  let videosCleaned = 0;
  let tvReclassified = 0;

  const videoTx = videoDb.transaction(() => {
    for (const v of allVideos) {
      const parsed = parseVideoFilename(v.remote_nfs_path, settings.tvRootPath || settings.videoRootPath || '');
      const changed =
        parsed.title !== v.title ||
        parsed.type !== v.type ||
        parsed.showName !== v.show_name ||
        parsed.season !== v.season;

      if (changed) {
        if (v.type === 'movie' && parsed.type === 'tv') {
          tvReclassified++;
        }
        updateVideoCleanStmt.run(
          parsed.title,
          parsed.type,
          parsed.showName,
          parsed.season,
          parsed.episode,
          parsed.year,
          parsed.tvdbId,
          v.id
        );
        videosCleaned++;
      }
    }
  });
  videoTx();

  // Also reset metadata_loaded = -1 back to 0 so any tracks that failed when NAS was unmounted will be hydrated when online!
  db.prepare('UPDATE tracks SET metadata_loaded = 0 WHERE metadata_loaded = -1').run();

  broadcastProgress(
    {
      running: false,
      phase: 'done',
      processed: allTracks.length,
      total: allTracks.length,
      currentFile: `Cleaned ${tracksCleaned} tracks & ${videosCleaned} videos (${tvReclassified} TV specials reclassified).`,
    },
    true
  );
  broadcastBatchCommitted();

  logger.info(
    'INDEXER',
    `Completed library title & hierarchy cleanup: ${tracksCleaned} tracks cleaned, ${videosCleaned} videos cleaned, ${tvReclassified} TV specials/extras moved from Movies to TV Shows.`,
    { tracksCleaned, videosCleaned, tvReclassified },
    Date.now() - start
  );

  void hydrateVideoArtwork();
  if (triggerTagSweep) {
    void startBackgroundMetadataTrickle();
  }

  return { tracksCleaned, videosCleaned, tvReclassified };
}

/**
 * Priority 7: Scans configured Music Videos, Books (eBooks), Audiobooks, and Photos folders into SQLite.
 */
export async function scanExtendedMediaSections(): Promise<{
  musicVideosAdded: number;
  booksAdded: number;
  audiobooksAdded: number;
  photosAdded: number;
}> {
  const settings = getSettings();
  const db = getVideoDb();
  let musicVideosAdded = 0;
  let booksAdded = 0;
  let audiobooksAdded = 0;
  let photosAdded = 0;

  const walkFiles = async (dir: string, exts: Set<string>, maxDepth = 4, depth = 0): Promise<string[]> => {
    if (depth > maxDepth || !dir || !fs.existsSync(dir)) return [];
    const out: string[] = [];
    let entries: fs.Dirent[] = [];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const sub = await walkFiles(full, exts, maxDepth, depth + 1);
        out.push(...sub);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (exts.has(ext)) out.push(full);
      }
    }
    return out;
  };

  // 1. Music Videos
  if (settings.musicVideosRootPath && fs.existsSync(settings.musicVideosRootPath)) {
    const mvFiles = await walkFiles(
      settings.musicVideosRootPath,
      new Set(['.mp4', '.mkv', '.mov', '.m4v', '.webm'])
    );
    const insMv = db.prepare(`
      INSERT OR IGNORE INTO videos (title, type, artist, duration, resolution, remote_nfs_path)
      VALUES (?, 'music_video', ?, 0, '1080p', ?)
    `);
    for (const f of mvFiles) {
      const base = path.basename(f, path.extname(f));
      const parentDir = path.basename(path.dirname(f));
      const parts = base.split(/\s+-\s+/);
      const artist = parts.length >= 2 ? parts[0].trim() : parentDir;
      const title = parts.length >= 2 ? parts.slice(1).join(' - ').trim() : base;
      const info = insMv.run(title, artist, f);
      musicVideosAdded += info.changes;
    }
  }

  // 2. Books (eBooks)
  if (settings.booksRootPath && fs.existsSync(settings.booksRootPath)) {
    const bookFiles = await walkFiles(
      settings.booksRootPath,
      new Set(['.epub', '.pdf', '.mobi', '.azw3', '.cbz'])
    );
    const insBook = db.prepare(`
      INSERT OR IGNORE INTO books (title, author, format, remote_path, file_size)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const f of bookFiles) {
      const ext = path.extname(f).replace('.', '').toUpperCase();
      const title = path.basename(f, path.extname(f));
      const author = path.basename(path.dirname(f));
      let sz = 0;
      try {
        sz = fs.statSync(f).size;
      } catch {
        // ignore
      }
      const info = insBook.run(title, author, ext, f, sz);
      booksAdded += info.changes;
    }
  }

  // 3. Audiobooks
  if (settings.audiobooksRootPath && fs.existsSync(settings.audiobooksRootPath)) {
    const abFiles = await walkFiles(
      settings.audiobooksRootPath,
      new Set(['.m4b', '.mp3', '.m4a', '.flac'])
    );
    const insAb = db.prepare(`
      INSERT OR IGNORE INTO audiobooks (title, author, remote_path, file_size)
      VALUES (?, ?, ?, ?)
    `);
    for (const f of abFiles) {
      const title = path.basename(f, path.extname(f));
      const author = path.basename(path.dirname(f));
      let sz = 0;
      try {
        sz = fs.statSync(f).size;
      } catch {
        // ignore
      }
      const info = insAb.run(title, author, f, sz);
      audiobooksAdded += info.changes;
    }
  }

  // 4. Photos
  if (settings.photosRootPath && fs.existsSync(settings.photosRootPath)) {
    const photoFiles = await walkFiles(
      settings.photosRootPath,
      new Set(['.jpg', '.jpeg', '.png', '.webp'])
    );
    const insPhoto = db.prepare(`
      INSERT OR IGNORE INTO photos (title, album_name, remote_path, file_size)
      VALUES (?, ?, ?, ?)
    `);
    for (const f of photoFiles) {
      const title = path.basename(f, path.extname(f));
      const album = path.basename(path.dirname(f));
      let sz = 0;
      try {
        sz = fs.statSync(f).size;
      } catch {
        // ignore
      }
      const info = insPhoto.run(title, album, f, sz);
      photosAdded += info.changes;
    }
  }

  return { musicVideosAdded, booksAdded, audiobooksAdded, photosAdded };
}

/**
 * Priority 6.3: Bidirectional Resume & Watched Progress Sync with Plex and Audiobookshelf.
 */
export async function syncPlexAndAudiobookshelfProgress(): Promise<{
  plexSynced: number;
  audiobookshelfSynced: number;
}> {
  const settings = getSettings();
  const db = getVideoDb();
  let plexSynced = 0;
  let audiobookshelfSynced = 0;

  if (settings.plexUrl && settings.plexToken) {
    try {
      const base = settings.plexUrl.replace(/\/+$/, '');
      const res = await fetch(`${base}/library/onDeck`, {
        headers: {
          'X-Plex-Token': settings.plexToken.trim(),
          Accept: 'application/json',
        },
      });
      if (res.ok) {
        const data = (await res.json()) as {
          MediaContainer?: {
            Metadata?: {
              title?: string;
              grandparentTitle?: string;
              parentIndex?: number;
              index?: number;
              viewOffset?: number;
              viewCount?: number;
            }[];
          };
        };
        const items = data.MediaContainer?.Metadata || [];
        const updateEpStmt = db.prepare(
          `UPDATE videos SET view_offset_ms = ?, watched = CASE WHEN ? > 0 THEN 1 ELSE watched END WHERE type = 'tv' AND LOWER(show_name) = LOWER(?) AND season = ? AND episode = ?`
        );
        const updateMovStmt = db.prepare(
          `UPDATE videos SET view_offset_ms = ?, watched = CASE WHEN ? > 0 THEN 1 ELSE watched END WHERE type = 'movie' AND LOWER(title) = LOWER(?)`
        );
        for (const item of items) {
          if (item.grandparentTitle && item.parentIndex !== undefined && item.index !== undefined) {
            const info = updateEpStmt.run(
              item.viewOffset || 0,
              item.viewCount || 0,
              item.grandparentTitle,
              item.parentIndex,
              item.index
            );
            plexSynced += info.changes;
          } else if (item.title) {
            const info = updateMovStmt.run(
              item.viewOffset || 0,
              item.viewCount || 0,
              item.title
            );
            plexSynced += info.changes;
          }
        }
      }
    } catch (err) {
      logger.debug('INDEXER', 'Plex On Deck sync skipped', { error: String(err) });
    }
  }

  if (settings.audiobookshelfUrl && settings.audiobookshelfToken) {
    try {
      const base = settings.audiobookshelfUrl.replace(/\/+$/, '');
      const res = await fetch(`${base}/api/me`, {
        headers: {
          Authorization: `Bearer ${settings.audiobookshelfToken.trim()}`,
          Accept: 'application/json',
        },
      });
      if (res.ok) {
        const data = (await res.json()) as {
          mediaProgress?: {
            id: string;
            libraryItemId: string;
            currentTime?: number;
            duration?: number;
            isFinished?: boolean;
          }[];
        };
        const updAb = db.prepare(
          'UPDATE audiobooks SET current_time_sec = ?, duration = COALESCE(NULLIF(?, 0), duration), is_finished = ? WHERE abs_item_id = ?'
        );
        for (const mp of data.mediaProgress || []) {
          const info = updAb.run(
            mp.currentTime || 0,
            mp.duration || 0,
            mp.isFinished ? 1 : 0,
            mp.libraryItemId
          );
          audiobookshelfSynced += info.changes;
        }
      }
    } catch (err) {
      logger.debug('INDEXER', 'Audiobookshelf progress sync skipped', { error: String(err) });
    }
  }

  return { plexSynced, audiobookshelfSynced };
}

export async function updateVideoPlaybackProgress(
  videoId: number,
  viewOffsetMs: number,
  watched: boolean
): Promise<void> {
  const db = getVideoDb();
  const safeOffset = Math.max(0, Math.round(viewOffsetMs));
  const safeWatched = watched ? 1 : 0;
  db.prepare(
    'UPDATE videos SET view_offset_ms = ?, watched = ?, play_count = CASE WHEN ? = 1 AND watched = 0 THEN COALESCE(play_count, 0) + 1 ELSE play_count END WHERE id = ?'
  ).run(safeOffset, safeWatched, safeWatched, videoId);
  db.prepare(
    `INSERT INTO watch_progress (video_id, view_offset_ms, watched, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(video_id) DO UPDATE SET
       view_offset_ms = excluded.view_offset_ms,
       watched = excluded.watched,
       updated_at = datetime('now')`
  ).run(videoId, safeOffset, safeWatched);
}

export async function updateAudiobookPlaybackProgress(
  audiobookId: number,
  currentTimeSec: number,
  isFinished: boolean
): Promise<void> {
  const db = getVideoDb();
  db.prepare(
    'UPDATE audiobooks SET current_time_sec = ?, is_finished = ? WHERE id = ?'
  ).run(Math.max(0, currentTimeSec), isFinished ? 1 : 0, audiobookId);
}

export interface DeduplicateResult {
  totalBefore: number;
  groupsMerged: number;
  rowsRemoved: number;
  totalAfter: number;
}

/**
 * Merges duplicate tracks (same canonical subpath across two mounts, or same artist+album+title
 * in different formats), keeping the highest-quality reachable path as primary `remote_nfs_path`
 * and preserving all other paths in `alternate_paths`, while summing play counts and re-pointing FKs.
 */
export function deduplicateLibraryTracks(): DeduplicateResult {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, remote_nfs_path, alternate_paths, local_cache_path, keep_cached,
              title, artist, album, format, bitrate, file_size, duration,
              cover_art_path, lrc_path, mbid_recording, mbid_artist, mbid_release,
              mbid_release_group, isrc, global_listen_count, lastfm_plays, audiodb_plays,
              local_star_rating, is_loved, play_count, metadata_loaded
       FROM tracks`
    )
    .all() as (TrackRow & { alternate_paths?: string | null })[];

  const totalBefore = rows.length;
  const rootExistsCache = new Map<string, boolean>();
  const isPathPrefixReachable = (p: string): boolean => {
    if (!p) return false;
    const posix = p.replace(/\\/g, '/');
    const volMatch = posix.match(/^(\/Volumes\/[^/]+)/i);
    const rtMatch = posix.match(/^(.+\/RetroTunes(?:\s*\(rTunes\))?\/mounts\/[^/]+)/i);
    const rootKey = volMatch?.[1] || rtMatch?.[1] || path.dirname(p);
    let ok = rootExistsCache.get(rootKey);
    if (ok === undefined) {
      ok = fs.existsSync(rootKey);
      rootExistsCache.set(rootKey, ok);
    }
    return ok;
  };

  // Disjoint-set union by index so transitive matches (subpath + matchKey) merge cleanly
  const parent = new Int32Array(rows.length);
  for (let i = 0; i < rows.length; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const firstBySubpath = new Map<string, number>();
  const firstByMatchKey = new Map<string, number>();

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const sub = extractCanonicalMediaSubpath(r.remote_nfs_path);
    if (sub) {
      const prev = firstBySubpath.get(sub);
      if (prev !== undefined) union(prev, i);
      else firstBySubpath.set(sub, i);
    }
    const mk = buildTrackMatchKey(r.artist, r.album, r.title);
    if (mk) {
      const prev = firstByMatchKey.get(mk);
      if (prev !== undefined) union(prev, i);
      else firstByMatchKey.set(mk, i);
    }
  }

  const groups = new Map<number, number[]>();
  for (let i = 0; i < rows.length; i++) {
    const root = find(i);
    let arr = groups.get(root);
    if (!arr) {
      arr = [];
      groups.set(root, arr);
    }
    arr.push(i);
  }

  let groupsMerged = 0;
  let rowsRemoved = 0;

  const updateWinnerStmt = db.prepare(`
    UPDATE tracks SET
      remote_nfs_path = ?,
      alternate_paths = ?,
      local_cache_path = COALESCE(local_cache_path, ?),
      keep_cached = ?,
      format = ?,
      bitrate = ?,
      file_size = ?,
      duration = ?,
      cover_art_path = COALESCE(cover_art_path, ?),
      lrc_path = COALESCE(lrc_path, ?),
      mbid_recording = COALESCE(mbid_recording, ?),
      mbid_artist = COALESCE(mbid_artist, ?),
      mbid_release = COALESCE(mbid_release, ?),
      mbid_release_group = COALESCE(mbid_release_group, ?),
      isrc = COALESCE(isrc, ?),
      global_listen_count = ?,
      lastfm_plays = ?,
      audiodb_plays = ?,
      combined_global_plays = ?,
      local_star_rating = ?,
      is_loved = ?,
      play_count = ?
    WHERE id = ?
  `);

  const repointPlaylistTracks = db.prepare(
    'INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, position) SELECT playlist_id, ?, position FROM playlist_tracks WHERE track_id = ?'
  );
  const deleteOldPlaylistTracks = db.prepare('DELETE FROM playlist_tracks WHERE track_id = ?');
  const repointExclusions = db.prepare(
    'INSERT OR IGNORE INTO smart_playlist_exclusions (smart_playlist_id, track_id) SELECT smart_playlist_id, ? FROM smart_playlist_exclusions WHERE track_id = ?'
  );
  const deleteOldExclusions = db.prepare('DELETE FROM smart_playlist_exclusions WHERE track_id = ?');
  const repointDevicePlays = db.prepare(
    'INSERT OR IGNORE INTO device_play_state (device_uuid, track_id, last_synced_device_count) SELECT device_uuid, ?, last_synced_device_count FROM device_play_state WHERE track_id = ?'
  );
  const deleteOldDevicePlays = db.prepare('DELETE FROM device_play_state WHERE track_id = ?');
  const deleteTrackStmt = db.prepare('DELETE FROM tracks WHERE id = ?');

  const runMerge = db.transaction(() => {
    for (const memberIndices of groups.values()) {
      if (memberIndices.length <= 1) continue;
      groupsMerged++;

      const members = memberIndices.map((idx) => rows[idx]);
      members.sort((a, b) => {
        const qa = scoreAudioQuality(a.format, a.bitrate, a.file_size);
        const qb = scoreAudioQuality(b.format, b.bitrate, b.file_size);
        if (qb !== qa) return qb - qa;
        const ra = isPathPrefixReachable(a.remote_nfs_path) ? 1 : 0;
        const rb = isPathPrefixReachable(b.remote_nfs_path) ? 1 : 0;
        if (rb !== ra) return rb - ra;
        const ma = a.metadata_loaded === 1 ? 1 : 0;
        const mb = b.metadata_loaded === 1 ? 1 : 0;
        if (mb !== ma) return mb - ma;
        return a.id - b.id;
      });

      const winner = members[0];
      const allAlts: TrackAlternateSource[] = [];
      for (const m of members) {
        allAlts.push({
          path: m.remote_nfs_path,
          format: m.format,
          bitrate: m.bitrate,
          file_size: m.file_size,
          duration: m.duration,
        });
        for (const alt of parseAlternateSources(m.alternate_paths)) {
          allAlts.push(alt);
        }
      }

      const serializedAlts = serializeAlternateSources(allAlts, winner.remote_nfs_path);
      const sumPlayCount = members.reduce((acc, m) => acc + (m.play_count || 0), 0);
      const maxRating = Math.max(...members.map((m) => m.local_star_rating || 0));
      const maxLoved = Math.max(...members.map((m) => m.is_loved || 0));
      const maxKeepCached = Math.max(...members.map((m) => m.keep_cached || 0));
      const maxLb = Math.max(...members.map((m) => m.global_listen_count || 0));
      const maxLfm = Math.max(...members.map((m) => m.lastfm_plays || 0));
      const maxAdb = Math.max(...members.map((m) => m.audiodb_plays || 0));
      const firstCache = members.find((m) => m.local_cache_path)?.local_cache_path || null;
      const firstCover = members.find((m) => m.cover_art_path)?.cover_art_path || null;
      const firstLrc = members.find((m) => m.lrc_path)?.lrc_path || null;
      const firstMbidRec = members.find((m) => m.mbid_recording)?.mbid_recording || null;
      const firstMbidArt = members.find((m) => m.mbid_artist)?.mbid_artist || null;
      const firstMbidRel = members.find((m) => m.mbid_release)?.mbid_release || null;
      const firstMbidRg = members.find((m) => m.mbid_release_group)?.mbid_release_group || null;
      const firstIsrc = members.find((m) => m.isrc)?.isrc || null;

      updateWinnerStmt.run(
        winner.remote_nfs_path,
        serializedAlts,
        firstCache,
        maxKeepCached,
        winner.format,
        winner.bitrate,
        winner.file_size,
        winner.duration,
        firstCover,
        firstLrc,
        firstMbidRec,
        firstMbidArt,
        firstMbidRel,
        firstMbidRg,
        firstIsrc,
        maxLb,
        maxLfm,
        maxAdb,
        maxLb + maxLfm + maxAdb,
        maxRating,
        maxLoved,
        sumPlayCount,
        winner.id
      );

      for (let i = 1; i < members.length; i++) {
        const dupId = members[i].id;
        repointPlaylistTracks.run(winner.id, dupId);
        deleteOldPlaylistTracks.run(dupId);
        repointExclusions.run(winner.id, dupId);
        deleteOldExclusions.run(dupId);
        repointDevicePlays.run(winner.id, dupId);
        deleteOldDevicePlays.run(dupId);
        deleteTrackStmt.run(dupId);
        rowsRemoved++;
      }
    }
  });

  runMerge();
  if (rowsRemoved > 0) {
    recalculateArtistPopularityScores();
  }
  const totalAfter = (db.prepare('SELECT COUNT(*) as c FROM tracks').get() as { c: number }).c;
  logger.info('INDEXER', `Library deduplication complete: merged ${groupsMerged} groups, removed ${rowsRemoved} duplicate rows (${totalBefore} -> ${totalAfter}).`);
  return { totalBefore, groupsMerged, rowsRemoved, totalAfter };
}

export interface PruneOutOfScopeResult {
  tracksRemoved: number;
  tracksRehomed: number;
  alternatesCleaned: number;
  videosRemoved: number;
  audioRoots: string[];
  videoRoots: string[];
  skippedTracksReason?: string;
  skippedVideosReason?: string;
}

/**
 * Removes indexed tracks and videos whose file paths fall outside the currently
 * configured library root folders (for example, sibling directories like /media/SLSKD
 * that were previously scanned via nfsSharePath).
 * If an out-of-scope track has an in-scope alternate source path, it is safely rehomed
 * instead of deleted.
 */
export function pruneOutOfScopeLibraryItems(): PruneOutOfScopeResult {
  const start = Date.now();
  const settings = getSettings();

  const audioRoots: string[] = [];
  if (settings.musicRootPath?.trim()) {
    audioRoots.push(settings.musicRootPath.trim());
  } else if (settings.nfsSharePath?.trim()) {
    audioRoots.push(settings.nfsSharePath.trim());
  }

  const videoRoots: string[] = Array.from(
    new Set(
      [settings.videoRootPath, settings.tvRootPath, settings.musicVideosRootPath]
        .map((p) => (p || '').trim())
        .filter((p) => p.length > 0)
    )
  );
  if (videoRoots.length === 0 && settings.nfsSharePath?.trim()) {
    videoRoots.push(settings.nfsSharePath.trim());
  }

  let tracksRemoved = 0;
  let tracksRehomed = 0;
  let alternatesCleaned = 0;
  let videosRemoved = 0;
  let skippedTracksReason: string | undefined;
  let skippedVideosReason: string | undefined;

  if (audioRoots.length === 0) {
    skippedTracksReason = 'No Music Library Root or Master Share Root is configured.';
  } else {
    const coreDb = getCoreDb();
    const rows = coreDb
      .prepare('SELECT id, remote_nfs_path, alternate_paths, format, bitrate, file_size FROM tracks')
      .all() as {
      id: number;
      remote_nfs_path: string;
      alternate_paths: string | null;
      format: string;
      bitrate: number;
      file_size: number;
    }[];

    const claimedPaths = new Set<string>(rows.map((r) => normalizeRootComparisonPath(r.remote_nfs_path)));
    const updateAltsStmt = coreDb.prepare('UPDATE tracks SET alternate_paths = ? WHERE id = ?');
    const rehomeTrackStmt = coreDb.prepare(
      'UPDATE tracks SET remote_nfs_path = ?, alternate_paths = ?, format = ?, bitrate = ?, file_size = ? WHERE id = ?'
    );
    const deletePlaylistTracksStmt = coreDb.prepare('DELETE FROM playlist_tracks WHERE track_id = ?');
    const deleteExclusionsStmt = coreDb.prepare('DELETE FROM smart_playlist_exclusions WHERE track_id = ?');
    const deleteDevicePlaysStmt = coreDb.prepare('DELETE FROM device_play_state WHERE track_id = ?');
    const deleteTrackStmt = coreDb.prepare('DELETE FROM tracks WHERE id = ?');

    const runTrackPrune = coreDb.transaction(() => {
      for (const row of rows) {
        const alts = parseAlternateSources(row.alternate_paths);
        const inScopeAlts = alts.filter((a) => isPathWithinAnyRoot(a.path, audioRoots));

        if (isPathWithinAnyRoot(row.remote_nfs_path, audioRoots)) {
          if (inScopeAlts.length !== alts.length) {
            updateAltsStmt.run(serializeAlternateSources(inScopeAlts, row.remote_nfs_path), row.id);
            alternatesCleaned++;
          }
          continue;
        }

        const sortedCandidates = inScopeAlts.slice().sort((a, b) => {
          const sa = scoreAudioQuality(a.format || '', a.bitrate || 0, a.file_size || 0);
          const sb = scoreAudioQuality(b.format || '', b.bitrate || 0, b.file_size || 0);
          return sb - sa;
        });
        const best = sortedCandidates.find(
          (cand) => !claimedPaths.has(normalizeRootComparisonPath(cand.path))
        );

        if (best) {
          claimedPaths.delete(normalizeRootComparisonPath(row.remote_nfs_path));
          claimedPaths.add(normalizeRootComparisonPath(best.path));
          const remaining = serializeAlternateSources(
            inScopeAlts.filter((a) => a.path !== best.path),
            best.path
          );
          rehomeTrackStmt.run(
            best.path,
            remaining,
            best.format || row.format,
            best.bitrate ?? row.bitrate,
            best.file_size ?? row.file_size,
            row.id
          );
          tracksRehomed++;
        } else {
          claimedPaths.delete(normalizeRootComparisonPath(row.remote_nfs_path));
          deletePlaylistTracksStmt.run(row.id);
          deleteExclusionsStmt.run(row.id);
          deleteDevicePlaysStmt.run(row.id);
          deleteTrackStmt.run(row.id);
          tracksRemoved++;
        }
      }
    });

    runTrackPrune();
  }

  if (videoRoots.length === 0) {
    skippedVideosReason = 'No Movies, TV Shows, Music Videos, or Master Share Root is configured.';
  } else {
    const videoDb = getVideoDb();
    const videos = videoDb
      .prepare('SELECT id, remote_nfs_path FROM videos')
      .all() as { id: number; remote_nfs_path: string }[];
    const deletePlaylistVideosStmt = videoDb.prepare('DELETE FROM playlist_videos WHERE video_id = ?');
    const deleteVideoStmt = videoDb.prepare('DELETE FROM videos WHERE id = ?');

    const runVideoPrune = videoDb.transaction(() => {
      for (const v of videos) {
        if (!isPathWithinAnyRoot(v.remote_nfs_path, videoRoots)) {
          deletePlaylistVideosStmt.run(v.id);
          deleteVideoStmt.run(v.id);
          videosRemoved++;
        }
      }
    });

    runVideoPrune();
  }

  if (tracksRemoved > 0) {
    recalculateArtistPopularityScores();
  }
  if (tracksRemoved > 0 || tracksRehomed > 0 || alternatesCleaned > 0 || videosRemoved > 0) {
    broadcastBatchCommitted();
  }

  const result: PruneOutOfScopeResult = {
    tracksRemoved,
    tracksRehomed,
    alternatesCleaned,
    videosRemoved,
    audioRoots,
    videoRoots,
    ...(skippedTracksReason ? { skippedTracksReason } : {}),
    ...(skippedVideosReason ? { skippedVideosReason } : {}),
  };

  logger.info(
    'INDEXER',
    `Pruned out-of-scope library items: removed ${tracksRemoved} tracks, rehomed ${tracksRehomed} tracks, cleaned ${alternatesCleaned} alternate lists, removed ${videosRemoved} videos.`,
    result,
    Date.now() - start
  );

  return result;
}

const activeFsWatchers: fs.FSWatcher[] = [];
let watcherDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let watcherInterval: ReturnType<typeof setInterval> | null = null;

/**
 * Stops all active filesystem watchers, hourly scan intervals, and deferred background
 * hydration, lyric import, and sonic analysis schedulers.
 *
 * @calledBy electron/main.ts (`will-quit`), electron/server.ts (`shutdown`), reconcileBackgroundWatchers
 * @calls clearTimeout, clearInterval
 */
export function stopBackgroundWatchers(): void {
  backgroundHydrationRunning = false;
  backgroundLyricImportRunning = false;
  if (sonicScheduleTimer) {
    clearTimeout(sonicScheduleTimer);
    sonicScheduleTimer = null;
  }
  if (lyricImportScheduleTimer) {
    clearTimeout(lyricImportScheduleTimer);
    lyricImportScheduleTimer = null;
  }
  if (watcherDebounceTimer) {
    clearTimeout(watcherDebounceTimer);
    watcherDebounceTimer = null;
  }
  if (watcherInterval) {
    clearInterval(watcherInterval);
    watcherInterval = null;
  }
  while (activeFsWatchers.length > 0) {
    const w = activeFsWatchers.pop();
    try {
      w?.close();
    } catch {
      // ignore close errors
    }
  }
}

/**
 * Reconciles background filesystem watchers, periodic scan timers, and boot-time
 * metadata hydration, background lyric importing, and sonic analysis scheduling.
 *
 * @calledBy electron/main.ts, electron/server.ts, electron/rpcHandlers.ts (`settings:save`)
 * @calls stopBackgroundWatchers, getSettings, runLibraryScan, startBackgroundMetadataTrickle, scheduleBackgroundLyricImport, scheduleBackgroundSonicAnalysis, logger.info, logger.debug, logger.warn
 */
export function reconcileBackgroundWatchers(appMode?: AppProfile): { active: boolean; watchedRoots: number } {
  stopBackgroundWatchers();
  const settings = getSettings();
  const effectiveMode = appMode || settings.appMode;

  if (!isServerProfile(effectiveMode) || settings.backgroundWatchers === false) {
    logger.debug('LIBRARY', 'Background FS watchers suppressed.', {
      appMode: effectiveMode,
      clientSource: settings.clientSource,
      backgroundWatchers: settings.backgroundWatchers,
    }, undefined, 'watcher');
    return { active: false, watchedRoots: 0 };
  }

  const candidateDirs = [
    settings.musicRootPath,
    settings.videoRootPath,
    settings.tvRootPath,
    settings.musicVideosRootPath,
    settings.booksRootPath,
    settings.audiobooksRootPath,
    settings.photosRootPath,
  ]
    .map((p) => (p || '').trim())
    .filter((p) => p.length > 0 && fs.existsSync(p));

  const uniqueDirs = Array.from(new Set(candidateDirs));
  const triggerDebouncedScan = () => {
    if (watcherDebounceTimer) clearTimeout(watcherDebounceTimer);
    watcherDebounceTimer = setTimeout(() => {
      watcherDebounceTimer = null;
      if (!currentProgress.running) {
        void runLibraryScan();
      }
    }, 10_000);
    if (watcherDebounceTimer.unref) watcherDebounceTimer.unref();
  };

  for (const dir of uniqueDirs) {
    try {
      const watcher = fs.watch(dir, { recursive: process.platform !== 'linux' }, triggerDebouncedScan);
      watcher.on('error', () => {});
      activeFsWatchers.push(watcher);
    } catch (err) {
      logger.warn('LIBRARY', `Failed to watch media root: ${dir}`, { error: String(err) }, undefined, 'watcher');
    }
  }

  watcherInterval = setInterval(() => {
    if (!currentProgress.running) {
      void runLibraryScan();
    }
  }, 60 * 60 * 1000);
  if (watcherInterval.unref) watcherInterval.unref();

  logger.info('LIBRARY', `Reconciled background server watchers (${activeFsWatchers.length} roots active).`, {
    appMode: effectiveMode,
    roots: uniqueDirs,
  }, undefined, 'watcher');

  if (settings.metadataHydrationMode === 'hybrid' && !cancelRequested) {
    setTimeout(() => {
      void startBackgroundMetadataTrickle().catch(() => {});
    }, 2000).unref();
    scheduleBackgroundLyricImport('watcher-reconcile', { delayMs: 4000 });
  }
  if (!cancelRequested && settings.sonicEnabled !== false && (settings.sonicWorkerCount ?? 2) > 0) {
    scheduleBackgroundSonicAnalysis('watcher-reconcile', { delayMs: 3000 });
  }

  return { active: true, watchedRoots: activeFsWatchers.length };
}
