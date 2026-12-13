import fs from 'fs';
import http from 'http';
import path from 'path';
import { spawn } from 'child_process';
import { bumpLibraryRevision, getCoreDb, getUsersDb, TrackRow } from '../db';
import { getSettings } from '../settings';
import { logger } from '../logger';
import { emitRendererEvent } from '../runtimeBus';
import { authenticateApiKey, ApiKeyScope } from '../auth/apiKeys';
import {
  buildCallerContextForUser,
  verifyPassword,
} from '../auth/rbac';
import { CallerContext } from '../auth/callerContext';
import { serveByteRangeFile } from '../mediaServer';
import { resolveReachableTrackPath } from '../trackSources';
import {
  recordUserPlay,
  submitNowPlaying,
  submitRecordingFeedback,
} from '../scrobbler';
import {
  cosineSimilarityUnit,
  parseSonicFeatures,
} from '../sonicAnalyzer';
import { invalidateUserTasteProfile } from '../egenius/tasteProfile';

interface RecentScrobbleEntry {
  recordedAtMs: number;
  playedMs: number;
}

const recentScrobbleWindow = new Map<string, RecentScrobbleEntry>();
const SCROBBLE_DEDUPE_WINDOW_MS = 120_000;

function pruneRecentScrobbleWindow(nowMs: number): void {
  if (recentScrobbleWindow.size === 0) return;
  for (const [key, entry] of recentScrobbleWindow.entries()) {
    if (nowMs - entry.recordedAtMs >= SCROBBLE_DEDUPE_WINDOW_MS) {
      recentScrobbleWindow.delete(key);
    }
  }
}

function wasRecentlyScrobbled(
  userId: number | null,
  trackId: number,
  playedMs: number
): boolean {
  const nowMs = Date.now();
  pruneRecentScrobbleWindow(nowMs);
  const key = `${userId ?? 0}:${trackId}`;
  const last = recentScrobbleWindow.get(key);
  if (!last) return false;
  return (
    nowMs - last.recordedAtMs < SCROBBLE_DEDUPE_WINDOW_MS &&
    Math.abs(playedMs - last.playedMs) < SCROBBLE_DEDUPE_WINDOW_MS
  );
}

function toSqliteUtc(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
}

function toIsoUtc(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = String(raw).trim();
  if (!trimmed) return undefined;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)) {
    return `${trimmed.replace(' ', 'T')}Z`;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
}

function isNearEndBookmark(positionMs: number, durationMs: number): boolean {
  if (positionMs <= 0 || durationMs <= 0) return false;
  return (
    positionMs >= durationMs * 0.85 ||
    (durationMs >= 20_000 && positionMs >= durationMs - 10_000)
  );
}

function isQualifiedDeleteBookmark(positionMs: number, durationMs: number): boolean {
  if (positionMs <= 0) return false;
  if (durationMs > 0) {
    return positionMs >= Math.min(240_000, durationMs * 0.5);
  }
  return positionMs >= 30_000;
}

function applyCompletedScrobbleInTx(
  db: ReturnType<typeof getCoreDb>,
  userId: number | null,
  row: TrackRow,
  playedMs: number
): number {
  const sqliteUtc = toSqliteUtc(playedMs);
  let updatedRows = 0;

  if (userId !== null && row.track_uid) {
    const resUts = db
      .prepare(
        `INSERT INTO user_track_state (user_id, track_uid, play_count, last_played_at)
         VALUES (?, ?, 1, ?)
         ON CONFLICT(user_id, track_uid) DO UPDATE SET
           play_count = COALESCE(user_track_state.play_count, 0) + 1,
           last_played_at = CASE
             WHEN user_track_state.last_played_at IS NULL OR excluded.last_played_at >= user_track_state.last_played_at
               THEN excluded.last_played_at
             ELSE user_track_state.last_played_at
           END`
      )
      .run(userId, row.track_uid, sqliteUtc);
    updatedRows += resUts.changes;
  }

  const resTrack = db
    .prepare(
      `UPDATE tracks
       SET play_count = COALESCE(play_count, 0) + 1,
           last_played = CASE
             WHEN last_played IS NULL OR ? >= last_played THEN ?
             ELSE last_played
           END
       WHERE id = ?`
    )
    .run(sqliteUtc, sqliteUtc, row.id);
  updatedRows += resTrack.changes;

  return updatedRows;
}

function finalizeCompletedScrobbles(
  caller: CallerContext,
  entries: Array<{ row: TrackRow; playedMs: number }>,
  currentRev: number,
  source: string
): void {
  if (entries.length === 0) return;
  const nowMs = Date.now();
  const userId = caller.userId;
  for (const entry of entries) {
    recentScrobbleWindow.set(`${userId ?? 0}:${entry.row.id}`, {
      recordedAtMs: nowMs,
      playedMs: entry.playedMs,
    });
  }
  invalidateUserTasteProfile(userId ?? 0);
  emitRendererEvent('library:updated', {
    current_rev: currentRev,
    source,
  });
  for (const entry of entries) {
    void recordUserPlay(caller, entry.row, Math.floor(entry.playedMs / 1000));
  }
}

function recordCompletedScrobbles(
  db: ReturnType<typeof getCoreDb>,
  caller: CallerContext,
  entries: Array<{ row: TrackRow; playedMs: number }>,
  source: string
): { updatedRows: number; recordedCount: number; currentRev: number } {
  if (entries.length === 0) {
    return { updatedRows: 0, recordedCount: 0, currentRev: 0 };
  }
  const userId = caller.userId;
  let updatedRows = 0;
  let currentRev = 0;
  const setSyncRevStmt = db.prepare('UPDATE tracks SET sync_rev = ? WHERE id = ?');

  const tx = db.transaction(() => {
    for (const entry of entries) {
      updatedRows += applyCompletedScrobbleInTx(db, userId, entry.row, entry.playedMs);
    }
    currentRev = bumpLibraryRevision();
    for (const entry of entries) {
      setSyncRevStmt.run(currentRev, entry.row.id);
    }
  });
  tx();

  finalizeCompletedScrobbles(caller, entries, currentRev, source);
  return { updatedRows, recordedCount: entries.length, currentRev };
}

const SUBSONIC_VERSION = '1.16.1';
const SERVER_TYPE = 'RetroTunes';
const SERVER_VERSION = '0.3.0';

type ResponseFormat = 'json' | 'xml';

interface SubsonicAuthContext {
  caller: CallerContext;
  scopes: ApiKeyScope[] | null; // null = password/session auth (full user role)
}

function makeArtistId(artist: string): string {
  return `ar_${Buffer.from(artist || 'Unknown Artist', 'utf8').toString('base64url')}`;
}

function decodeArtistId(id: string): string | null {
  if (!id.startsWith('ar_')) return null;
  try {
    return Buffer.from(id.slice(3), 'base64url').toString('utf8');
  } catch {
    return null;
  }
}

function makeAlbumId(artist: string, album: string): string {
  return `al_${Buffer.from(`${artist || 'Unknown Artist'}\0${album || 'Unknown Album'}`, 'utf8').toString('base64url')}`;
}

function decodeAlbumId(id: string): { artist: string; album: string } | null {
  if (!id.startsWith('al_')) return null;
  try {
    const raw = Buffer.from(id.slice(3), 'base64url').toString('utf8');
    const idx = raw.indexOf('\0');
    if (idx < 0) return null;
    return { artist: raw.slice(0, idx), album: raw.slice(idx + 1) };
  } catch {
    return null;
  }
}

