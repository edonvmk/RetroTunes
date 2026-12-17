import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { getDb, TrackRow } from '../db';
import { getSettings, isServerProfile } from '../settings';
import { logger } from '../logger';
import { emitRendererEvent } from '../runtimeBus';
import { getEnabledProvidersForDomain } from '../metadataProviders';
import { resolveReachableTrackPath } from '../trackSources';
import {
  attemptedLyricTrackIds,
  broadcastBatchCommitted,
  indexerState,
  routeProviderPayload,
  yieldToEventLoop,
} from './state';

export interface BackgroundLyricImportResult {
  checked: number;
  imported: number;
  localLinked: number;
  skipped: number;
  failed: number;
}

type LyricCandidateTrack = Pick<
  TrackRow,
  'id' | 'title' | 'artist' | 'album' | 'duration' | 'remote_nfs_path' | 'local_cache_path' | 'alternate_paths'
>;

const SINGLE_TRACK_COOLDOWN_MS = 10 * 60 * 1000;
const inFlightLyricLookups = new Map<number, Promise<string | null>>();
const recentUnmatchedLyricLookups = new Map<number, number>();

interface ResolveLyricOutcome {
  status: 'local_linked' | 'imported' | 'unmatched';
  lyrics: string | null;
}

/**
 * Shared helper that checks for a local `.lrc` sidecar and, if missing, queries enabled
 * `lyrics` providers (`LRCLIB`) via `routeProviderPayload`, persisting any match to disk and SQLite.
 */
async function resolveAndPersistTrackLyrics(
  track: LyricCandidateTrack,
  lyricsDir: string,
  rateLimitMs: number,
  options: { shouldContinue?: () => boolean; emitRendererUpdate?: boolean } = {}
): Promise<ResolveLyricOutcome> {
  const db = getDb();
  const updateLrcStmt = db.prepare('UPDATE tracks SET lrc_path = ? WHERE id = ?');

  // 1. Check asynchronously for a local sidecar .lrc next to the audio file first
  try {
    const audioPath = resolveReachableTrackPath(track);
    const sidecarLrc = audioPath.replace(/\.[^/.]+$/, '.lrc');
    if (sidecarLrc !== audioPath) {
      await fsp.access(sidecarLrc, fs.constants.R_OK);
      updateLrcStmt.run(sidecarLrc, track.id);
      const lyrics = await fsp.readFile(sidecarLrc, 'utf8');
      if (options.emitRendererUpdate) {
        emitRendererEvent('tracks:lyricsUpdated', { trackId: track.id, lyrics });
      }
      return { status: 'local_linked', lyrics };
    }
  } catch {
    // Sidecar does not exist; fall through to LRCLIB
  }

  // 2. Fetch from LRCLIB asynchronously with timeout + normalization router
  let lyricsText: string | null = null;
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

  const canContinue = options.shouldContinue ? options.shouldContinue() : true;
  if (!lyricsText && canContinue) {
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
    if (options.emitRendererUpdate) {
      emitRendererEvent('tracks:lyricsUpdated', { trackId: track.id, lyrics: lyricsText });
    }
    return { status: 'imported', lyrics: lyricsText };
  }

  return { status: 'unmatched', lyrics: null };
}

/**
 * Non-blocking single-track lyric lookup that checks local `.lrc` sidecars and enabled `lyrics`
 * providers (`LRCLIB`) via `normalizeProviderPayload`, writes `.lrc` to `localCachePath/lyrics`,
 * updates `tracks.lrc_path`, deduplicates concurrent/cooldown lookups, and emits `tracks:lyricsUpdated`.
 *
 * @param trackId - SQLite track ID to import lyrics for.
 * @param options - Optional force/reason metadata for logging and cooldown bypass.
 * @returns The imported or existing `.lrc` text, or `null` if unavailable/disabled.
 * @calledBy electron/rpc/library.ts (`tracks:getLyrics`), electron/indexer/hydration.ts (`hydrateTrackMetadata`, `hydrateAlbumMetadata`)
 * @calls getSettings, getDb, getEnabledProvidersForDomain, resolveAndPersistTrackLyrics, emitRendererEvent, logger.info, logger.warn, logger.debug
 */
