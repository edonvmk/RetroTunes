import type Database from 'better-sqlite3';

export function initVideoSchema(videoDb: Database.Database): void {
  videoDb.exec(`
    CREATE TABLE IF NOT EXISTS videos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      remote_nfs_path TEXT UNIQUE NOT NULL,
      local_cache_path TEXT,
      keep_cached INTEGER DEFAULT 0,
      is_transcoded INTEGER DEFAULT 0,
      transcode_status TEXT DEFAULT 'none',
      transcode_progress REAL DEFAULT 0,
      title TEXT NOT NULL,
      type TEXT DEFAULT 'movie',
      artist TEXT,
      show_name TEXT,
      season INTEGER,
      episode INTEGER,
      year INTEGER,
      tmdb_id TEXT,
      tvdb_id TEXT,
      imdb_id TEXT,
      radarr_id TEXT,
      sonarr_id TEXT,
      poster_path TEXT,
      watched INTEGER DEFAULT 0,
      view_offset_ms INTEGER DEFAULT 0,
      play_count INTEGER DEFAULT 0,
      duration REAL DEFAULT 0,
      width INTEGER,
      height INTEGER,
      file_size INTEGER DEFAULT 0,
      format TEXT DEFAULT '',
      date_added TEXT DEFAULT (datetime('now'))
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS videos_fts USING fts5(
      title,
      show_name,
      remote_nfs_path,
      content='videos',
      content_rowid='id'
    );

    CREATE TRIGGER IF NOT EXISTS videos_ai AFTER INSERT ON videos BEGIN
      INSERT INTO videos_fts(rowid, title, show_name, remote_nfs_path)
      VALUES (new.id, new.title, COALESCE(new.show_name, ''), new.remote_nfs_path);
    END;

    CREATE TRIGGER IF NOT EXISTS videos_ad AFTER DELETE ON videos BEGIN
      INSERT INTO videos_fts(videos_fts, rowid, title, show_name, remote_nfs_path)
      VALUES ('delete', old.id, old.title, COALESCE(old.show_name, ''), old.remote_nfs_path);
    END;

    DROP TRIGGER IF EXISTS videos_au;
    CREATE TRIGGER videos_au AFTER UPDATE OF title, show_name, remote_nfs_path ON videos BEGIN
      INSERT INTO videos_fts(videos_fts, rowid, title, show_name, remote_nfs_path)
      VALUES ('delete', old.id, old.title, COALESCE(old.show_name, ''), old.remote_nfs_path);
      INSERT INTO videos_fts(rowid, title, show_name, remote_nfs_path)
      VALUES (new.id, new.title, COALESCE(new.show_name, ''), new.remote_nfs_path);
    END;

    CREATE INDEX IF NOT EXISTS idx_videos_tmdb ON videos(tmdb_id) WHERE tmdb_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_videos_tvdb ON videos(tvdb_id) WHERE tvdb_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_videos_imdb ON videos(imdb_id) WHERE imdb_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS playlist_videos (
      playlist_id INTEGER NOT NULL,
      video_id INTEGER NOT NULL,
      position INTEGER DEFAULT 0,
      PRIMARY KEY (playlist_id, video_id),
      FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS tv_episodes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      video_id INTEGER UNIQUE,
      show_name TEXT NOT NULL,
      season INTEGER DEFAULT 1,
      episode INTEGER DEFAULT 1,
      title TEXT NOT NULL,
      tvdb_id TEXT,
      air_date TEXT
    );

    CREATE TABLE IF NOT EXISTS books (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      remote_nfs_path TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      author TEXT DEFAULT 'Unknown Author',
      series TEXT,
      year INTEGER,
      format TEXT DEFAULT 'EPUB',
      file_size INTEGER DEFAULT 0,
      cover_path TEXT,
      chaptarr_id TEXT,
      date_added TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS audiobooks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      remote_nfs_path TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      author TEXT DEFAULT 'Unknown Author',
      narrator TEXT,
      duration REAL DEFAULT 0,
      current_time_sec REAL DEFAULT 0,
      is_finished INTEGER DEFAULT 0,
      resume_position_ms INTEGER DEFAULT 0,
      chapters_json TEXT,
      format TEXT DEFAULT 'M4B',
      file_size INTEGER DEFAULT 0,
      cover_path TEXT,
      abs_item_id TEXT,
      date_added TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS photos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      remote_nfs_path TEXT UNIQUE NOT NULL,
      album_name TEXT DEFAULT 'Library',
      title TEXT NOT NULL,
      width INTEGER,
      height INTEGER,
      file_size INTEGER DEFAULT 0,
      immich_asset_id TEXT,
      taken_at TEXT,
      date_added TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS cache_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_type TEXT NOT NULL,
      item_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      source_path TEXT NOT NULL,
      target_path TEXT NOT NULL,
      status TEXT DEFAULT 'queued',
      progress REAL DEFAULT 0,
      encoder_used TEXT,
      size_bytes INTEGER DEFAULT 0,
      error_message TEXT,
      last_accessed TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE VIEW IF NOT EXISTS transcode_jobs AS
      SELECT * FROM cache_jobs;

    CREATE TABLE IF NOT EXISTS watch_progress (
      video_id INTEGER PRIMARY KEY,
      view_offset_ms INTEGER DEFAULT 0,
      watched INTEGER DEFAULT 0,
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS user_video_progress (
      user_id INTEGER NOT NULL,
      video_id INTEGER NOT NULL,
      view_offset_ms INTEGER DEFAULT 0,
      watched INTEGER DEFAULT 0,
      updated_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, video_id)
    );

    CREATE TABLE IF NOT EXISTS user_audiobook_progress (
      user_id INTEGER NOT NULL,
      audiobook_id INTEGER NOT NULL,
      current_time_sec REAL DEFAULT 0,
      is_finished INTEGER DEFAULT 0,
      updated_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, audiobook_id)
    );
  `);

  // 4. Initialize store.sqlite schema
}