function parseNumericTrackId(rawId: string): number | null {
  const cleaned = rawId.startsWith('tr_') ? rawId.slice(3) : rawId;
  const num = Number(cleaned);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function parsePlaylistId(rawId: string): number | null {
  const cleaned = rawId.startsWith('pl_') ? rawId.slice(3) : rawId;
  const num = Number(cleaned);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function escapeXml(str: unknown): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function jsonToXmlChildren(key: string, val: unknown): string {
  if (val === null || val === undefined) return '';
  if (Array.isArray(val)) {
    return val.map((item) => jsonToXmlChildren(key, item)).join('');
  }
  if (typeof val !== 'object') {
    return `<${key}>${escapeXml(val)}</${key}>`;
  }
  const obj = val as Record<string, unknown>;
  const attrs: string[] = [];
  const children: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined) continue;
    if (Array.isArray(v) || typeof v === 'object') {
      children.push(jsonToXmlChildren(k, v));
    } else if (k === 'value') {
      children.push(escapeXml(v));
    } else {
      attrs.push(`${k}="${escapeXml(v)}"`);
    }
  }
  const attrStr = attrs.length ? ` ${attrs.join(' ')}` : '';
  if (children.length === 0) {
    return `<${key}${attrStr}/>`;
  }
  return `<${key}${attrStr}>${children.join('')}</${key}>`;
}

function sendSubsonicResponse(
  res: http.ServerResponse,
  format: ResponseFormat,
  payload: Record<string, unknown> = {},
  httpStatus = 200
): void {
  const envelope = {
    status: 'ok',
    version: SUBSONIC_VERSION,
    type: SERVER_TYPE,
    serverVersion: SERVER_VERSION,
    openSubsonic: true,
    ...payload,
  };

  if (format === 'json') {
    res.writeHead(httpStatus, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ 'subsonic-response': envelope }));
    return;
  }

  let bodyXml = '';
  for (const [k, v] of Object.entries(payload)) {
    bodyXml += jsonToXmlChildren(k, v);
  }
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<subsonic-response xmlns="http://subsonic.org/restapi" status="ok" version="${SUBSONIC_VERSION}" type="${SERVER_TYPE}" serverVersion="${SERVER_VERSION}" openSubsonic="true">${bodyXml}</subsonic-response>`;
  res.writeHead(httpStatus, { 'Content-Type': 'application/xml; charset=utf-8' });
  res.end(xml);
}

function sendSubsonicError(
  res: http.ServerResponse,
  format: ResponseFormat,
  code: number,
  message: string,
  httpStatus = 200
): void {
  if (format === 'json') {
    res.writeHead(httpStatus, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        'subsonic-response': {
          status: 'failed',
          version: SUBSONIC_VERSION,
          type: SERVER_TYPE,
          serverVersion: SERVER_VERSION,
          openSubsonic: true,
          error: { code, message },
        },
      })
    );
    return;
  }

  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<subsonic-response xmlns="http://subsonic.org/restapi" status="failed" version="${SUBSONIC_VERSION}" type="${SERVER_TYPE}" serverVersion="${SERVER_VERSION}" openSubsonic="true">` +
    `<error code="${code}" message="${escapeXml(message)}"/>` +
    `</subsonic-response>`;
  res.writeHead(httpStatus, { 'Content-Type': 'application/xml; charset=utf-8' });
  res.end(xml);
}

async function parseSubsonicParams(
  req: http.IncomingMessage,
  reqUrl: URL
): Promise<URLSearchParams> {
  const params = new URLSearchParams(reqUrl.searchParams);
  if (req.method !== 'POST') return params;

  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > 1024 * 1024) break;
    chunks.push(buf);
  }
  const rawBody = Buffer.concat(chunks).toString('utf8');
  if (!rawBody) return params;

  if (contentType.includes('application/x-www-form-urlencoded')) {
    const formParams = new URLSearchParams(rawBody);
    formParams.forEach((v, k) => params.append(k, v));
  } else if (contentType.includes('multipart/form-data')) {
    const boundaryMatch = contentType.match(/boundary=([^;]+)/i);
    if (boundaryMatch) {
      const boundary = `--${boundaryMatch[1].trim().replace(/^"|"$/g, '')}`;
      for (const part of rawBody.split(boundary)) {
        const nameMatch = part.match(/name="([^"]+)"/i);
        if (!nameMatch) continue;
        const sepIdx = part.indexOf('\r\n\r\n');
        if (sepIdx < 0) continue;
        const val = part.slice(sepIdx + 4).replace(/\r\n$/, '');
        params.append(nameMatch[1], val);
      }
    }
  }
  return params;
}

function decodeSubsonicPassword(raw: string): string {
  if (raw.startsWith('enc:')) {
    try {
      return Buffer.from(raw.slice(4), 'hex').toString('utf8');
    } catch {
      return raw;
    }
  }
  return raw;
}

async function authenticateSubsonicRequest(
  req: http.IncomingMessage,
  params: URLSearchParams
): Promise<SubsonicAuthContext | null> {
  // 1. OpenSubsonic apiKeyAuthentication (query param or Authorization: Bearer)
  const authHeader = String(req.headers.authorization || '').trim();
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const apiKey = (params.get('apiKey') || bearerToken).trim();
  if (apiKey) {
    const authRes = authenticateApiKey(apiKey);
    if (!authRes) return null;
    if (!authRes.scopes.includes('opensubsonic') && !authRes.scopes.includes('music:read')) {
      return null;
    }
    return { caller: authRes.caller, scopes: authRes.scopes };
  }

  // 2. Classic Subsonic u + p (plaintext or enc:hex)
  const username = (params.get('u') || '').trim();
  const rawPass = params.get('p') || '';
  if (username && rawPass) {
    const usersDb = getUsersDb();
    const row = usersDb
      .prepare('SELECT id, password_hash, status FROM users WHERE username = ? COLLATE NOCASE')
      .get(username) as { id: number; password_hash: string; status: string } | undefined;
    if (!row || row.status === 'suspended' || !row.password_hash) return null;
    const valid = await verifyPassword(decodeSubsonicPassword(rawPass), row.password_hash);
    if (!valid) return null;
    const caller = buildCallerContextForUser(Number(row.id), 'local');
    if (!caller) return null;
    return { caller: { ...caller, isRemoteSession: true }, scopes: null };
  }

  return null;
}

type TrackWithUserState = TrackRow & {
  user_loved?: number;
  user_rating?: number;
  user_play_count?: number;
  user_last_played_at?: string | null;
};

function mapTrackToSubsonicSong(track: TrackWithUserState) {
  const ext = (track.format || path.extname(track.remote_nfs_path || '').slice(1) || 'mp3').toLowerCase();
  const contentType =
    ext === 'flac'
      ? 'audio/flac'
      : ext === 'm4a' || ext === 'aac'
      ? 'audio/mp4'
      : ext === 'ogg' || ext === 'opus'
      ? 'audio/ogg'
      : ext === 'wav'
      ? 'audio/wav'
      : 'audio/mpeg';
  const loved = track.user_loved !== undefined ? track.user_loved : track.is_loved;
  const rating = track.user_rating !== undefined ? track.user_rating : track.local_star_rating;
  const playCount = track.user_play_count !== undefined ? track.user_play_count : track.play_count;
  const lastPlayedIso = toIsoUtc(track.user_last_played_at || track.last_played);

  return {
    id: String(track.id),
    parent: makeAlbumId(track.artist, track.album),
    isDir: false,
    title: track.title || 'Unknown Title',
    album: track.album || 'Unknown Album',
    artist: track.artist || 'Unknown Artist',
    track: track.track_num || undefined,
    discNumber: track.disc_num || undefined,
    year: track.year || undefined,
    genre: track.genre || undefined,
    coverArt: track.cover_art_path ? String(track.id) : makeAlbumId(track.artist, track.album),
    size: track.file_size || 0,
    contentType,
    suffix: ext,
    duration: Math.round(Number(track.duration || 0)),
    bitRate: track.bitrate || undefined,
    path: track.remote_nfs_path,
    isVideo: false,
    playCount: playCount || 0,
    created: toIsoUtc(track.date_added) || new Date().toISOString(),
    albumId: makeAlbumId(track.artist, track.album),
    artistId: makeArtistId(track.artist),
    type: 'music',
    ...(lastPlayedIso ? { played: lastPlayedIso } : {}),
    ...(loved && loved > 0 ? { starred: lastPlayedIso || new Date().toISOString() } : {}),
    ...(rating && rating > 0 ? { userRating: Math.round(rating) } : {}),
  };
}

