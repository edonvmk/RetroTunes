import {
  getCoreDb,
  getVideoDb,
  recalculateArtistPopularityScores,
} from '../db';
import { getSettings } from '../settings';
import { logger } from '../logger';
import {
  parseAlternateSources,
  scoreAudioQuality,
  serializeAlternateSources,
} from '../trackSources';
import { broadcastBatchCommitted } from './state';
import {
  isPathWithinAnyRoot,
  normalizeRootComparisonPath,
} from './pathParsing';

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
    'LIBRARY',
    `Pruned out-of-scope library items: removed ${tracksRemoved} tracks, rehomed ${tracksRehomed} tracks, cleaned ${alternatesCleaned} alternate lists, removed ${videosRemoved} videos.`,
    result,
    Date.now() - start,
    'scanner'
  );

  return result;
}

