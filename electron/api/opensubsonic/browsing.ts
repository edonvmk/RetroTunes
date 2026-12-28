import { TrackRow } from '../../db';
import { cosineSimilarityUnit, parseSonicFeatures } from '../../sonicAnalyzer';
import { matchRawGenresForTokens, parseGenres } from '../../genreParser';
import {
  SubsonicRequestContext,
  sendSubsonicResponse,
  sendSubsonicError,
  makeArtistId,
  decodeArtistId,
  makeAlbumId,
  decodeAlbumId,
  parseNumericTrackId,
  mapTrackToSubsonicSong,
  mapGenreFields,
  getTracksWithUserStateSql,
} from './format';

export function handleBrowsingEndpoint(ctx: SubsonicRequestContext): boolean {
  const { res, params, format, endpoint, userId, db, settings } = ctx;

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
          ...mapGenreFields(a.genre),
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
        ...mapGenreFields(rows[0].genre),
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
    const rawRows = db
      .prepare(
        `SELECT artist, album, genre, COUNT(*) as cnt
         FROM tracks WHERE genre IS NOT NULL AND TRIM(genre) != ''
         GROUP BY artist, album, genre`
      )
      .all() as Array<{ artist: string; album: string; genre: string; cnt: number }>;
    const buckets = new Map<string, { value: string; songCount: number; albums: Set<string> }>();
    for (const row of rawRows) {
      const albumKey = `${row.artist || ''}\0${row.album || ''}`;
      for (const token of parseGenres(row.genre)) {
        const key = token.toLowerCase();
        const existing = buckets.get(key);
        if (existing) {
          existing.songCount += row.cnt;
          existing.albums.add(albumKey);
        } else {
          buckets.set(key, {
            value: token,
            songCount: row.cnt,
            albums: new Set([albumKey]),
          });
        }
      }
    }
    const rows = Array.from(buckets.values())
      .map((entry) => ({
        value: entry.value,
        songCount: entry.songCount,
        albumCount: entry.albums.size,
      }))
      .sort((a, b) => b.songCount - a.songCount || a.value.localeCompare(b.value));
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
      const candidateRows = db
        .prepare(
          `SELECT DISTINCT genre FROM tracks
           WHERE genre IS NOT NULL AND TRIM(genre) != '' AND genre LIKE ? COLLATE NOCASE`
        )
        .all(`%${genre}%`) as Array<{ genre: string }>;
      const matchedRawGenres = matchRawGenresForTokens(
        candidateRows.map((r) => r.genre),
        [genre]
      );
      if (matchedRawGenres.length === 0) {
        whereClause = '1=0';
      } else {
        whereClause = 't.genre IN (SELECT value FROM json_each(?))';
        sqlParams.push(JSON.stringify(matchedRawGenres));
      }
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
      ...mapGenreFields(a.genre),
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
            ...mapGenreFields(a.genre),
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
      const seedGenres = parseGenres(seed.genre);
      let matchedRawGenres: string[] = [];
      if (seedGenres.length > 0) {
        const distinctRows = db
          .prepare(`SELECT DISTINCT genre FROM tracks WHERE genre IS NOT NULL AND TRIM(genre) != ''`)
          .all() as Array<{ genre: string }>;
        matchedRawGenres = matchRawGenresForTokens(
          distinctRows.map((r) => r.genre),
          seedGenres
        );
      }
      if (matchedRawGenres.length > 0) {
        results = db
          .prepare(
            `${getTracksWithUserStateSql(userId)}
             WHERE t.id != ? AND (t.artist = ? OR t.genre IN (SELECT value FROM json_each(?)))
             ORDER BY CASE WHEN t.artist = ? THEN 0 ELSE 1 END, t.artist_relative_popularity_score DESC
             LIMIT ?`
          )
          .all(tid, seed.artist, JSON.stringify(matchedRawGenres), seed.artist, count) as Array<
          TrackRow & { user_loved?: number; user_rating?: number; user_play_count?: number }
        >;
      } else {
        results = db
          .prepare(
            `${getTracksWithUserStateSql(userId)}
             WHERE t.id != ? AND t.artist = ?
             ORDER BY t.artist_relative_popularity_score DESC
             LIMIT ?`
          )
          .all(tid, seed.artist, count) as Array<
          TrackRow & { user_loved?: number; user_rating?: number; user_play_count?: number }
        >;
      }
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

  return false;
}
