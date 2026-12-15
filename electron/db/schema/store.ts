import type Database from 'better-sqlite3';

export function initStoreSchema(storeDb: Database.Database): void {
  storeDb.exec(`
    CREATE TABLE IF NOT EXISTS store_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      media_type TEXT NOT NULL,
      title TEXT NOT NULL,
      subtitle TEXT,
      foreign_id TEXT,
      service TEXT NOT NULL,
      status TEXT DEFAULT 'requested',
      payload_json TEXT,
      approval_status TEXT DEFAULT 'approved',
      requested_by_user_id INTEGER,
      requested_by_username TEXT,
      reviewed_by_user_id INTEGER,
      reviewed_at TEXT,
      rejection_reason TEXT,
      staged_payload_json TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS arr_sync_cache (
      cache_key TEXT PRIMARY KEY,
      service TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS upload_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      media_type TEXT NOT NULL,
      title TEXT NOT NULL,
      destination_path TEXT NOT NULL,
      file_count INTEGER DEFAULT 1,
      arr_triggered INTEGER DEFAULT 0,
      approval_status TEXT DEFAULT 'approved',
      requested_by_user_id INTEGER,
      requested_by_username TEXT,
      reviewed_by_user_id INTEGER,
      reviewed_at TEXT,
      rejection_reason TEXT,
      staged_payload_json TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
  `);

  for (const tbl of ['store_requests', 'upload_history'] as const) {
    const existingCols = storeDb.prepare(`PRAGMA table_info('${tbl}')`).all() as { name: string }[];
    for (const [col, def] of [
      ['approval_status', "TEXT DEFAULT 'approved'"],
      ['requested_by_user_id', 'INTEGER'],
      ['requested_by_username', 'TEXT'],
      ['reviewed_by_user_id', 'INTEGER'],
      ['reviewed_at', 'TEXT'],
      ['rejection_reason', 'TEXT'],
      ['staged_payload_json', 'TEXT'],
      ['dismissed_by_requester', 'INTEGER DEFAULT 0'],
    ] as const) {
      if (!existingCols.some((c) => c.name === col)) {
        storeDb.exec(`ALTER TABLE ${tbl} ADD COLUMN ${col} ${def}`);
      }
    }
  }

  // 5. Initialize users.sqlite schema (Multi-User Accounts, Scaled RBAC, Sessions & Password Resets)
}