export async function importLyricsForTrack(
  trackId: number,
  options: { force?: boolean; reason?: string } = {}
): Promise<string | null> {
  if (!Number.isFinite(trackId) || trackId <= 0) return null;

  const settings = getSettings();
  if (!isServerProfile(settings.appMode) && settings.clientSource === 'remote') {
    return null;
  }
  if (settings.lyricImportMode === 'off') {
    return null;
  }

  const existingInFlight = inFlightLyricLookups.get(trackId);
  if (existingInFlight) {
    return existingInFlight;
  }

  if (!options.force) {
    const lastMissAt = recentUnmatchedLyricLookups.get(trackId);
    if (lastMissAt && Date.now() - lastMissAt < SINGLE_TRACK_COOLDOWN_MS) {
      return null;
    }
  }

  const task = (async (): Promise<string | null> => {
    const db = getDb();
    const track = db
      .prepare(
        `SELECT id, title, artist, album, duration, remote_nfs_path, local_cache_path, alternate_paths, lrc_path
         FROM tracks WHERE id = ?`
      )
      .get(trackId) as (LyricCandidateTrack & { lrc_path: string | null }) | undefined;

    if (!track) return null;
    if (track.lrc_path && fs.existsSync(track.lrc_path)) {
      try {
        return await fsp.readFile(track.lrc_path, 'utf8');
      } catch {
        // Fall through to re-resolve if unreadable
      }
    }

    if (
      !track.artist ||
      track.artist === 'Unknown Artist' ||
      !track.title
    ) {
      return null;
    }

    const enabledLyricProviders = getEnabledProvidersForDomain('lyrics');
    const lrclibProvider = enabledLyricProviders.find((p) => p.id === 'lrclib');
    if (!lrclibProvider) {
      logger.debug(
        'LIBRARY',
        'Single-track lyric lookup skipped (LRCLIB provider disabled in registry).',
        { trackId, reason: options.reason || 'on_demand' },
        undefined,
        'hydration'
      );
      return null;
    }

    const rateLimitMs = Math.max(250, lrclibProvider.rateLimitMs || 300);
    const lyricsDir = path.join(settings.localCachePath, 'lyrics');
    try {
      const outcome = await resolveAndPersistTrackLyrics(track, lyricsDir, rateLimitMs, {
        emitRendererUpdate: true,
      });
      if (outcome.status === 'imported' || outcome.status === 'local_linked') {
        recentUnmatchedLyricLookups.delete(trackId);
        logger.info(
          'LIBRARY',
          `Imported lyrics (${outcome.status}) for "${track.artist} - ${track.title}".`,
          { trackId, status: outcome.status, reason: options.reason || 'on_demand' },
          undefined,
          'hydration'
        );
        return outcome.lyrics;
      }

      if (recentUnmatchedLyricLookups.size > 5000) {
        recentUnmatchedLyricLookups.clear();
      }
      recentUnmatchedLyricLookups.set(trackId, Date.now());
      attemptedLyricTrackIds.add(trackId);
      return null;
    } catch (err) {
      if (recentUnmatchedLyricLookups.size > 5000) {
        recentUnmatchedLyricLookups.clear();
      }
      recentUnmatchedLyricLookups.set(trackId, Date.now());
      logger.warn(
        'LIBRARY',
        `Single-track lyric import failed for "${track.artist} - ${track.title}".`,
        {
          trackId,
          providerId: 'lrclib',
          reason: options.reason || 'on_demand',
          error: err instanceof Error ? err.message : String(err),
        },
        undefined,
        'hydration'
      );
      return null;
    }
  })();

  inFlightLyricLookups.set(trackId, task);
  try {
    return await task;
  } finally {
    inFlightLyricLookups.delete(trackId);
  }
}

/**
 * Asynchronous, non-blocking background lyric importer that checks for local sidecar `.lrc`
 * files and fetches missing synchronized/plain lyrics via enabled `lyrics` providers (`LRCLIB`),
 * routing all external payloads through `normalizeProviderPayload` with polite yielding and throttling.
 *
 * @param options - Batch options (`limit`, `force`, `allowOnDemand`).
 * @returns Summary counts of checked, imported, localLinked, skipped, and failed tracks.
 * @calledBy scheduleBackgroundLyricImport
 * @calls getSettings, getEnabledProvidersForDomain, getDb, resolveAndPersistTrackLyrics, broadcastBatchCommitted, logger.info, logger.warn, logger.debug
 */
