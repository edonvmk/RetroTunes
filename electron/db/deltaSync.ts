import crypto from 'crypto';
import { getCoreDb, getVideoDb } from './open';
import {
  getLibraryRevision,
  backfillTrackUids,
  type TrackRow,
  type VideoRow,
  type BookRow,
  type AudiobookRow,
  type PhotoRow,
  type PlaylistRow,
} from './index';
import { getCallerContext, CallerContext } from '../auth/callerContext';
import { recordUserPlay } from '../scrobbler';
import { emitRendererEvent } from '../runtimeBus';

export interface PlaybackDeltaUpdate {
  track_uid: string;
  play_count_delta?: number;
  rating?: number;
  loved?: boolean | number;
  last_played_at?: string;
}

export interface DeltaSyncPlaylistSnapshot {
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
  is_shared?: number;
  ai_prompt?: string | null;
  ai_mode?: 'standard' | 'smart' | null;
  egenius_mode?: 'hits' | 'balanced' | 'deep' | null;
  egenius_scene_threshold?: number | null;
  last_regenerated_at?: string | null;
  track_uids: string[];
}

export interface DeltaSyncTvEpisodeSnapshot {
  show_name: string;
  season: number;
  episode: number;
  title: string;
  tvdb_id: string | null;
  air_date: string | null;
  video_remote_nfs_path: string;
}

export interface DeltaSyncAuxiliaryPayload {
  playlists: DeltaSyncPlaylistSnapshot[];
  subgenre_matrix: {
    genre_x: string;
    genre_y: string;
    similarity: number;
    is_user_locked: number;
    updated_at: number;
  }[];
  videos: VideoRow[];
  tv_episodes: DeltaSyncTvEpisodeSnapshot[];
  books: BookRow[];
  audiobooks: AudiobookRow[];
  photos: PhotoRow[];
}

