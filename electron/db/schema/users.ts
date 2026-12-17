import type Database from 'better-sqlite3';

export function initUsersSchema(usersDb: Database.Database): void {
  usersDb.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL COLLATE NOCASE,
      display_name TEXT NOT NULL,
      email TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      password_hash TEXT DEFAULT '',
      listenbrainz_token TEXT DEFAULT '',
      listenbrainz_username TEXT DEFAULT '',
      feedback_rules_json TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT DEFAULT (datetime('now')),
      last_seen_at TEXT
    );

    CREATE TABLE IF NOT EXISTS roles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL COLLATE NOCASE,
      description TEXT DEFAULT '',
      color TEXT DEFAULT '#5a8dee',
      is_system INTEGER DEFAULT 0,
      is_super_admin INTEGER DEFAULT 0,
      permissions_json TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS user_roles (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
      PRIMARY KEY (user_id, role_id)
    );

    CREATE TABLE IF NOT EXISTS user_permission_overrides (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      permissions_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      auth_source TEXT NOT NULL DEFAULT 'local',
      expires_at INTEGER NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      used INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS user_play_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL DEFAULT 0,
      track_uid TEXT DEFAULT '',
      artist TEXT NOT NULL,
      title TEXT NOT NULL,
      album TEXT DEFAULT '',
      recording_mbid TEXT DEFAULT '',
      duration_ms INTEGER DEFAULT 0,
      played_at INTEGER NOT NULL,
      scrobbled_at INTEGER,
      scrobble_error TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_user_play_history_queue ON user_play_history(user_id, scrobbled_at, played_at);

    CREATE TABLE IF NOT EXISTS user_egenius_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL DEFAULT 0,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      tier TEXT NOT NULL DEFAULT 'basic',
      profile_json TEXT NOT NULL,
      is_default INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_user_egenius_profiles_uid ON user_egenius_profiles(user_id);

    CREATE TABLE IF NOT EXISTS user_api_keys (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      label TEXT NOT NULL,
      key_prefix TEXT NOT NULL,
      key_hash TEXT NOT NULL UNIQUE,
      scopes_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER,
      revoked_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_user_api_keys_uid ON user_api_keys(user_id, revoked_at);
    CREATE INDEX IF NOT EXISTS idx_user_api_keys_hash ON user_api_keys(key_hash);

    CREATE TABLE IF NOT EXISTS user_smart_playlist_prefs (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      visible_fields_json TEXT NOT NULL,
      updated_at TEXT DEFAULT (datetime('now'))
    );
  `);

  const uCols = usersDb.prepare("PRAGMA table_info('users')").all() as { name: string }[];
  if (!uCols.some((c) => c.name === 'last_used_egenius_profile_id')) {
    usersDb.exec('ALTER TABLE users ADD COLUMN last_used_egenius_profile_id INTEGER');
  }
  if (!uCols.some((c) => c.name === 'feedback_rules_json')) {
    usersDb.exec("ALTER TABLE users ADD COLUMN feedback_rules_json TEXT DEFAULT ''");
  }

}