function getTracksWithUserStateSql(userId: number | null): string {
  if (userId === null) {
    return `SELECT t.*, t.is_loved as user_loved, t.local_star_rating as user_rating, t.play_count as user_play_count, t.last_played as user_last_played_at FROM tracks t`;
  }
  return `SELECT t.*,
    COALESCE(uts.loved, 0) as user_loved,
    COALESCE(uts.rating, 0) as user_rating,
    COALESCE(uts.play_count, 0) as user_play_count,
    uts.last_played_at as user_last_played_at
    FROM tracks t
    LEFT JOIN user_track_state uts ON uts.track_uid = t.track_uid AND uts.user_id = ${Number(userId)}`;
}

/**
 * Handles OpenSubsonic `/rest/*` HTTP requests, including browsing, streaming,
 * playlists, per-user feedback (`star`/`unstar`/`setRating`), scrobbling, and
 * Symfonium bookmark-based play completion inference.
 * Returns `true` if the request path started with `/rest/` (handled), `false` otherwise.
 *
 * @param req Incoming HTTP request.
 * @param res Outgoing HTTP response.
 * @param reqUrl Parsed request URL.
 * @param isServerRole Whether the host is running in a server role.
 * @returns `true` if handled as an OpenSubsonic `/rest/*` route.
 * @calledBy `electron/server.ts` (`handleHttpRequest`)
 * @calls `electron/auth/apiKeys.ts` (`authenticateApiKey`), `electron/auth/rbac.ts` (`buildCallerContextForUser`, `verifyPassword`), `electron/db.ts` (`getCoreDb`, `getUsersDb`, `bumpLibraryRevision`), `electron/scrobbler.ts` (`recordUserPlay`, `submitNowPlaying`, `submitRecordingFeedback`), `electron/runtimeBus.ts` (`emitRendererEvent`)
 */
