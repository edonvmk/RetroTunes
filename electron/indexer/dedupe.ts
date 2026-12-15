import fs from 'fs';
import path from 'path';
import { getDb, recalculateArtistPopularityScores, TrackRow } from '../db';
import { logger } from '../logger';
import {
  buildTrackMatchKey,
  extractCanonicalMediaSubpath,
  parseAlternateSources,
  scoreAudioQuality,
  serializeAlternateSources,
  TrackAlternateSource,
} from '../trackSources';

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
  logger.info('LIBRARY', `Library deduplication complete: merged ${groupsMerged} groups, removed ${rowsRemoved} duplicate rows (${totalBefore} -> ${totalAfter}).`, undefined, undefined, 'scanner');
  return { totalBefore, groupsMerged, rowsRemoved, totalAfter };
}

