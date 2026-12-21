import crypto from 'crypto';
import { logger } from '../logger';
import { getCoreDb, getVideoDb, getDb } from './open';

export interface TrackRow {
  id: number;
  track_uid?: string | null;
  sync_rev?: number;
  remote_nfs_path: string;
  alternate_paths?: string | null;
  local_cache_path: string | null;
  keep_cached: number;
  title: string;
  artist: string;
  album: string;
  genre: string;
  year: number | null;
  track_num: number | null;
  disc_num: number | null;
  duration: number;
  bitrate: number;
  file_size: number;
  format: string;
  cover_art_path: string | null;
  lrc_path: string | null;
  lyrics_last_checked_at?: number | null;
  mbid_recording: string | null;
  mbid_artist: string | null;
  mbid_release?: string | null;
  mbid_release_group?: string | null;
  isrc?: string | null;
  lastfm_id?: string | null;
  deezer_id?: string | null;
  theaudiodb_id?: string | null;
  lidarr_id?: string | null;
  global_listen_count: number;
  lb_unique_listeners?: number;
  lastfm_plays?: number;
  audiodb_plays?: number;
  audiodb_listeners?: number;
  combined_global_plays?: number;
  popularity_updated_at?: number;
  popularity_last_checked_at?: number | null;
  artist_top_track_plays?: number;
  artist_total_plays?: number;
  artist_median_listen_count: number;
  artist_relative_popularity_score: number;
  artist_rarity_multiplier?: number;
  discovery_score?: number;
  sonic_dna?: string;
  sonic_zorder?: number | null;
  sonic_features_json?: string;
  csls_r_k?: number;
  sonic_analyzed_at?: string | null;
  local_star_rating: number;
  is_loved: number;
  play_count: number;
  last_played: string | null;
  date_added: string;
  metadata_loaded?: number;
  exclude_from_smart_playlists?: number;
  egenius_score?: number | null;
  egenius_reason?: string | null;
  egenius_breakdown_json?: string | null;
}

export interface VideoRow {
  id: number;
  remote_nfs_path: string;
  local_cache_path: string | null;
  keep_cached: number;
  is_transcoded: number;
  transcode_status: string;
  transcode_progress: number;
  title: string;
  type: 'movie' | 'tv' | 'music_video';
  artist?: string | null;
  show_name: string | null;
  season: number | null;
  episode: number | null;
  year: number | null;
  tmdb_id: string | null;
  tvdb_id: string | null;
  imdb_id?: string | null;
  radarr_id?: string | null;
  sonarr_id?: string | null;
  poster_path: string | null;
  watched: number;
  view_offset_ms?: number;
  duration: number;
  width: number | null;
  height: number | null;
  file_size: number;
  format: string;
  date_added: string;
}

export interface BookRow {
  id: number;
  remote_nfs_path: string;
  title: string;
  author: string;
  series: string | null;
  year: number | null;
  format: string;
  file_size: number;
  cover_path: string | null;
  chaptarr_id: string | null;
  date_added: string;
}

export interface AudiobookRow {
  id: number;
  remote_nfs_path: string;
  title: string;
  author: string;
  narrator: string | null;
  duration: number;
  current_time_sec?: number;
  is_finished?: number;
  resume_position_ms: number;
  chapters_json: string | null;
  format: string;
  file_size: number;
  cover_path: string | null;
  abs_item_id: string | null;
  date_added: string;
}

export interface PhotoRow {
  id: number;
  remote_nfs_path: string;
  album_name: string;
  title: string;
  width: number | null;
  height: number | null;
  file_size: number;
  immich_asset_id: string | null;
  taken_at: string | null;
  date_added: string;
}

export interface NetworkShareRow {
  id: number;
  name: string;
  host: string;
  protocol: 'nfs' | 'smb';
  export_path: string;
  username: string;
  auto_connect: number;
  mount_point: string;
  status: 'mounted' | 'unmounted' | 'error';
  last_error?: string | null;
  music_subpath: string;
  movies_subpath: string;
  tv_subpath: string;
  music_videos_subpath: string;
  books_subpath: string;
  audiobooks_subpath: string;
  photos_subpath: string;
  transcode_cache_subpath: string;
}

