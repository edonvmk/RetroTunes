import fs from 'fs';
import { emitRendererEvent } from '../runtimeBus';
import {
  getDb,
  getVideoDb,
  getLibraryRevision,
  searchTracksFts,
  searchVideosFts,
  recalculateArtistPopularityScores,
  rebuildMediaDatabase,
  TrackRow,
} from '../db';
import { getSettings } from '../settings';
import { resolveFeedbackAndRating } from '../db/feedbackRules';
import { ForbiddenError, getCallerContext } from '../auth/callerContext';
import { resolvePersonalListenBrainzCredentials } from '../auth/rbac';
import {
  getSonicAnalysisStats,
  runBackgroundSonicAnalysis,
  stopBackgroundSonicAnalysis,
  updateSonicWorkerCount,
} from '../sonicAnalyzer';
import { invalidateUserTasteProfile } from '../egenius/tasteProfile';
import {
  runLibraryScan,
  getIndexProgress,
  cancelLibraryScan,
  indexerState,
  emitHydrationProgress,
  getHydrationProgressSnapshot,
  setHydrationPaused,
  startBackgroundMetadataTrickle,
  scheduleBackgroundLyricImport,
  clearLyricRetryCaches,
  hydrateTrackMetadata,
  hydrateAlbumMetadata,
  hydrateVideoArtwork,
  importLyricsForTrack,
  syncListenBrainzPopularity,
  cleanAndHydrateAllLibraryTitles,
  pruneOutOfScopeLibraryItems,
  updateVideoPlaybackProgress,
  updateAudiobookPlaybackProgress,
  scanExtendedMediaSections,
} from '../indexer';
import {
  getCacheStats,
  clearLocalCache,
  queueTrackCache,
  queueVideoTranscode,
} from '../cacheTranscoder';
import { getPlaylistTracks } from '../smartPlaylists';
import { remoteServerProvider } from '../providers/remoteServer';
import { logger } from '../logger';
import { RpcRegisterFn } from './permissions';
import { isRemoteClientSettings } from './settingsFields';

/**
 * Registers library search, rating, hydration, indexer, sonic analysis, local cache, and extended media RPC channels.
 * @calledBy electron/rpc/index.ts
 * @calls db, indexer, sonicAnalyzer, cacheTranscoder, remoteServerProvider
 */
