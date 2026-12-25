import {
  bumpLibraryRevision,
  DeltaSyncAuxiliaryPayload,
  getActiveLibraryNamespace,
  getCoreDb,
  getVideoDb,
  PlaybackDeltaUpdate,
  switchActiveLibraryNamespace,
  TrackRow,
} from '../db';
import { emitRendererEvent } from '../runtimeBus';
import {
  getSettings,
  normalizeConfiguredServerUrl,
  resolveEffectiveRemoteServerToken,
  resolveEffectiveRemoteServerUrl,
  saveSettings,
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
  /**
   * @deprecated Ignored for write safety per SPEC-004 / BUG-013.
   * Remote delta sync never writes into the Standalone namespace.
   */
  allowStandaloneNamespace?: boolean;
}

export interface RemoteSessionVerifyResult {
  ok: boolean;
  authenticated: boolean;
  status: number;
  serverUrl: string;
  user?: {
    id?: number | null;
    username?: string;
    displayName?: string;
    [key: string]: unknown;
  } | null;
  username?: string;
  displayName?: string;
  roles?: unknown[];
  isGuest?: boolean;
  isSuperAdmin?: boolean;
  authSource?: string;
  permissions?: Record<string, unknown>;
  error?: string;
}

interface NamespaceCheckResult {
  ok: boolean;
  activeNamespace: ReturnType<typeof getActiveLibraryNamespace>;
  reason?: 'active_namespace_standalone' | 'server_url_mismatch' | 'user_id_mismatch';
}

let activeSyncPromise: Promise<RemoteDeltaSyncResult> | null = null;
let activeSyncAbortController: AbortController | null = null;
let activeSyncGeneration = 0;
let activeSyncTarget: { serverUrl: string; userId: number | null } | null = null;
let pendingSyncRequest: {
  serverUrl?: string;
  authToken?: string;
  forceFull?: boolean;
  allowStandaloneNamespace?: boolean;
} | null = null;

/**
 * Cancels any in-flight remote delta sync immediately by aborting its fetch
 * signal and advancing the internal generation token.
 * @param reason Optional diagnostic reason logged under `SYSTEM [sync]`.
 */
export function cancelActiveRemoteSync(reason?: string): void {
  const cancelReason = reason || 'cancelled';
  activeSyncGeneration++;
  pendingSyncRequest = null;
  if (activeSyncAbortController) {
    logger.info(
      'SYSTEM',
      `Cancelling active remote delta sync (${cancelReason}).`,
      {
        reason: cancelReason,
        generation: activeSyncGeneration,
        ...(activeSyncTarget
          ? {
              serverUrl: activeSyncTarget.serverUrl,
              userId: activeSyncTarget.userId,
            }
          : {}),
      },
      undefined,
      'sync'
    );
    activeSyncAbortController.abort(new Error(`Remote sync cancelled: ${cancelReason}`));
    activeSyncAbortController = null;
  }
  activeSyncTarget = null;
}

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

/**
 * Verifies that the active SQLite library namespace is an isolated `remote` mirror
 * matching `targetServerUrl` (and optional `expectedUserId`) before any mirror write.
 * @param targetServerUrl Normalized or raw remote rTunes-Server URL being synced.
 * @param expectedUserId Optional user ID captured at sync start to block cross-user writes mid-flight.
 * @returns Match status, snapshot of active namespace, and failure reason when mismatched.
 * @calledBy assertRemoteMirrorNamespace, runSyncDeltaInternal
 * @calls getActiveLibraryNamespace, normalizeConfiguredServerUrl
 */
function checkRemoteMirrorNamespace(
  targetServerUrl: string,
  expectedUserId?: number | null
): NamespaceCheckResult {
  const activeNamespace = getActiveLibraryNamespace();
  if (activeNamespace.kind !== 'remote') {
    return {
      ok: false,
      activeNamespace,
      reason: 'active_namespace_standalone',
    };
  }
  const normalizedActive = normalizeConfiguredServerUrl(activeNamespace.serverUrl);
  const normalizedTarget = normalizeConfiguredServerUrl(targetServerUrl);
  if (!normalizedActive || !normalizedTarget || normalizedActive !== normalizedTarget) {
    return {
      ok: false,
      activeNamespace,
      reason: 'server_url_mismatch',
    };
  }
  if (expectedUserId !== undefined && activeNamespace.userId !== expectedUserId) {
    return {
      ok: false,
      activeNamespace,
      reason: 'user_id_mismatch',
    };
  }
  return { ok: true, activeNamespace };
}