export interface PlaylistRow {
  id: number;
  name: string;
  is_smart: number;
  media_type?: 'music' | 'video' | 'mixed';
  smart_rules_json: string | null;
  track_limit: number | null;
  limit_type: string;
  limit_value: number | null;
  selection_method: string;
  keep_cached: number;
  last_synced_hash: string | null;
  owner_user: string | null;
  cached_track_ids_json?: string | null;
  last_regenerated_at?: string | null;
  ai_prompt?: string | null;
  ai_mode?: 'standard' | 'smart' | null;
  egenius_seed_track_id?: number | null;
  egenius_mode?: 'hits' | 'balanced' | 'deep' | null;
  egenius_scene_threshold?: number | null;
  remote_playlist_id?: number | null;
  owner_user_id?: number | null;
  is_shared?: number;
  created_at: string;
}

export interface DeviceRow {
  uuid: string;
  name: string;
  mount_path: string;
  device_type: 'epod_y2' | 'classic_dap' | 'phone' | 'custom';
  transport_mode?: 'mtp' | 'ums';
  mtp_serial?: string | null;
  last_processed_scrobble_ts?: number;
  profile_json: string;
  last_connected: string | null;
  last_synced: string | null;
}

export interface CacheJobRow {
  id: number;
  item_type: 'audio' | 'video';
  item_id: number;
  title: string;
  source_path: string;
  target_path: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  progress: number;
  encoder_used: string | null;
  size_bytes: number;
  error_message: string | null;
  last_accessed: string;
  created_at: string;
  updated_at: string;
}

