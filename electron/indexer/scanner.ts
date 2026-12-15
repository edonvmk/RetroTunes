import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import {
  backfillTrackUids,
  computeTrackUid,
  getCoreDb,
  getVideoDb,
} from '../db';
import { getSettings, isServerProfile } from '../settings';
import { logger } from '../logger';
import { rebuildGenreMatrix } from '../egenius/genreMatrix';
import { getSonicAnalysisStats, runBackgroundSonicAnalysis } from '../sonicAnalyzer';
import {
  buildTrackMatchKey,
  extractCanonicalMediaSubpath,
  parseAlternateSources,
  scoreAudioQuality,
  serializeAlternateSources,
} from '../trackSources';
import {
  AUDIO_EXTENSIONS,
  broadcastBatchCommitted,
  broadcastProgress,
  clearIndexCheckpoint,
  COVER_FILENAMES,
  indexerState,
  readIndexCheckpoint,
  VIDEO_EXTENSIONS,
  writeIndexCheckpoint,
  yieldToEventLoop,
} from './state';
import {
  DiscoveredAlbumDir,
  normalizeRootComparisonPath,
  parseTrackFromHierarchy,
  parseVideoFilename,
  ScanRootConfig,
} from './pathParsing';
import { startBackgroundMetadataTrickle } from './hydration';
import { scheduleBackgroundLyricImport } from './lyrics';
import { hydrateVideoArtwork } from './videoPosters';

export function scheduleBackgroundSonicAnalysis(
  reason: string,
  options: { delayMs?: number; newTracksAdded?: number } = {}
): boolean {
  if (indexerState.cancelRequested) return false;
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

  if (indexerState.sonicScheduleTimer) {
    clearTimeout(indexerState.sonicScheduleTimer);
    indexerState.sonicScheduleTimer = null;
  }

  const delayMs = Math.max(250, options.delayMs ?? 1500);
  indexerState.sonicScheduleTimer = setTimeout(() => {
    indexerState.sonicScheduleTimer = null;
    if (indexerState.cancelRequested) return;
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

  if (indexerState.sonicScheduleTimer.unref) indexerState.sonicScheduleTimer.unref();
  return true;
}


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
  const scanLogComponent = isCustomImport ? 'import' : 'scanner';

  if (indexerState.currentProgress.running) {
    logger.warn('LIBRARY', 'Library scan requested while another scan is already running.', undefined, undefined, scanLogComponent);
    return { audioAdded: 0, videoAdded: 0, totalAudioScanned: 0, totalVideoScanned: 0 };
  }

  indexerState.cancelRequested = false;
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
    logger.warn('LIBRARY', 'No valid Music, Video, or Share directories exist to scan.', undefined, undefined, scanLogComponent);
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
    'LIBRARY',
    isCustomImport
      ? 'Starting custom folder import scan'
      : 'Starting phased non-blocking media scan',
    {
      roots: Array.from(scanRoots.values()).map((r) => ({
        path: r.rootPath,
        audio: r.allowAudio,
        video: r.allowVideo,
      })),
    },
    undefined,
    scanLogComponent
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
      if (indexerState.cancelRequested) break;
      let entries: fs.Dirent[] = [];
      try {
        entries = await fsp.readdir(rootPath, { withFileTypes: true });
      } catch (err) {
        logger.warn('LIBRARY', `Cannot read root directory: ${rootPath}`, { error: String(err) }, undefined, scanLogComponent);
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

    logger.info('LIBRARY', `Phase 1 complete: discovered ${artistDirs.length} artist/show directories.`, undefined, undefined, scanLogComponent);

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
      if (indexerState.cancelRequested || depth > 5) return;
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
        if (indexerState.cancelRequested) break;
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
      logger.info('LIBRARY', `Resuming interrupted library scan (${completedSet.size}/${artistDirs.length} directories already indexed).`, undefined, undefined, scanLogComponent);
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
      if (indexerState.cancelRequested) break;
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

    if (!indexerState.cancelRequested) {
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
      'LIBRARY',
      `${isCustomImport ? 'Custom folder import' : 'Phased directory scan'} finished in ${Date.now() - start}ms: ${artistDirs.length} artists, ${albumsFound} albums, ${audioAdded} songs, ${videoAdded} videos.`,
      { artists: artistDirs.length, albumsFound, audioAdded, videoAdded },
      Date.now() - start,
      scanLogComponent
    );

    // Hydrate TV & Movie poster artwork in the background
    void hydrateVideoArtwork();

    // Scan extended media sections (Music Videos, Books, Audiobooks, Photos)
    await scanExtendedMediaSections();

    // Rebuild 2D Subgenre Adjacency Matrix from updated artist tags
    rebuildGenreMatrix();

    // Kick off gentle background metadata trickle & lyric importer if hybrid mode is enabled and not in remote client mode
    const allowLocalTrickle = isServerProfile(settings.appMode) || settings.clientSource !== 'remote';
    if (settings.metadataHydrationMode === 'hybrid' && !indexerState.cancelRequested && allowLocalTrickle) {
      void startBackgroundMetadataTrickle();
      scheduleBackgroundLyricImport(isCustomImport ? 'custom-import' : 'library-scan', {
        delayMs: 2500,
      });
    }
    if (allowLocalTrickle && !indexerState.cancelRequested) {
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
      'LIBRARY',
      isCustomImport ? 'Custom folder import error' : 'Phased library scan error',
      err,
      Date.now() - start,
      scanLogComponent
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
 * Bidirectional Resume & Watched Progress Sync with Audiobookshelf.
 */
