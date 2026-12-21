import {
  bumpLibraryRevision,
  DeltaSyncAuxiliaryPayload,
  getActiveLibraryNamespace,
  getCoreDb,
  getVideoDb,
  PlaybackDeltaUpdate,
  TrackRow,
} from '../db';
import { emitRendererEvent } from '../runtimeBus';
import {
  resolveEffectiveRemoteServerToken,
  resolveEffectiveRemoteServerUrl,
} from '../settings';
import { logger } from '../logger';

/**
 * Remote rTunes-Server provider (Docker companion API & desktop cache delta sync).
 */
export interface RemoteServerStatus {
  mode: 'docker_server';
  enabled: boolean;
  serverUrl: string;
  connected: boolean;
  message: string;
}

export interface RemoteDeltaSyncResult {
  ok: boolean;
  previousRev: number;
  currentRev: number;
  upsertedCount: number;
  deletedCount: number;
}

interface RemoteDeltaResponse {
  current_rev: number;
  server_db_id?: string;
  total_tracks?: number;
  upserted: TrackRow[];
  deleted_uids: string[];
  has_more: boolean;
  auxiliary?: DeltaSyncAuxiliaryPayload;
}

export interface RemoteDeltaSyncOptions {
  forceFull?: boolean;
  allowStandaloneNamespace?: boolean;
}

let activeSyncPromise: Promise<RemoteDeltaSyncResult> | null = null;
let pendingSyncRequest: {
  serverUrl?: string;
  authToken?: string;
  forceFull?: boolean;
  allowStandaloneNamespace?: boolean;
} | null = null;

function readSettingValue(db: ReturnType<typeof getCoreDb>, key: string): string {
  const row = db
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(key) as { value?: string } | undefined;
  return (row?.value || '').trim();
}

function writeSettingValue(db: ReturnType<typeof getCoreDb>, key: string, value: string): void {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).run(key, value);
}

