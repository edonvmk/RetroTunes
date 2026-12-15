import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { getDb, TrackRow } from '../db';
import { getSettings, isServerProfile } from '../settings';
import { logger } from '../logger';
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
      if (!indexerState.backgroundLyricImportRunning || indexerState.cancelRequested) break;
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

        if (!lyricsText && !indexerState.cancelRequested && indexerState.backgroundLyricImportRunning) {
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
  if (!allowLocalWork || settings.metadataHydrationMode === 'on_demand') {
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



