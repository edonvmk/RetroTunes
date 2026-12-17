import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { logger } from '../logger';
import { getAppDataPath } from '../runtimeBus';
import { initCoreSchema } from './schema/core';
import { initCacheSchema } from './schema/cache';
import { initVideoSchema } from './schema/video';
import { initStoreSchema } from './schema/store';
import { initUsersSchema } from './schema/users';
import { backfillTrackUids } from './index';

let coreDbInstance: Database.Database | null = null;
let cacheDbInstance: Database.Database | null = null;
let videoDbInstance: Database.Database | null = null;
let storeDbInstance: Database.Database | null = null;
let usersDbInstance: Database.Database | null = null;
let dbFilePath = '';
let cacheDbFilePath = '';
let videoDbFilePath = '';
let storeDbFilePath = '';
let usersDbFilePath = '';
let shutdownHooksRegistered = false;

function resolveWritableDataDir(customPath?: string): { dataDir: string; corePath: string } {
  const explicit = customPath || process.env.RTUNES_DB_PATH?.trim();
  if (explicit) {
    const customFile = path.resolve(explicit);
    const dir = path.dirname(customFile);
    fs.mkdirSync(dir, { recursive: true });
    const corePath = customFile;
    return { dataDir: dir, corePath };
  }

  const candidates = [
    getAppDataPath(),
    path.join(process.cwd(), '.data'),
    path.join(os.tmpdir(), 'retrotunes-data'),
  ];
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
      return { dataDir: dir, corePath: path.join(dir, 'core.sqlite') };
    } catch {
      // try next writable candidate
    }
  }
  const fallbackDir = path.join(os.tmpdir(), 'retrotunes-data');
  fs.mkdirSync(fallbackDir, { recursive: true });
  return { dataDir: fallbackDir, corePath: path.join(fallbackDir, 'core.sqlite') };
}

function openConfiguredDb(targetPath: string, fallbackName: string): { db: Database.Database; actualPath: string } {
  let db: Database.Database;
  let actualPath = targetPath;
  try {
    db = new Database(targetPath);
  } catch (err) {
    const errCode = (err as { code?: string })?.code || '';
    const errMsg = err instanceof Error ? err.message : String(err);
    if (
      errCode === 'ERR_DLOPEN_FAILED' ||
      errMsg.includes('NODE_MODULE_VERSION') ||
      errMsg.includes('was compiled against a different Node.js version')
    ) {
      throw new Error(
        `Native SQLite ABI mismatch loading better-sqlite3 (${errMsg}). Run under Electron (ELECTRON_RUN_AS_NODE=1) or rebuild better-sqlite3 for Node ${process.version}.`
      );
    }
    const isPermissionError =
      errCode === 'EACCES' ||
      errCode === 'EROFS' ||
      errCode === 'EPERM' ||
      errCode === 'SQLITE_CANTOPEN' ||
      errCode === 'SQLITE_READONLY' ||
      /permission denied|read-only|unable to open database file/i.test(errMsg);
    if (!isPermissionError) {
      throw err;
    }
    const fallbackDir = path.join(os.tmpdir(), 'retrotunes-data');
    fs.mkdirSync(fallbackDir, { recursive: true });
    actualPath = path.join(fallbackDir, fallbackName);
    logger.warn(
      'DB',
      `Primary DB path ${targetPath} was not writable (${errMsg}); using fallback ${actualPath}`
    );
    db = new Database(actualPath);
  }

  try {
    db.pragma('journal_mode = WAL');
  } catch {
    db.pragma('journal_mode = DELETE');
  }
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('temp_store = MEMORY');
  return { db, actualPath };
}

export function closeAllDatabases(): void {
  for (const [label, conn] of [
    ['core', coreDbInstance],
    ['affinity_cache', cacheDbInstance],
    ['video', videoDbInstance],
    ['store', storeDbInstance],
    ['users', usersDbInstance],
  ] as const) {
    if (!conn) continue;
    try {
      conn.close();
    } catch (err) {
      logger.debug('DB', `Error closing ${label} database`, { error: String(err) });
    }
  }
  coreDbInstance = null;
  cacheDbInstance = null;
  videoDbInstance = null;
  storeDbInstance = null;
  usersDbInstance = null;
}

