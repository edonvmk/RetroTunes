import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { getDb, getVideoDb, TrackRow } from '../db';
import { getSettings, isServerProfile } from '../settings';
import { logger } from '../logger';
import { resolveReachableTrackPath } from '../trackSources';
import {
  broadcastBatchCommitted,
  broadcastProgress,
  emitHydrationProgress,
  extractEmbeddedLyricsText,
  indexerState,
  yieldToEventLoop,
} from './state';
import { parseTrackFromHierarchy, parseVideoFilename } from './pathParsing';
import { hydrateVideoArtwork } from './videoPosters';
import { importLyricsForTrack, scheduleBackgroundLyricImport } from './lyrics';
import { scheduleBackgroundPopularitySync } from './popularity';

function maybeTriggerLyricImportForTrack(trackId: number, lrcPath: string | null | undefined, reason: string): void {
  if (lrcPath) return;
  const settings = getSettings();
  if (settings.lyricImportMode === 'off') return;
  if (indexerState.backgroundHydrationRunning) {
    if (settings.lyricImportMode === 'auto') {
      scheduleBackgroundLyricImport(reason);
    }
    return;
  }
  void importLyricsForTrack(trackId, { reason });
}

/**
 * Hydrates ID3/tag metadata, embedded artwork, and embedded/external lyrics for a single track.
 *
 * @param trackId - SQLite track ID to hydrate.
 * @param extractCoverIfMissing - Whether to extract embedded album artwork if `cover_art_path` is empty.
 * @returns Updated `TrackRow` or `null` if the track does not exist.
 * @calledBy electron/rpc/library.ts (`tracks:hydrate`), hydrateAlbumMetadata, startBackgroundMetadataTrickle
 * @calls getDb, getSettings, resolveReachableTrackPath, maybeTriggerLyricImportForTrack, logger.debug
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
  if (track.metadata_loaded === 1 && track.duration > 0) {
    maybeTriggerLyricImportForTrack(track.id, track.lrc_path, 'hydrateTrackMetadata');
    return track;
  }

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
      emitHydrationProgress({
        activeStep: 'cover_art',
        currentItem: `${track.artist || 'Unknown Artist'} — ${track.album || 'Unknown Album'}`,
      });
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

    const updated = db.prepare('SELECT * FROM tracks WHERE id = ?').get(trackId) as TrackRow;
    maybeTriggerLyricImportForTrack(updated.id, updated.lrc_path, 'hydrateTrackMetadata');
    return updated;
  } catch (err) {
    // Mark metadata_loaded = -1 so a missing/offline network file isn't retried endlessly
    const errMsg = err instanceof Error ? err.message : String(err);
    db.prepare('UPDATE tracks SET metadata_loaded = -1 WHERE id = ?').run(track.id);
    emitHydrationProgress({
      failedCount: indexerState.hydrationProgress.failedCount + 1,
      lastError: errMsg,
    });
    maybeTriggerLyricImportForTrack(track.id, track.lrc_path, 'hydrateTrackMetadata');
    logger.debug('LIBRARY', `Skipped tag hydration for ${filePath}`, { error: errMsg }, undefined, 'hydration');
    return track;
  }
}

/**
 * On-demand hydration for an entire album when the user views it in Cover Flow, Grid, or Column Browser.
 * Also triggers non-blocking missing-lyric import for album tracks lacking `lrc_path` when `lyricImportMode !== 'off'`.
 *
 * @param artist - Album artist name.
 * @param album - Album title.
 * @returns Updated list of `TrackRow` records for the album.
 * @calledBy electron/rpc/library.ts (`tracks:hydrateAlbum`)
 * @calls getDb, getSettings, hydrateTrackMetadata, maybeTriggerLyricImportForTrack, yieldToEventLoop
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

  const refreshed = db
    .prepare('SELECT * FROM tracks WHERE artist = ? AND album = ? ORDER BY disc_num ASC, track_num ASC')
    .all(artist, album) as TrackRow[];

  if (activeSettings.lyricImportMode !== 'off') {
    for (const t of refreshed) {
      if (!t.lrc_path) {
        maybeTriggerLyricImportForTrack(t.id, t.lrc_path, 'hydrateAlbumMetadata');
      }
    }
  }

  return refreshed;
}

/**
 * Gentle background trickle worker that hydrates remaining unhydrated tracks
 * without saturating the SMB/NFS network share or blocking the UI.
 *
 * @calledBy runLibraryScan, cleanAndHydrateAllLibraryTitles, reconcileBackgroundWatchers, electron/main.ts, electron/rpc/library.ts
 * @calls getSettings, getDb, hydrateTrackMetadata, emitHydrationProgress, broadcastBatchCommitted, logger.info, logger.warn
 */