export function getOrCreateServerDbInstanceId(): string {
  const db = getCoreDb();
  const row = db
    .prepare("SELECT value FROM settings WHERE key = 'server_db_instance_id'")
    .get() as { value: string } | undefined;
  const existing = row?.value?.trim();
  if (existing) return existing;
  const created = crypto.randomBytes(8).toString('hex');
  db.prepare(
    `INSERT INTO settings (key, value, updated_at)
     VALUES ('server_db_instance_id', ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).run(created);
  return created;
}

export function getDeltaSyncBatch(
  sinceRev = 0,
  limit = 2000,
  options?: { includeAuxiliary?: boolean; caller?: CallerContext | null }
): {
  current_rev: number;
  server_db_id: string;
  total_tracks: number;
  upserted: TrackRow[];
  deleted_uids: string[];
  has_more: boolean;
  auxiliary?: DeltaSyncAuxiliaryPayload;
} {
  const db = getCoreDb();
  const safeSince = Math.max(0, Math.floor(sinceRev));
  if (safeSince === 0) {
    const needsUidBackfill = db
      .prepare("SELECT 1 FROM tracks WHERE track_uid IS NULL OR track_uid = '' OR COALESCE(sync_rev, 0) = 0 LIMIT 1")
      .get();
    if (needsUidBackfill) {
      backfillTrackUids();
    }
  }
  const current_rev = getLibraryRevision();
  const server_db_id = getOrCreateServerDbInstanceId();
  const totalRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM tracks WHERE track_uid IS NOT NULL AND track_uid != ''")
    .get() as { cnt: number };
  const total_tracks = totalRow?.cnt || 0;
  const safeLimit = Math.max(1, Math.min(5000, Math.floor(limit)));
  const rows = db
    .prepare(
      'SELECT * FROM tracks WHERE COALESCE(sync_rev, 0) > ? ORDER BY sync_rev ASC, id ASC LIMIT ?'
    )
    .all(safeSince, safeLimit + 1) as TrackRow[];
  const has_more = rows.length > safeLimit;
  const upserted = has_more ? rows.slice(0, safeLimit) : rows;
  const deletedRows = db
    .prepare('SELECT track_uid FROM sync_tombstones WHERE deleted_rev > ? ORDER BY deleted_rev ASC')
    .all(safeSince) as { track_uid: string }[];

  let auxiliary: DeltaSyncAuxiliaryPayload | undefined;
  if (!has_more && options?.includeAuxiliary) {
    const activeCaller = options.caller ?? getCallerContext();
    const canSeeAllPlaylists = activeCaller.isSuperAdmin || activeCaller.userId === null;
    const plRows = (
      canSeeAllPlaylists
        ? db.prepare('SELECT * FROM playlists ORDER BY is_smart DESC, id ASC').all()
        : db
            .prepare(
              'SELECT * FROM playlists WHERE owner_user_id IS NULL OR owner_user_id = ? OR COALESCE(is_shared, 0) = 1 ORDER BY is_smart DESC, id ASC'
            )
            .all(activeCaller.userId)
    ) as PlaylistRow[];
    const plTrackStmt = db.prepare(
      `SELECT t.track_uid
       FROM playlist_tracks pt
       JOIN tracks t ON t.id = pt.track_id
       WHERE pt.playlist_id = ? AND t.track_uid IS NOT NULL AND t.track_uid != ''
       ORDER BY pt.position ASC, pt.id ASC`
    );
    const playlists: DeltaSyncPlaylistSnapshot[] = plRows.map((pl) => ({
      id: pl.id,
      name: pl.name,
      is_smart: pl.is_smart,
      media_type: pl.media_type,
      smart_rules_json: pl.smart_rules_json,
      track_limit: pl.track_limit,
      limit_type: pl.limit_type,
      limit_value: pl.limit_value,
      selection_method: pl.selection_method,
      keep_cached: pl.keep_cached,
      is_shared: pl.is_shared,
      ai_prompt: pl.ai_prompt,
      ai_mode: pl.ai_mode,
      egenius_mode: pl.egenius_mode,
      egenius_scene_threshold: pl.egenius_scene_threshold,
      last_regenerated_at: pl.last_regenerated_at,
      track_uids: (plTrackStmt.all(pl.id) as { track_uid: string }[]).map((r) => r.track_uid),
    }));

    const subgenre_matrix = db
      .prepare('SELECT genre_x, genre_y, similarity, is_user_locked, updated_at FROM subgenre_affinity_matrix')
      .all() as DeltaSyncAuxiliaryPayload['subgenre_matrix'];

    const videoDb = getVideoDb();
    const allVideos = videoDb.prepare('SELECT * FROM videos ORDER BY id ASC').all() as VideoRow[];
    const videos = activeCaller.isSuperAdmin
      ? allVideos
      : allVideos.filter((v) => {
          if (v.type === 'movie') return activeCaller.permissions.libMovies >= 1;
          if (v.type === 'tv') return activeCaller.permissions.libTvShows >= 1;
          return activeCaller.permissions.libMusicVideos >= 1;
        });

    const allowTv = activeCaller.isSuperAdmin || activeCaller.permissions.libTvShows >= 1;
    const tv_episodes = allowTv
      ? (videoDb
          .prepare(
            `SELECT te.show_name, te.season, te.episode, te.title, te.tvdb_id, te.air_date,
                    v.remote_nfs_path AS video_remote_nfs_path
             FROM tv_episodes te
             JOIN videos v ON v.id = te.video_id
             ORDER BY te.id ASC`
          )
          .all() as DeltaSyncTvEpisodeSnapshot[])
      : [];

    const books =
      activeCaller.isSuperAdmin || activeCaller.permissions.libBooks >= 1
        ? (videoDb.prepare('SELECT * FROM books ORDER BY id ASC').all() as BookRow[])
        : [];
    const audiobooks =
      activeCaller.isSuperAdmin || activeCaller.permissions.libAudiobooks >= 1
        ? (videoDb.prepare('SELECT * FROM audiobooks ORDER BY id ASC').all() as AudiobookRow[])
        : [];
    const photos =
      activeCaller.isSuperAdmin || activeCaller.permissions.libPhotos >= 1
        ? (videoDb.prepare('SELECT * FROM photos ORDER BY id ASC').all() as PhotoRow[])
        : [];

    auxiliary = {
      playlists,
      subgenre_matrix,
      videos,
      tv_episodes,
      books,
      audiobooks,
      photos,
    };
  }

  return {
    current_rev,
    server_db_id,
    total_tracks,
    upserted,
    deleted_uids: deletedRows.map((r) => r.track_uid),
    has_more,
    ...(auxiliary ? { auxiliary } : {}),
  };
}

export function applyPlaybackDeltaSync(
  updates: PlaybackDeltaUpdate[],
  caller?: CallerContext | null
): {
  ok: boolean;
  current_rev: number;
  applied: number;
} {
  const db = getCoreDb();
  const activeCaller = caller !== undefined ? caller : getCallerContext();
  let applied = 0;
  const findStmt = db.prepare(
    'SELECT id, track_uid, artist, title, album, mbid_recording, duration, play_count, local_star_rating, is_loved, last_played FROM tracks WHERE track_uid = ?'
  );
  const updateStmt = db.prepare(
    `UPDATE tracks
     SET play_count = COALESCE(play_count, 0) + ?,
         local_star_rating = ?,
         is_loved = ?,
         last_played = ?
     WHERE id = ?`
  );
  const upsertUserStateStmt = db.prepare(
    `INSERT INTO user_track_state (user_id, track_uid, play_count, rating, loved, last_played_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, track_uid) DO UPDATE SET
       play_count = COALESCE(user_track_state.play_count, 0) + excluded.play_count,
       rating = CASE WHEN ? THEN excluded.rating ELSE user_track_state.rating END,
       loved = CASE WHEN ? THEN excluded.loved ELSE user_track_state.loved END,
       last_played_at = COALESCE(excluded.last_played_at, user_track_state.last_played_at)`
  );

  const playsToRecord: {
    track: {
      track_uid?: string | null;
      artist: string;
      title: string;
      album?: string | null;
      mbid_recording?: string | null;
      duration?: number | null;
    };
    playedAtSec?: number;
  }[] = [];

  const tx = db.transaction(() => {
    for (const u of updates) {
      const uid = (u.track_uid || '').trim();
      if (!uid) continue;
      const row = findStmt.get(uid) as
        | {
            id: number;
            track_uid: string | null;
            artist: string;
            title: string;
            album: string;
            mbid_recording: string | null;
            duration: number | null;
            play_count: number;
            local_star_rating: number;
            is_loved: number;
            last_played: string | null;
          }
        | undefined;
      if (!row) continue;
      const delta = Math.max(0, Math.round(Number(u.play_count_delta || 0)));
      const hasRating = u.rating !== undefined && Number.isFinite(Number(u.rating));
      const nextRating = hasRating
        ? Math.max(0, Math.min(5, Math.round(Number(u.rating) * 2) / 2))
        : row.local_star_rating || 0;
      const hasLoved = u.loved !== undefined;
      const nextLoved =
        u.loved !== undefined
          ? typeof u.loved === 'number'
            ? u.loved < 0
              ? -1
              : u.loved > 0
              ? 1
              : 0
            : u.loved === true
            ? 1
            : 0
          : row.is_loved ?? 0;
      const nextLastPlayed = u.last_played_at || row.last_played || new Date().toISOString();
      updateStmt.run(delta, nextRating, nextLoved, nextLastPlayed, row.id);

      if (activeCaller?.userId !== null && activeCaller?.userId !== undefined) {
        upsertUserStateStmt.run(
          activeCaller.userId,
          uid,
          delta,
          nextRating,
          nextLoved,
          nextLastPlayed,
          hasRating ? 1 : 0,
          hasLoved ? 1 : 0
        );
      }

      if (delta > 0) {
        const parsedTs = u.last_played_at ? Date.parse(u.last_played_at) : NaN;
        const basePlayedSec =
          Number.isFinite(parsedTs) && parsedTs > 0
            ? Math.floor(parsedTs / 1000)
            : Math.floor(Date.now() / 1000);
        playsToRecord.push({
          track: row,
          playedAtSec: basePlayedSec,
        });
      }
      applied++;
    }
  });
  tx();

  for (const item of playsToRecord) {
    void recordUserPlay(activeCaller, item.track, item.playedAtSec);
  }

  const current_rev = getLibraryRevision();
  if (applied > 0) {
    emitRendererEvent('library:updated', { current_rev });
  }
  return { ok: true, current_rev, applied };
}