function applyCoreAuxiliarySnapshot(
  db: ReturnType<typeof getCoreDb>,
  aux: DeltaSyncAuxiliaryPayload
): boolean {
  let changed = false;

  // 1. Subgenre affinity matrix
  if (Array.isArray(aux.subgenre_matrix)) {
    const upsertMatrix = db.prepare(
      `INSERT INTO subgenre_affinity_matrix (genre_x, genre_y, similarity, is_user_locked, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(genre_x, genre_y) DO UPDATE SET
         similarity = excluded.similarity,
         is_user_locked = excluded.is_user_locked,
         updated_at = excluded.updated_at`
    );
    const serverKeys = new Set<string>();
    for (const row of aux.subgenre_matrix) {
      serverKeys.add(`${row.genre_x}\0${row.genre_y}`);
      upsertMatrix.run(row.genre_x, row.genre_y, row.similarity, row.is_user_locked || 0, row.updated_at || 0);
    }
    const localRows = db
      .prepare('SELECT genre_x, genre_y FROM subgenre_affinity_matrix')
      .all() as { genre_x: string; genre_y: string }[];
    const delMatrix = db.prepare('DELETE FROM subgenre_affinity_matrix WHERE genre_x = ? AND genre_y = ?');
    for (const lr of localRows) {
      if (!serverKeys.has(`${lr.genre_x}\0${lr.genre_y}`)) {
        delMatrix.run(lr.genre_x, lr.genre_y);
        changed = true;
      }
    }
    if (aux.subgenre_matrix.length > 0) changed = true;
  }

  // 2. Playlists & playlist_tracks
  if (Array.isArray(aux.playlists)) {
    const findByRemoteId = db.prepare('SELECT id FROM playlists WHERE remote_playlist_id = ?');
    const findUnlinkedDefaultSmart = db.prepare(
      'SELECT id FROM playlists WHERE remote_playlist_id IS NULL AND is_smart = 1 AND name = ? LIMIT 1'
    );
    const insertPl = db.prepare(
      `INSERT INTO playlists (
         remote_playlist_id, name, is_smart, media_type, smart_rules_json,
         track_limit, limit_type, limit_value, selection_method, keep_cached,
         is_shared, ai_prompt, ai_mode, egenius_mode, egenius_scene_threshold, last_regenerated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const updatePl = db.prepare(
      `UPDATE playlists SET
         remote_playlist_id = ?,
         name = ?,
         is_smart = ?,
         media_type = ?,
         smart_rules_json = ?,
         track_limit = ?,
         limit_type = ?,
         limit_value = ?,
         selection_method = ?,
         keep_cached = ?,
         is_shared = ?,
         ai_prompt = ?,
         ai_mode = ?,
         egenius_mode = ?,
         egenius_scene_threshold = ?,
         last_regenerated_at = ?
       WHERE id = ?`
    );
    const clearPlTracks = db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ?');
    const findTrackByUid = db.prepare('SELECT id FROM tracks WHERE track_uid = ?');
    const insertPlTrack = db.prepare(
      'INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?)'
    );

    const seenRemoteIds = new Set<number>();
    for (const pl of aux.playlists) {
      seenRemoteIds.add(pl.id);
      const existingByRemote = findByRemoteId.get(pl.id) as { id: number } | undefined;
      const existingFallback =
        !existingByRemote && pl.is_smart
          ? (findUnlinkedDefaultSmart.get(pl.name) as { id: number } | undefined)
          : undefined;
      let localId = existingByRemote?.id ?? existingFallback?.id;
      const params = [
        pl.id,
        pl.name,
        pl.is_smart ? 1 : 0,
        pl.media_type || 'music',
        pl.smart_rules_json ?? null,
        pl.track_limit ?? null,
        pl.limit_type || 'tracks',
        pl.limit_value ?? null,
        pl.selection_method || 'popularity_desc',
        pl.keep_cached ? 1 : 0,
        pl.is_shared ? 1 : 0,
        pl.ai_prompt ?? null,
        pl.ai_mode ?? null,
        pl.egenius_mode ?? null,
        pl.egenius_scene_threshold ?? 0.55,
        pl.last_regenerated_at ?? null,
      ];
      if (localId !== undefined) {
        updatePl.run(...params, localId);
      } else {
        const res = insertPl.run(...params);
        localId = Number(res.lastInsertRowid);
      }

      if (!pl.is_smart) {
        clearPlTracks.run(localId);
        const uids = Array.isArray(pl.track_uids) ? pl.track_uids : [];
        let pos = 0;
        for (const uid of uids) {
          const t = findTrackByUid.get(uid) as { id: number } | undefined;
          if (t) {
            insertPlTrack.run(localId, t.id, pos++);
          }
        }
      }
      changed = true;
    }

    const localRemotePls = db
      .prepare('SELECT id, remote_playlist_id FROM playlists WHERE remote_playlist_id IS NOT NULL')
      .all() as { id: number; remote_playlist_id: number }[];
    const delPl = db.prepare('DELETE FROM playlists WHERE id = ?');
    for (const lp of localRemotePls) {
      if (!seenRemoteIds.has(lp.remote_playlist_id)) {
        delPl.run(lp.id);
        changed = true;
      }
    }
  }

  return changed;
}

function applyVideoAuxiliarySnapshot(aux: DeltaSyncAuxiliaryPayload): boolean {
  const videoDb = getVideoDb();
  let changed = false;

  const tx = videoDb.transaction(() => {
    // 1. Videos
    if (Array.isArray(aux.videos)) {
      const upsertVideo = videoDb.prepare(
        `INSERT INTO videos (
           remote_nfs_path, title, type, artist, show_name, season, episode, year,
           tmdb_id, tvdb_id, imdb_id, radarr_id, sonarr_id,
           poster_path, watched, view_offset_ms, duration, width, height, file_size, format
         ) VALUES (
           @remote_nfs_path, @title, COALESCE(@type, 'movie'), @artist, @show_name, @season, @episode, @year,
           @tmdb_id, @tvdb_id, @imdb_id, @radarr_id, @sonarr_id,
           @poster_path, COALESCE(@watched, 0), COALESCE(@view_offset_ms, 0), COALESCE(@duration, 0),
           @width, @height, COALESCE(@file_size, 0), COALESCE(@format, '')
         )
         ON CONFLICT(remote_nfs_path) DO UPDATE SET
           title = excluded.title,
           type = excluded.type,
           artist = excluded.artist,
           show_name = excluded.show_name,
           season = excluded.season,
           episode = excluded.episode,
           year = excluded.year,
           tmdb_id = excluded.tmdb_id,
           tvdb_id = excluded.tvdb_id,
           imdb_id = excluded.imdb_id,
           radarr_id = excluded.radarr_id,
           sonarr_id = excluded.sonarr_id,
           poster_path = excluded.poster_path,
           watched = excluded.watched,
           view_offset_ms = excluded.view_offset_ms,
           duration = excluded.duration,
           width = excluded.width,
           height = excluded.height,
           file_size = excluded.file_size,
           format = excluded.format`
      );
      const seenPaths = new Set<string>();
      for (const v of aux.videos) {
        if (!v.remote_nfs_path) continue;
        seenPaths.add(v.remote_nfs_path);
        upsertVideo.run({
          ...v,
          artist: v.artist ?? null,
          show_name: v.show_name ?? null,
          season: v.season ?? null,
          episode: v.episode ?? null,
          year: v.year ?? null,
          tmdb_id: v.tmdb_id ?? null,
          tvdb_id: v.tvdb_id ?? null,
          imdb_id: v.imdb_id ?? null,
          radarr_id: v.radarr_id ?? null,
          sonarr_id: v.sonarr_id ?? null,
          poster_path: v.poster_path ?? null,
          view_offset_ms: v.view_offset_ms ?? 0,
          width: v.width ?? null,
          height: v.height ?? null,
        });
      }
      const existing = videoDb.prepare('SELECT id, remote_nfs_path FROM videos').all() as {
        id: number;
        remote_nfs_path: string;
      }[];
      const delVid = videoDb.prepare('DELETE FROM videos WHERE id = ?');
      for (const row of existing) {
        if (!seenPaths.has(row.remote_nfs_path)) {
          delVid.run(row.id);
          changed = true;
        }
      }
      if (aux.videos.length > 0) changed = true;
    }

    // 2. TV Episodes (rebuilt from mapped video_id)
    if (Array.isArray(aux.tv_episodes)) {
      const findVidId = videoDb.prepare('SELECT id FROM videos WHERE remote_nfs_path = ?');
      const clearTv = videoDb.prepare('DELETE FROM tv_episodes');
      const insTv = videoDb.prepare(
        `INSERT INTO tv_episodes (video_id, show_name, season, episode, title, tvdb_id, air_date)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );
      clearTv.run();
      for (const ep of aux.tv_episodes) {
        const vid = findVidId.get(ep.video_remote_nfs_path) as { id: number } | undefined;
        if (!vid) continue;
        insTv.run(
          vid.id,
          ep.show_name,
          ep.season ?? 1,
          ep.episode ?? 1,
          ep.title,
          ep.tvdb_id ?? null,
          ep.air_date ?? null
        );
      }
      if (aux.tv_episodes.length > 0) changed = true;
    }

    // 3. Books
    if (Array.isArray(aux.books)) {
      const upsertBook = videoDb.prepare(
        `INSERT INTO books (remote_nfs_path, title, author, series, year, format, file_size, cover_path, chaptarr_id)
         VALUES (@remote_nfs_path, @title, COALESCE(@author, 'Unknown Author'), @series, @year, COALESCE(@format, 'EPUB'), COALESCE(@file_size, 0), @cover_path, @chaptarr_id)
         ON CONFLICT(remote_nfs_path) DO UPDATE SET
           title = excluded.title,
           author = excluded.author,
           series = excluded.series,
           year = excluded.year,
           format = excluded.format,
           file_size = excluded.file_size,
           cover_path = excluded.cover_path,
           chaptarr_id = excluded.chaptarr_id`
      );
      const seen = new Set<string>();
      for (const b of aux.books) {
        if (!b.remote_nfs_path) continue;
        seen.add(b.remote_nfs_path);
        upsertBook.run({
          ...b,
          series: b.series ?? null,
          year: b.year ?? null,
          cover_path: b.cover_path ?? null,
          chaptarr_id: b.chaptarr_id ?? null,
        });
      }
      const existing = videoDb.prepare('SELECT id, remote_nfs_path FROM books').all() as {
        id: number;
        remote_nfs_path: string;
      }[];
      const del = videoDb.prepare('DELETE FROM books WHERE id = ?');
      for (const row of existing) {
        if (!seen.has(row.remote_nfs_path)) {
          del.run(row.id);
          changed = true;
        }
      }
      if (aux.books.length > 0) changed = true;
    }

    // 4. Audiobooks
    if (Array.isArray(aux.audiobooks)) {
      const upsertAb = videoDb.prepare(
        `INSERT INTO audiobooks (
           remote_nfs_path, title, author, narrator, duration, current_time_sec,
           is_finished, resume_position_ms, chapters_json, format, file_size, cover_path, abs_item_id
         ) VALUES (
           @remote_nfs_path, @title, COALESCE(@author, 'Unknown Author'), @narrator, COALESCE(@duration, 0),
           COALESCE(@current_time_sec, 0), COALESCE(@is_finished, 0), COALESCE(@resume_position_ms, 0),
           @chapters_json, COALESCE(@format, 'M4B'), COALESCE(@file_size, 0), @cover_path, @abs_item_id
         )
         ON CONFLICT(remote_nfs_path) DO UPDATE SET
           title = excluded.title,
           author = excluded.author,
           narrator = excluded.narrator,
           duration = excluded.duration,
           current_time_sec = excluded.current_time_sec,
           is_finished = excluded.is_finished,
           resume_position_ms = excluded.resume_position_ms,
           chapters_json = excluded.chapters_json,
           format = excluded.format,
           file_size = excluded.file_size,
           cover_path = excluded.cover_path,
           abs_item_id = excluded.abs_item_id`
      );
      const seen = new Set<string>();
      for (const ab of aux.audiobooks) {
        if (!ab.remote_nfs_path) continue;
        seen.add(ab.remote_nfs_path);
        upsertAb.run({
          ...ab,
          narrator: ab.narrator ?? null,
          current_time_sec: ab.current_time_sec ?? 0,
          is_finished: ab.is_finished ?? 0,
          resume_position_ms: ab.resume_position_ms ?? 0,
          chapters_json: ab.chapters_json ?? null,
          cover_path: ab.cover_path ?? null,
          abs_item_id: ab.abs_item_id ?? null,
        });
      }
      const existing = videoDb.prepare('SELECT id, remote_nfs_path FROM audiobooks').all() as {
        id: number;
        remote_nfs_path: string;
      }[];
      const del = videoDb.prepare('DELETE FROM audiobooks WHERE id = ?');
      for (const row of existing) {
        if (!seen.has(row.remote_nfs_path)) {
          del.run(row.id);
          changed = true;
        }
      }
      if (aux.audiobooks.length > 0) changed = true;
    }

    // 5. Photos
    if (Array.isArray(aux.photos)) {
      const upsertPh = videoDb.prepare(
        `INSERT INTO photos (remote_nfs_path, album_name, title, width, height, file_size, immich_asset_id, taken_at)
         VALUES (@remote_nfs_path, COALESCE(@album_name, 'Library'), @title, @width, @height, COALESCE(@file_size, 0), @immich_asset_id, @taken_at)
         ON CONFLICT(remote_nfs_path) DO UPDATE SET
           album_name = excluded.album_name,
           title = excluded.title,
           width = excluded.width,
           height = excluded.height,
           file_size = excluded.file_size,
           immich_asset_id = excluded.immich_asset_id,
           taken_at = excluded.taken_at`
      );
      const seen = new Set<string>();
      for (const ph of aux.photos) {
        if (!ph.remote_nfs_path) continue;
        seen.add(ph.remote_nfs_path);
        upsertPh.run({
          ...ph,
          width: ph.width ?? null,
          height: ph.height ?? null,
          immich_asset_id: ph.immich_asset_id ?? null,
          taken_at: ph.taken_at ?? null,
        });
      }
      const existing = videoDb.prepare('SELECT id, remote_nfs_path FROM photos').all() as {
        id: number;
        remote_nfs_path: string;
      }[];
      const del = videoDb.prepare('DELETE FROM photos WHERE id = ?');
      for (const row of existing) {
        if (!seen.has(row.remote_nfs_path)) {
          del.run(row.id);
          changed = true;
        }
      }
      if (aux.photos.length > 0) changed = true;
    }
  });
  tx();

  return changed;
}

