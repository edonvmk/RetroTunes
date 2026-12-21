import type Database from 'better-sqlite3';

export function initCoreSchema(coreDb: Database.Database): void {
  coreDb.exec(`
    CREATE TABLE IF NOT EXISTS tracks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      track_uid TEXT,
      sync_rev INTEGER DEFAULT 0,
      remote_nfs_path TEXT UNIQUE NOT NULL,
      alternate_paths TEXT DEFAULT '[]',
      local_cache_path TEXT,
      keep_cached INTEGER DEFAULT 0,
      title TEXT NOT NULL,
      artist TEXT NOT NULL,
      album TEXT NOT NULL,
      genre TEXT DEFAULT '',
      year INTEGER,
      track_num INTEGER,
      disc_num INTEGER,
      duration REAL DEFAULT 0,
      bitrate INTEGER DEFAULT 0,
      file_size INTEGER DEFAULT 0,
      format TEXT DEFAULT '',
      cover_art_path TEXT,
      lrc_path TEXT,
      lyrics_last_checked_at INTEGER,
      mbid_recording TEXT,
      mbid_artist TEXT,
      global_listen_count INTEGER DEFAULT 0,
      lb_unique_listeners INTEGER DEFAULT 0,
      audiodb_listeners INTEGER DEFAULT 0,
      artist_top_track_plays INTEGER DEFAULT 0,
      artist_total_plays INTEGER DEFAULT 0,
      artist_median_listen_count REAL DEFAULT 0,
      artist_relative_popularity_score REAL DEFAULT 0,
      popularity_last_checked_at INTEGER,
      sonic_dna TEXT DEFAULT '',
      sonic_zorder INTEGER,
      sonic_features_json TEXT DEFAULT '',
      csls_r_k REAL DEFAULT 0,
      sonic_analyzed_at TEXT,
      local_star_rating INTEGER DEFAULT 0,
      is_loved INTEGER DEFAULT 0,
      play_count INTEGER DEFAULT 0,
      last_played TEXT,
      date_added TEXT DEFAULT (datetime('now')),
      metadata_loaded INTEGER DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist);
    CREATE INDEX IF NOT EXISTS idx_tracks_album ON tracks(album);
    CREATE INDEX IF NOT EXISTS idx_tracks_genre ON tracks(genre);
    CREATE INDEX IF NOT EXISTS idx_tracks_popularity ON tracks(artist_relative_popularity_score DESC);
    CREATE INDEX IF NOT EXISTS idx_tracks_rating ON tracks(local_star_rating DESC);
    CREATE INDEX IF NOT EXISTS idx_tracks_loved ON tracks(is_loved);
    CREATE INDEX IF NOT EXISTS idx_tracks_sort_artist_album ON tracks(artist COLLATE NOCASE, album COLLATE NOCASE, disc_num, track_num);

    CREATE VIRTUAL TABLE IF NOT EXISTS tracks_fts USING fts5(
      title,
      artist,
      album,
      genre,
      remote_nfs_path,
      content='tracks',
      content_rowid='id'
    );

    CREATE TRIGGER IF NOT EXISTS tracks_ai AFTER INSERT ON tracks BEGIN
      INSERT INTO tracks_fts(rowid, title, artist, album, genre, remote_nfs_path)
      VALUES (new.id, new.title, new.artist, new.album, new.genre, new.remote_nfs_path);
    END;

    CREATE TRIGGER IF NOT EXISTS tracks_ad AFTER DELETE ON tracks BEGIN
      INSERT INTO tracks_fts(tracks_fts, rowid, title, artist, album, genre, remote_nfs_path)
      VALUES ('delete', old.id, old.title, old.artist, old.album, old.genre, old.remote_nfs_path);
    END;

    DROP TRIGGER IF EXISTS tracks_au;
    CREATE TRIGGER tracks_au AFTER UPDATE OF title, artist, album, genre, remote_nfs_path ON tracks BEGIN
      INSERT INTO tracks_fts(tracks_fts, rowid, title, artist, album, genre, remote_nfs_path)
      VALUES ('delete', old.id, old.title, old.artist, old.album, old.genre, old.remote_nfs_path);
      INSERT INTO tracks_fts(rowid, title, artist, album, genre, remote_nfs_path)
      VALUES (new.id, new.title, new.artist, new.album, new.genre, new.remote_nfs_path);
    END;

    CREATE TABLE IF NOT EXISTS playlists (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      is_smart INTEGER DEFAULT 0,
      media_type TEXT DEFAULT 'music',
      smart_rules_json TEXT,
      track_limit INTEGER,
      limit_type TEXT DEFAULT 'tracks',
      limit_value REAL,
      selection_method TEXT DEFAULT 'popularity_desc',
      keep_cached INTEGER DEFAULT 0,
      last_synced_hash TEXT,
      owner_user TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE VIEW IF NOT EXISTS smart_playlists AS
      SELECT * FROM playlists WHERE is_smart = 1;

    CREATE TABLE IF NOT EXISTS playlist_tracks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      playlist_id INTEGER NOT NULL,
      track_id INTEGER NOT NULL,
      position INTEGER DEFAULT 0,
      FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
      FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_playlist_tracks_pid ON playlist_tracks(playlist_id, position);

    CREATE TABLE IF NOT EXISTS devices (
      uuid TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      mount_path TEXT NOT NULL,
      device_type TEXT NOT NULL,
      profile_json TEXT NOT NULL,
      last_connected TEXT,
      last_synced TEXT
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS network_shares (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      host TEXT NOT NULL,
      protocol TEXT DEFAULT 'nfs',
      export_path TEXT NOT NULL,
      username TEXT DEFAULT '',
      auto_connect INTEGER DEFAULT 1,
      mount_point TEXT DEFAULT '',
      status TEXT DEFAULT 'unmounted',
      last_error TEXT,
      music_subpath TEXT DEFAULT 'Music',
      movies_subpath TEXT DEFAULT 'Movies',
      tv_subpath TEXT DEFAULT 'TV Shows',
      music_videos_subpath TEXT DEFAULT 'Music Videos',
      books_subpath TEXT DEFAULT 'Books',
      audiobooks_subpath TEXT DEFAULT 'Audiobooks',
      photos_subpath TEXT DEFAULT 'Photos',
      transcode_cache_subpath TEXT DEFAULT 'rTunesCache',
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS device_play_state (
      device_uuid TEXT NOT NULL,
      track_id INTEGER NOT NULL,
      last_synced_device_count INTEGER DEFAULT 0,
      updated_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (device_uuid, track_id)
    );

    CREATE TABLE IF NOT EXISTS artist_genre_weights (
      artist_key TEXT NOT NULL,
      genre_tag TEXT NOT NULL,
      weight REAL NOT NULL,
      PRIMARY KEY (artist_key, genre_tag)
    );
    CREATE INDEX IF NOT EXISTS idx_artist_genre_tag ON artist_genre_weights(genre_tag);
    CREATE INDEX IF NOT EXISTS idx_artist_genre_key ON artist_genre_weights(artist_key);

    CREATE TABLE IF NOT EXISTS subgenre_affinity_matrix (
      genre_x TEXT NOT NULL,
      genre_y TEXT NOT NULL,
      similarity REAL NOT NULL,
      is_user_locked INTEGER DEFAULT 0,
      updated_at INTEGER DEFAULT 0,
      PRIMARY KEY (genre_x, genre_y)
    );
    CREATE INDEX IF NOT EXISTS idx_subgenre_matrix_x ON subgenre_affinity_matrix(genre_x);
    CREATE INDEX IF NOT EXISTS idx_subgenre_matrix_y ON subgenre_affinity_matrix(genre_y);

    CREATE TABLE IF NOT EXISTS smart_playlist_exclusions (
      smart_playlist_id TEXT NOT NULL,
      track_id INTEGER NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (smart_playlist_id, track_id)
    );

    CREATE TABLE IF NOT EXISTS sync_tombstones (
      track_uid TEXT PRIMARY KEY,
      deleted_rev INTEGER NOT NULL,
      deleted_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_sync_tombstones_rev ON sync_tombstones(deleted_rev);

    CREATE TABLE IF NOT EXISTS user_track_state (
      user_id INTEGER NOT NULL,
      track_uid TEXT NOT NULL,
      play_count INTEGER DEFAULT 0,
      loved INTEGER DEFAULT 0,
      rating INTEGER DEFAULT 0,
      last_played_at TEXT,
      PRIMARY KEY (user_id, track_uid)
    );

    CREATE TABLE IF NOT EXISTS user_bookmarks (
      user_id INTEGER NOT NULL,
      track_id INTEGER NOT NULL,
      position_ms INTEGER NOT NULL DEFAULT 0,
      comment TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, track_id)
    );
  `);

  // Safe migration for existing core.sqlite databases
  try {
    const cols = coreDb.prepare("PRAGMA table_info('tracks')").all() as { name: string }[];
    if (!cols.some((c) => c.name === 'track_uid')) {
      coreDb.exec('ALTER TABLE tracks ADD COLUMN track_uid TEXT');
    }
    if (!cols.some((c) => c.name === 'sync_rev')) {
      coreDb.exec('ALTER TABLE tracks ADD COLUMN sync_rev INTEGER DEFAULT 0');
    }
    if (!cols.some((c) => c.name === 'metadata_loaded')) {
      coreDb.exec('ALTER TABLE tracks ADD COLUMN metadata_loaded INTEGER DEFAULT 0');
    }
    if (!cols.some((c) => c.name === 'exclude_from_smart_playlists')) {
      coreDb.exec('ALTER TABLE tracks ADD COLUMN exclude_from_smart_playlists INTEGER DEFAULT 0');
    }
    if (!cols.some((c) => c.name === 'date_added')) {
      coreDb.exec('ALTER TABLE tracks ADD COLUMN date_added TEXT');
    }
    for (const col of [
      'mbid_release',
      'mbid_release_group',
      'isrc',
      'lastfm_id',
      'deezer_id',
      'theaudiodb_id',
      'lidarr_id',
    ]) {
      if (!cols.some((c) => c.name === col)) {
        coreDb.exec(`ALTER TABLE tracks ADD COLUMN ${col} TEXT`);
      }
    }
    for (const [col, sqlType] of [
      ['lastfm_plays', 'INTEGER DEFAULT 0'],
      ['audiodb_plays', 'INTEGER DEFAULT 0'],
      ['lb_unique_listeners', 'INTEGER DEFAULT 0'],
      ['audiodb_listeners', 'INTEGER DEFAULT 0'],
      ['artist_top_track_plays', 'INTEGER DEFAULT 0'],
      ['artist_total_plays', 'INTEGER DEFAULT 0'],
      ['combined_global_plays', 'INTEGER DEFAULT 0'],
      ['popularity_updated_at', 'INTEGER DEFAULT 0'],
      ['popularity_last_checked_at', 'INTEGER'],
      ['lyrics_last_checked_at', 'INTEGER'],
      ['artist_rarity_multiplier', 'REAL DEFAULT 1.0'],
      ['discovery_score', 'REAL DEFAULT 0'],
      ['sonic_dna', "TEXT DEFAULT ''"],
      ['sonic_zorder', 'INTEGER'],
      ['sonic_features_json', "TEXT DEFAULT ''"],
      ['csls_r_k', 'REAL DEFAULT 0'],
      ['sonic_analyzed_at', 'TEXT'],
      ['alternate_paths', "TEXT DEFAULT '[]'"],
    ] as const) {
      if (!cols.some((c) => c.name === col)) {
        coreDb.exec(`ALTER TABLE tracks ADD COLUMN ${col} ${sqlType}`);
      }
    }
    coreDb.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_tracks_uid ON tracks(track_uid) WHERE track_uid IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_tracks_sync_rev ON tracks(sync_rev);
      CREATE INDEX IF NOT EXISTS idx_tracks_combined_global ON tracks(combined_global_plays DESC);
      CREATE INDEX IF NOT EXISTS idx_tracks_discovery_score ON tracks(discovery_score DESC);
      CREATE INDEX IF NOT EXISTS idx_tracks_sonic_zorder ON tracks(sonic_zorder);
      CREATE INDEX IF NOT EXISTS idx_tracks_sonic_dna ON tracks(sonic_dna);
      CREATE INDEX IF NOT EXISTS idx_tracks_mbid_rec ON tracks(mbid_recording) WHERE mbid_recording IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_tracks_mbid_art ON tracks(mbid_artist) WHERE mbid_artist IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_tracks_mbid_rel ON tracks(mbid_release) WHERE mbid_release IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_tracks_isrc ON tracks(isrc) WHERE isrc IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_tracks_lastfm ON tracks(lastfm_id) WHERE lastfm_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_tracks_deezer ON tracks(deezer_id) WHERE deezer_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_tracks_date_added ON tracks(date_added DESC);
      CREATE INDEX IF NOT EXISTS idx_tracks_lyrics_checked ON tracks(lyrics_last_checked_at);
      CREATE INDEX IF NOT EXISTS idx_tracks_popularity_checked ON tracks(popularity_last_checked_at);
    `);
    // Ensure all existing tracks have a reliable date_added timestamp
    coreDb.exec(
      "UPDATE tracks SET date_added = datetime('now') WHERE date_added IS NULL OR TRIM(date_added) = ''"
    );
    const playsBackfilled = coreDb
      .prepare("SELECT value FROM settings WHERE key = 'combined_plays_backfilled_v1'")
      .get() as { value?: string } | undefined;
    if (playsBackfilled?.value !== '1') {
      coreDb.exec(`
        UPDATE tracks
        SET combined_global_plays = COALESCE(global_listen_count, 0) + COALESCE(lastfm_plays, 0) + COALESCE(audiodb_plays, 0)
        WHERE COALESCE(combined_global_plays, 0) != COALESCE(global_listen_count, 0) + COALESCE(lastfm_plays, 0) + COALESCE(audiodb_plays, 0)
      `);
      coreDb
        .prepare(
          "INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('combined_plays_backfilled_v1', '1', datetime('now'))"
        )
        .run();
    }
    const pCols = coreDb.prepare("PRAGMA table_info('playlists')").all() as { name: string }[];
    if (!pCols.some((c) => c.name === 'media_type')) {
      coreDb.exec("ALTER TABLE playlists ADD COLUMN media_type TEXT DEFAULT 'music'");
    }
    if (!pCols.some((c) => c.name === 'cached_track_ids_json')) {
      coreDb.exec('ALTER TABLE playlists ADD COLUMN cached_track_ids_json TEXT');
    }
    if (!pCols.some((c) => c.name === 'last_regenerated_at')) {
      coreDb.exec('ALTER TABLE playlists ADD COLUMN last_regenerated_at TEXT');
    }
    if (!pCols.some((c) => c.name === 'ai_prompt')) {
      coreDb.exec('ALTER TABLE playlists ADD COLUMN ai_prompt TEXT');
    }
    if (!pCols.some((c) => c.name === 'ai_mode')) {
      coreDb.exec('ALTER TABLE playlists ADD COLUMN ai_mode TEXT');
    }
    if (!pCols.some((c) => c.name === 'egenius_seed_track_id')) {
      coreDb.exec('ALTER TABLE playlists ADD COLUMN egenius_seed_track_id INTEGER');
    }
    if (!pCols.some((c) => c.name === 'egenius_mode')) {
      coreDb.exec('ALTER TABLE playlists ADD COLUMN egenius_mode TEXT');
    }
    if (!pCols.some((c) => c.name === 'egenius_scene_threshold')) {
      coreDb.exec('ALTER TABLE playlists ADD COLUMN egenius_scene_threshold REAL DEFAULT 0.55');
    }
    if (!pCols.some((c) => c.name === 'egenius_profile_id')) {
      coreDb.exec('ALTER TABLE playlists ADD COLUMN egenius_profile_id INTEGER');
    }
    if (!pCols.some((c) => c.name === 'owner_user_id')) {
      coreDb.exec('ALTER TABLE playlists ADD COLUMN owner_user_id INTEGER');
    }
    if (!pCols.some((c) => c.name === 'is_shared')) {
      coreDb.exec('ALTER TABLE playlists ADD COLUMN is_shared INTEGER DEFAULT 0');
    }
    if (!pCols.some((c) => c.name === 'remote_playlist_id')) {
      coreDb.exec('ALTER TABLE playlists ADD COLUMN remote_playlist_id INTEGER');
    }
    coreDb.exec(
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_playlists_remote_id ON playlists(remote_playlist_id) WHERE remote_playlist_id IS NOT NULL;'
    );
    const ptCols = coreDb.prepare("PRAGMA table_info('playlist_tracks')").all() as { name: string }[];
    if (ptCols.length > 0 && !ptCols.some((c) => c.name === 'id')) {
      coreDb.exec(`
        ALTER TABLE playlist_tracks RENAME TO playlist_tracks_old;
        CREATE TABLE playlist_tracks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          playlist_id INTEGER NOT NULL,
          track_id INTEGER NOT NULL,
          position INTEGER DEFAULT 0,
          FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
          FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
        );
        INSERT INTO playlist_tracks (playlist_id, track_id, position)
        SELECT playlist_id, track_id, position FROM playlist_tracks_old ORDER BY playlist_id ASC, position ASC;
        DROP TABLE playlist_tracks_old;
        CREATE INDEX IF NOT EXISTS idx_playlist_tracks_pid ON playlist_tracks(playlist_id, position);
      `);
    }
    const ptColsAfter = coreDb.prepare("PRAGMA table_info('playlist_tracks')").all() as { name: string }[];
    if (!ptColsAfter.some((c) => c.name === 'egenius_score')) {
      coreDb.exec('ALTER TABLE playlist_tracks ADD COLUMN egenius_score REAL');
    }
    if (!ptColsAfter.some((c) => c.name === 'egenius_reason')) {
      coreDb.exec("ALTER TABLE playlist_tracks ADD COLUMN egenius_reason TEXT DEFAULT ''");
    }
    if (!ptColsAfter.some((c) => c.name === 'egenius_breakdown_json')) {
      coreDb.exec("ALTER TABLE playlist_tracks ADD COLUMN egenius_breakdown_json TEXT DEFAULT ''");
    }
    const dCols = coreDb.prepare("PRAGMA table_info('devices')").all() as { name: string }[];
    if (!dCols.some((c) => c.name === 'transport_mode')) {
      coreDb.exec("ALTER TABLE devices ADD COLUMN transport_mode TEXT DEFAULT 'ums'");
    }
    if (!dCols.some((c) => c.name === 'mtp_serial')) {
      coreDb.exec('ALTER TABLE devices ADD COLUMN mtp_serial TEXT');
    }
    if (!dCols.some((c) => c.name === 'last_processed_scrobble_ts')) {
      coreDb.exec('ALTER TABLE devices ADD COLUMN last_processed_scrobble_ts INTEGER DEFAULT 0');
    }
  } catch {
    // ignore
  }

  // Delta sync revision triggers in core.sqlite (suppressed during client remote mirror import)
  const bumpRevSql = `
    INSERT INTO settings (key, value, updated_at)
    VALUES ('library_revision', '1', datetime('now'))
    ON CONFLICT(key) DO UPDATE SET
      value = CAST(COALESCE(CAST(settings.value AS INTEGER), 0) + 1 AS TEXT),
      updated_at = datetime('now');
  `;
  const notRemoteImportGuard =
    "COALESCE((SELECT value FROM settings WHERE key = 'sync_applying_remote'), '0') != '1'";
  coreDb.exec(`
    DROP TRIGGER IF EXISTS tracks_date_added_ai;
    CREATE TRIGGER tracks_date_added_ai AFTER INSERT ON tracks
    WHEN new.date_added IS NULL OR TRIM(new.date_added) = ''
    BEGIN
      UPDATE tracks SET date_added = datetime('now') WHERE id = new.id;
    END;

    DROP TRIGGER IF EXISTS tracks_sync_ai;
    CREATE TRIGGER tracks_sync_ai AFTER INSERT ON tracks
    WHEN ${notRemoteImportGuard}
    BEGIN
      ${bumpRevSql}
      UPDATE tracks
      SET sync_rev = (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'library_revision')
      WHERE id = new.id;
      DELETE FROM sync_tombstones WHERE track_uid = new.track_uid AND new.track_uid IS NOT NULL;
    END;

    DROP TRIGGER IF EXISTS tracks_sync_au;
    CREATE TRIGGER tracks_sync_au AFTER UPDATE OF
      remote_nfs_path, alternate_paths, local_cache_path, keep_cached,
      title, artist, album, genre, year, track_num, disc_num, duration,
      bitrate, file_size, format, cover_art_path, lrc_path,
      mbid_recording, mbid_artist, mbid_release, mbid_release_group, isrc,
      global_listen_count, lb_unique_listeners, lastfm_plays, audiodb_plays, audiodb_listeners, combined_global_plays,
      artist_top_track_plays, artist_total_plays,
      artist_median_listen_count, artist_relative_popularity_score,
      artist_rarity_multiplier, discovery_score,
      sonic_dna, sonic_zorder, sonic_features_json, csls_r_k, sonic_analyzed_at,
      local_star_rating, is_loved, play_count, last_played,
      exclude_from_smart_playlists, track_uid
    ON tracks
    WHEN ${notRemoteImportGuard}
    BEGIN
      ${bumpRevSql}
      UPDATE tracks
      SET sync_rev = (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'library_revision')
      WHERE id = new.id;
    END;

    DROP TRIGGER IF EXISTS tracks_tombstone_ad;
    CREATE TRIGGER tracks_tombstone_ad AFTER DELETE ON tracks
    WHEN ${notRemoteImportGuard} AND old.track_uid IS NOT NULL AND old.track_uid != ''
    BEGIN
      ${bumpRevSql}
      INSERT INTO sync_tombstones (track_uid, deleted_rev, deleted_at)
      VALUES (
        old.track_uid,
        (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'library_revision'),
        datetime('now')
      )
      ON CONFLICT(track_uid) DO UPDATE SET
        deleted_rev = excluded.deleted_rev,
        deleted_at = excluded.deleted_at;
    END;

    DROP TRIGGER IF EXISTS playlists_rev_ai;
    CREATE TRIGGER playlists_rev_ai AFTER INSERT ON playlists WHEN ${notRemoteImportGuard} BEGIN ${bumpRevSql} END;
    DROP TRIGGER IF EXISTS playlists_rev_au;
    CREATE TRIGGER playlists_rev_au AFTER UPDATE ON playlists WHEN ${notRemoteImportGuard} BEGIN ${bumpRevSql} END;
    DROP TRIGGER IF EXISTS playlists_rev_ad;
    CREATE TRIGGER playlists_rev_ad AFTER DELETE ON playlists WHEN ${notRemoteImportGuard} BEGIN ${bumpRevSql} END;
    DROP TRIGGER IF EXISTS playlist_tracks_rev_ai;
    CREATE TRIGGER playlist_tracks_rev_ai AFTER INSERT ON playlist_tracks WHEN ${notRemoteImportGuard} BEGIN ${bumpRevSql} END;
    DROP TRIGGER IF EXISTS playlist_tracks_rev_au;
    CREATE TRIGGER playlist_tracks_rev_au AFTER UPDATE ON playlist_tracks WHEN ${notRemoteImportGuard} BEGIN ${bumpRevSql} END;
    DROP TRIGGER IF EXISTS playlist_tracks_rev_ad;
    CREATE TRIGGER playlist_tracks_rev_ad AFTER DELETE ON playlist_tracks WHEN ${notRemoteImportGuard} BEGIN ${bumpRevSql} END;
    DROP TRIGGER IF EXISTS subgenre_matrix_rev_ai;
    CREATE TRIGGER subgenre_matrix_rev_ai AFTER INSERT ON subgenre_affinity_matrix WHEN ${notRemoteImportGuard} BEGIN ${bumpRevSql} END;
    DROP TRIGGER IF EXISTS subgenre_matrix_rev_au;
    CREATE TRIGGER subgenre_matrix_rev_au AFTER UPDATE ON subgenre_affinity_matrix WHEN ${notRemoteImportGuard} BEGIN ${bumpRevSql} END;
    DROP TRIGGER IF EXISTS subgenre_matrix_rev_ad;
    CREATE TRIGGER subgenre_matrix_rev_ad AFTER DELETE ON subgenre_affinity_matrix WHEN ${notRemoteImportGuard} BEGIN ${bumpRevSql} END;
  `);

  // Migrate legacy Smart Playlist rules from old 0.35x-5x Rel. Score scale to 0-100
  try {
    const legacyPls = coreDb
      .prepare(
        "SELECT id, smart_rules_json FROM playlists WHERE is_smart = 1 AND smart_rules_json LIKE '%artist_relative_popularity_score%'"
      )
      .all() as { id: number; smart_rules_json: string }[];

    const convertLegacyRatio = (ratio: number): number => {
      if (ratio <= 0) return 0;
      const sigmoid = 1 / (1 + Math.exp(-1.15 * Math.log2(ratio)));
      return Math.round(Math.max(0, Math.min(100, sigmoid * 100)) * 10) / 10;
    };

    const migrateNode = (node: any): boolean => {
      if (!node || typeof node !== 'object') return false;
      if (Array.isArray(node.conditions)) {
        let changed = false;
        for (const c of node.conditions) {
          if (migrateNode(c)) changed = true;
        }
        return changed;
      }
      if (node.field === 'artist_relative_popularity_score') {
        const v = Number(node.value);
        if (Number.isFinite(v) && v > 0 && v <= 10) {
          node.value = convertLegacyRatio(v);
          if (node.valueTo !== undefined) {
            const v2 = Number(node.valueTo);
            if (Number.isFinite(v2) && v2 > 0 && v2 <= 10) {
              node.valueTo = convertLegacyRatio(v2);
            }
          }
          return true;
        }
      }
      return false;
    };

    const updatePlStmt = coreDb.prepare('UPDATE playlists SET smart_rules_json = ? WHERE id = ?');
    for (const pl of legacyPls) {
      const parsed = JSON.parse(pl.smart_rules_json);
      if (migrateNode(parsed)) {
        updatePlStmt.run(JSON.stringify(parsed), pl.id);
      }
    }
  } catch {
    // ignore
  }

  // Ensure default Smart Playlist rule definitions exist
  const playlistCount = (coreDb.prepare('SELECT COUNT(*) as c FROM playlists').get() as { c: number }).c;
  if (playlistCount === 0) {
    const insertPlaylist = coreDb.prepare(`
      INSERT INTO playlists (name, is_smart, smart_rules_json, track_limit, limit_type, limit_value, selection_method)
      VALUES (?, 1, ?, ?, ?, ?, ?)
    `);

    insertPlaylist.run(
      'Artist Catalog Standouts (Rel. Score >= 66)',
      JSON.stringify({
        match: 'ALL',
        conditions: [
          {
            id: 'c1',
            type: 'rule',
            field: 'artist_relative_popularity_score',
            operator: 'gte',
            value: 66,
          },
        ],
      }),
      100,
      'tracks',
      100,
      'popularity_desc'
    );

    insertPlaylist.run(
      'Loved & 5-Star Favorites',
      JSON.stringify({
        match: 'ANY',
        conditions: [
          {
            id: 'c1',
            type: 'rule',
            field: 'is_loved',
            operator: 'is',
            value: 1,
          },
          {
            id: 'c2',
            type: 'rule',
            field: 'local_star_rating',
            operator: 'gte',
            value: 5,
          },
        ],
      }),
      null,
      'tracks',
      null,
      'rating_desc'
    );

    insertPlaylist.run(
      'Recently Added Lossless',
      JSON.stringify({
        match: 'ALL',
        conditions: [
          {
            id: 'c1',
            type: 'rule',
            field: 'format',
            operator: 'contains',
            value: 'FLAC',
          },
        ],
      }),
      50,
      'tracks',
      50,
      'recently_added'
    );
  }

}