/**
 * Logs a structured `SYSTEM [sync]` warning when a remote mirror write is aborted
 * due to standalone or mismatched namespace isolation.
 * @param action Internal sync step that was aborted.
 * @param targetServerUrl Remote server URL targeted by the aborted operation.
 * @param check Result returned by `checkRemoteMirrorNamespace`.
 * @param expectedUserId Optional user ID expected by the in-flight sync.
 * @returns void
 * @calledBy assertRemoteMirrorNamespace, runSyncDeltaInternal
 * @calls logger.warn, normalizeConfiguredServerUrl
 */
function warnNamespaceAbort(
  action: string,
  targetServerUrl: string,
  check: NamespaceCheckResult,
  expectedUserId?: number | null
): void {
  logger.warn(
    'SYSTEM',
    `Aborting remote mirror operation (${action}): active library namespace is ${check.activeNamespace.kind} (${check.reason || 'mismatch'}); refusing to pollute Standalone or mismatched databases.`,
    {
      action,
      serverUrl: normalizeConfiguredServerUrl(targetServerUrl) || targetServerUrl,
      activeNamespaceKind: check.activeNamespace.kind,
      reason: check.reason,
      ...(check.activeNamespace.kind === 'remote'
        ? {
            activeNamespaceServerUrl: normalizeConfiguredServerUrl(check.activeNamespace.serverUrl),
            activeUserId: check.activeNamespace.userId,
          }
        : {}),
      ...(expectedUserId !== undefined ? { expectedUserId } : {}),
    },
    undefined,
    'sync'
  );
}

/**
 * Checks that the active namespace matches the target remote mirror and logs a warning if aborted.
 * @param action Internal sync step label for diagnostic logs.
 * @param targetServerUrl Target remote rTunes-Server URL.
 * @param expectedUserId Optional user ID captured at sync start.
 * @returns `true` if mirror writes are permitted, `false` if they must be aborted immediately.
 * @calledBy applyCoreAuxiliarySnapshot, applyVideoAuxiliarySnapshot, runSyncDeltaInternal
 * @calls checkRemoteMirrorNamespace, warnNamespaceAbort
 */
function assertRemoteMirrorNamespace(
  action: string,
  targetServerUrl: string,
  expectedUserId?: number | null
): boolean {
  const check = checkRemoteMirrorNamespace(targetServerUrl, expectedUserId);
  if (!check.ok) {
    warnNamespaceAbort(action, targetServerUrl, check, expectedUserId);
    return false;
  }
  return true;
}

/**
 * Handles an HTTP 401 (expired or revoked session) from a remote rTunes-Server endpoint per SPEC-004:
 * switches the active DB namespace back to `'standalone'` first (so `clientSource === 'local'`
 * is never observed while `coreDbInstance` still points at a remote mirror), then purges
 * `remoteServerToken`, preserves normalized `dockerServerUrl`, sets `clientSource: 'local'`,
 * logs a structured warning without secrets, and emits `auth:sessionExpired` (plus `library:updated`
 * if the active namespace actually switched).
 * @param serverUrl Remote server URL that returned HTTP 401.
 * @param endpoint Remote endpoint path (e.g. `/api/sync/delta`, `/api/sync/playback`, `/api/auth/me`).
 * @param status HTTP status code (401).
 * @param explicitAuthToken Optional caller-supplied token override (skips purging if it differs from stored token).
 * @returns `true` if the stored local remote session was purged and reset to standalone.
 * @calledBy runSyncDeltaInternal, remoteServerProvider.pushPlaybackToRemoteServer, remoteServerProvider.verifyRemoteSession
 * @calls getSettings, normalizeConfiguredServerUrl, getActiveLibraryNamespace, switchActiveLibraryNamespace, saveSettings, bumpLibraryRevision, emitRendererEvent, logger.warn, logger.error
 */
