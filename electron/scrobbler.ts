import { getUsersDb, TrackRow } from './db';
import { logger } from './logger';
import { getSettings } from './settings';
import { CallerContext } from './auth/callerContext';
import {
  buildCallerContextForUser,
  resolvePersonalListenBrainzCredentials,
} from './auth/rbac';

const SCROBBLE_HTTP_TIMEOUT_MS = 8000;
const PLEX_HTTP_TIMEOUT_MS = 5000;

export interface PlayableTrackInput {
  track_uid?: string | null;
  artist: string;
  title: string;
  album?: string | null;
  mbid_recording?: string | null;
  duration?: number | null;
}

export interface ScrobbleQueueStats {
  pendingCount: number;
  oldestPendingAt: number | null;
  totalLogged: number;
}

export interface ScrobbleFlushResult {
  ok: boolean;
  submitted: number;
  remaining: number;
  errors: string[];
}

function normalizeMatchText(value: string | null | undefined): string {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function buildListenTrackMetadata(track: PlayableTrackInput): Record<string, unknown> {
  const additionalInfo: Record<string, unknown> = {
    media_player: 'RetroTunes',
    submission_client: 'RetroTunes ePod Suite',
    submission_client_version: '0.2.0',
  };
  if (track.mbid_recording && track.mbid_recording.trim()) {
    additionalInfo.recording_mbid = track.mbid_recording.trim();
  }
  const durationMs =
    typeof track.duration === 'number' && Number.isFinite(track.duration) && track.duration > 0
      ? Math.round(track.duration * 1000)
      : 0;
  if (durationMs > 0) {
    additionalInfo.duration_ms = durationMs;
  }

  const meta: Record<string, unknown> = {
    artist_name: track.artist || 'Unknown Artist',
    track_name: track.title || 'Unknown Track',
    additional_info: additionalInfo,
  };
  if (track.album && track.album.trim()) {
    meta.release_name = track.album.trim();
  }
  return meta;
}

/**
 * Determines whether the caller is authorized to forward verified play completions
 * to the server's configured Plex Media Server integration.
 * Uses explicit RBAC permission flags (never hardcoded role names) and resolves
 * the owning user's live permissions when authenticated via a scoped app API key.
 *
 * @param caller Active CallerContext for the playback event.
 * @returns `true` if Plex is configured and the caller is permitted to sync to Plex.
 * @calledBy `electron/scrobbler.ts` (`syncTrackCompletionToPlex`, `recordUserPlay`), `electron/api/openSubsonicRouter.ts`
 * @calls `electron/settings.ts` (`getSettings`), `electron/auth/rbac.ts` (`buildCallerContextForUser`)
 */
export function canSyncPlex(caller: CallerContext | null | undefined): boolean {
  if (!caller || caller.isGuest || caller.authSource === 'guest' || caller.authSource === 'local-pin') {
    return false;
  }
  const settings = getSettings();
  if (!settings.plexUrl?.trim() || !settings.plexToken?.trim()) {
    return false;
  }
  if (!caller.isSuperAdmin && caller.permissions.libMusic < 1) {
    return false;
  }
  if (caller.isSuperAdmin || caller.permissions.manageApiKeys >= 1 || caller.authSource === 'local-owner') {
    return true;
  }
  // Scoped OpenSubsonic API keys strip admin flags from caller.permissions; check owning user's live RBAC flags
  if (caller.userId !== null && caller.userId > 0) {
    const ownerCtx = buildCallerContextForUser(caller.userId, 'local');
    if (ownerCtx && (ownerCtx.isSuperAdmin || ownerCtx.permissions.manageApiKeys >= 1)) {
      return true;
    }
  }
  return false;
}

/**
 * Forwards a verified track completion to Plex Media Server (`:/scrobble`) when
 * Plex is configured and `canSyncPlex(caller)` permits it. Never throws or blocks.
 *
 * @param caller Active CallerContext for the playback event.
 * @param track Completed track metadata.
 * @returns Sync status indicating whether Plex accepted the completion.
 * @calledBy `electron/scrobbler.ts` (`recordUserPlay`), `electron/api/openSubsonicRouter.ts`
 * @calls `electron/scrobbler.ts` (`canSyncPlex`), `electron/settings.ts` (`getSettings`), `electron/logger.ts`
 */
export async function syncTrackCompletionToPlex(
  caller: CallerContext | null | undefined,
  track: PlayableTrackInput | TrackRow
): Promise<{ ok: boolean; synced: boolean }> {
  if (!canSyncPlex(caller)) {
    return { ok: true, synced: false };
  }
  const settings = getSettings();
  const base = (settings.plexUrl || '').trim().replace(/\/+$/, '');
  const token = (settings.plexToken || '').trim();
  if (!base || !token) {
    return { ok: true, synced: false };
  }

  const targetTitle = normalizeMatchText(track.title);
  const targetArtist = normalizeMatchText(track.artist);
  const targetAlbum = normalizeMatchText(track.album);
  if (!targetTitle) {
    return { ok: true, synced: false };
  }

  try {
    const searchUrl = `${base}/search?type=10&query=${encodeURIComponent(track.title.trim())}`;
    const searchRes = await fetch(searchUrl, {
      headers: {
        'X-Plex-Token': token,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(PLEX_HTTP_TIMEOUT_MS),
    });
    if (!searchRes.ok) {
      logger.warn(
        'INTEGRATIONS',
        `Plex track search failed with HTTP ${searchRes.status}`,
        { userId: caller?.userId ?? 0, title: track.title, artist: track.artist },
        undefined,
        'scrobbler'
      );
      return { ok: false, synced: false };
    }

    const data = (await searchRes.json()) as {
      MediaContainer?: {
        Metadata?: Array<{
          ratingKey?: string;
          title?: string;
          grandparentTitle?: string;
          parentTitle?: string;
          type?: string;
        }>;
      };
    };
    const candidates = (data.MediaContainer?.Metadata || []).filter(
      (item) => Boolean(item.ratingKey) && (!item.type || item.type === 'track')
    );

    const exactAlbumMatch = candidates.find(
      (c) =>
        normalizeMatchText(c.title) === targetTitle &&
        (!targetArtist || normalizeMatchText(c.grandparentTitle) === targetArtist) &&
        Boolean(targetAlbum) &&
        normalizeMatchText(c.parentTitle) === targetAlbum
    );
    const artistTitleMatch = candidates.find(
      (c) =>
        normalizeMatchText(c.title) === targetTitle &&
        (!targetArtist || normalizeMatchText(c.grandparentTitle) === targetArtist)
    );
    const matched = exactAlbumMatch || artistTitleMatch;

    if (!matched?.ratingKey) {
      logger.debug(
        'INTEGRATIONS',
        `Plex scrobble skipped: no matching track found for "${track.artist} - ${track.title}"`,
        { userId: caller?.userId ?? 0 },
        undefined,
        'scrobbler'
      );
      return { ok: true, synced: false };
    }

    const scrobbleUrl = `${base}/:/scrobble?identifier=com.plexapp.plugins.library&key=${encodeURIComponent(
      String(matched.ratingKey)
    )}`;
    const scrobbleRes = await fetch(scrobbleUrl, {
      headers: {
        'X-Plex-Token': token,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(PLEX_HTTP_TIMEOUT_MS),
    });

    if (scrobbleRes.ok) {
      logger.info(
        'INTEGRATIONS',
        `Synced completed play to Plex for "${track.artist} - ${track.title}"`,
        { userId: caller?.userId ?? 0, ratingKey: matched.ratingKey },
        undefined,
        'scrobbler'
      );
      return { ok: true, synced: true };
    }

    logger.warn(
      'INTEGRATIONS',
      `Plex scrobble returned HTTP ${scrobbleRes.status}`,
      { userId: caller?.userId ?? 0, ratingKey: matched.ratingKey },
      undefined,
      'scrobbler'
    );
    return { ok: false, synced: false };
  } catch (err) {
    logger.debug(
      'INTEGRATIONS',
      `Plex scrobble error: ${err instanceof Error ? err.message : String(err)}`,
      { userId: caller?.userId ?? 0, title: track.title, artist: track.artist },
      undefined,
      'scrobbler'
    );
    return { ok: false, synced: false };
  }
}

/**
 * Logs a verified play to `users.sqlite -> user_play_history`, submits to the user's
 * personal ListenBrainz token if configured (strictly never falling back to the server
 * catalog hydration key), and forwards to Plex when `canSyncPlex(caller)` is enabled.
 *
 * @param caller Active CallerContext for the play event.
 * @param track Track metadata.
 * @param playedAtSec Optional Unix timestamp in seconds (defaults to now).
 * @returns Inserted play history row ID and ListenBrainz / Plex delivery status.
 * @calledBy `electron/rpcHandlers.ts` (`tracks:recordPlay`), `electron/db.ts` (`applyPlaybackDeltaSync`), `electron/deviceSync.ts`, `electron/api/openSubsonicRouter.ts`
 * @calls `electron/db.ts` (`getUsersDb`), `electron/auth/rbac.ts` (`resolvePersonalListenBrainzCredentials`), `electron/scrobbler.ts` (`syncTrackCompletionToPlex`), `electron/logger.ts`
 */
export async function recordUserPlay(
  caller: CallerContext | null | undefined,
  track: PlayableTrackInput | TrackRow,
  playedAtSec?: number
): Promise<{ historyId: number; scrobbled: boolean; plexSynced: boolean }> {
  const usersDb = getUsersDb();
  const userId = caller?.userId ?? 0;
  const effectivePlayedAt =
    typeof playedAtSec === 'number' && Number.isFinite(playedAtSec) && playedAtSec > 0
      ? Math.floor(playedAtSec)
      : Math.floor(Date.now() / 1000);
  const durationMs =
    typeof track.duration === 'number' && Number.isFinite(track.duration) && track.duration > 0
      ? Math.round(track.duration * 1000)
      : 0;

  const info = usersDb
    .prepare(
      `INSERT INTO user_play_history (
         user_id, track_uid, artist, title, album, recording_mbid, duration_ms, played_at, scrobbled_at, scrobble_error
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, '')`
    )
    .run(
      userId,
      (track.track_uid || '').trim(),
      (track.artist || 'Unknown Artist').trim(),
      (track.title || 'Unknown Track').trim(),
      (track.album || '').trim(),
      (track.mbid_recording || '').trim(),
      durationMs,
      effectivePlayedAt
    );

  const historyId = Number(info.lastInsertRowid);
  const plexPromise = syncTrackCompletionToPlex(caller, track).catch(() => ({
    ok: false,
    synced: false,
  }));

  const personal = resolvePersonalListenBrainzCredentials(caller);
  if (!personal.token) {
    logger.debug(
      'INTEGRATIONS',
      `Logged play locally (no personal ListenBrainz token) for "${track.artist} - ${track.title}"`,
      { userId, historyId, playedAt: effectivePlayedAt },
      undefined,
      'scrobbler'
    );
    const plexRes = await plexPromise;
    return { historyId, scrobbled: false, plexSynced: plexRes.synced };
  }

  let scrobbled = false;
  try {
    const res = await fetch('https://api.listenbrainz.org/1/submit-listens', {
      method: 'POST',
      headers: {
        Authorization: `Token ${personal.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        listen_type: 'single',
        payload: [
          {
            listened_at: effectivePlayedAt,
            track_metadata: buildListenTrackMetadata(track),
          },
        ],
      }),
      signal: AbortSignal.timeout(SCROBBLE_HTTP_TIMEOUT_MS),
    });

    if (res.ok) {
      const nowSec = Math.floor(Date.now() / 1000);
      usersDb
        .prepare("UPDATE user_play_history SET scrobbled_at = ?, scrobble_error = '' WHERE id = ?")
        .run(nowSec, historyId);
      logger.info(
        'INTEGRATIONS',
        `Scrobbled play for "${track.artist} - ${track.title}"`,
        { userId, historyId, playedAt: effectivePlayedAt },
        undefined,
        'scrobbler'
      );
      scrobbled = true;
    } else {
      const errText = await res.text().catch(() => `HTTP ${res.status}`);
      usersDb
        .prepare('UPDATE user_play_history SET scrobble_error = ? WHERE id = ?')
        .run(`HTTP ${res.status}: ${errText.slice(0, 240)}`, historyId);
      logger.warn(
        'INTEGRATIONS',
        `Deferred scrobble after HTTP ${res.status}`,
        { userId, historyId, error: errText.slice(0, 240) },
        undefined,
        'scrobbler'
      );
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    usersDb
      .prepare('UPDATE user_play_history SET scrobble_error = ? WHERE id = ?')
      .run(errMsg.slice(0, 240), historyId);
    logger.debug(
      'INTEGRATIONS',
      `Queued play offline for deferred scrobble: ${errMsg}`,
      { userId, historyId },
      undefined,
      'scrobbler'
    );
  }

  const plexRes = await plexPromise;
  return { historyId, scrobbled, plexSynced: plexRes.synced };
}

/**
 * Submits a `playing_now` notification to the authenticated user's personal
 * ListenBrainz account (strictly isolated from the server hydration token).
 *
 * @param caller Active CallerContext.
 * @param track Currently playing track metadata.
 * @returns Delivery status.
 * @calledBy `electron/rpcHandlers.ts` (`tracks:nowPlaying`), `electron/api/openSubsonicRouter.ts` (`scrobble`)
 * @calls `electron/auth/rbac.ts` (`resolvePersonalListenBrainzCredentials`), `electron/logger.ts`
 */
export async function submitNowPlaying(
  caller: CallerContext | null | undefined,
  track: PlayableTrackInput | TrackRow
): Promise<{ ok: boolean; sent: boolean }> {
  const personal = resolvePersonalListenBrainzCredentials(caller);
  if (!personal.token) {
    return { ok: true, sent: false };
  }
  try {
    const res = await fetch('https://api.listenbrainz.org/1/submit-listens', {
      method: 'POST',
      headers: {
        Authorization: `Token ${personal.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        listen_type: 'playing_now',
        payload: [
          {
            track_metadata: buildListenTrackMetadata(track),
          },
        ],
      }),
      signal: AbortSignal.timeout(SCROBBLE_HTTP_TIMEOUT_MS),
    });
    if (!res.ok) {
      logger.debug(
        'INTEGRATIONS',
        `ListenBrainz now-playing returned HTTP ${res.status}`,
        { userId: caller?.userId ?? 0, title: track.title },
        undefined,
        'scrobbler'
      );
    }
    return { ok: res.ok, sent: res.ok };
  } catch (err) {
    logger.debug(
      'INTEGRATIONS',
      `ListenBrainz now-playing failed: ${err instanceof Error ? err.message : String(err)}`,
      { userId: caller?.userId ?? 0, title: track.title },
      undefined,
      'scrobbler'
    );
    return { ok: false, sent: false };
  }
}

/**
 * Submits 3-state loved/neutral/disliked recording feedback to the user's personal
 * ListenBrainz account when both a personal token and recording MBID are available.
 * Strictly never falls back to the server catalog hydration token.
 *
 * @param caller Active CallerContext.
 * @param track Track metadata containing `mbid_recording`.
 * @param score ListenBrainz feedback score (`1` loved, `0` neutral/unloved, `-1` disliked).
 * @returns Delivery status.
 * @calledBy `electron/api/openSubsonicRouter.ts` (`star`, `unstar`, `setRating`)
 * @calls `electron/auth/rbac.ts` (`resolvePersonalListenBrainzCredentials`), `electron/logger.ts`
 */
export async function submitRecordingFeedback(
  caller: CallerContext | null | undefined,
  track: PlayableTrackInput | TrackRow,
  score: -1 | 0 | 1
): Promise<{ ok: boolean; sent: boolean }> {
  const mbid = (track.mbid_recording || '').trim();
  if (!mbid) {
    return { ok: true, sent: false };
  }
  const personal = resolvePersonalListenBrainzCredentials(caller);
  if (!personal.token) {
    return { ok: true, sent: false };
  }
  try {
    const res = await fetch('https://api.listenbrainz.org/1/feedback/recording-feedback', {
      method: 'POST',
      headers: {
        Authorization: `Token ${personal.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        recording_mbid: mbid,
        score,
      }),
      signal: AbortSignal.timeout(SCROBBLE_HTTP_TIMEOUT_MS),
    });
    if (res.ok) {
      logger.info(
        'INTEGRATIONS',
        `Synced recording feedback to ListenBrainz for "${track.artist} - ${track.title}"`,
        { userId: caller?.userId ?? 0, mbid, score },
        undefined,
        'scrobbler'
      );
      return { ok: true, sent: true };
    }
    logger.warn(
      'INTEGRATIONS',
      `ListenBrainz feedback sync returned HTTP ${res.status}`,
      { userId: caller?.userId ?? 0, mbid, score },
      undefined,
      'scrobbler'
    );
    return { ok: false, sent: false };
  } catch (err) {
    logger.warn(
      'INTEGRATIONS',
      `ListenBrainz feedback sync error: ${err instanceof Error ? err.message : String(err)}`,
      { userId: caller?.userId ?? 0, mbid, score },
      undefined,
      'scrobbler'
    );
    return { ok: false, sent: false };
  }
}

/**
 * Returns pending and total local play history counts for the authenticated caller.
 *
 * @param caller Active CallerContext.
 * @returns Queue statistics from `users.sqlite -> user_play_history`.
 * @calledBy `electron/rpcHandlers.ts` (`uac:getScrobbleQueueStats`), `electron/scrobbler.ts` (`flushPendingScrobbles`)
 * @calls `electron/db.ts` (`getUsersDb`)
 */
export function getScrobbleQueueStats(caller: CallerContext | null | undefined): ScrobbleQueueStats {
  const usersDb = getUsersDb();
  const userId = caller?.userId ?? 0;
  const pendingRow = usersDb
    .prepare(
      `SELECT COUNT(*) as pendingCount, MIN(played_at) as oldestPendingAt
       FROM user_play_history
       WHERE user_id = ? AND scrobbled_at IS NULL`
    )
    .get(userId) as { pendingCount?: number; oldestPendingAt?: number | null } | undefined;

  const totalRow = usersDb
    .prepare('SELECT COUNT(*) as totalLogged FROM user_play_history WHERE user_id = ?')
    .get(userId) as { totalLogged?: number } | undefined;

  return {
    pendingCount: Number(pendingRow?.pendingCount || 0),
    oldestPendingAt:
      pendingRow?.oldestPendingAt !== null && pendingRow?.oldestPendingAt !== undefined
        ? Number(pendingRow.oldestPendingAt)
        : null,
    totalLogged: Number(totalRow?.totalLogged || 0),
  };
}

/**
 * Chronologically flushes deferred unscrobbled plays in `user_play_history` to the
 * authenticated user's personal ListenBrainz account in batches of 100.
 *
 * @param caller Active CallerContext.
 * @returns Batch flush counts and any encountered error messages.
 * @calledBy `electron/rpcHandlers.ts` (`uac:syncPendingScrobbles`)
 * @calls `electron/auth/rbac.ts` (`resolvePersonalListenBrainzCredentials`), `electron/db.ts` (`getUsersDb`), `electron/logger.ts`
 */
export async function flushPendingScrobbles(
  caller: CallerContext | null | undefined
): Promise<ScrobbleFlushResult> {
  const personal = resolvePersonalListenBrainzCredentials(caller);
  if (!personal.token) {
    return {
      ok: false,
      submitted: 0,
      remaining: getScrobbleQueueStats(caller).pendingCount,
      errors: ['No personal ListenBrainz token configured for this account.'],
    };
  }

  const usersDb = getUsersDb();
  const userId = caller?.userId ?? 0;
  const pendingRows = usersDb
    .prepare(
      `SELECT id, artist, title, album, recording_mbid, duration_ms, played_at
       FROM user_play_history
       WHERE user_id = ? AND scrobbled_at IS NULL
       ORDER BY played_at ASC, id ASC`
    )
    .all(userId) as {
    id: number;
    artist: string;
    title: string;
    album: string;
    recording_mbid: string;
    duration_ms: number;
    played_at: number;
  }[];

  if (pendingRows.length === 0) {
    return { ok: true, submitted: 0, remaining: 0, errors: [] };
  }

  let submitted = 0;
  const errors: string[] = [];
  const batchSize = 100;

  for (let i = 0; i < pendingRows.length; i += batchSize) {
    const chunk = pendingRows.slice(i, i + batchSize);
    const payload = chunk.map((row) => ({
      listened_at: row.played_at,
      track_metadata: buildListenTrackMetadata({
        artist: row.artist,
        title: row.title,
        album: row.album,
        mbid_recording: row.recording_mbid,
        duration: row.duration_ms > 0 ? row.duration_ms / 1000 : 0,
      }),
    }));

    try {
      const res = await fetch('https://api.listenbrainz.org/1/submit-listens', {
        method: 'POST',
        headers: {
          Authorization: `Token ${personal.token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          listen_type: 'import',
          payload,
        }),
        signal: AbortSignal.timeout(SCROBBLE_HTTP_TIMEOUT_MS),
      });

      if (res.ok) {
        const nowSec = Math.floor(Date.now() / 1000);
        const upd = usersDb.prepare(
          "UPDATE user_play_history SET scrobbled_at = ?, scrobble_error = '' WHERE id = ?"
        );
        usersDb.transaction(() => {
          for (const row of chunk) {
            upd.run(nowSec, row.id);
          }
        })();
        submitted += chunk.length;
      } else {
        const errText = await res.text().catch(() => `HTTP ${res.status}`);
        const msg = `HTTP ${res.status}: ${errText.slice(0, 200)}`;
        errors.push(msg);
        const updErr = usersDb.prepare(
          'UPDATE user_play_history SET scrobble_error = ? WHERE id = ?'
        );
        usersDb.transaction(() => {
          for (const row of chunk) {
            updErr.run(msg, row.id);
          }
        })();
        logger.warn(
          'INTEGRATIONS',
          `Deferred scrobble batch flush failed with HTTP ${res.status}`,
          { userId, batchCount: chunk.length, error: errText.slice(0, 200) },
          undefined,
          'scrobbler'
        );
        break;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(msg);
      const updErr = usersDb.prepare(
        'UPDATE user_play_history SET scrobble_error = ? WHERE id = ?'
      );
      usersDb.transaction(() => {
        for (const row of chunk) {
          updErr.run(msg.slice(0, 240), row.id);
        }
      })();
      logger.warn(
        'INTEGRATIONS',
        `Deferred scrobble batch flush error: ${msg}`,
        { userId, batchCount: chunk.length },
        undefined,
        'scrobbler'
      );
      break;
    }
  }

  const remaining = getScrobbleQueueStats(caller).pendingCount;
  if (submitted > 0) {
    logger.info(
      'INTEGRATIONS',
      `Flushed ${submitted} deferred scrobbles to ListenBrainz`,
      { userId, submitted, remaining },
      undefined,
      'scrobbler'
    );
  }
  return {
    ok: errors.length === 0,
    submitted,
    remaining,
    errors,
  };
}
