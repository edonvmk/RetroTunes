import type Database from 'better-sqlite3';

export function initCacheSchema(cacheDb: Database.Database): void {
  // 2. Initialize affinity_cache.sqlite schema
  cacheDb.exec(`
    CREATE TABLE IF NOT EXISTS artist_affinity_cache (
      artist_key TEXT PRIMARY KEY,
      artist_name TEXT NOT NULL,
      similar_artists_json TEXT NOT NULL,
      top_tags_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS track_affinity_cache (
      track_mbid_or_key TEXT PRIMARY KEY,
      similar_tracks_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS external_metadata_cache (
      cache_key TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  // 3. Initialize video.sqlite schema
}
