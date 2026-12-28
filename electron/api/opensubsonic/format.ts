import http from 'http';
import path from 'path';
import { getCoreDb, getUsersDb, TrackRow } from '../../db';
import { getSettings } from '../../settings';
import { authenticateApiKey, ApiKeyScope } from '../../auth/apiKeys';
import { buildCallerContextForUser, verifyPassword } from '../../auth/rbac';
import { CallerContext } from '../../auth/callerContext';
import { parseGenres } from '../../genreParser';

/**
 * Maps a raw `tracks.genre` string into OpenSubsonic legacy `genre` (primary)
 * plus multi-value `genres: [{ name }]` fields without mutating stored metadata.
 *
 * @param rawGenre - Raw `tracks.genre` string.
 * @returns Spread-ready OpenSubsonic genre fields object.
 * @calledBy electron/api/opensubsonic/format.ts, electron/api/opensubsonic/browsing.ts
 * @calls parseGenres
 */
export function mapGenreFields(
  rawGenre: string | null | undefined
): { genre?: string; genres?: Array<{ name: string }> } {
  const parsed = parseGenres(rawGenre);
  if (parsed.length === 0) return {};
  return {
    genre: parsed[0],
    genres: parsed.map((name) => ({ name })),
  };
}

export function toIsoUtc(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = String(raw).trim();
  if (!trimmed) return undefined;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)) {
    return `${trimmed.replace(' ', 'T')}Z`;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
}

export interface SubsonicRequestContext {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  params: URLSearchParams;
  format: ResponseFormat;
  endpoint: string;
  caller: CallerContext;
  scopes: ApiKeyScope[] | null;
  userId: number | null;
  db: ReturnType<typeof getCoreDb>;
  settings: ReturnType<typeof getSettings>;
}

const SUBSONIC_VERSION = '1.16.1';
const SERVER_TYPE = 'RetroTunes';
const SERVER_VERSION = '0.3.0';

export type ResponseFormat = 'json' | 'xml';

export interface SubsonicAuthContext {
  caller: CallerContext;
  scopes: ApiKeyScope[] | null; // null = password/session auth (full user role)
}

export function makeArtistId(artist: string): string {
  return `ar_${Buffer.from(artist || 'Unknown Artist', 'utf8').toString('base64url')}`;
}

export function decodeArtistId(id: string): string | null {
  if (!id.startsWith('ar_')) return null;
  try {
    return Buffer.from(id.slice(3), 'base64url').toString('utf8');
  } catch {
    return null;
  }
}

export function makeAlbumId(artist: string, album: string): string {
  return `al_${Buffer.from(`${artist || 'Unknown Artist'}\0${album || 'Unknown Album'}`, 'utf8').toString('base64url')}`;
}

export function decodeAlbumId(id: string): { artist: string; album: string } | null {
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

export function parseNumericTrackId(rawId: string): number | null {
  const cleaned = rawId.startsWith('tr_') ? rawId.slice(3) : rawId;
  const num = Number(cleaned);
  return Number.isInteger(num) && num > 0 ? num : null;
}

export function parsePlaylistId(rawId: string): number | null {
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

export function sendSubsonicResponse(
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

export function sendSubsonicError(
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

export async function parseSubsonicParams(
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

export async function authenticateSubsonicRequest(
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

export type TrackWithUserState = TrackRow & {
  user_loved?: number;
  user_rating?: number;
  user_play_count?: number;
  user_last_played_at?: string | null;
};

export function mapTrackToSubsonicSong(track: TrackWithUserState) {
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
    ...mapGenreFields(track.genre),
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

export function getTracksWithUserStateSql(userId: number | null): string {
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
