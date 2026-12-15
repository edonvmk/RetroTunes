import { TrackRow } from '../../db';
import {
  SubsonicRequestContext,
  sendSubsonicResponse,
  sendSubsonicError,
  parseNumericTrackId,
  parsePlaylistId,
  mapTrackToSubsonicSong,
  getTracksWithUserStateSql,
} from './format';

export function handlePlaylistsEndpoint(ctx: SubsonicRequestContext): boolean {
  const { res, params, format, endpoint, caller, scopes, userId, db } = ctx;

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


  return false;
}
