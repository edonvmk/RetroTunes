import { bumpLibraryRevision, getCoreDb, TrackRow } from '../../db';
import { CallerContext } from '../../auth/callerContext';
import { logger } from '../../logger';
import { emitRendererEvent } from '../../runtimeBus';
import {
  recordUserPlay,
  submitNowPlaying,
  submitRecordingFeedback,
} from '../../scrobbler';
import { invalidateUserTasteProfile } from '../../egenius/tasteProfile';
import { getUserFeedbackRules, resolveFeedbackAndRating } from '../../db/feedbackRules';
import {
  SubsonicRequestContext,
  TrackWithUserState,
  sendSubsonicResponse,
  sendSubsonicError,
  decodeArtistId,
  decodeAlbumId,
  parseNumericTrackId,
  mapTrackToSubsonicSong,
  getTracksWithUserStateSql,
} from './format';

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

export function wasRecentlyScrobbled(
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

export function isNearEndBookmark(positionMs: number, durationMs: number): boolean {
  if (positionMs <= 0 || durationMs <= 0) return false;
  return (
    positionMs >= durationMs * 0.85 ||
    (durationMs >= 20_000 && positionMs >= durationMs - 10_000)
  );
}

export function isQualifiedDeleteBookmark(positionMs: number, durationMs: number): boolean {
  if (positionMs <= 0) return false;
  if (durationMs > 0) {
    return positionMs >= Math.min(240_000, durationMs * 0.5);
  }
  return positionMs >= 30_000;
}

export function applyCompletedScrobbleInTx(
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

export function finalizeCompletedScrobbles(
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

export function handleAnnotationEndpoint(ctx: SubsonicRequestContext): boolean {
  const { res, params, format, endpoint, caller, scopes, userId, db } = ctx;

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
    const feedbackRules = getUserFeedbackRules(userId);
    const isUnstar = endpoint === 'unstar';
    const rowsToUpdate: Array<
      TrackWithUserState & { nextRating?: number; rulesApplied: string[] }
    > = [];
    for (const tid of targetIds) {
      const row = db
        .prepare(`${getTracksWithUserStateSql(userId)} WHERE t.id = ?`)
        .get(tid) as TrackWithUserState | undefined;
      if (!row) continue;
      const resolved = resolveFeedbackAndRating({
        userId,
        currentRating: Number(row.user_rating ?? row.local_star_rating ?? 0),
        currentLoved: Number(row.user_loved ?? row.is_loved ?? 0),
        explicitLoved: lovedVal,
        resetRatingOnUnlove: isUnstar,
        rules: feedbackRules,
      });
      const nextRating =
        resolved.ratingChanged || isUnstar ? resolved.rating : undefined;
      rowsToUpdate.push({ ...row, nextRating, rulesApplied: resolved.rulesApplied });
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
      {
        userId,
        updatedCount: rowsToUpdate.length,
        loved: lovedVal,
        rulesApplied: Array.from(new Set(rowsToUpdate.flatMap((r) => r.rulesApplied))),
        currentRev,
      },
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
      .prepare(`${getTracksWithUserStateSql(userId)} WHERE t.id = ?`)
      .get(tid) as TrackWithUserState | undefined;
    if (!row) {
      sendSubsonicError(res, format, 70, 'Song not found.');
      return true;
    }

    const feedbackRules = getUserFeedbackRules(userId);
    const resolved = resolveFeedbackAndRating({
      userId,
      currentRating: Number(row.user_rating ?? row.local_star_rating ?? 0),
      currentLoved: Number(row.user_loved ?? row.is_loved ?? 0),
      explicitRating: rating,
      rules: feedbackRules,
    });
    const coupledLoved = resolved.lovedChanged ? resolved.loved : undefined;

    let currentRev = 0;
    const tx = db.transaction(() => {
      if (coupledLoved !== undefined) {
        db.prepare('UPDATE tracks SET local_star_rating = ?, is_loved = ? WHERE id = ?').run(
          resolved.rating,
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
          ).run(userId, row.track_uid, resolved.rating, coupledLoved);
        }
      } else {
        db.prepare('UPDATE tracks SET local_star_rating = ? WHERE id = ?').run(resolved.rating, tid);
        if (userId !== null && row.track_uid) {
          db.prepare(
            `INSERT INTO user_track_state (user_id, track_uid, rating)
             VALUES (?, ?, ?)
             ON CONFLICT(user_id, track_uid) DO UPDATE SET rating = excluded.rating`
          ).run(userId, row.track_uid, resolved.rating);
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
      {
        userId,
        trackId: tid,
        rating: resolved.rating,
        coupledLoved,
        rulesApplied: resolved.rulesApplied,
        currentRev,
      },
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


  return false;
}