export async function startBackgroundMetadataTrickle(): Promise<void> {
  if (indexerState.backgroundHydrationRunning || indexerState.currentProgress.running) return;
  if (indexerState.hydrationPaused) {
    logger.info('LIBRARY', 'Background metadata hydration skipped (paused by user).', { reason: 'user-paused' }, undefined, 'hydration');
    emitHydrationProgress({ status: 'paused', currentItem: 'Paused by user' }, true);
    return;
  }
  const initialSettings = getSettings();
  if (!isServerProfile(initialSettings.appMode) && initialSettings.clientSource === 'remote') {
    logger.info('LIBRARY', 'Background metadata hydration skipped (remote client mode).', { reason: 'client-remote' }, undefined, 'hydration');
    return;
  }
  if (initialSettings.metadataHydrationMode === 'on_demand') {
    logger.info('LIBRARY', 'Background metadata hydration paused (on_demand mode).', { reason: 'on_demand' }, undefined, 'hydration');
    return;
  }
  indexerState.backgroundHydrationRunning = true;
  emitHydrationProgress({ status: 'running', activeStep: 'id3', currentItem: 'Scanning unhydrated tracks...' }, true);
  logger.info('LIBRARY', 'Background metadata hydration worker started.', { mode: initialSettings.metadataHydrationMode }, undefined, 'hydration');
  if (initialSettings.metadataHydrationMode === 'hybrid') {
    scheduleBackgroundPopularitySync('metadata-trickle', { delayMs: 8000 });
  }

  const db = getDb();
  let hydratedCount = 0;
  let consecutiveMisses = 0;

  try {
    while (
      indexerState.backgroundHydrationRunning &&
      !indexerState.cancelRequested &&
      !indexerState.hydrationPaused
    ) {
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
        if (
          !indexerState.backgroundHydrationRunning ||
          indexerState.cancelRequested ||
          indexerState.hydrationPaused
        ) {
          break;
        }
        emitHydrationProgress({
          activeStep: 'id3',
          currentItem: `${item.artist || 'Unknown Artist'} — ${item.album || 'Unknown Album'}`,
        });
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
            const pauseMsg =
              'Paused background metadata trickle: 15 consecutive files unreachable (share may be unmounted or path changed).';
            logger.warn(
              'LIBRARY',
              pauseMsg,
              { hydratedCount, consecutiveMisses },
              undefined,
              'hydration'
            );
            emitHydrationProgress({ lastError: pauseMsg }, true);
            indexerState.backgroundHydrationRunning = false;
            break;
          }
        }
        // Polite 60ms pause between network files so SMB/NFS share never chokes
        await new Promise((r) => setTimeout(r, 60));
      }
    }
  } finally {
    indexerState.backgroundHydrationRunning = false;
    const nextStep = indexerState.backgroundLyricImportRunning
      ? 'lyrics'
      : indexerState.popularitySyncRunning
      ? 'popularity'
      : indexerState.videoPosterHydrationRunning
      ? 'video_posters'
      : 'idle';
    emitHydrationProgress(
      {
        activeStep: nextStep,
        currentItem: indexerState.hydrationPaused ? 'Paused by user' : '',
      },
      true
    );
    if (hydratedCount > 0) {
      broadcastBatchCommitted();
    }
  }
}


export async function cleanAndHydrateAllLibraryTitles(triggerTagSweep = true): Promise<{
  tracksCleaned: number;
  videosCleaned: number;
  tvReclassified: number;
}> {
  const start = Date.now();
  const db = getDb();
  const settings = getSettings();

  logger.info('LIBRARY', 'Starting full library title & hierarchy cleanup pass across SQLite...', undefined, undefined, 'scanner');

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
    'LIBRARY',
    `Completed library title & hierarchy cleanup: ${tracksCleaned} tracks cleaned, ${videosCleaned} videos cleaned, ${tvReclassified} TV specials/extras moved from Movies to TV Shows.`,
    { tracksCleaned, videosCleaned, tvReclassified },
    Date.now() - start,
    'scanner'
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