export function registerLibraryRpcHandlers(registerChannel: RpcRegisterFn): void {
  // --- Library Tracks & Videos (SQLite + FTS5) ---
  registerChannel('tracks:search', (query = '', limit = 200000) => {
    const caller = getCallerContext();
    if (!caller.isSuperAdmin && caller.permissions.libMusic < 1) return [];
    return searchTracksFts(query, limit);
  });
  registerChannel(
    'tracks:rate',
    async (
      trackId: number,
      rating?: number | null,
      isLoved?: boolean | -1 | 0 | 1 | null
    ) => {
      const db = getDb();
      const caller = getCallerContext();
      if (!caller.isSuperAdmin && caller.permissions.libMusic < 1) {
        throw new ForbiddenError('Music library access is disabled for your role.');
      }
      const current = db.prepare('SELECT * FROM tracks WHERE id = ?').get(trackId) as TrackRow | undefined;
      if (!current) return null;

      const explicitRating =
        typeof rating === 'number' && Number.isFinite(rating)
          ? Math.max(0, Math.min(5, Math.round(rating * 2) / 2))
          : undefined;
      const explicitLoved: -1 | 0 | 1 | undefined =
        typeof isLoved === 'number'
          ? isLoved < 0
            ? -1
            : isLoved > 0
            ? 1
            : 0
          : typeof isLoved === 'boolean'
          ? isLoved
            ? 1
            : 0
          : undefined;

      const resolved = resolveFeedbackAndRating({
        userId: caller.userId,
        currentRating: current.local_star_rating ?? 0,
        currentLoved: current.is_loved ?? 0,
        explicitRating,
        explicitLoved,
      });
      const newRating = resolved.rating;
      const newLoved: number = resolved.loved;

      db.prepare('UPDATE tracks SET local_star_rating = ?, is_loved = ? WHERE id = ?').run(
        newRating,
        newLoved,
        trackId
      );
      if (caller.userId !== null && current.track_uid) {
        db.prepare(`
          INSERT INTO user_track_state (user_id, track_uid, loved, rating)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(user_id, track_uid) DO UPDATE SET loved = excluded.loved, rating = excluded.rating
        `).run(caller.userId, current.track_uid, newLoved, newRating);
      }

      invalidateUserTasteProfile(caller.userId ?? 0);

      const lbToken = resolvePersonalListenBrainzCredentials(caller).token;
      if (lbToken && current.mbid_recording && explicitLoved !== undefined) {
        try {
          const score = newLoved < 0 ? -1 : newLoved > 0 ? 1 : 0;
          await fetch('https://api.listenbrainz.org/1/feedback/recording-feedback', {
            method: 'POST',
            headers: {
              Authorization: `Token ${lbToken.trim()}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              recording_mbid: current.mbid_recording,
              score,
            }),
          });
          logger.info('INTEGRATIONS', `Synced 3-state feedback to ListenBrainz for "${current.title}"`, {
            mbid: current.mbid_recording,
            score,
          }, undefined, 'listenbrainz');
        } catch (err) {
          logger.warn('INTEGRATIONS', 'ListenBrainz feedback sync error', { error: String(err) }, undefined, 'listenbrainz');
        }
      }

      emitRendererEvent('library:updated', {
        current_rev: getLibraryRevision(),
        source: 'local-track-state',
      });
      return db.prepare('SELECT * FROM tracks WHERE id = ?').get(trackId);
    }
  );

  registerChannel('tracks:hydrate', (trackId: number) => hydrateTrackMetadata(trackId, true));
  registerChannel('tracks:hydrateAlbum', (artist: string, album: string) =>
    hydrateAlbumMetadata(artist, album)
  );
  registerChannel('videos:hydrateArtwork', () => hydrateVideoArtwork());

  registerChannel('tracks:getLyrics', (trackId: number) => {
    const db = getDb();
    const track = db.prepare('SELECT * FROM tracks WHERE id = ?').get(trackId) as TrackRow | undefined;
    if (!track) return null;
    if (!track.lrc_path || !fs.existsSync(track.lrc_path)) {
      if (getSettings().lyricImportMode === 'auto') {
        void importLyricsForTrack(trackId, { reason: 'tracks:getLyrics' });
      }
      return null;
    }
    return fs.readFileSync(track.lrc_path, 'utf8');
  });

  registerChannel('videos:search', (query = '', typeFilter?: 'movie' | 'tv') => {
    const rows = searchVideosFts(query, typeFilter);
    const caller = getCallerContext();
    if (caller.isSuperAdmin) return rows;
    return rows.filter((v) => {
      if (v.type === 'movie') return caller.permissions.libMovies >= 1;
      if (v.type === 'tv') return caller.permissions.libTvShows >= 1;
      return caller.permissions.libMusicVideos >= 1;
    });
  });
  registerChannel('videos:markWatched', (videoId: number, watched: boolean) => {
    const db = getVideoDb();
    db.prepare('UPDATE videos SET watched = ? WHERE id = ?').run(watched ? 1 : 0, videoId);
    if (watched && getSettings().autoCachePlayback) {
      queueVideoTranscode(videoId, true);
    }
    return db.prepare('SELECT * FROM videos WHERE id = ?').get(videoId);
  });

  registerChannel('cache:toggleShow', (showName: string, keepCached: boolean) => {
    const db = getVideoDb();
    const eps = db
      .prepare("SELECT id FROM videos WHERE type = 'tv' AND show_name = ?")
      .all(showName) as { id: number }[];
    for (const ep of eps) {
      queueVideoTranscode(ep.id, keepCached);
    }
    return getCacheStats();
  });

  // --- Indexer & ListenBrainz Popularity ---
  registerChannel('indexer:scan', (customPaths?: string[]) => {
    if ((!customPaths || customPaths.length === 0) && isRemoteClientSettings(getSettings())) {
      return remoteServerProvider.syncDeltaFromRemoteServer();
    }
    return runLibraryScan(customPaths);
  });
  registerChannel('db:rebuild', () => {
    if (isRemoteClientSettings(getSettings())) {
      rebuildMediaDatabase({ skipCheckpoint: true });
      void remoteServerProvider
        .syncDeltaFromRemoteServer(undefined, undefined, { forceFull: true })
        .catch((err) => logger.warn('SYSTEM', 'Post-rebuild remote sync error', { error: String(err) }));
      return { ok: true, started: true, mode: 'remote' };
    }
    rebuildMediaDatabase();
    void runLibraryScan().then(() => scanExtendedMediaSections());
    return { ok: true, started: true };
  });
  registerChannel('indexer:cancel', () => {
    cancelLibraryScan();
    return { ok: true };
  });
  registerChannel('indexer:progress', () => getIndexProgress());

  // --- Metadata Hydration Live Status & Controls ---
  const assertHydrationControlPermission = (channel: string) => {
    const caller = getCallerContext();
    if (
      !caller.isSuperAdmin &&
      caller.permissions.rescanLibrary < 1 &&
      caller.permissions.manageServerSettings < 1
    ) {
      throw new ForbiddenError(
        `Permission denied for ${channel} (requires rescanLibrary or manageServerSettings).`
      );
    }
  };
  const kickBackgroundHydration = (reason: string) => {
    if (isRemoteClientSettings(getSettings())) return;
    void startBackgroundMetadataTrickle().catch((err) => {
      logger.warn(
        'LIBRARY',
        `Background metadata hydration kick failed (${reason}).`,
        { reason, error: err instanceof Error ? err.message : String(err) },
        undefined,
        'hydration'
      );
    });
    scheduleBackgroundLyricImport(reason, { delayMs: 500 });
  };

  registerChannel('hydration:getStatus', () => getHydrationProgressSnapshot());
  registerChannel('hydration:setPaused', (paused: boolean) => {
    assertHydrationControlPermission('hydration:setPaused');
    const nextPaused = Boolean(paused);
    const snapshot = setHydrationPaused(nextPaused);
    if (!nextPaused && !indexerState.currentProgress.running) {
      kickBackgroundHydration('hydration-resumed');
    }
    return snapshot;
  });
  registerChannel('hydration:runNow', () => {
    assertHydrationControlPermission('hydration:runNow');
    if (!indexerState.currentProgress.running) {
      indexerState.cancelRequested = false;
    }
    setHydrationPaused(false);
    kickBackgroundHydration('manual-run-now');
    return { ok: true };
  });
  registerChannel('hydration:retryFailed', () => {
    assertHydrationControlPermission('hydration:retryFailed');
    clearLyricRetryCaches();
    if (!isRemoteClientSettings(getSettings())) {
      try {
        getDb().prepare('UPDATE tracks SET metadata_loaded = 0 WHERE metadata_loaded = -1').run();
      } catch {
        // Ignore if tracks table unavailable
      }
    }
    if (!indexerState.currentProgress.running) {
      indexerState.cancelRequested = false;
    }
    indexerState.hydrationPaused = false;
    emitHydrationProgress(
      { failedCount: 0, lastError: null, currentItem: 'Retrying failed hydration items...' },
      true
    );
    logger.info(
      'LIBRARY',
      'Cleared failed hydration caches/counters and queued retry pass.',
      undefined,
      undefined,
      'hydration'
    );
    kickBackgroundHydration('manual-retry-failed');
    return { ok: true };
  });

  registerChannel('indexer:syncPopularity', () => syncListenBrainzPopularity());
  registerChannel('indexer:recalculateMedians', () => recalculateArtistPopularityScores());
  registerChannel('indexer:cleanAllTitles', (triggerTagSweep = true) =>
    cleanAndHydrateAllLibraryTitles(triggerTagSweep)
  );
  registerChannel('indexer:pruneOutOfScope', () => pruneOutOfScopeLibraryItems());
  registerChannel(
    'indexer:analyzeSonic',
    (options?: { limit?: number; continuous?: boolean; workerCount?: number; recomputeCsls?: boolean }) => {
      const opts = options || {};
      if (opts.continuous) {
        const stats = getSonicAnalysisStats();
        const targetWorkers = opts.workerCount ?? stats.workerLimit;
        if (!stats.binaryAvailable || targetWorkers <= 0) {
          return {
            ok: true,
            skipped: true,
            binaryAvailable: stats.binaryAvailable,
            analyzed: 0,
            failed: 0,
            remaining: stats.pendingTracks,
            cslsUpdated: 0,
          };
        }
        if (!stats.running) {
          void runBackgroundSonicAnalysis(opts).catch((err) => {
            logger.warn('LIBRARY', 'Continuous sonic analysis run error', {
              error: err instanceof Error ? err.message : String(err),
            }, undefined, 'sonic');
          });
        } else if (typeof opts.workerCount === 'number') {
          updateSonicWorkerCount(opts.workerCount);
        }
        return {
          ok: true,
          started: true,
          binaryAvailable: true,
          analyzed: 0,
          failed: 0,
          remaining: stats.pendingTracks,
          cslsUpdated: 0,
        };
      }
      return runBackgroundSonicAnalysis(opts);
    }
  );
  registerChannel('indexer:stopSonic', () => stopBackgroundSonicAnalysis());
  registerChannel('indexer:getSonicStats', () => getSonicAnalysisStats());

  // --- Local Pre-Cache & 360p Video Transcoder ---
  registerChannel('cache:stats', () => getCacheStats());
  registerChannel('cache:clear', () => clearLocalCache());
  registerChannel('cache:toggleTrack', (trackId: number, keepCached: boolean) => {
    queueTrackCache(trackId, keepCached);
    return getCacheStats();
  });
  registerChannel('cache:toggleVideo', (videoId: number, keepCached: boolean) => {
    queueVideoTranscode(videoId, keepCached);
    return getCacheStats();
  });
  registerChannel('cache:precacheAllPlaylists', () => {
    const db = getDb();
    const playlists = db.prepare('SELECT id FROM playlists').all() as { id: number }[];
    let queued = 0;
    for (const pl of playlists) {
      const tracks = getPlaylistTracks(pl.id);
      for (const t of tracks) {
        queueTrackCache(t.id, true);
        queued++;
      }
    }
    logger.info('CACHE', `Queued ${queued} playlist tracks for proactive local SSD caching.`);
    return getCacheStats();
  });

  // --- Extended Media Sections & Resume Sync ---
  registerChannel(
    'videos:updateProgress',
    (videoId: number, viewOffsetMs: number, watched: boolean) => {
      const caller = getCallerContext();
      if (caller.userId !== null) {
        getVideoDb()
          .prepare(
            `INSERT INTO user_video_progress (user_id, video_id, view_offset_ms, watched, updated_at)
             VALUES (?, ?, ?, ?, datetime('now'))
             ON CONFLICT(user_id, video_id) DO UPDATE SET
               view_offset_ms = excluded.view_offset_ms,
               watched = excluded.watched,
               updated_at = datetime('now')`
          )
          .run(caller.userId, videoId, viewOffsetMs, watched ? 1 : 0);
      }
      return updateVideoPlaybackProgress(videoId, viewOffsetMs, watched);
    }
  );
  registerChannel(
    'audiobooks:updateProgress',
    (audiobookId: number, currentTimeSec: number, isFinished: boolean) => {
      const caller = getCallerContext();
      if (caller.userId !== null) {
        getVideoDb()
          .prepare(
            `INSERT INTO user_audiobook_progress (user_id, audiobook_id, current_time_sec, is_finished, updated_at)
             VALUES (?, ?, ?, ?, datetime('now'))
             ON CONFLICT(user_id, audiobook_id) DO UPDATE SET
               current_time_sec = excluded.current_time_sec,
               is_finished = excluded.is_finished,
               updated_at = datetime('now')`
          )
          .run(caller.userId, audiobookId, currentTimeSec, isFinished ? 1 : 0);
      }
      return updateAudiobookPlaybackProgress(audiobookId, currentTimeSec, isFinished);
    }
  );
  registerChannel('books:list', () =>
    getVideoDb().prepare('SELECT * FROM books ORDER BY author ASC, title ASC').all()
  );
  registerChannel('audiobooks:list', () =>
    getVideoDb().prepare('SELECT * FROM audiobooks ORDER BY author ASC, title ASC').all()
  );
  registerChannel('photos:list', () =>
    getVideoDb().prepare('SELECT * FROM photos ORDER BY album_name ASC, title ASC').all()
  );
}
