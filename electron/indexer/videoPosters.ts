import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { getVideoDb } from '../db';
import { getSettings } from '../settings';
import { logger } from '../logger';
import { getEnabledProvidersForDomain } from '../metadataProviders';
import {
  broadcastBatchCommitted,
  emitHydrationProgress,
  indexerState,
  routeProviderPayload,
  yieldToEventLoop,
} from './state';

/**
 * Fetches missing TV show and movie posters via enabled video metadata providers,
 * honoring `indexerState.hydrationPaused` and reporting live `hydration:progress` updates.
 *
 * @returns Number of video rows updated with poster artwork.
 * @calledBy electron/rpc/library.ts (`videos:hydrateArtwork`), runLibraryScan, cleanAndHydrateAllLibraryTitles, electron/main.ts
 * @calls getEnabledProvidersForDomain, getVideoDb, getSettings, routeProviderPayload, emitHydrationProgress, broadcastBatchCommitted, logger.info, logger.warn, logger.debug
 */
export async function hydrateVideoArtwork(): Promise<number> {
  if (indexerState.videoPosterHydrationRunning) return 0;
  if (indexerState.hydrationPaused) {
    logger.info(
      'LIBRARY',
      'Video artwork hydration skipped (paused by user).',
      { reason: 'user-paused' },
      undefined,
      'hydration'
    );
    emitHydrationProgress({ status: 'paused', currentItem: 'Paused by user' }, true);
    return 0;
  }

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

  indexerState.videoPosterHydrationRunning = true;
  let updated = 0;

  try {
    const db = getVideoDb();
    const settings = getSettings();
    const artworkDir = path.join(settings.localCachePath, 'artwork');
    await fsp.mkdir(artworkDir, { recursive: true });
    const rateLimitMs = Math.max(150, enabledVideoProviders[0]?.rateLimitMs ?? 250);

    // 1. Hydrate TV Shows grouped by show_name
    const missingShows = db
      .prepare(
        `SELECT DISTINCT show_name FROM videos
         WHERE type = 'tv' AND show_name IS NOT NULL AND show_name != ''
           AND (poster_path IS NULL OR poster_path = '')`
      )
      .all() as { show_name: string }[];

    // 2. Hydrate Movies missing poster_path
    const missingMovies = db
      .prepare(
        `SELECT id, title, year FROM videos
         WHERE type = 'movie' AND (poster_path IS NULL OR poster_path = '')
         LIMIT 40`
      )
      .all() as { id: number; title: string; year: number | null }[];

    if (missingShows.length > 0 || missingMovies.length > 0) {
      emitHydrationProgress(
        { status: 'running', activeStep: 'video_posters', currentItem: 'Checking missing video posters...' },
        true
      );
    }

    for (const { show_name } of missingShows) {
      if (indexerState.cancelRequested || indexerState.hydrationPaused) break;
      await yieldToEventLoop();
      emitHydrationProgress({ activeStep: 'video_posters', currentItem: `TV poster: ${show_name}` });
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
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        emitHydrationProgress({
          failedCount: indexerState.hydrationProgress.failedCount + 1,
          lastError: errMsg,
        });
        logger.debug(
          'LIBRARY',
          `Skipped TV poster hydration for "${show_name}".`,
          { providerId: 'tvmaze', showName: show_name, error: errMsg },
          undefined,
          'hydration'
        );
      }
    }

    for (const mov of missingMovies) {
      if (indexerState.cancelRequested || indexerState.hydrationPaused) break;
      await yieldToEventLoop();
      emitHydrationProgress({ activeStep: 'video_posters', currentItem: `Movie poster: ${mov.title}` });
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
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        emitHydrationProgress({
          failedCount: indexerState.hydrationProgress.failedCount + 1,
          lastError: errMsg,
        });
        logger.debug(
          'LIBRARY',
          `Skipped movie poster hydration for "${mov.title}".`,
          { providerId: 'imdb', videoId: mov.id, title: mov.title, error: errMsg },
          undefined,
          'hydration'
        );
      }
    }

    if (updated > 0) {
      broadcastBatchCommitted();
    }
    return updated;
  } finally {
    indexerState.videoPosterHydrationRunning = false;
    const nextStep = indexerState.backgroundHydrationRunning
      ? 'id3'
      : indexerState.backgroundLyricImportRunning
      ? 'lyrics'
      : 'idle';
    emitHydrationProgress(
      {
        activeStep: nextStep,
        currentItem: indexerState.hydrationPaused ? 'Paused by user' : '',
      },
      true
    );
  }
}

/**
 * Cleans and normalizes all existing Track and Video titles in SQLite (even offline without NAS access),
 * reclassifies TV Shows / Specials / Extras that were mistakenly tagged as Movies, strips Sonarr/Radarr
 * release group suffixes (-iVy, -PSA, etc.), and optionally kicks off background ID3 tag hydration.
 */