function handleRemoteSessionExpired(
  serverUrl: string,
  endpoint: string,
  status: number,
  explicitAuthToken?: string
): boolean {
  const base = normalizeConfiguredServerUrl(serverUrl);
  const storedSettings = getSettings();
  const configuredUrl = normalizeConfiguredServerUrl(storedSettings.dockerServerUrl);
  const storedToken = (storedSettings.remoteServerToken || '').trim();
  const activeNs = getActiveLibraryNamespace();
  const matchesActiveNs =
    activeNs.kind === 'remote' && normalizeConfiguredServerUrl(activeNs.serverUrl) === base;
  const matchesConfiguredServer = !configuredUrl || configuredUrl === base;
  const trimmedExplicit = typeof explicitAuthToken === 'string' ? explicitAuthToken.trim() : '';
  const usesStoredToken = !trimmedExplicit || trimmedExplicit === storedToken;
  const shouldPurgeLocalSession =
    Boolean(base) && (matchesConfiguredServer || matchesActiveNs) && usesStoredToken;

  if (!shouldPurgeLocalSession) {
    logger.warn(
      'SYSTEM',
      `Remote request to ${endpoint} returned HTTP ${status}; skipping local session purge because target or token does not match the active remote session.`,
      {
        serverUrl: base,
        endpoint,
        status,
        matchesConfiguredServer,
        matchesActiveNs,
        usesStoredToken,
        activeNamespaceKind: activeNs.kind,
      },
      undefined,
      'sync'
    );
    return false;
  }

  let switchedToStandalone = false;
  try {
    const nsRes = switchActiveLibraryNamespace({ kind: 'standalone' });
    switchedToStandalone = nsRes.switched;
  } catch (nsErr) {
    logger.error(
      'SYSTEM',
      'Failed to switch active library namespace to standalone after remote HTTP 401.',
      { serverUrl: base, endpoint, status, error: String(nsErr) },
      undefined,
      'sync'
    );
  }

  saveSettings({
    remoteServerToken: '',
    clientSource: 'local',
    ...(base ? { dockerServerUrl: base } : {}),
  });

  logger.warn(
    'SYSTEM',
    `Remote session expired or revoked (HTTP ${status}) on ${endpoint}; purged token, preserved server URL, switched clientSource to local and namespace to standalone.`,
    {
      serverUrl: base,
      endpoint,
      status,
      previousNamespaceKind: activeNs.kind,
      activeNamespaceKind: getActiveLibraryNamespace().kind,
      switchedToStandalone,
      clientSource: 'local',
      tokenPurged: true,
    },
    undefined,
    'sync'
  );

  if (switchedToStandalone) {
    bumpLibraryRevision();
    emitRendererEvent('library:updated', { source: 'auth-session-expired' });
  }

  emitRendererEvent('auth:sessionExpired', {
    serverUrl: base,
    status,
    endpoint,
  });

  return true;
}