function registerDbShutdownHooks(): void {
  if (shutdownHooksRegistered) return;
  shutdownHooksRegistered = true;
  const onSignal = (signal: NodeJS.Signals) => {
    closeAllDatabases();
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
}

/**
 * Initializes all 5 WAL-configured SQLite domain databases, idempotent column migrations,
 * triggers (including `tracks_date_added_ai`), and FTS5 indexes.
 * @calledBy electron/main.ts, electron/server.ts, electron/cli.ts, getCoreDb, getUsersDb
 * @calls openConfiguredDb, backfillTrackUids, registerDbShutdownHooks
 */
export function initDatabase(customPath?: string): Database.Database {
  if (coreDbInstance && cacheDbInstance && videoDbInstance && storeDbInstance && usersDbInstance) {
    return coreDbInstance;
  }
  const start = Date.now();
  const { dataDir, corePath } = resolveWritableDataDir(customPath);

  logger.info('DB', `Initializing domain-split SQLite + FTS5 databases under ${dataDir}`);
  const coreOpened = openConfiguredDb(corePath, 'core.sqlite');
  const coreDb = coreOpened.db;
  dbFilePath = coreOpened.actualPath;

  const cacheOpened = openConfiguredDb(path.join(dataDir, 'affinity_cache.sqlite'), 'affinity_cache.sqlite');
  const cacheDb = cacheOpened.db;
  cacheDbFilePath = cacheOpened.actualPath;

  const videoOpened = openConfiguredDb(path.join(dataDir, 'video.sqlite'), 'video.sqlite');
  const videoDb = videoOpened.db;
  videoDbFilePath = videoOpened.actualPath;

  const storeOpened = openConfiguredDb(path.join(dataDir, 'store.sqlite'), 'store.sqlite');
  const storeDb = storeOpened.db;
  storeDbFilePath = storeOpened.actualPath;

  const usersOpened = openConfiguredDb(path.join(dataDir, 'users.sqlite'), 'users.sqlite');
  const usersDb = usersOpened.db;
  usersDbFilePath = usersOpened.actualPath;

  // 1. Initialize core.sqlite schema (Music, Playlists, Smart Playlists, Genre Matrix, Settings, Sync)
  initCoreSchema(coreDb);
  initCacheSchema(cacheDb);
  initVideoSchema(videoDb);
  initStoreSchema(storeDb);
  initUsersSchema(usersDb);

  // Idempotent migration guard for per-user Feedback & Rating Rules storage
  const userCols = usersDb.prepare("PRAGMA table_info('users')").all() as { name: string }[];
  if (!userCols.some((c) => c.name === 'feedback_rules_json')) {
    usersDb.exec("ALTER TABLE users ADD COLUMN feedback_rules_json TEXT DEFAULT ''");
  }

  coreDbInstance = coreDb;
  cacheDbInstance = cacheDb;
  videoDbInstance = videoDb;
  storeDbInstance = storeDb;
  usersDbInstance = usersDb;

  backfillTrackUids();
  registerDbShutdownHooks();
  logger.info(
    'DB',
    'Domain-split SQLite + FTS5 schemas verified and ready.',
    {
      corePath: dbFilePath,
      cachePath: cacheDbFilePath,
      videoPath: videoDbFilePath,
      storePath: storeDbFilePath,
      usersPath: usersDbFilePath,
    },
    Date.now() - start
  );
  return coreDb;
}

export function getCoreDb(): Database.Database {
  if (!coreDbInstance) {
    initDatabase();
  }
  return coreDbInstance!;
}

export function getCacheDb(): Database.Database {
  if (!cacheDbInstance) {
    initDatabase();
  }
  return cacheDbInstance!;
}

export function getVideoDb(): Database.Database {
  if (!videoDbInstance) {
    initDatabase();
  }
  return videoDbInstance!;
}

export function getStoreDb(): Database.Database {
  if (!storeDbInstance) {
    initDatabase();
  }
  return storeDbInstance!;
}

export function getUsersDb(): Database.Database {
  if (!usersDbInstance) {
    initDatabase();
  }
  return usersDbInstance!;
}

export function getDb(): Database.Database {
  return getCoreDb();
}

export interface DomainDbHealth {
  domain: 'core' | 'affinity_cache' | 'video' | 'store' | 'users';
  fileName: string;
  path: string;
  exists: boolean;
  sizeBytes: number;
  integrity: string;
  ok: boolean;
}

export function getDomainDatabaseHealth(): DomainDbHealth[] {
  const entries: {
    domain: DomainDbHealth['domain'];
    fileName: string;
    filePath: string;
    getter: () => Database.Database;
  }[] = [
    { domain: 'core', fileName: 'core.sqlite', filePath: dbFilePath, getter: getCoreDb },
    { domain: 'affinity_cache', fileName: 'affinity_cache.sqlite', filePath: cacheDbFilePath, getter: getCacheDb },
    { domain: 'video', fileName: 'video.sqlite', filePath: videoDbFilePath, getter: getVideoDb },
    { domain: 'store', fileName: 'store.sqlite', filePath: storeDbFilePath, getter: getStoreDb },
    { domain: 'users', fileName: 'users.sqlite', filePath: usersDbFilePath, getter: getUsersDb },
  ];

  return entries.map((entry) => {
    let exists = false;
    let sizeBytes = 0;
    let integrity = 'unknown';
    try {
      const conn = entry.getter();
      const row = conn.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined;
      integrity = row?.integrity_check || 'unknown';
    } catch (err) {
      integrity = err instanceof Error ? err.message : String(err);
    }
    try {
      if (entry.filePath && fs.existsSync(entry.filePath)) {
        exists = true;
        sizeBytes = fs.statSync(entry.filePath).size;
      }
    } catch {
      // ignore stat errors
    }
    return {
      domain: entry.domain,
      fileName: entry.fileName,
      path: entry.filePath,
      exists,
      sizeBytes,
      integrity,
      ok: exists && integrity === 'ok',
    };
  });
}

export function getDatabaseDiagnostics() {
  const coreDb = getCoreDb();
  const videoDb = getVideoDb();
  const tracksCount = (coreDb.prepare('SELECT COUNT(*) as c FROM tracks').get() as { c: number }).c;
  const cachedTracksCount = (coreDb.prepare('SELECT COUNT(*) as c FROM tracks WHERE local_cache_path IS NOT NULL').get() as { c: number }).c;
  const videosCount = (videoDb.prepare('SELECT COUNT(*) as c FROM videos').get() as { c: number }).c;
  const transcodedVideosCount = (videoDb.prepare('SELECT COUNT(*) as c FROM videos WHERE is_transcoded = 1').get() as { c: number }).c;
  const playlistsCount = (coreDb.prepare('SELECT COUNT(*) as c FROM playlists').get() as { c: number }).c;
  const devicesCount = (coreDb.prepare('SELECT COUNT(*) as c FROM devices').get() as { c: number }).c;
  const pendingJobsCount = (videoDb.prepare("SELECT COUNT(*) as c FROM cache_jobs WHERE status IN ('queued', 'running')").get() as { c: number }).c;
  const ftsCount = (coreDb.prepare('SELECT COUNT(*) as c FROM tracks_fts').get() as { c: number }).c;

  let dbSizeBytes = 0;
  for (const p of [dbFilePath, cacheDbFilePath, videoDbFilePath, storeDbFilePath, usersDbFilePath]) {
    try {
      if (p && fs.existsSync(p)) {
        dbSizeBytes += fs.statSync(p).size;
      }
    } catch {
      // ignore
    }
  }

  return {
    dbFilePath,
    cacheDbFilePath,
    videoDbFilePath,
    storeDbFilePath,
    usersDbFilePath,
    dbSizeBytes,
    tracksCount,
    ftsCount,
    cachedTracksCount,
    videosCount,
    transcodedVideosCount,
    playlistsCount,
    devicesCount,
    pendingJobsCount,
  };
}

export function rebuildMediaDatabase(options?: { skipCheckpoint?: boolean }): { ok: boolean } {
  const coreDb = getCoreDb();
  const videoDb = getVideoDb();
  const cacheDb = getCacheDb();
  logger.info('DB', 'Rebuilding domain media databases (preserving settings, shares, devices, and playlists)...');
  const coreTx = coreDb.transaction(() => {
    coreDb.exec(`
      DELETE FROM playlist_tracks;
      DELETE FROM playlists WHERE remote_playlist_id IS NOT NULL;
      DELETE FROM tracks;
      DELETE FROM artist_genre_weights;
      DELETE FROM subgenre_affinity_matrix;
      DELETE FROM settings WHERE key IN ('remote_sync_rev', 'remote_sync_server_url', 'remote_sync_db_id', 'server_db_instance_id', 'indexer_scan_checkpoint');
      INSERT INTO tracks_fts(tracks_fts) VALUES('rebuild');
    `);
    if (!options?.skipCheckpoint) {
      const checkpoint = JSON.stringify({
        inProgress: true,
        isRebuild: true,
        completedDirs: [],
        totalDirs: 0,
        audioAdded: 0,
        videoAdded: 0,
        albumsFound: 0,
        updatedAt: Date.now(),
      });
      coreDb.prepare(
        "INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('indexer_scan_checkpoint', ?, datetime('now'))"
      ).run(checkpoint);
    }
  });
  coreTx();

  videoDb.transaction(() => {
    videoDb.exec(`
      DELETE FROM playlist_videos;
      DELETE FROM tv_episodes;
      DELETE FROM watch_progress;
      DELETE FROM videos;
      DELETE FROM books;
      DELETE FROM audiobooks;
      DELETE FROM photos;
      DELETE FROM cache_jobs;
      INSERT INTO videos_fts(videos_fts) VALUES('rebuild');
    `);
  })();

  cacheDb.transaction(() => {
    cacheDb.exec(`
      DELETE FROM artist_affinity_cache;
      DELETE FROM track_affinity_cache;
      DELETE FROM external_metadata_cache;
    `);
  })();

  logger.info('DB', 'Media databases cleared and FTS5 indexes rebuilt.');
  return { ok: true };
}
