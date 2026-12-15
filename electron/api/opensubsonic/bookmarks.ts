import { bumpLibraryRevision, TrackRow } from '../../db';
import { logger } from '../../logger';
import {
  SubsonicRequestContext,
  TrackWithUserState,
  sendSubsonicResponse,
  sendSubsonicError,
  parseNumericTrackId,
  mapTrackToSubsonicSong,
} from './format';
import {
  isNearEndBookmark,
  isQualifiedDeleteBookmark,
  wasRecentlyScrobbled,
  applyCompletedScrobbleInTx,
  finalizeCompletedScrobbles,
} from './annotation';

export function handleBookmarksEndpoint(ctx: SubsonicRequestContext): boolean {
  const { res, params, format, endpoint, caller, scopes, userId, db } = ctx;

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


  return false;
}