function applyCoreAuxiliarySnapshot(
  db: ReturnType<typeof getCoreDb>,
  aux: DeltaSyncAuxiliaryPayload,
  targetServerUrl: string,
  expectedUserId: number | null
): boolean {
  if (!assertRemoteMirrorNamespace('applyCoreAuxiliarySnapshot', targetServerUrl, expectedUserId)) {
    return false;
  }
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

function applyVideoAuxiliarySnapshot(
  aux: DeltaSyncAuxiliaryPayload,
  targetServerUrl: string,
  expectedUserId: number | null
): boolean {
  if (!assertRemoteMirrorNamespace('applyVideoAuxiliarySnapshot', targetServerUrl, expectedUserId)) {
    return false;
  }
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
  options?: RemoteDeltaSyncOptions,
  abortSignal?: AbortSignal,
  generation?: number
): Promise<RemoteDeltaSyncResult> {
  const isCancelled = () =>
    Boolean(abortSignal?.aborted) ||
    (generation !== undefined && generation !== activeSyncGeneration);
  const startMs = Date.now();
  const base = resolveEffectiveRemoteServerUrl(serverUrl);
  if (!base) {
    throw new Error('No remote rTunes-Server URL configured.');
  }
  const initialNsCheck = checkRemoteMirrorNamespace(base);
  if (!initialNsCheck.ok) {
    warnNamespaceAbort('runSyncDeltaInternal:entry', base, initialNsCheck);
    return {
      ok: false,
      previousRev: 0,
      currentRev: 0,
      upsertedCount: 0,
      deletedCount: 0,
    };
  }
  const expectedUserId =
    initialNsCheck.activeNamespace.kind === 'remote'
      ? initialNsCheck.activeNamespace.userId
      : null;

  const token = resolveEffectiveRemoteServerToken(authToken);
  const authHeaders: Record<string, string> = token
    ? { Authorization: `Bearer ${token}` }
    : {};
  const db = getCoreDb();
  let touchedSyncFlag = false;
  let abortedByNamespace = false;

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
      if (isCancelled()) {
        return { serverTotalTracks, lastAuxiliary, seenServerUids };
      }
      const reqController = new AbortController();
      const timeoutId = setTimeout(() => reqController.abort(new Error('timeout')), 30000);
      const onExternalAbort = () => reqController.abort(abortSignal?.reason);
      if (abortSignal) {
        abortSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
      let res: Response;
      try {
        res = await fetch(`${base}/api/sync/delta?since_rev=${sinceRev}&limit=2000&aux=1`, {
          headers: authHeaders,
          signal: reqController.signal,
        });
      } finally {
        clearTimeout(timeoutId);
        if (abortSignal) {
          abortSignal.removeEventListener('abort', onExternalAbort);
        }
      }
      if (isCancelled()) {
        return { serverTotalTracks, lastAuxiliary, seenServerUids };
      }
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          if (res.status === 401) {
            handleRemoteSessionExpired(base, '/api/sync/delta', 401, authToken);
            const err = new Error(
              'Delta sync failed (HTTP 401: remote server authentication required — run "cli client login" or sign in).'
            ) as Error & { status?: number; code?: string };
            err.status = 401;
            err.code = 'AUTH_REQUIRED';
            throw err;
          }
          logger.warn(
            'SYSTEM',
            `Remote delta sync rejected with HTTP ${res.status}; aborting without mutating local database.`,
            {
              serverUrl: base,
              status: res.status,
              activeNamespaceKind: getActiveLibraryNamespace().kind,
              sinceRev,
            },
            undefined,
            'sync'
          );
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
        logger.info(
          'SYSTEM',
          'Server DB reset or switched; escalating to full mirror reconciliation.',
          {
            serverUrl: base,
            previousRev,
            serverCurrentRev: batch.current_rev,
            savedDbId,
            serverDbId: batch.server_db_id,
          },
          undefined,
          'sync'
        );
        isFullReconcile = true;
        sinceRev = 0;
        latestRev = 0;
        isFirstPage = false;
        continue;
      }
      isFirstPage = false;
      latestRev = Math.max(latestRev, batch.current_rev || 0);

      if (!assertRemoteMirrorNamespace('runSyncDeltaInternal:applyTrackBatch', base, expectedUserId)) {
        abortedByNamespace = true;
        return { serverTotalTracks, lastAuxiliary, seenServerUids };
      }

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
        logger.warn(
          'SYSTEM',
          'Remote delta page did not advance sync_rev; stopping pagination.',
          {
            serverUrl: base,
            sinceRev,
            batchMaxRev,
            upsertedInPage: batch.upserted?.length || 0,
          },
          undefined,
          'sync'
        );
      }
      hasMore = rawHasMore && batchMaxRev > sinceRev;
      sinceRev = hasMore ? batchMaxRev : latestRev;

      if (!isFullReconcile) {
        if (!assertRemoteMirrorNamespace('runSyncDeltaInternal:writePageRev', base, expectedUserId)) {
          abortedByNamespace = true;
          return { serverTotalTracks, lastAuxiliary, seenServerUids };
        }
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
    if (abortedByNamespace || isCancelled()) {
      return {
        ok: false,
        previousRev,
        currentRev: previousRev,
        upsertedCount,
        deletedCount,
      };
    }

    if (!isFullReconcile && !autoRetriedDrift && typeof outcome.serverTotalTracks === 'number') {
      if (!assertRemoteMirrorNamespace('runSyncDeltaInternal:driftCheck', base, expectedUserId)) {
        abortedByNamespace = true;
        return {
          ok: false,
          previousRev,
          currentRev: previousRev,
          upsertedCount,
          deletedCount,
        };
      }
      const localCountRow = db.prepare('SELECT COUNT(*) AS cnt FROM tracks').get() as { cnt: number };
      const localTrackCount = localCountRow?.cnt || 0;
      if (localTrackCount !== outcome.serverTotalTracks) {
        logger.info(
          'SYSTEM',
          'Detected client/server track count drift; running full mirror reconciliation.',
          {
            serverUrl: base,
            localTrackCount,
            serverTotalTracks: outcome.serverTotalTracks,
          },
          undefined,
          'sync'
        );
        autoRetriedDrift = true;
        isFullReconcile = true;
        outcome = await runLoop();
        if (abortedByNamespace) {
          return {
            ok: false,
            previousRev,
            currentRev: previousRev,
            upsertedCount,
            deletedCount,
          };
        }
      }
    }

    if (isFullReconcile && (outcome.seenServerUids.size > 0 || outcome.serverTotalTracks === 0)) {
      if (!assertRemoteMirrorNamespace('runSyncDeltaInternal:pruneTracks', base, expectedUserId)) {
        abortedByNamespace = true;
        return {
          ok: false,
          previousRev,
          currentRev: previousRev,
          upsertedCount,
          deletedCount,
        };
      }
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
      if (!assertRemoteMirrorNamespace('runSyncDeltaInternal:applyCoreAux', base, expectedUserId)) {
        abortedByNamespace = true;
        return {
          ok: false,
          previousRev,
          currentRev: previousRev,
          upsertedCount,
          deletedCount,
        };
      }
      const auxCoreTx = db.transaction(() => {
        touchedSyncFlag = true;
        setSyncFlagStmt.run('1');
        try {
          if (applyCoreAuxiliarySnapshot(db, outcome.lastAuxiliary!, base, expectedUserId)) {
            auxChanged = true;
          }
        } finally {
          setSyncFlagStmt.run('0');
        }
      });
      auxCoreTx();
      if (!assertRemoteMirrorNamespace('runSyncDeltaInternal:applyVideoAux', base, expectedUserId)) {
        abortedByNamespace = true;
        return {
          ok: false,
          previousRev,
          currentRev: previousRev,
          upsertedCount,
          deletedCount,
        };
      }
      if (applyVideoAuxiliarySnapshot(outcome.lastAuxiliary, base, expectedUserId)) {
        auxChanged = true;
      }
    }

    if (!assertRemoteMirrorNamespace('runSyncDeltaInternal:writeSyncState', base, expectedUserId)) {
      abortedByNamespace = true;
      return {
        ok: false,
        previousRev,
        currentRev: previousRev,
        upsertedCount,
        deletedCount,
      };
    }

    writeSettingValue(db, 'remote_sync_rev', String(latestRev));
    writeSettingValue(db, 'remote_sync_server_url', base);
    if (serverDbId) {
      writeSettingValue(db, 'remote_sync_db_id', serverDbId);
    }

    if (upsertedCount > 0 || deletedCount > 0 || auxChanged) {
      bumpLibraryRevision();
      const incremental = Boolean(upsertedCount <= 20 && deletedCount === 0 && !auxChanged);
      emitRendererEvent('library:updated', {
        current_rev: latestRev,
        source: 'remote-delta-applied',
        upsertedCount,
        deletedCount,
        auxChanged,
        incremental,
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
      Date.now() - startMs,
      'sync'
    );

    return {
      ok: true,
      previousRev,
      currentRev: latestRev,
      upsertedCount,
      deletedCount,
    };
  } catch (err) {
    if (isCancelled()) {
      logger.info(
        'SYSTEM',
        'Remote delta sync aborted cleanly due to cancellation.',
        { serverUrl: base, previousRev, upsertedCount, deletedCount },
        Date.now() - startMs,
        'sync'
      );
      return {
        ok: false,
        previousRev,
        currentRev: previousRev,
        upsertedCount,
        deletedCount,
      };
    }
    throw err;
  } finally {
    if (touchedSyncFlag && checkRemoteMirrorNamespace(base, expectedUserId).ok) {
      try {
        setSyncFlagStmt.run('0');
      } catch {
        // ignore if handle closed concurrently during namespace switch
      }
    }
    if (!isCancelled()) {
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
   * Verifies the remote rTunes-Server session via `GET /api/auth/me`.
   * On HTTP 401, triggers SPEC-004 cleanup (purges `remoteServerToken`, preserves `dockerServerUrl`,
   * sets `clientSource: 'local'`, switches namespace to `'standalone'`, and emits `auth:sessionExpired`).
   * @param serverUrl Optional remote server URL override.
   * @param authToken Optional auth token override.
   * @returns Verification outcome without exposing any raw bearer token.
   * @calledBy electron/main.ts
   * @calls resolveEffectiveRemoteServerUrl, resolveEffectiveRemoteServerToken, handleRemoteSessionExpired
   */
  async verifyRemoteSession(
    serverUrl?: string,
    authToken?: string
  ): Promise<RemoteSessionVerifyResult> {
    const base = resolveEffectiveRemoteServerUrl(serverUrl);
    if (!base) {
      return {
        ok: false,
        authenticated: false,
        status: 0,
        serverUrl: '',
        error: 'No remote rTunes-Server URL configured.',
      };
    }
    const token = resolveEffectiveRemoteServerToken(authToken);
    const res = await fetch(`${base}/api/auth/me`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      if (res.status === 401) {
        handleRemoteSessionExpired(base, '/api/auth/me', 401, authToken);
        return {
          ok: false,
          authenticated: false,
          status: 401,
          serverUrl: base,
          error: 'Remote session expired or revoked (HTTP 401).',
        };
      }
      logger.warn(
        'SYSTEM',
        `Remote session verification returned HTTP ${res.status}.`,
        {
          serverUrl: base,
          endpoint: '/api/auth/me',
          status: res.status,
          activeNamespaceKind: getActiveLibraryNamespace().kind,
        },
        undefined,
        'sync'
      );
      return {
        ok: false,
        authenticated: false,
        status: res.status,
        serverUrl: base,
        error: `Session verification failed (HTTP ${res.status})`,
      };
    }
    const data = (await res.json().catch(() => ({}))) as Omit<
      RemoteSessionVerifyResult,
      'ok' | 'authenticated' | 'status' | 'serverUrl'
    >;
    return {
      ok: true,
      authenticated: true,
      status: res.status,
      serverUrl: base,
      user: data.user ?? null,
      username: data.username,
      displayName: data.displayName,
      roles: data.roles,
      isGuest: data.isGuest,
      isSuperAdmin: data.isSuperAdmin,
      authSource: data.authSource,
      permissions: data.permissions,
    };
  },

  /**
   * Pulls incremental track/playlist/video deltas from the configured remote rTunes-Server.
   * Strictly requires the active SQLite namespace to be an isolated `remote` mirror matching
   * `serverUrl` (aborts with a warning log if on `'standalone'` or a mismatched server/user),
   * and triggers SPEC-004 session-expiry cleanup on HTTP 401.
   * @param serverUrl Optional remote server URL override.
   * @param authToken Optional bearer token override.
   * @param options Optional sync controls (`forceFull`; `allowStandaloneNamespace` is ignored).
   * @returns Summary of applied delta counts and server revisions.
   * @calledBy electron/main.ts, electron/rpc/library.ts, electron/rpc/settingsFields.ts, electron/rpc/playback.ts, electron/cli/client.ts
   * @calls runSyncDeltaInternal, checkRemoteMirrorNamespace, handleRemoteSessionExpired, getCoreDb, getVideoDb, bumpLibraryRevision, resolveEffectiveRemoteServerUrl, resolveEffectiveRemoteServerToken
   */
  async syncDeltaFromRemoteServer(
    serverUrl?: string,
    authToken?: string,
    options?: RemoteDeltaSyncOptions
  ): Promise<RemoteDeltaSyncResult> {
    const targetBase = resolveEffectiveRemoteServerUrl(serverUrl);
    const activeNs = getActiveLibraryNamespace();
    const targetUserId = activeNs.kind === 'remote' ? activeNs.userId : null;

    if (activeSyncPromise) {
      const targetChanged =
        activeSyncTarget &&
        (activeSyncTarget.serverUrl !== targetBase || activeSyncTarget.userId !== targetUserId);
      if (targetChanged) {
        cancelActiveRemoteSync('target_changed');
      } else {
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
    }

    const myGeneration = ++activeSyncGeneration;
    const myAbortController = new AbortController();
    activeSyncAbortController = myAbortController;
    activeSyncTarget = { serverUrl: targetBase, userId: targetUserId };

    const myPromise = (async () => {
      try {
        const result = await runSyncDeltaInternal(
          serverUrl,
          authToken,
          options,
          myAbortController.signal,
          myGeneration
        );
        if (pendingSyncRequest && myGeneration === activeSyncGeneration) {
          const next = pendingSyncRequest;
          pendingSyncRequest = null;
          return await runSyncDeltaInternal(
            next.serverUrl,
            next.authToken,
            {
              forceFull: next.forceFull,
              allowStandaloneNamespace: next.allowStandaloneNamespace,
            },
            myAbortController.signal,
            myGeneration
          );
        }
        return result;
      } finally {
        if (myGeneration === activeSyncGeneration) {
          pendingSyncRequest = null;
          activeSyncPromise = null;
          activeSyncAbortController = null;
          activeSyncTarget = null;
        }
      }
    })();

    activeSyncPromise = myPromise;
    return myPromise;
  },

  /**
   * Pushes local playback delta updates to the remote rTunes-Server.
   * Triggers SPEC-004 session-expiry cleanup on HTTP 401 without logging tokens or headers.
   * @param serverUrl Remote server URL target.
   * @param updates Playback delta update records to push.
   * @param authToken Optional bearer token override.
   * @returns Server acknowledgement with `current_rev` and `applied` count.
   * @calledBy electron/rpc/playback.ts
   * @calls resolveEffectiveRemoteServerUrl, resolveEffectiveRemoteServerToken, handleRemoteSessionExpired
   */
  async pushPlaybackToRemoteServer(
    serverUrl: string,
    updates: PlaybackDeltaUpdate[],
    authToken?: string
  ): Promise<{ ok: boolean; current_rev: number; applied: number }> {
    const base = resolveEffectiveRemoteServerUrl(serverUrl);
    if (!base) {
      throw new Error('No remote rTunes-Server URL configured.');
    }
    const token = resolveEffectiveRemoteServerToken(authToken);
    const res = await fetch(`${base}/api/sync/playback`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ updates }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        if (res.status === 401) {
          handleRemoteSessionExpired(base, '/api/sync/playback', 401, authToken);
          const err = new Error(
            'Playback sync failed (HTTP 401: remote server authentication required — run "cli client login" or sign in).'
          ) as Error & { status?: number; code?: string };
          err.status = 401;
          err.code = 'AUTH_REQUIRED';
          throw err;
        }
        logger.warn(
          'SYSTEM',
          `Remote playback sync rejected with HTTP ${res.status}.`,
          { serverUrl: base, status: res.status, updateCount: updates.length },
          undefined,
          'sync'
        );
      }
      throw new Error(`Playback sync failed (HTTP ${res.status})`);
    }
    return (await res.json()) as { ok: boolean; current_rev: number; applied: number };
  },
};