export async function startBackgroundLyricImport(
  options: { limit?: number; force?: boolean; allowOnDemand?: boolean } = {}
): Promise<BackgroundLyricImportResult> {
  if (indexerState.backgroundLyricImportRunning || indexerState.currentProgress.running) {
    logger.debug(
      'LIBRARY',
      'Background lyric importer skipped (already running or library scan active).',
      { backgroundLyricImportRunning: indexerState.backgroundLyricImportRunning, scanRunning: indexerState.currentProgress.running },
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
  if (initialSettings.lyricImportMode === 'off') {
    logger.info(
      'LIBRARY',
      'Background lyric importer disabled (lyricImportMode=off).',
      { reason: 'off' },
      undefined,
      'hydration'
    );
    return { checked: 0, imported: 0, localLinked: 0, skipped: 0, failed: 0 };
  }
  if (!options.allowOnDemand && initialSettings.lyricImportMode === 'on_demand') {
    logger.info(
      'LIBRARY',
      'Background lyric importer paused (on_demand lyric import mode).',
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

  indexerState.backgroundLyricImportRunning = true;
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
      .all(batchLimit * 3) as LyricCandidateTrack[];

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

    for (const track of pending) {
      if (!indexerState.backgroundLyricImportRunning || indexerState.cancelRequested) break;
      const liveSettings = getSettings();
      if (
        liveSettings.lyricImportMode === 'off' ||
        (!options.allowOnDemand && liveSettings.lyricImportMode === 'on_demand')
      ) {
        logger.info(
          'LIBRARY',
          `Background lyric importer paused (lyricImportMode=${liveSettings.lyricImportMode}).`,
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

      try {
        const outcome = await resolveAndPersistTrackLyrics(track, lyricsDir, rateLimitMs, {
          shouldContinue: () =>
            !indexerState.cancelRequested && indexerState.backgroundLyricImportRunning,
          emitRendererUpdate: false,
        });
        if (outcome.status === 'local_linked') {
          localLinked++;
          if ((imported + localLinked) % 10 === 0) {
            broadcastBatchCommitted();
          }
          continue;
        }
        if (outcome.status === 'imported') {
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
    indexerState.backgroundLyricImportRunning = false;
    if (imported > 0 || localLinked > 0) {
      broadcastBatchCommitted();
    }
  }
}

/**
 * Debounced, non-blocking background scheduler for `startBackgroundLyricImport`.
 * Guarantees lyric fetching never blocks foreground IPC/indexing and never double-runs.
 *
 * @param reason - Caller reason label for diagnostics.
 * @param options - Optional debounce delay and batch limit.
 * @returns `true` if scheduled, `false` if skipped due to mode/cancellation/active run.
 * @calledBy runLibraryScan, reconcileBackgroundWatchers
 * @calls getSettings, startBackgroundLyricImport, logger.warn, logger.debug
 */
export function scheduleBackgroundLyricImport(
  reason: string,
  options: { delayMs?: number; limit?: number } = {}
): boolean {
  if (indexerState.cancelRequested || indexerState.backgroundLyricImportRunning) return false;
  const settings = getSettings();
  const allowLocalWork = isServerProfile(settings.appMode) || settings.clientSource !== 'remote';
  if (!allowLocalWork || settings.lyricImportMode !== 'auto') {
    return false;
  }

  if (indexerState.lyricImportScheduleTimer) {
    clearTimeout(indexerState.lyricImportScheduleTimer);
    indexerState.lyricImportScheduleTimer = null;
  }

  const delayMs = Math.max(500, options.delayMs ?? 2500);
  indexerState.lyricImportScheduleTimer = setTimeout(() => {
    indexerState.lyricImportScheduleTimer = null;
    if (indexerState.cancelRequested || indexerState.backgroundLyricImportRunning || indexerState.currentProgress.running) return;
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

  if (indexerState.lyricImportScheduleTimer.unref) indexerState.lyricImportScheduleTimer.unref();
  return true;
}