export async function handleOpenSubsonicRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  reqUrl: URL,
  isServerRole: boolean
): Promise<boolean> {
  const reqPath = reqUrl.pathname;
  if (!reqPath.startsWith('/rest/')) {
    return false;
  }

  const startedAt = Date.now();
  const params = await parseSubsonicParams(req, reqUrl);
  const format: ResponseFormat =
    (params.get('f') || 'xml').toLowerCase() === 'json' ? 'json' : 'xml';

  const safeParams: Record<string, string> = {};
  params.forEach((v, k) => {
    const lk = k.toLowerCase();
    safeParams[k] =
      lk === 'apikey' || lk === 'p' || lk === 't' || lk === 's' || lk === 'password' || lk === 'token'
        ? '***REDACTED***'
        : v;
  });
  let logUserId: number | null = null;
  let logUsername = 'anonymous';
  let logRoles: string[] = [];
  res.once('finish', () => {
    logger.info(
      'API',
      `${req.method || 'GET'} ${reqPath} -> ${res.statusCode}`,
      {
        ip: String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(),
        client: params.get('c') || String(req.headers['user-agent'] || '').slice(0, 80),
        userId: logUserId,
        username: logUsername,
        roles: logRoles,
        params: safeParams,
      },
      Date.now() - startedAt,
      'opensubsonic'
    );
  });

  const settings = getSettings();
  if (!isServerRole || settings.openSubsonicEnabled === false) {
    sendSubsonicError(
      res,
      format,
      0,
      'OpenSubsonic API is disabled on this server.',
      404
    );
    return true;
  }

  const rawEndpoint = reqPath.slice('/rest/'.length).replace(/\.view$/i, '');
  const endpoint = rawEndpoint.trim();

  const auth = await authenticateSubsonicRequest(req, params);
  if (!auth) {
    sendSubsonicError(res, format, 40, 'Wrong username or password.');
    return true;
  }

  const { caller, scopes } = auth;
  logUserId = caller.userId;
  logUsername = caller.username;
  logRoles = caller.roles;
  const userId = caller.userId;
  const db = getCoreDb();

  // System / capability endpoints
  if (endpoint === 'ping') {
    sendSubsonicResponse(res, format, {});
    return true;
  }

  if (endpoint === 'getLicense') {
    sendSubsonicResponse(res, format, {
      license: {
        valid: true,
        email: `${caller.username}@retrotunes.local`,
        licenseExpires: '2099-12-31T23:59:59.000Z',
      },
    });
    return true;
  }

  if (endpoint === 'getOpenSubsonicExtensions') {
    sendSubsonicResponse(res, format, {
      openSubsonicExtensions: [
        { name: 'apiKeyAuthentication', versions: [1] },
        { name: 'formPost', versions: [1] },
        { name: 'sonicSimilarity', versions: [1] },
      ],
    });
    return true;
  }

  // Enforce music library read access on all library/media endpoints
  if (!caller.isSuperAdmin && caller.permissions.libMusic < 1) {
    sendSubsonicError(res, format, 50, 'User is not authorized for the given operation.');
    return true;
  }

  // Browsing
  if (endpoint === 'getMusicFolders') {
    sendSubsonicResponse(res, format, {
      musicFolders: { musicFolder: [{ id: 1, name: 'Music' }] },
    });
    return true;
  }

  if (endpoint === 'getArtists' || endpoint === 'getIndexes') {
    const rows = db
      .prepare(
        `SELECT artist, COUNT(DISTINCT album) as albumCount, COUNT(*) as songCount,
         MAX(CASE WHEN cover_art_path IS NOT NULL AND cover_art_path != '' THEN id ELSE NULL END) as coverTrackId
         FROM tracks GROUP BY artist ORDER BY artist COLLATE NOCASE ASC`
      )
      .all() as Array<{ artist: string; albumCount: number; songCount: number; coverTrackId: number | null }>;

    const buckets = new Map<string, Array<Record<string, unknown>>>();
    for (const r of rows) {
      const name = r.artist || 'Unknown Artist';
      const firstChar = name.charAt(0).toUpperCase();
      const letter = /[A-Z]/.test(firstChar) ? firstChar : '#';
      if (!buckets.has(letter)) buckets.set(letter, []);
      buckets.get(letter)!.push({
        id: makeArtistId(name),
        name,
        albumCount: r.albumCount,
        ...(r.coverTrackId ? { coverArt: String(r.coverTrackId) } : {}),
      });
    }

    const index = Array.from(buckets.entries()).map(([name, artist]) => ({
      name,
      artist,
    }));

    if (endpoint === 'getIndexes') {
      sendSubsonicResponse(res, format, {
        indexes: {
          lastModified: Date.now(),
          ignoredArticles: 'The El La Los Las Le Les',
          index,
        },
      });
    } else {
      sendSubsonicResponse(res, format, {
        artists: {
          ignoredArticles: 'The El La Los Las Le Les',
          index,
        },
      });
    }
    return true;
  }

  if (endpoint === 'getArtist') {
    const id = params.get('id') || '';
    const artistName = decodeArtistId(id);
    if (!artistName) {
      sendSubsonicError(res, format, 70, 'Artist not found.');
      return true;
    }
    const albums = db
      .prepare(
        `SELECT album, MIN(year) as year, MAX(genre) as genre, COUNT(*) as songCount,
         SUM(duration) as duration,
         MAX(CASE WHEN cover_art_path IS NOT NULL AND cover_art_path != '' THEN id ELSE NULL END) as coverTrackId
         FROM tracks WHERE artist = ? GROUP BY album ORDER BY year ASC, album COLLATE NOCASE ASC`
      )
      .all(artistName) as Array<{
      album: string;
      year: number | null;
      genre: string | null;
      songCount: number;
      duration: number;
      coverTrackId: number | null;
    }>;

    if (albums.length === 0) {
      sendSubsonicError(res, format, 70, 'Artist not found.');
      return true;
    }

    sendSubsonicResponse(res, format, {
      artist: {
        id,
        name: artistName,
        albumCount: albums.length,
        ...(albums[0]?.coverTrackId ? { coverArt: String(albums[0].coverTrackId) } : {}),
        album: albums.map((a) => ({
          id: makeAlbumId(artistName, a.album),
          name: a.album || 'Unknown Album',
          artist: artistName,
          artistId: id,
          songCount: a.songCount,
          duration: Math.round(a.duration || 0),
          ...(a.year ? { year: a.year } : {}),
          ...(a.genre ? { genre: a.genre } : {}),
          ...(a.coverTrackId ? { coverArt: String(a.coverTrackId) } : {}),
        })),
      },
    });
    return true;
  }

  if (endpoint === 'getAlbum') {
    const id = params.get('id') || '';
    const decoded = decodeAlbumId(id);
    if (!decoded) {
      sendSubsonicError(res, format, 70, 'Album not found.');
      return true;
    }
    const rows = db
      .prepare(
        `${getTracksWithUserStateSql(userId)} WHERE t.artist = ? AND t.album = ? ORDER BY t.disc_num ASC, t.track_num ASC, t.title COLLATE NOCASE ASC`
      )
      .all(decoded.artist, decoded.album) as Array<
      TrackRow & { user_loved?: number; user_rating?: number; user_play_count?: number }
    >;

    if (rows.length === 0) {
      sendSubsonicError(res, format, 70, 'Album not found.');
      return true;
    }
    const totalDuration = rows.reduce((sum, r) => sum + Number(r.duration || 0), 0);
    const coverTrack = rows.find((r) => Boolean(r.cover_art_path));
    sendSubsonicResponse(res, format, {
      album: {
        id,
        name: decoded.album,
        artist: decoded.artist,
        artistId: makeArtistId(decoded.artist),
        songCount: rows.length,
        duration: Math.round(totalDuration),
        ...(rows[0].year ? { year: rows[0].year } : {}),
        ...(rows[0].genre ? { genre: rows[0].genre } : {}),
        ...(coverTrack ? { coverArt: String(coverTrack.id) } : {}),
        song: rows.map(mapTrackToSubsonicSong),
      },
    });
    return true;
  }

  if (endpoint === 'getSong') {
    const trackId = parseNumericTrackId(params.get('id') || '');
    if (!trackId) {
      sendSubsonicError(res, format, 10, 'Missing or invalid song id.');
      return true;
    }
    const row = db
      .prepare(`${getTracksWithUserStateSql(userId)} WHERE t.id = ?`)
      .get(trackId) as
      | (TrackRow & { user_loved?: number; user_rating?: number; user_play_count?: number })
      | undefined;
    if (!row) {
      sendSubsonicError(res, format, 70, 'Song not found.');
      return true;
    }
    sendSubsonicResponse(res, format, { song: mapTrackToSubsonicSong(row) });
    return true;
  }

  if (endpoint === 'getGenres') {
    const rows = db
      .prepare(
        `SELECT genre as value, COUNT(*) as songCount, COUNT(DISTINCT album) as albumCount
         FROM tracks WHERE genre IS NOT NULL AND TRIM(genre) != ''
         GROUP BY genre ORDER BY songCount DESC`
      )
      .all() as Array<{ value: string; songCount: number; albumCount: number }>;
    sendSubsonicResponse(res, format, { genres: { genre: rows } });
    return true;
  }

  if (endpoint === 'getAlbumList' || endpoint === 'getAlbumList2') {
    const type = (params.get('type') || 'alphabeticalByName').trim();
    const size = Math.min(500, Math.max(1, Number(params.get('size')) || 20));
    const offset = Math.max(0, Number(params.get('offset')) || 0);
    const fromYear = Number(params.get('fromYear')) || 0;
    const toYear = Number(params.get('toYear')) || 9999;
    const genre = (params.get('genre') || '').trim();

    const userJoinSql =
      userId !== null
        ? `LEFT JOIN user_track_state uts ON uts.track_uid = t.track_uid AND uts.user_id = ${Number(userId)}`
        : '';
    const playCountExpr = userId !== null ? 'COALESCE(uts.play_count, 0)' : 'COALESCE(t.play_count, 0)';
    const lastPlayedExpr = userId !== null ? 'uts.last_played_at' : 't.last_played';
    const lovedExpr = userId !== null ? 'COALESCE(uts.loved, 0)' : 'COALESCE(t.is_loved, 0)';

    let whereClause = '1=1';
    const sqlParams: unknown[] = [];
    let orderClause = 't.album COLLATE NOCASE ASC';

    if (type === 'alphabeticalByArtist') {
      orderClause = 't.artist COLLATE NOCASE ASC, t.album COLLATE NOCASE ASC';
    } else if (type === 'byYear') {
      whereClause = 't.year >= ? AND t.year <= ?';
      sqlParams.push(fromYear, toYear);
      orderClause = 't.year ASC, t.album COLLATE NOCASE ASC';
    } else if (type === 'byGenre' && genre) {
      whereClause = 'LOWER(t.genre) = LOWER(?)';
      sqlParams.push(genre);
    } else if (type === 'newest') {
      orderClause = 'MAX(t.date_added) DESC';
    } else if (type === 'frequent') {
      orderClause = `SUM(${playCountExpr}) DESC`;
    } else if (type === 'recent') {
      orderClause = `MAX(${lastPlayedExpr}) DESC`;
    } else if (type === 'random') {
      orderClause = 'RANDOM()';
    } else if (type === 'starred') {
      whereClause = `${lovedExpr} > 0`;
    }

    const albums = db
      .prepare(
        `SELECT t.artist, t.album, MIN(t.year) as year, MAX(t.genre) as genre, COUNT(*) as songCount,
         SUM(t.duration) as duration,
         MAX(CASE WHEN t.cover_art_path IS NOT NULL AND t.cover_art_path != '' THEN t.id ELSE NULL END) as coverTrackId
         FROM tracks t
         ${userJoinSql}
         WHERE ${whereClause}
         GROUP BY t.artist, t.album
         ORDER BY ${orderClause}
         LIMIT ? OFFSET ?`
      )
      .all(...sqlParams, size, offset) as Array<{
      artist: string;
      album: string;
      year: number | null;
      genre: string | null;
      songCount: number;
      duration: number;
      coverTrackId: number | null;
    }>;

    const mapped = albums.map((a) => ({
      id: makeAlbumId(a.artist, a.album),
      name: a.album || 'Unknown Album',
      artist: a.artist || 'Unknown Artist',
      artistId: makeArtistId(a.artist),
      songCount: a.songCount,
      duration: Math.round(a.duration || 0),
      ...(a.year ? { year: a.year } : {}),
      ...(a.genre ? { genre: a.genre } : {}),
      ...(a.coverTrackId ? { coverArt: String(a.coverTrackId) } : {}),
    }));

    sendSubsonicResponse(
      res,
      format,
      endpoint === 'getAlbumList2'
        ? { albumList2: { album: mapped } }
        : { albumList: { album: mapped } }
    );
    return true;
  }

  if (endpoint === 'search2' || endpoint === 'search3') {
    const query = (params.get('query') || '').trim().replace(/^"+|"+$/g, '');
    const artistCount = Math.min(200, Math.max(0, Number(params.get('artistCount') ?? 20)));
    const artistOffset = Math.max(0, Number(params.get('artistOffset') ?? 0));
    const albumCount = Math.min(200, Math.max(0, Number(params.get('albumCount') ?? 20)));
    const albumOffset = Math.max(0, Number(params.get('albumOffset') ?? 0));
    const songCount = Math.min(500, Math.max(0, Number(params.get('songCount') ?? 20)));
    const songOffset = Math.max(0, Number(params.get('songOffset') ?? 0));

    const like = `%${query}%`;
    const artists =
      artistCount > 0
        ? (db
            .prepare(
              `SELECT artist, COUNT(DISTINCT album) as albumCount,
               MAX(CASE WHEN cover_art_path IS NOT NULL AND cover_art_path != '' THEN id ELSE NULL END) as coverTrackId
               FROM tracks WHERE (? = '' OR artist LIKE ?)
               GROUP BY artist ORDER BY artist COLLATE NOCASE ASC LIMIT ? OFFSET ?`
            )
            .all(query, like, artistCount, artistOffset) as Array<{
            artist: string;
            albumCount: number;
            coverTrackId: number | null;
          }>).map((a) => ({
            id: makeArtistId(a.artist),
            name: a.artist,
            albumCount: a.albumCount,
            ...(a.coverTrackId ? { coverArt: String(a.coverTrackId) } : {}),
          }))
        : [];

    const albums =
      albumCount > 0
        ? (db
            .prepare(
              `SELECT artist, album, MIN(year) as year, MAX(genre) as genre, COUNT(*) as songCount, SUM(duration) as duration,
               MAX(CASE WHEN cover_art_path IS NOT NULL AND cover_art_path != '' THEN id ELSE NULL END) as coverTrackId
               FROM tracks WHERE (? = '' OR album LIKE ? OR artist LIKE ?)
               GROUP BY artist, album ORDER BY album COLLATE NOCASE ASC LIMIT ? OFFSET ?`
            )
            .all(query, like, like, albumCount, albumOffset) as Array<{
            artist: string;
            album: string;
            year: number | null;
            genre: string | null;
            songCount: number;
            duration: number;
            coverTrackId: number | null;
          }>).map((a) => ({
            id: makeAlbumId(a.artist, a.album),
            name: a.album,
            artist: a.artist,
            artistId: makeArtistId(a.artist),
            songCount: a.songCount,
            duration: Math.round(a.duration || 0),
            ...(a.year ? { year: a.year } : {}),
            ...(a.genre ? { genre: a.genre } : {}),
            ...(a.coverTrackId ? { coverArt: String(a.coverTrackId) } : {}),
          }))
        : [];

    const songs =
      songCount > 0
        ? (
            db
              .prepare(
                `${getTracksWithUserStateSql(userId)}
                 WHERE (? = '' OR t.title LIKE ? OR t.artist LIKE ? OR t.album LIKE ?)
                 ORDER BY t.title COLLATE NOCASE ASC LIMIT ? OFFSET ?`
              )
              .all(query, like, like, like, songCount, songOffset) as Array<
              TrackRow & { user_loved?: number; user_rating?: number; user_play_count?: number }
            >
          ).map(mapTrackToSubsonicSong)
        : [];

    const resultKey = endpoint === 'search3' ? 'searchResult3' : 'searchResult2';
    sendSubsonicResponse(res, format, {
      [resultKey]: { artist: artists, album: albums, song: songs },
    });
    return true;
  }

  // Playlists
  if (endpoint === 'getPlaylists') {
    const rows = db
      .prepare(
        `SELECT p.*, COUNT(pt.track_id) as songCount, COALESCE(SUM(t.duration), 0) as duration
         FROM playlists p
         LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
         LEFT JOIN tracks t ON t.id = pt.track_id
         WHERE COALESCE(p.media_type, 'music') = 'music'
         GROUP BY p.id
         ORDER BY p.name COLLATE NOCASE ASC`
      )
      .all() as Array<{
      id: number;
      name: string;
      owner_user: string | null;
      created_at: string;
      songCount: number;
      duration: number;
    }>;

    sendSubsonicResponse(res, format, {
      playlists: {
        playlist: rows.map((p) => ({
          id: `pl_${p.id}`,
          name: p.name,
          owner: p.owner_user || caller.username,
          public: true,
          songCount: p.songCount,
          duration: Math.round(p.duration || 0),
          created: p.created_at || new Date().toISOString(),
        })),
      },
    });
    return true;
  }

  if (endpoint === 'getPlaylist') {
    const plId = parsePlaylistId(params.get('id') || '');
    if (!plId) {
      sendSubsonicError(res, format, 10, 'Missing playlist id.');
      return true;
    }
    const pl = db.prepare('SELECT * FROM playlists WHERE id = ?').get(plId) as
      | { id: number; name: string; owner_user: string | null; created_at: string }
      | undefined;
    if (!pl) {
      sendSubsonicError(res, format, 70, 'Playlist not found.');
      return true;
    }
    const tracks = db
      .prepare(
        `${getTracksWithUserStateSql(userId)}
         INNER JOIN playlist_tracks pt ON pt.track_id = t.id
         WHERE pt.playlist_id = ?
         ORDER BY pt.position ASC, pt.id ASC`
      )
      .all(plId) as Array<
      TrackRow & { user_loved?: number; user_rating?: number; user_play_count?: number }
    >;

    sendSubsonicResponse(res, format, {
      playlist: {
        id: `pl_${pl.id}`,
        name: pl.name,
        owner: pl.owner_user || caller.username,
        public: true,
        songCount: tracks.length,
        duration: Math.round(tracks.reduce((s, t) => s + Number(t.duration || 0), 0)),
        created: pl.created_at || new Date().toISOString(),
        entry: tracks.map(mapTrackToSubsonicSong),
      },
    });
    return true;
  }

  if (
    endpoint === 'createPlaylist' ||
    endpoint === 'updatePlaylist' ||
    endpoint === 'deletePlaylist'
  ) {
    const hasPlaylistScope = !scopes || scopes.includes('playlists:write');
    if (!hasPlaylistScope || (!caller.isSuperAdmin && caller.permissions.playlists < 1)) {
      sendSubsonicError(res, format, 50, 'User is not authorized to modify playlists.');
      return true;
    }

    if (endpoint === 'deletePlaylist') {
      const plId = parsePlaylistId(params.get('id') || '');
      if (!plId) {
        sendSubsonicError(res, format, 10, 'Missing playlist id.');
        return true;
      }
      db.prepare('DELETE FROM playlists WHERE id = ?').run(plId);
      sendSubsonicResponse(res, format, {});
      return true;
    }

    if (endpoint === 'createPlaylist') {
      const existingId = parsePlaylistId(params.get('playlistId') || '');
      const name = (params.get('name') || 'New Playlist').trim();
      const songIds = params
        .getAll('songId')
        .map(parseNumericTrackId)
        .filter((n): n is number => n !== null);

      let targetId = existingId;
      if (targetId) {
        db.prepare('UPDATE playlists SET name = ? WHERE id = ?').run(name, targetId);
        db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ?').run(targetId);
      } else {
        const ins = db
          .prepare(
            "INSERT INTO playlists (name, is_smart, media_type, owner_user) VALUES (?, 0, 'music', ?)"
          )
          .run(name, caller.username);
        targetId = Number(ins.lastInsertRowid);
      }
      const insTrack = db.prepare(
        'INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?)'
      );
      songIds.forEach((tid, idx) => insTrack.run(targetId, tid, idx));
      sendSubsonicResponse(res, format, {
        playlist: { id: `pl_${targetId}`, name, songCount: songIds.length },
      });
      return true;
    }

    // updatePlaylist
    const plId = parsePlaylistId(params.get('playlistId') || '');
    if (!plId) {
      sendSubsonicError(res, format, 10, 'Missing playlistId.');
      return true;
    }
    const newName = params.get('name');
    if (newName) {
      db.prepare('UPDATE playlists SET name = ? WHERE id = ?').run(newName.trim(), plId);
    }
    const toRemove = params
      .getAll('songIndexToRemove')
      .map((s) => Number(s))
      .filter((n) => Number.isInteger(n) && n >= 0);
    if (toRemove.length > 0) {
      const rows = db
        .prepare('SELECT id FROM playlist_tracks WHERE playlist_id = ? ORDER BY position ASC, id ASC')
        .all(plId) as Array<{ id: number }>;
      const del = db.prepare('DELETE FROM playlist_tracks WHERE id = ?');
      for (const idx of toRemove) {
        if (rows[idx]) del.run(rows[idx].id);
      }
    }
    const toAdd = params
      .getAll('songIdToAdd')
      .map(parseNumericTrackId)
      .filter((n): n is number => n !== null);
    if (toAdd.length > 0) {
      const maxPos =
        (
          db
            .prepare('SELECT COALESCE(MAX(position), -1) as m FROM playlist_tracks WHERE playlist_id = ?')
            .get(plId) as { m: number }
        )?.m ?? -1;
      const ins = db.prepare(
        'INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?)'
      );
      toAdd.forEach((tid, i) => ins.run(plId, tid, maxPos + 1 + i));
    }
    sendSubsonicResponse(res, format, {});
    return true;
  }

  // Per-user starred list (Symfonium / OpenSubsonic favorites sync)
  if (endpoint === 'getStarred' || endpoint === 'getStarred2') {
    const starredWhere =
      userId !== null ? 'WHERE COALESCE(uts.loved, 0) > 0' : 'WHERE COALESCE(t.is_loved, 0) > 0';
    const rows = db
      .prepare(
        `${getTracksWithUserStateSql(userId)}
         ${starredWhere}
         ORDER BY t.artist COLLATE NOCASE ASC, t.album COLLATE NOCASE ASC, t.disc_num ASC, t.track_num ASC`
      )
      .all() as TrackWithUserState[];

    const songs = rows.map(mapTrackToSubsonicSong);
    const resultKey = endpoint === 'getStarred2' ? 'starred2' : 'starred';
    sendSubsonicResponse(res, format, {
      [resultKey]: {
        artist: [],
        album: [],
        song: songs,
      },
    });
    return true;
  }

  // Per-user feedback & scrobbling
  if (endpoint === 'star' || endpoint === 'unstar') {
    const lovedVal = endpoint === 'star' ? 1 : 0;
    const targetTrackIdSet = new Set<number>();

    const collectTargetIds = (rawValues: string[]) => {
      for (const raw of rawValues) {
        const trimmed = raw.trim();
        if (!trimmed) continue;
        const numId = parseNumericTrackId(trimmed);
        if (numId !== null) {
          targetTrackIdSet.add(numId);
          continue;
        }
        if (trimmed.startsWith('al_')) {
          const decoded = decodeAlbumId(trimmed);
          if (decoded) {
            const albumRows = db
              .prepare('SELECT id FROM tracks WHERE artist = ? AND album = ?')
              .all(decoded.artist, decoded.album) as Array<{ id: number }>;
            for (const r of albumRows) targetTrackIdSet.add(r.id);
          }
          continue;
        }
        if (trimmed.startsWith('ar_')) {
          const artistName = decodeArtistId(trimmed);
          if (artistName) {
            const artistRows = db
              .prepare('SELECT id FROM tracks WHERE artist = ?')
              .all(artistName) as Array<{ id: number }>;
            for (const r of artistRows) targetTrackIdSet.add(r.id);
          }
        }
      }
    };

    collectTargetIds(params.getAll('id'));
    collectTargetIds(params.getAll('albumId'));
    collectTargetIds(params.getAll('artistId'));

    const targetIds = Array.from(targetTrackIdSet);
    const rowsToUpdate: Array<TrackRow & { nextRating?: number }> = [];
    for (const tid of targetIds) {
      const row = db
        .prepare(
          'SELECT id, track_uid, artist, title, album, mbid_recording, duration, local_star_rating, is_loved FROM tracks WHERE id = ?'
        )
        .get(tid) as TrackRow | undefined;
      if (!row) continue;
      let nextRating: number | undefined;
      if (
        lovedVal === 1 &&
        (row.local_star_rating ?? 0) === 0 &&
        settings.autoStarOnLove != null
      ) {
        nextRating = Math.max(0, Math.min(5, Math.round(Number(settings.autoStarOnLove) * 2) / 2));
      }
      rowsToUpdate.push({ ...row, nextRating });
    }

    let currentRev = 0;
    if (rowsToUpdate.length > 0) {
      const upsertLovedStmt = db.prepare(
        `INSERT INTO user_track_state (user_id, track_uid, loved)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id, track_uid) DO UPDATE SET loved = excluded.loved`
      );
      const upsertLovedRatingStmt = db.prepare(
        `INSERT INTO user_track_state (user_id, track_uid, loved, rating)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, track_uid) DO UPDATE SET
           loved = excluded.loved,
           rating = excluded.rating`
      );
      const updateTrackLovedStmt = db.prepare('UPDATE tracks SET is_loved = ? WHERE id = ?');
      const updateTrackLovedRatingStmt = db.prepare(
        'UPDATE tracks SET is_loved = ?, local_star_rating = ? WHERE id = ?'
      );
      const setSyncRevStmt = db.prepare('UPDATE tracks SET sync_rev = ? WHERE id = ?');

      const tx = db.transaction(() => {
        for (const row of rowsToUpdate) {
          if (row.nextRating !== undefined) {
            updateTrackLovedRatingStmt.run(lovedVal, row.nextRating, row.id);
            if (userId !== null && row.track_uid) {
              upsertLovedRatingStmt.run(userId, row.track_uid, lovedVal, row.nextRating);
            }
          } else {
            updateTrackLovedStmt.run(lovedVal, row.id);
            if (userId !== null && row.track_uid) {
              upsertLovedStmt.run(userId, row.track_uid, lovedVal);
            }
          }
        }
        currentRev = bumpLibraryRevision();
        for (const row of rowsToUpdate) {
          setSyncRevStmt.run(currentRev, row.id);
        }
      });
      tx();

      invalidateUserTasteProfile(userId ?? 0);
      emitRendererEvent('library:updated', {
        current_rev: currentRev,
        source: 'opensubsonic-star',
      });
      const lbScore: 0 | 1 = lovedVal > 0 ? 1 : 0;
      for (const row of rowsToUpdate) {
        if (row.mbid_recording) {
          void submitRecordingFeedback(caller, row, lbScore);
        }
      }
    }

    logger.info(
      'API',
      `${endpoint} processed`,
      { userId, updatedCount: rowsToUpdate.length, loved: lovedVal, currentRev },
      undefined,
      'opensubsonic'
    );
    sendSubsonicResponse(res, format, {});
    return true;
  }

  if (endpoint === 'setRating') {
    const tid = parseNumericTrackId(params.get('id') || '');
    const rawRating = params.get('rating');
    if (!tid) {
      sendSubsonicError(res, format, 10, 'Missing song id.');
      return true;
    }
    if (rawRating === null || rawRating.trim() === '' || !Number.isFinite(Number(rawRating))) {
      sendSubsonicError(res, format, 10, 'Missing or invalid rating.');
      return true;
    }
    const rating = Math.max(0, Math.min(5, Math.round(Number(rawRating))));
    const row = db
      .prepare(
        'SELECT id, track_uid, artist, title, album, mbid_recording, duration, local_star_rating, is_loved FROM tracks WHERE id = ?'
      )
      .get(tid) as TrackRow | undefined;
    if (!row) {
      sendSubsonicError(res, format, 70, 'Song not found.');
      return true;
    }

    let coupledLoved: -1 | 0 | 1 | undefined;
    if (settings.autoLoveOnStarMin != null && rating >= Number(settings.autoLoveOnStarMin)) {
      coupledLoved = 1;
    } else if (
      settings.autoDislikeOnStarMax != null &&
      rating > 0 &&
      rating <= Number(settings.autoDislikeOnStarMax)
    ) {
      coupledLoved = -1;
    }

    let currentRev = 0;
    const tx = db.transaction(() => {
      if (coupledLoved !== undefined) {
        db.prepare('UPDATE tracks SET local_star_rating = ?, is_loved = ? WHERE id = ?').run(
          rating,
          coupledLoved,
          tid
        );
        if (userId !== null && row.track_uid) {
          db.prepare(
            `INSERT INTO user_track_state (user_id, track_uid, rating, loved)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(user_id, track_uid) DO UPDATE SET
               rating = excluded.rating,
               loved = excluded.loved`
          ).run(userId, row.track_uid, rating, coupledLoved);
        }
      } else {
        db.prepare('UPDATE tracks SET local_star_rating = ? WHERE id = ?').run(rating, tid);
        if (userId !== null && row.track_uid) {
          db.prepare(
            `INSERT INTO user_track_state (user_id, track_uid, rating)
             VALUES (?, ?, ?)
             ON CONFLICT(user_id, track_uid) DO UPDATE SET rating = excluded.rating`
          ).run(userId, row.track_uid, rating);
        }
      }
      currentRev = bumpLibraryRevision();
      db.prepare('UPDATE tracks SET sync_rev = ? WHERE id = ?').run(currentRev, tid);
    });
    tx();

    invalidateUserTasteProfile(userId ?? 0);
    emitRendererEvent('library:updated', {
      current_rev: currentRev,
      source: 'opensubsonic-rating',
    });
    if (coupledLoved !== undefined && row.mbid_recording) {
      void submitRecordingFeedback(caller, row, coupledLoved);
    }

    logger.info(
      'API',
      'setRating processed',
      { userId, trackId: tid, rating, coupledLoved, currentRev },
      undefined,
      'opensubsonic'
    );
    sendSubsonicResponse(res, format, {});
    return true;
  }

  if (endpoint === 'scrobble') {
    const rawIds = params.getAll('id');
    const rawTimes = params.getAll('time');
    const trackIds = rawIds
      .map(parseNumericTrackId)
      .filter((n): n is number => n !== null);
    if (trackIds.length === 0) {
      sendSubsonicError(res, format, 10, 'Missing song id.');
      return true;
    }

    const rawSubmission = params.get('submission');
    const isSubmission =
      rawSubmission === null || rawSubmission.trim() === ''
        ? true
        : !['false', '0', 'no'].includes(rawSubmission.trim().toLowerCase());
    if (isSubmission && scopes && !scopes.includes('music:scrobble')) {
      sendSubsonicError(res, format, 50, 'API key lacks music:scrobble scope.');
      return true;
    }

    const completedEntries: Array<{ row: TrackRow; playedMs: number }> = [];
    for (let i = 0; i < trackIds.length; i++) {
      const tid = trackIds[i];
      const row = db
        .prepare(
          'SELECT id, track_uid, artist, title, album, mbid_recording, duration FROM tracks WHERE id = ?'
        )
        .get(tid) as TrackRow | undefined;
      if (!row) continue;

      if (!isSubmission) {
        void submitNowPlaying(caller, row);
        continue;
      }

      const rawTimeNum = Number(rawTimes[i] ?? rawTimes[0]);
      const playedMs =
        Number.isFinite(rawTimeNum) && rawTimeNum > 0
          ? rawTimeNum > 1e12
            ? rawTimeNum
            : rawTimeNum * 1000
          : Date.now();

      if (
        !wasRecentlyScrobbled(userId, tid, playedMs) &&
        !completedEntries.some(
          (e) =>
            e.row.id === tid &&
            Math.abs(e.playedMs - playedMs) < SCROBBLE_DEDUPE_WINDOW_MS
        )
      ) {
        completedEntries.push({ row, playedMs });
      }
    }

    const scrobbleResult = recordCompletedScrobbles(
      db,
      caller,
      completedEntries,
      'opensubsonic-scrobble'
    );

    logger.info(
      'API',
      `scrobble processed (submission=${isSubmission})`,
      {
        userId,
        trackIds,
        submission: isSubmission,
        recordedCount: scrobbleResult.recordedCount,
        updatedRows: scrobbleResult.updatedRows,
        currentRev: scrobbleResult.currentRev,
      },
      undefined,
      'opensubsonic'
    );
    sendSubsonicResponse(res, format, {});
    return true;
  }

  // OpenSubsonic Bookmarks + Symfonium Completed-Play Scrobble Inference
  if (endpoint === 'createBookmark') {
    const tid = parseNumericTrackId(params.get('id') || '');
    if (!tid) {
      sendSubsonicError(res, format, 10, 'Missing song id.');
      return true;
    }
    const track = db
      .prepare('SELECT * FROM tracks WHERE id = ?')
      .get(tid) as TrackRow | undefined;
    if (!track) {
      sendSubsonicError(res, format, 70, 'Song not found.');
      return true;
    }

    const positionMs = Math.max(0, Math.round(Number(params.get('position')) || 0));
    const durationMs = Math.max(0, Math.round(Number(track.duration || 0) * 1000));
    const comment = (params.get('comment') || '').slice(0, 500);
    const now = Date.now();
    const canScrobble = !scopes || scopes.includes('music:scrobble');
    const shouldInferCompletion =
      canScrobble &&
      isNearEndBookmark(positionMs, durationMs) &&
      !wasRecentlyScrobbled(userId, tid, now);

    let currentRev = 0;
    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO user_bookmarks (user_id, track_id, position_ms, comment, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, track_id) DO UPDATE SET
           position_ms = excluded.position_ms,
           comment = excluded.comment,
           updated_at = excluded.updated_at`
      ).run(userId ?? 0, tid, positionMs, comment, now, now);

      if (shouldInferCompletion) {
        applyCompletedScrobbleInTx(db, userId, track, now);
        currentRev = bumpLibraryRevision();
        db.prepare('UPDATE tracks SET sync_rev = ? WHERE id = ?').run(currentRev, tid);
      }
    });
    tx();

    if (shouldInferCompletion) {
      finalizeCompletedScrobbles(
        caller,
        [{ row: track, playedMs: now }],
        currentRev,
        'opensubsonic-bookmark'
      );
    }

    logger.info(
      'API',
      'createBookmark processed',
      {
        userId,
        trackId: tid,
        positionMs,
        durationMs,
        inferredScrobble: shouldInferCompletion,
        currentRev,
      },
      undefined,
      'opensubsonic'
    );
    sendSubsonicResponse(res, format, {});
    return true;
  }

  if (endpoint === 'getBookmarks') {
    const rows = db
      .prepare(
        `SELECT b.position_ms, b.comment, b.created_at, b.updated_at, t.*,
         COALESCE(uts.loved, 0) as user_loved,
         COALESCE(uts.rating, 0) as user_rating,
         COALESCE(uts.play_count, 0) as user_play_count,
         uts.last_played_at as user_last_played_at
         FROM user_bookmarks b
         INNER JOIN tracks t ON t.id = b.track_id
         LEFT JOIN user_track_state uts ON uts.track_uid = t.track_uid AND uts.user_id = ?
         WHERE b.user_id = ?
         ORDER BY b.updated_at DESC`
      )
      .all(userId ?? 0, userId ?? 0) as Array<
      TrackWithUserState & {
        position_ms: number;
        comment: string | null;
        created_at: number;
        updated_at: number;
      }
    >;
    sendSubsonicResponse(res, format, {
      bookmarks: {
        bookmark: rows.map((r) => ({
          position: r.position_ms,
          username: caller.username,
          comment: r.comment || '',
          created: new Date(r.created_at).toISOString(),
          changed: new Date(r.updated_at).toISOString(),
          entry: mapTrackToSubsonicSong(r),
        })),
      },
    });
    return true;
  }

  if (endpoint === 'deleteBookmark') {
    const tid = parseNumericTrackId(params.get('id') || '');
    if (!tid) {
      sendSubsonicError(res, format, 10, 'Missing song id.');
      return true;
    }

    const now = Date.now();
    const canScrobble = !scopes || scopes.includes('music:scrobble');
    let positionMs = 0;
    let durationMs = 0;
    let inferredTrack: TrackRow | null = null;
    let currentRev = 0;

    const tx = db.transaction(() => {
      const existing = db
        .prepare('SELECT position_ms FROM user_bookmarks WHERE user_id = ? AND track_id = ?')
        .get(userId ?? 0, tid) as { position_ms: number } | undefined;
      db.prepare('DELETE FROM user_bookmarks WHERE user_id = ? AND track_id = ?').run(userId ?? 0, tid);

      const track = db
        .prepare('SELECT * FROM tracks WHERE id = ?')
        .get(tid) as TrackRow | undefined;
      durationMs = Math.max(0, Math.round(Number(track?.duration || 0) * 1000));
      positionMs = existing?.position_ms ?? 0;

      if (
        existing &&
        track &&
        canScrobble &&
        isQualifiedDeleteBookmark(positionMs, durationMs) &&
        !wasRecentlyScrobbled(userId, tid, now)
      ) {
        applyCompletedScrobbleInTx(db, userId, track, now);
        currentRev = bumpLibraryRevision();
        db.prepare('UPDATE tracks SET sync_rev = ? WHERE id = ?').run(currentRev, tid);
        inferredTrack = track;
      }
    });
    tx();

    if (inferredTrack) {
      finalizeCompletedScrobbles(
        caller,
        [{ row: inferredTrack, playedMs: now }],
        currentRev,
        'opensubsonic-bookmark'
      );
    }

    logger.info(
      'API',
      'deleteBookmark processed',
      {
        userId,
        trackId: tid,
        positionMs,
        durationMs,
        inferredScrobble: Boolean(inferredTrack),
        currentRev,
      },
      undefined,
      'opensubsonic'
    );
    sendSubsonicResponse(res, format, {});
    return true;
  }

  // Media streaming, download, cover art
  if (endpoint === 'stream' || endpoint === 'download') {
    if (scopes && !scopes.includes('music:stream')) {
      sendSubsonicError(res, format, 50, 'API key lacks music:stream scope.', 403);
      return true;
    }
    const tid = parseNumericTrackId(params.get('id') || '');
    if (!tid) {
      sendSubsonicError(res, format, 10, 'Missing song id.', 400);
      return true;
    }
    const track = db.prepare('SELECT * FROM tracks WHERE id = ?').get(tid) as
      | TrackRow
      | undefined;
    if (!track) {
      sendSubsonicError(res, format, 70, 'Song not found.', 404);
      return true;
    }
    const filePath = resolveReachableTrackPath(track);
    if (!filePath || !fs.existsSync(filePath)) {
      sendSubsonicError(res, format, 70, 'Audio file unavailable on host.', 404);
      return true;
    }

    if (endpoint === 'download') {
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${path.basename(filePath).replace(/"/g, '')}"`
      );
      serveByteRangeFile(filePath, req, res);
      return true;
    }

    const maxBitRate = Number(params.get('maxBitRate')) || 0;
    const reqFormat = (params.get('format') || 'raw').toLowerCase();
    const ffmpegBin = settings.ffmpegBinaryPath || 'ffmpeg';
    const shouldTranscode =
      settings.transcoderEnabled !== false &&
      reqFormat !== 'raw' &&
      maxBitRate > 0 &&
      (track.bitrate <= 0 || maxBitRate < track.bitrate) &&
      (ffmpegBin === 'ffmpeg' || fs.existsSync(ffmpegBin));

    if (shouldTranscode) {
      const targetFormat = reqFormat === 'opus' ? 'opus' : reqFormat === 'aac' ? 'adts' : 'mp3';
      const mime =
        targetFormat === 'opus'
          ? 'audio/ogg'
          : targetFormat === 'adts'
          ? 'audio/aac'
          : 'audio/mpeg';
      res.writeHead(200, {
        'Content-Type': mime,
        'Access-Control-Allow-Origin': '*',
      });
      const ff = spawn(ffmpegBin, [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        filePath,
        '-vn',
        '-b:a',
        `${maxBitRate}k`,
        '-f',
        targetFormat,
        'pipe:1',
      ]);
      ff.stdout.pipe(res);
      ff.on('error', (err) => {
        logger.warn(
          'API',
          'OpenSubsonic FFmpeg transcode error',
          { error: err.message },
          undefined,
          'opensubsonic'
        );
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
      req.on('close', () => {
        ff.kill('SIGKILL');
      });
      return true;
    }

    serveByteRangeFile(filePath, req, res);
    return true;
  }

  if (endpoint === 'getCoverArt') {
    const rawId = (params.get('id') || '').trim();
    let coverPath = '';

    const tid = parseNumericTrackId(rawId);
    if (tid) {
      const row = db
        .prepare('SELECT cover_art_path FROM tracks WHERE id = ?')
        .get(tid) as { cover_art_path: string | null } | undefined;
      coverPath = row?.cover_art_path || '';
    } else if (rawId.startsWith('al_')) {
      const decoded = decodeAlbumId(rawId);
      if (decoded) {
        const row = db
          .prepare(
            "SELECT cover_art_path FROM tracks WHERE artist = ? AND album = ? AND cover_art_path IS NOT NULL AND cover_art_path != '' LIMIT 1"
          )
          .get(decoded.artist, decoded.album) as { cover_art_path: string } | undefined;
        coverPath = row?.cover_art_path || '';
      }
    } else if (rawId.startsWith('ar_')) {
      const artistName = decodeArtistId(rawId);
      if (artistName) {
        const row = db
          .prepare(
            "SELECT cover_art_path FROM tracks WHERE artist = ? AND cover_art_path IS NOT NULL AND cover_art_path != '' LIMIT 1"
          )
          .get(artistName) as { cover_art_path: string } | undefined;
        coverPath = row?.cover_art_path || '';
      }
    }

    if (!coverPath || !fs.existsSync(coverPath)) {
      sendSubsonicError(res, format, 70, 'Cover art not found.', 404);
      return true;
    }
    serveByteRangeFile(coverPath, req, res);
    return true;
  }

  // Sonic Similarity (bliss-rs + CSLS hubness-debiased cosine similarity)
  if (endpoint === 'getSimilarSongs' || endpoint === 'getSimilarSongs2') {
    if (settings.sonicEnabled === false) {
      sendSubsonicError(res, format, 0, 'Sonic DNA similarity is disabled on this server.');
      return true;
    }
    const tid = parseNumericTrackId(params.get('id') || '');
    const count = Math.min(200, Math.max(1, Number(params.get('count')) || 50));
    if (!tid) {
      sendSubsonicError(res, format, 10, 'Missing song id.');
      return true;
    }
    const seed = db
      .prepare('SELECT * FROM tracks WHERE id = ?')
      .get(tid) as TrackRow | undefined;
    if (!seed) {
      sendSubsonicError(res, format, 70, 'Song not found.');
      return true;
    }

    const seedFeat = parseSonicFeatures(seed.sonic_features_json);
    let results: Array<
      TrackRow & { user_loved?: number; user_rating?: number; user_play_count?: number }
    > = [];

    if (seedFeat) {
      const seedRk = Number(seed.csls_r_k || 0);
      const candidates = db
        .prepare(
          `${getTracksWithUserStateSql(userId)}
           WHERE t.id != ? AND t.sonic_features_json IS NOT NULL AND t.sonic_features_json != ''`
        )
        .all(tid) as Array<
        TrackRow & { user_loved?: number; user_rating?: number; user_play_count?: number }
      >;

      const scored: Array<{
        score: number;
        track: TrackRow & { user_loved?: number; user_rating?: number; user_play_count?: number };
      }> = [];

      for (const cand of candidates) {
        const feat = parseSonicFeatures(cand.sonic_features_json);
        if (!feat) continue;
        const cos = cosineSimilarityUnit(seedFeat.v, feat.v);
        const cslsScore = 2 * cos - seedRk - Number(cand.csls_r_k || 0);
        scored.push({ score: cslsScore, track: cand });
      }

      scored.sort((a, b) => b.score - a.score);
      results = scored.slice(0, count).map((s) => s.track);
    }

    // Fallback to same genre/artist if Sonic DNA vectors aren't analyzed yet
    if (results.length === 0) {
      results = db
        .prepare(
          `${getTracksWithUserStateSql(userId)}
           WHERE t.id != ? AND (t.artist = ? OR (t.genre != '' AND t.genre = ?))
           ORDER BY CASE WHEN t.artist = ? THEN 0 ELSE 1 END, t.artist_relative_popularity_score DESC
           LIMIT ?`
        )
        .all(tid, seed.artist, seed.genre || '', seed.artist, count) as Array<
        TrackRow & { user_loved?: number; user_rating?: number; user_play_count?: number }
      >;
    }

    const songs = results.map(mapTrackToSubsonicSong);
    sendSubsonicResponse(
      res,
      format,
      endpoint === 'getSimilarSongs2'
        ? { similarSongs2: { song: songs } }
        : { similarSongs: { song: songs } }
    );
    return true;
  }

  sendSubsonicError(res, format, 0, `Unsupported OpenSubsonic endpoint: ${endpoint}`);
  return true;
}