async function runSyncDeltaInternal(
  serverUrl?: string,
  authToken?: string,
  options?: RemoteDeltaSyncOptions
): Promise<RemoteDeltaSyncResult> {
  const startMs = Date.now();
  const base = resolveEffectiveRemoteServerUrl(serverUrl);
  if (!base) {
    throw new Error('No remote rTunes-Server URL configured.');
  }
  const activeNamespace = getActiveLibraryNamespace();
  if (activeNamespace.kind === 'standalone' && !options?.allowStandaloneNamespace) {
    logger.warn(
      'SYSTEM',
      'Remote delta sync invoked while active library namespace is standalone; switch to an isolated remote mirror namespace to avoid polluting standalone data.',
      {
        serverUrl: base,
        activeNamespaceKind: activeNamespace.kind,
      },
      undefined,
      'sync'
    );
  }
  const token = resolveEffectiveRemoteServerToken(authToken);
  const authHeaders: Record<string, string> = token
    ? { Authorization: `Bearer ${token}` }
    : {};
  const db = getCoreDb();
  let touchedSyncFlag = false;

  const previousRev = Number(readSettingValue(db, 'remote_sync_rev')) || 0;
  const savedServerUrl = readSettingValue(db, 'remote_sync_server_url');
  const savedDbId = readSettingValue(db, 'remote_sync_db_id');

  const setSyncFlagStmt = db.prepare(
    `INSERT INTO settings (key, value, updated_at)
     VALUES ('sync_applying_remote', ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  );
  const rekeyByPathStmt = db.prepare(
    `UPDATE tracks
     SET track_uid = ?
     WHERE remote_nfs_path = ?
       AND (track_uid IS NULL OR track_uid != ?)
       AND NOT EXISTS (SELECT 1 FROM tracks WHERE track_uid = ?)`
  );
  const deletePathConflictStmt = db.prepare(
    `DELETE FROM tracks
     WHERE remote_nfs_path = ?
       AND (track_uid IS NULL OR track_uid != ?)`
  );

  const upsertTrack = db.prepare(`
    INSERT INTO tracks (
      track_uid, sync_rev, remote_nfs_path, alternate_paths,
      title, artist, album, genre, year, track_num, disc_num,
      duration, bitrate, file_size, format, cover_art_path, lrc_path,
      mbid_recording, mbid_artist, mbid_release, mbid_release_group,
      isrc, lastfm_id, deezer_id, theaudiodb_id, lidarr_id,
      global_listen_count, lb_unique_listeners, lastfm_plays, audiodb_plays, audiodb_listeners, combined_global_plays,
      popularity_updated_at, artist_top_track_plays, artist_total_plays, artist_median_listen_count,
      artist_relative_popularity_score, artist_rarity_multiplier, discovery_score,
      sonic_dna, sonic_zorder, sonic_features_json, csls_r_k, sonic_analyzed_at,
      local_star_rating, is_loved, play_count, last_played, date_added,
      metadata_loaded, exclude_from_smart_playlists
    ) VALUES (
      @track_uid, COALESCE(@sync_rev, 0), @remote_nfs_path, COALESCE(@alternate_paths, '[]'),
      @title, @artist, @album, COALESCE(@genre, ''), @year, @track_num, @disc_num,
      COALESCE(@duration, 0), COALESCE(@bitrate, 0), COALESCE(@file_size, 0), COALESCE(@format, ''),
      @cover_art_path, @lrc_path,
      @mbid_recording, @mbid_artist, @mbid_release, @mbid_release_group,
      @isrc, @lastfm_id, @deezer_id, @theaudiodb_id, @lidarr_id,
      COALESCE(@global_listen_count, 0), COALESCE(@lb_unique_listeners, 0), COALESCE(@lastfm_plays, 0),
      COALESCE(@audiodb_plays, 0), COALESCE(@audiodb_listeners, 0), COALESCE(@combined_global_plays, 0),
      COALESCE(@popularity_updated_at, 0), COALESCE(@artist_top_track_plays, 0), COALESCE(@artist_total_plays, 0), COALESCE(@artist_median_listen_count, 0),
      COALESCE(@artist_relative_popularity_score, 0), COALESCE(@artist_rarity_multiplier, 1.0),
      COALESCE(@discovery_score, 0),
      COALESCE(@sonic_dna, ''), @sonic_zorder, COALESCE(@sonic_features_json, ''), COALESCE(@csls_r_k, 0), @sonic_analyzed_at,
      COALESCE(@local_star_rating, 0), COALESCE(@is_loved, 0), COALESCE(@play_count, 0),
      @last_played, COALESCE(NULLIF(@date_added, ''), datetime('now')),
      COALESCE(@metadata_loaded, 0), COALESCE(@exclude_from_smart_playlists, 0)
    )
    ON CONFLICT(track_uid) WHERE track_uid IS NOT NULL DO UPDATE SET
      sync_rev = excluded.sync_rev,
      remote_nfs_path = excluded.remote_nfs_path,
      alternate_paths = excluded.alternate_paths,
      title = excluded.title,
      artist = excluded.artist,
      album = excluded.album,
      genre = excluded.genre,
      year = excluded.year,
      track_num = excluded.track_num,
      disc_num = excluded.disc_num,
      duration = excluded.duration,
      bitrate = excluded.bitrate,
      file_size = excluded.file_size,
      format = excluded.format,
      cover_art_path = excluded.cover_art_path,
      lrc_path = excluded.lrc_path,
      mbid_recording = excluded.mbid_recording,
      mbid_artist = excluded.mbid_artist,
      mbid_release = excluded.mbid_release,
      mbid_release_group = excluded.mbid_release_group,
      isrc = excluded.isrc,
      lastfm_id = excluded.lastfm_id,
      deezer_id = excluded.deezer_id,
      theaudiodb_id = excluded.theaudiodb_id,
      lidarr_id = excluded.lidarr_id,
      global_listen_count = excluded.global_listen_count,
      lb_unique_listeners = excluded.lb_unique_listeners,
      lastfm_plays = excluded.lastfm_plays,
      audiodb_plays = excluded.audiodb_plays,
      audiodb_listeners = excluded.audiodb_listeners,
      combined_global_plays = excluded.combined_global_plays,
      popularity_updated_at = excluded.popularity_updated_at,
      artist_top_track_plays = excluded.artist_top_track_plays,
      artist_total_plays = excluded.artist_total_plays,
      artist_median_listen_count = excluded.artist_median_listen_count,
      artist_relative_popularity_score = excluded.artist_relative_popularity_score,
      artist_rarity_multiplier = excluded.artist_rarity_multiplier,
      discovery_score = excluded.discovery_score,
      sonic_dna = excluded.sonic_dna,
      sonic_zorder = excluded.sonic_zorder,
      sonic_features_json = excluded.sonic_features_json,
      csls_r_k = excluded.csls_r_k,
      sonic_analyzed_at = excluded.sonic_analyzed_at,
      local_star_rating = excluded.local_star_rating,
      is_loved = excluded.is_loved,
      play_count = MAX(COALESCE(tracks.play_count, 0), COALESCE(excluded.play_count, 0)),
      last_played = COALESCE(excluded.last_played, tracks.last_played),
      date_added = COALESCE(NULLIF(excluded.date_added, ''), tracks.date_added),
      metadata_loaded = excluded.metadata_loaded,
      exclude_from_smart_playlists = excluded.exclude_from_smart_playlists
  `);
  const deleteByUid = db.prepare('DELETE FROM tracks WHERE track_uid = ?');
  const deleteById = db.prepare('DELETE FROM tracks WHERE id = ?');

  let isFullReconcile =
    Boolean(options?.forceFull) ||
    (Boolean(savedServerUrl) && savedServerUrl !== base);
  let autoRetriedDrift = false;
  let upsertedCount = 0;
  let deletedCount = 0;
  let auxChanged = false;
  let latestRev = isFullReconcile ? 0 : previousRev;
  let serverDbId = savedDbId || '';

  const runLoop = async (): Promise<{
    serverTotalTracks?: number;
    lastAuxiliary?: DeltaSyncAuxiliaryPayload;
    seenServerUids: Set<string>;
  }> => {
    let sinceRev = isFullReconcile ? 0 : previousRev;
    latestRev = sinceRev;
    const seenServerUids = new Set<string>();
    let hasMore = true;
    let isFirstPage = true;
    let lastProgressEmitAt = 0;
    let serverTotalTracks: number | undefined;
    let lastAuxiliary: DeltaSyncAuxiliaryPayload | undefined;

    while (hasMore) {
      const res = await fetch(`${base}/api/sync/delta?since_rev=${sinceRev}&limit=2000&aux=1`, {
        headers: authHeaders,
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          logger.warn(
            'SYSTEM',
            `Remote delta sync rejected with HTTP ${res.status}; aborting without mutating local database.`,
            {
              serverUrl: base,
              status: res.status,
              activeNamespaceKind: activeNamespace.kind,
              sinceRev,
            },
            undefined,
            'sync'
          );
          if (res.status === 401) {
            const err = new Error(
              'Delta sync failed (HTTP 401: remote server authentication required — run "cli client login" or sign in).'
            ) as Error & { status?: number; code?: string };
            err.status = 401;
            err.code = 'AUTH_REQUIRED';
            throw err;
          }
        }
        throw new Error(`Delta sync failed (HTTP ${res.status})`);
      }
      const batch = (await res.json()) as RemoteDeltaResponse;
      if (batch.server_db_id) {
        serverDbId = batch.server_db_id;
      }
      if (typeof batch.total_tracks === 'number') {
        serverTotalTracks = batch.total_tracks;
      }

      // Detect server DB reset / rebuild or host change on first incremental page
      if (
        !isFullReconcile &&
        isFirstPage &&
        ((batch.server_db_id && savedDbId && batch.server_db_id !== savedDbId) ||
          (typeof batch.current_rev === 'number' && batch.current_rev < previousRev))
      ) {
        logger.info('SYSTEM', 'Server DB reset or switched; escalating to full mirror reconciliation.', {
          previousRev,
          serverCurrentRev: batch.current_rev,
          savedDbId,
          serverDbId: batch.server_db_id,
        });
        isFullReconcile = true;
        sinceRev = 0;
        latestRev = 0;
        isFirstPage = false;
        continue;
      }
      isFirstPage = false;
      latestRev = Math.max(latestRev, batch.current_rev || 0);

      let batchMaxRev = sinceRev;
      const applyTx = db.transaction(() => {
        touchedSyncFlag = true;
        setSyncFlagStmt.run('1');
        try {
          for (const t of batch.upserted || []) {
            if (!t.track_uid || !t.remote_nfs_path) continue;
            if (isFullReconcile) {
              seenServerUids.add(t.track_uid);
            }
            const rowParams = {
              ...t,
              track_uid: t.track_uid,
              sync_rev: t.sync_rev ?? 0,
              alternate_paths: t.alternate_paths ?? '[]',
              year: t.year ?? null,
              track_num: t.track_num ?? null,
              disc_num: t.disc_num ?? null,
              cover_art_path: t.cover_art_path ?? null,
              lrc_path: t.lrc_path ?? null,
              mbid_recording: t.mbid_recording ?? null,
              mbid_artist: t.mbid_artist ?? null,
              mbid_release: t.mbid_release ?? null,
              mbid_release_group: t.mbid_release_group ?? null,
              isrc: t.isrc ?? null,
              lastfm_id: t.lastfm_id ?? null,
              deezer_id: t.deezer_id ?? null,
              theaudiodb_id: t.theaudiodb_id ?? null,
              lidarr_id: t.lidarr_id ?? null,
              lastfm_plays: t.lastfm_plays ?? 0,
              audiodb_plays: t.audiodb_plays ?? 0,
              lb_unique_listeners: t.lb_unique_listeners ?? 0,
              audiodb_listeners: t.audiodb_listeners ?? 0,
              artist_top_track_plays: t.artist_top_track_plays ?? 0,
              artist_total_plays: t.artist_total_plays ?? 0,
              combined_global_plays: t.combined_global_plays ?? 0,
              popularity_updated_at: t.popularity_updated_at ?? 0,
              artist_rarity_multiplier: t.artist_rarity_multiplier ?? 1.0,
              discovery_score: t.discovery_score ?? 0,
              sonic_dna: t.sonic_dna ?? '',
              sonic_zorder: t.sonic_zorder ?? null,
              sonic_features_json: t.sonic_features_json ?? '',
              csls_r_k: t.csls_r_k ?? 0,
              sonic_analyzed_at: t.sonic_analyzed_at ?? null,
              last_played: t.last_played ?? null,
              date_added: t.date_added ?? null,
              metadata_loaded: t.metadata_loaded ?? 0,
              exclude_from_smart_playlists: t.exclude_from_smart_playlists ?? 0,
            };
            try {
              upsertTrack.run(rowParams);
            } catch (err) {
              if (!String(err).includes('UNIQUE constraint failed')) {
                throw err;
              }
              rekeyByPathStmt.run(t.track_uid, t.remote_nfs_path, t.track_uid, t.track_uid);
              deletePathConflictStmt.run(t.remote_nfs_path, t.track_uid);
              upsertTrack.run(rowParams);
            }
            upsertedCount++;
            if ((t.sync_rev || 0) > batchMaxRev) {
              batchMaxRev = t.sync_rev || 0;
            }
          }
          for (const uid of batch.deleted_uids || []) {
            const info = deleteByUid.run(uid);
            deletedCount += info.changes;
          }
        } finally {
          setSyncFlagStmt.run('0');
        }
      });
      applyTx();

      if (batch.auxiliary) {
        lastAuxiliary = batch.auxiliary;
      }

      const rawHasMore = Boolean(batch.has_more);
      if (rawHasMore && batchMaxRev <= sinceRev) {
        logger.warn('SYSTEM', 'Remote delta page did not advance sync_rev; stopping pagination.', {
          sinceRev,
          batchMaxRev,
          upsertedInPage: batch.upserted?.length || 0,
        });
      }
      hasMore = rawHasMore && batchMaxRev > sinceRev;
      sinceRev = hasMore ? batchMaxRev : latestRev;

      if (!isFullReconcile) {
        writeSettingValue(db, 'remote_sync_rev', String(hasMore ? sinceRev : latestRev));
      }

      const now = Date.now();
      if (!hasMore || now - lastProgressEmitAt >= 250) {
        lastProgressEmitAt = now;
        emitRendererEvent('indexer:progress', {
          running: true,
          phase: 'remote_sync',
          processed: upsertedCount,
          total: typeof serverTotalTracks === 'number' ? serverTotalTracks : upsertedCount,
          currentFile: `${isFullReconcile ? 'Reconciling' : 'Syncing'} (${upsertedCount.toLocaleString()} tracks) — Rev ${sinceRev}`,
          audioAdded: upsertedCount,
          videoAdded: 0,
        });
      }

      if (hasMore) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }

    return { serverTotalTracks, lastAuxiliary, seenServerUids };
  };

  try {
    emitRendererEvent('indexer:progress', {
      running: true,
      phase: 'remote_sync',
      processed: 0,
      total: 0,
      currentFile: `Connecting to ${base}...`,
      audioAdded: 0,
      videoAdded: 0,
    });

    let outcome = await runLoop();

    if (!isFullReconcile && !autoRetriedDrift && typeof outcome.serverTotalTracks === 'number') {
      const localCountRow = db.prepare('SELECT COUNT(*) AS cnt FROM tracks').get() as { cnt: number };
      const localTrackCount = localCountRow?.cnt || 0;
      if (localTrackCount !== outcome.serverTotalTracks) {
        logger.info('SYSTEM', 'Detected client/server track count drift; running full mirror reconciliation.', {
          localTrackCount,
          serverTotalTracks: outcome.serverTotalTracks,
        });
        autoRetriedDrift = true;
        isFullReconcile = true;
        outcome = await runLoop();
      }
    }

    if (isFullReconcile && (outcome.seenServerUids.size > 0 || outcome.serverTotalTracks === 0)) {
      const pruneTx = db.transaction(() => {
        touchedSyncFlag = true;
        setSyncFlagStmt.run('1');
        try {
          const localRows = db
            .prepare('SELECT id, track_uid FROM tracks')
            .all() as { id: number; track_uid: string | null }[];
          for (const lr of localRows) {
            if (!lr.track_uid || !outcome.seenServerUids.has(lr.track_uid)) {
              const info = deleteById.run(lr.id);
              deletedCount += info.changes;
            }
          }
        } finally {
          setSyncFlagStmt.run('0');
        }
      });
      pruneTx();
    }

    if (outcome.lastAuxiliary) {
      const auxCoreTx = db.transaction(() => {
        touchedSyncFlag = true;
        setSyncFlagStmt.run('1');
        try {
          if (applyCoreAuxiliarySnapshot(db, outcome.lastAuxiliary!)) {
            auxChanged = true;
          }
        } finally {
          setSyncFlagStmt.run('0');
        }
      });
      auxCoreTx();
      if (applyVideoAuxiliarySnapshot(outcome.lastAuxiliary)) {
        auxChanged = true;
      }
    }

    writeSettingValue(db, 'remote_sync_rev', String(latestRev));
    writeSettingValue(db, 'remote_sync_server_url', base);
    if (serverDbId) {
      writeSettingValue(db, 'remote_sync_db_id', serverDbId);
    }

    if (upsertedCount > 0 || deletedCount > 0 || auxChanged) {
      bumpLibraryRevision();
      emitRendererEvent('library:updated', {
        current_rev: latestRev,
        source: 'remote-delta-applied',
      });
    }

    logger.info(
      'SYSTEM',
      `Synced remote ${isFullReconcile ? 'full mirror' : 'delta'} rev ${previousRev} -> ${latestRev}`,
      {
        serverUrl: base,
        upsertedCount,
        deletedCount,
        auxChanged,
        serverTotalTracks: outcome.serverTotalTracks,
      },
      Date.now() - startMs
    );

    return {
      ok: true,
      previousRev,
      currentRev: latestRev,
      upsertedCount,
      deletedCount,
    };
  } finally {
    if (touchedSyncFlag) {
      try {
        setSyncFlagStmt.run('0');
      } catch {
        // ignore
      }
    }
    emitRendererEvent('indexer:progress', {
      running: false,
      phase: 'idle',
      processed: 0,
      total: 0,
      currentFile: '',
      audioAdded: 0,
      videoAdded: 0,
    });
  }
}

export const remoteServerProvider = {
  mode: 'docker_server' as const,

  getStatus(isDev: boolean, serverUrl: string): RemoteServerStatus {
    if (!isDev) {
      return {
        mode: 'docker_server',
        enabled: false,
        serverUrl: '',
        connected: false,
        message: 'Coming soon — rTunes is currently focused on direct network shares, local media, and USB/MTP ePod syncing.',
      };
    }
    return {
      mode: 'docker_server',
      enabled: Boolean(serverUrl),
      serverUrl,
      connected: false,
      message: serverUrl
        ? `[DEV PREVIEW] Remote rTunes-Server endpoint configured: ${serverUrl}`
        : '[DEV PREVIEW] No rTunes-Server Companion URL configured.',
    };
  },

  /**
   * Pulls incremental track/playlist/video deltas from the configured remote rTunes-Server.
   * Warns if called while on the `standalone` namespace unless `options.allowStandaloneNamespace`
   * is true, and aborts without writing on HTTP 401/403 auth rejection.
   * @calledBy electron/main.ts, electron/rpc/library.ts, electron/rpc/settingsFields.ts, electron/cli/client.ts
   * @calls getActiveLibraryNamespace, getCoreDb, getVideoDb, bumpLibraryRevision, resolveEffectiveRemoteServerUrl, resolveEffectiveRemoteServerToken
   */
  async syncDeltaFromRemoteServer(
    serverUrl?: string,
    authToken?: string,
    options?: RemoteDeltaSyncOptions
  ): Promise<RemoteDeltaSyncResult> {
    if (activeSyncPromise) {
      pendingSyncRequest = {
        serverUrl: serverUrl ?? pendingSyncRequest?.serverUrl,
        authToken: authToken ?? pendingSyncRequest?.authToken,
        forceFull: Boolean(pendingSyncRequest?.forceFull || options?.forceFull),
        allowStandaloneNamespace: Boolean(
          pendingSyncRequest?.allowStandaloneNamespace || options?.allowStandaloneNamespace
        ),
      };
      return activeSyncPromise;
    }

    activeSyncPromise = (async () => {
      try {
        const result = await runSyncDeltaInternal(serverUrl, authToken, options);
        if (pendingSyncRequest) {
          const next = pendingSyncRequest;
          pendingSyncRequest = null;
          return await runSyncDeltaInternal(next.serverUrl, next.authToken, {
            forceFull: next.forceFull,
            allowStandaloneNamespace: next.allowStandaloneNamespace,
          });
        }
        return result;
      } finally {
        pendingSyncRequest = null;
        activeSyncPromise = null;
      }
    })();

    return activeSyncPromise;
  },

  async pushPlaybackToRemoteServer(
    serverUrl: string,
    updates: PlaybackDeltaUpdate[],
    authToken?: string
  ): Promise<{ ok: boolean; current_rev: number; applied: number }> {
    const base = resolveEffectiveRemoteServerUrl(serverUrl);
    const token = resolveEffectiveRemoteServerToken(authToken);
    const res = await fetch(`${base}/api/sync/playback`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ updates }),
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        logger.warn(
          'SYSTEM',
          `Remote playback sync rejected with HTTP ${res.status}.`,
          { serverUrl: base, status: res.status, updateCount: updates.length },
          undefined,
          'sync'
        );
        if (res.status === 401) {
          const err = new Error(
            'Playback sync failed (HTTP 401: remote server authentication required — run "cli client login" or sign in).'
          ) as Error & { status?: number; code?: string };
          err.status = 401;
          err.code = 'AUTH_REQUIRED';
          throw err;
        }
      }
      throw new Error(`Playback sync failed (HTTP ${res.status})`);
    }
    return (await res.json()) as { ok: boolean; current_rev: number; applied: number };
  },
};