export function computeTrackUid(track: {
  mbid_recording?: string | null;
  artist?: string | null;
  album?: string | null;
  disc_num?: number | null;
  track_num?: number | null;
  title?: string | null;
  duration?: number | null;
}): string {
  const mbid = (track.mbid_recording || '').trim().toLowerCase();
  if (mbid) {
    return crypto.createHash('sha256').update(`mbid:${mbid}`).digest('hex').slice(0, 32);
  }
  const norm = (s?: string | null) => (s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const disc = track.disc_num ?? 1;
  const trk = track.track_num ?? 0;
  const dur = Math.round(track.duration || 0);
  const raw = `${norm(track.artist)}|${norm(track.album)}|${disc}:${trk}|${norm(track.title)}|${dur}`;
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
}

export function getLibraryRevision(): number {
  const row = getCoreDb()
    .prepare("SELECT CAST(value AS INTEGER) AS rev FROM settings WHERE key = 'library_revision'")
    .get() as { rev: number } | undefined;
  return row?.rev || 0;
}

export function bumpLibraryRevision(): number {
  getCoreDb()
    .prepare(
      `INSERT INTO settings (key, value, updated_at)
       VALUES ('library_revision', '1', datetime('now'))
       ON CONFLICT(key) DO UPDATE SET
         value = CAST(COALESCE(CAST(settings.value AS INTEGER), 0) + 1 AS TEXT),
         updated_at = datetime('now')`
    )
    .run();
  return getLibraryRevision();
}

export function backfillTrackUids(): number {
  const db = getCoreDb();
  const missing = db
    .prepare(
      `SELECT id, remote_nfs_path, mbid_recording, artist, album, disc_num, track_num, title, duration
       FROM tracks
       WHERE track_uid IS NULL OR track_uid = '' OR COALESCE(sync_rev, 0) = 0`
    )
    .all() as {
    id: number;
    remote_nfs_path: string;
    mbid_recording: string | null;
    artist: string;
    album: string;
    disc_num: number | null;
    track_num: number | null;
    title: string;
    duration: number | null;
  }[];
  if (missing.length === 0) return 0;

  const usedRows = db
    .prepare("SELECT track_uid FROM tracks WHERE track_uid IS NOT NULL AND track_uid != ''")
    .all() as { track_uid: string }[];
  const usedUids = new Set(usedRows.map((r) => r.track_uid));
  const updStmt = db.prepare('UPDATE tracks SET track_uid = ? WHERE id = ?');

  let updated = 0;
  const tx = db.transaction(() => {
    for (const r of missing) {
      let uid = computeTrackUid(r);
      if (usedUids.has(uid)) {
        uid = crypto
          .createHash('sha256')
          .update(`${uid}|${r.remote_nfs_path || r.id}`)
          .digest('hex')
          .slice(0, 32);
      }
      usedUids.add(uid);
      updStmt.run(uid, r.id);
      updated++;
    }
  });
  tx();
  return updated;
}

export function searchTracksFts(query: string, limit = 200000): TrackRow[] {
  const db = getDb();
  const trimmed = query.trim();
  const safeLimit = limit && limit > 0 ? limit : 200000;
  if (!trimmed) {
    return db
      .prepare('SELECT * FROM tracks ORDER BY artist COLLATE NOCASE ASC, album COLLATE NOCASE ASC, disc_num ASC, track_num ASC LIMIT ?')
      .all(safeLimit) as TrackRow[];
  }

  const isExternalIdQuery =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed) ||
    /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/i.test(trimmed) ||
    /^(mbid|isrc|lastfm|deezer):/i.test(trimmed);

  if (isExternalIdQuery) {
    const rawId = trimmed.replace(/^(mbid|isrc|lastfm|deezer):/i, '').trim();
    const idMatches = db
      .prepare(
        `SELECT * FROM tracks
         WHERE mbid_recording = ? OR mbid_artist = ? OR mbid_release = ? OR mbid_release_group = ?
            OR isrc = ? OR lastfm_id = ? OR deezer_id = ?
         LIMIT ?`
      )
      .all(rawId, rawId, rawId, rawId, rawId, rawId, rawId, safeLimit) as TrackRow[];
    if (idMatches.length > 0) return idMatches;
  }

  // Sanitize FTS5 query tokens into prefix matches
  const sanitizedTokens = trimmed
    .replace(/["'*^():-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => `"${tok}"*`)
    .join(' AND ');

  try {
    return db
      .prepare(
        `SELECT t.*
         FROM tracks_fts f
         JOIN tracks t ON t.id = f.rowid
         WHERE tracks_fts MATCH ?
         ORDER BY bm25(tracks_fts) ASC
         LIMIT ?`
      )
      .all(sanitizedTokens, safeLimit) as TrackRow[];
  } catch (err) {
    logger.warn('DB', 'FTS5 query fallback to LIKE due to syntax token', { query, error: String(err) });
    const likePattern = `%${trimmed}%`;
    return db
      .prepare(
        `SELECT * FROM tracks
         WHERE title LIKE ? OR artist LIKE ? OR album LIKE ? OR genre LIKE ?
         ORDER BY artist ASC, album ASC, track_num ASC
         LIMIT ?`
      )
      .all(likePattern, likePattern, likePattern, likePattern, safeLimit) as TrackRow[];
  }
}

export function searchVideosFts(query: string, typeFilter?: 'movie' | 'tv'): VideoRow[] {
  const db = getVideoDb();
  const trimmed = query.trim();
  if (!trimmed) {
    if (typeFilter) {
      return db
        .prepare('SELECT * FROM videos WHERE type = ? ORDER BY title COLLATE NOCASE ASC, season ASC, episode ASC')
        .all(typeFilter) as VideoRow[];
    }
    return db
      .prepare('SELECT * FROM videos ORDER BY title COLLATE NOCASE ASC, season ASC, episode ASC')
      .all() as VideoRow[];
  }

  const isVideoIdQuery =
    /^tt\d{5,}$/i.test(trimmed) ||
    /^\d{4,}$/.test(trimmed) ||
    /^(tmdb|tvdb|imdb):/i.test(trimmed);

  if (isVideoIdQuery) {
    const rawId = trimmed.replace(/^(tmdb|tvdb|imdb):/i, '').trim();
    const sql = typeFilter
      ? `SELECT * FROM videos WHERE type = ? AND (tmdb_id = ? OR tvdb_id = ? OR imdb_id = ?)`
      : `SELECT * FROM videos WHERE tmdb_id = ? OR tvdb_id = ? OR imdb_id = ?`;
    const idMatches = (
      typeFilter
        ? db.prepare(sql).all(typeFilter, rawId, rawId, rawId)
        : db.prepare(sql).all(rawId, rawId, rawId)
    ) as VideoRow[];
    if (idMatches.length > 0) return idMatches;
  }

  const sanitizedTokens = trimmed
    .replace(/["'*^():-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => `"${tok}"*`)
    .join(' AND ');

  try {
    if (typeFilter) {
      return db
        .prepare(
          `SELECT v.*
           FROM videos_fts f
           JOIN videos v ON v.id = f.rowid
           WHERE videos_fts MATCH ? AND v.type = ?
           ORDER BY bm25(videos_fts) ASC`
        )
        .all(sanitizedTokens, typeFilter) as VideoRow[];
    }
    return db
      .prepare(
        `SELECT v.*
         FROM videos_fts f
         JOIN videos v ON v.id = f.rowid
         WHERE videos_fts MATCH ?
         ORDER BY bm25(videos_fts) ASC`
      )
      .all(sanitizedTokens) as VideoRow[];
  } catch {
    const likePattern = `%${trimmed}%`;
    return db
      .prepare('SELECT * FROM videos WHERE title LIKE ? OR show_name LIKE ? ORDER BY title ASC')
      .all(likePattern, likePattern) as VideoRow[];
  }
}

export * from './open';
export * from './deltaSync';
export * from './popularity';
export * from './events';
export * from './columnMigrations';
