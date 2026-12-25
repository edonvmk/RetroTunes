import Database from 'better-sqlite3';
import crypto from 'crypto';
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

export type LibraryNamespace =
  | { kind: 'standalone' }
  | { kind: 'remote'; serverUrl: string; userId: number | null };

let coreDbInstance: Database.Database | null = null;
let rootCoreDbInstance: Database.Database | null = null;
let rootCoreFilePath = '';
let cacheDbInstance: Database.Database | null = null;
let videoDbInstance: Database.Database | null = null;
let storeDbInstance: Database.Database | null = null;
let usersDbInstance: Database.Database | null = null;
let rootDataDir = '';
let rootCorePath = '';
let activeNamespace: LibraryNamespace = { kind: 'standalone' };
let dbFilePath = '';
let cacheDbFilePath = '';
let videoDbFilePath = '';
let storeDbFilePath = '';
let usersDbFilePath = '';
let shutdownHooksRegistered = false;

function parseRemoteNamespaceTarget(rawServerUrl: string): {
  serverUrl: string;
  normalizedHostPort: string;
  serverHash: string;
} {
  const trimmed = (rawServerUrl || '').trim();
  if (!trimmed) {
    throw new Error('Remote library namespace requires a non-empty serverUrl.');
  }
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error(`Invalid remote serverUrl for library namespace: ${trimmed}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported remote serverUrl protocol for library namespace: ${parsed.protocol}`);
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!hostname) {
    throw new Error(`Invalid remote serverUrl hostname for library namespace: ${trimmed}`);
  }
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  const normalizedHostPort = `${hostname}:${port}`;
  const serverHash = crypto.createHash('sha256').update(normalizedHostPort).digest('hex').slice(0, 16);
  const isDefaultPort =
    (parsed.protocol === 'http:' && port === '80') ||
    (parsed.protocol === 'https:' && port === '443');
  const cleanHost = isDefaultPort ? hostname : `${hostname}:${port}`;
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const serverUrl = `${parsed.protocol}//${cleanHost}${cleanPath}`;
  return { serverUrl, normalizedHostPort, serverHash };
}

function normalizeNamespace(next: LibraryNamespace): LibraryNamespace {
  if (next.kind === 'standalone') {
    return { kind: 'standalone' };
  }
  const { serverUrl } = parseRemoteNamespaceTarget(next.serverUrl);
  const userId =
    next.userId !== null && Number.isFinite(next.userId) && next.userId >= 0
      ? Math.trunc(next.userId)
      : null;
  return { kind: 'remote', serverUrl, userId };
}

function getNamespaceKey(ns: LibraryNamespace): string {
  if (ns.kind === 'standalone') return 'standalone';
  const { serverHash } = parseRemoteNamespaceTarget(ns.serverUrl);
  const userSegment =
    ns.userId !== null && Number.isFinite(ns.userId) && ns.userId >= 0
      ? String(Math.trunc(ns.userId))
      : '0';
  return `remote:${serverHash}_u${userSegment}`;
}

function resolveNamespacePaths(
  dataDir: string,
  baseCorePath: string,
  ns: LibraryNamespace
): {
  namespaceDir: string;
  corePath: string;
  videoPath: string;
  fallbackSubdir?: string;
} {
  if (ns.kind === 'standalone') {
    return {
      namespaceDir: dataDir,
      corePath: baseCorePath || path.join(dataDir, 'core.sqlite'),
      videoPath: path.join(dataDir, 'video.sqlite'),
    };
  }
  const { serverHash } = parseRemoteNamespaceTarget(ns.serverUrl);
  const userSegment =
    ns.userId !== null && Number.isFinite(ns.userId) && ns.userId >= 0
      ? String(Math.trunc(ns.userId))
      : '0';
  const folderName = `${serverHash}_u${userSegment}`;
  const namespaceDir = path.join(dataDir, 'remote_mirrors', folderName);
  return {
    namespaceDir,
    corePath: path.join(namespaceDir, 'core.sqlite'),
    videoPath: path.join(namespaceDir, 'video.sqlite'),
    fallbackSubdir: path.join('remote_mirrors', folderName),
  };
}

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

function openConfiguredDb(
  targetPath: string,
  fallbackName: string,
  fallbackSubdir?: string
): { db: Database.Database; actualPath: string } {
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
    const fallbackDir = fallbackSubdir
      ? path.join(os.tmpdir(), 'retrotunes-data', fallbackSubdir)
      : path.join(os.tmpdir(), 'retrotunes-data');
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

function closeDbSafe(label: string, conn: Database.Database | null): void {
  if (!conn) return;
  try {
    conn.close();
  } catch (err) {
    logger.debug('DB', `Error closing ${label} database`, { error: String(err) });
  }
}

function ensureNamespaceDir(dirPath: string): void {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
  } catch (err) {
    logger.warn(
      'DB',
      `Could not create namespace directory ${dirPath}; openConfiguredDb will attempt fallback.`,
      { error: String(err) },
      undefined,
      'namespace'
    );
  }
}

export function closeAllDatabases(): void {
  for (const [label, conn] of [
    ['core', coreDbInstance],
    ['root_core', rootCoreDbInstance !== coreDbInstance ? rootCoreDbInstance : null],
    ['affinity_cache', cacheDbInstance],
    ['video', videoDbInstance],
    ['store', storeDbInstance],
    ['users', usersDbInstance],
  ] as const) {
    closeDbSafe(label, conn);
  }
  coreDbInstance = null;
  rootCoreDbInstance = null;
  rootCoreFilePath = '';
  cacheDbInstance = null;
  videoDbInstance = null;
  storeDbInstance = null;
  usersDbInstance = null;
  rootDataDir = '';
  rootCorePath = '';
  dbFilePath = '';
  cacheDbFilePath = '';
  videoDbFilePath = '';
  storeDbFilePath = '';
  usersDbFilePath = '';
  activeNamespace = { kind: 'standalone' };
}

/**
 * Returns a copy of the currently active library namespace (`standalone` or isolated `remote` mirror).
 * @calledBy electron/providers/remoteServer.ts, electron/main.ts
 * @calls (none)
 */
export function getActiveLibraryNamespace(): LibraryNamespace {
  return activeNamespace.kind === 'standalone'
    ? { kind: 'standalone' }
    : {
        kind: 'remote',
        serverUrl: activeNamespace.serverUrl,
        userId: activeNamespace.userId,
      };
}

/**
 * Switches the active `core.sqlite` and `video.sqlite` connections to either the root Standalone
 * namespace or an isolated per-server/per-user mirror under `<dataDir>/remote_mirrors/<serverHash>_u<userId>/`,
 * leaving `affinity_cache.sqlite`, `store.sqlite`, `users.sqlite`, and `rootCoreDbInstance` anchored at root `<dataDir>`.
 * @param next Target library namespace (`standalone` or `remote` with serverUrl and userId).
 * @returns Whether the active namespace changed along with the resolved namespace and active DB paths.
 * @calledBy electron/main.ts, electron/rpc/settingsFields.ts, electron/rpc/uac.ts, electron/providers/remoteServer.ts, electron/cli/client.ts
 * @calls resolveWritableDataDir, resolveNamespacePaths, ensureNamespaceDir, closeDbSafe, openConfiguredDb, initCoreSchema, initVideoSchema, backfillTrackUids, registerDbShutdownHooks
 */
export function switchActiveLibraryNamespace(next: LibraryNamespace): {
  switched: boolean;
  namespace: LibraryNamespace;
  corePath: string;
  videoPath: string;
} {
  const normalizedNext = normalizeNamespace(next);
  if (!rootDataDir || !rootCorePath) {
    const resolved = resolveWritableDataDir();
    rootDataDir = resolved.dataDir;
    rootCorePath = resolved.corePath;
  }

  const prevNamespace = getActiveLibraryNamespace();
  const prevKey = getNamespaceKey(prevNamespace);
  const nextKey = getNamespaceKey(normalizedNext);
  const target = resolveNamespacePaths(rootDataDir, rootCorePath, normalizedNext);

  if (prevKey === nextKey) {
    return {
      switched: false,
      namespace: prevNamespace,
      corePath: dbFilePath || target.corePath,
      videoPath: videoDbFilePath || target.videoPath,
    };
  }

  const start = Date.now();
  ensureNamespaceDir(target.namespaceDir);

  if (prevNamespace.kind === 'standalone' && coreDbInstance && !rootCoreDbInstance) {
    rootCoreDbInstance = coreDbInstance;
    rootCoreFilePath = dbFilePath;
  }

  closeDbSafe('core', coreDbInstance !== rootCoreDbInstance ? coreDbInstance : null);
  closeDbSafe('video', videoDbInstance);
  coreDbInstance = null;
  videoDbInstance = null;
  dbFilePath = '';
  videoDbFilePath = '';

  const reusingRootCore = normalizedNext.kind === 'standalone' && rootCoreDbInstance !== null;
  let openedCore: { db: Database.Database; actualPath: string } | null = null;
  let openedVideo: { db: Database.Database; actualPath: string } | null = null;
  try {
    openedCore = reusingRootCore
      ? {
          db: rootCoreDbInstance!,
          actualPath: rootCoreFilePath || target.corePath,
        }
      : openConfiguredDb(target.corePath, 'core.sqlite', target.fallbackSubdir);
    openedVideo = openConfiguredDb(target.videoPath, 'video.sqlite', target.fallbackSubdir);
    if (!reusingRootCore) {
      initCoreSchema(openedCore.db);
    }
    initVideoSchema(openedVideo.db);

    activeNamespace = normalizedNext;
    coreDbInstance = openedCore.db;
    videoDbInstance = openedVideo.db;
    dbFilePath = openedCore.actualPath;
    videoDbFilePath = openedVideo.actualPath;
    if (normalizedNext.kind === 'standalone' && !rootCoreDbInstance) {
      rootCoreDbInstance = openedCore.db;
      rootCoreFilePath = openedCore.actualPath;
    }
  } catch (err) {
    if (!reusingRootCore) {
      closeDbSafe('core', openedCore?.db ?? null);
    }
    closeDbSafe('video', openedVideo?.db ?? null);
    coreDbInstance = null;
    videoDbInstance = null;
    dbFilePath = '';
    videoDbFilePath = '';
    activeNamespace = prevNamespace;
    throw err;
  }

  const backfilledUids = backfillTrackUids();
  registerDbShutdownHooks();

  const remoteMeta =
    normalizedNext.kind === 'remote'
      ? parseRemoteNamespaceTarget(normalizedNext.serverUrl)
      : null;
  logger.info(
    'DB',
    `Switched active library namespace from ${prevNamespace.kind} to ${normalizedNext.kind}`,
    {
      previousKind: prevNamespace.kind,
      nextKind: normalizedNext.kind,
      ...(remoteMeta && normalizedNext.kind === 'remote'
        ? {
            serverHostPort: remoteMeta.normalizedHostPort,
            serverHash: remoteMeta.serverHash,
            userId: normalizedNext.userId,
          }
        : {}),
      namespaceDir: path.dirname(dbFilePath),
      corePath: dbFilePath,
      videoPath: videoDbFilePath,
      backfilledUids,
    },
    Date.now() - start,
    'namespace'
  );

  return {
    switched: true,
    namespace: getActiveLibraryNamespace(),
    corePath: dbFilePath,
    videoPath: videoDbFilePath,
  };
}

/**
 * Detects (and optionally clears) pre-SPEC-004 remote sync pollution in the root `core.sqlite`
 * `settings` table (`remote_sync_server_url`). Must only be called in Desktop `client` mode —
 * NEVER on a server profile's authoritative library DB.
 * @calledBy electron/main.ts
 * @calls logger.warn
 */
export function quarantineLegacyRemoteRootDbIfNeeded(options?: {
  isServerMode?: boolean;
  clearLegacyMarker?: boolean;
}): { detected: boolean; serverUrl: string; quarantined: boolean } {
  if (options?.isServerMode) {
    return { detected: false, serverUrl: '', quarantined: false };
  }
  const db = rootCoreDbInstance || (activeNamespace.kind === 'standalone' ? coreDbInstance : null);
  if (!db) {
    return { detected: false, serverUrl: '', quarantined: false };
  }
  try {
    const row = db
      .prepare("SELECT value FROM settings WHERE key = 'remote_sync_server_url'")
      .get() as { value?: string } | undefined;
    const rawVal = typeof row?.value === 'string' ? row.value.trim() : '';
    let serverUrl = rawVal;
    if (rawVal.startsWith('"') && rawVal.endsWith('"')) {
      try {
        const parsed = JSON.parse(rawVal);
        serverUrl = typeof parsed === 'string' ? parsed.trim() : rawVal;
      } catch {
        serverUrl = rawVal;
      }
    }
    if (!serverUrl) {
      return { detected: false, serverUrl: '', quarantined: false };
    }
    let quarantined = false;
    if (options?.clearLegacyMarker) {
      db.prepare("DELETE FROM settings WHERE key = 'remote_sync_server_url'").run();
      quarantined = true;
    }
    logger.warn(
      'DB',
      'Detected legacy remote_sync_server_url row in root core.sqlite (pre-SPEC-004 remote pollution).',
      { serverUrl, quarantined },
      undefined,
      'namespace'
    );
    return { detected: true, serverUrl, quarantined };
  } catch (err) {
    logger.debug('DB', 'Skipped legacy remote root DB check.', { error: String(err) });
    return { detected: false, serverUrl: '', quarantined: false };
  }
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
 * triggers (including `tracks_date_added_ai`), and FTS5 indexes. Preserves `RTUNES_DB_PATH`
 * / `customPath` for Standalone and authoritative server modes, and respects any active
 * remote mirror namespace for `core.sqlite` and `video.sqlite`.
 * @calledBy electron/main.ts, electron/server.ts, electron/cli.ts, getCoreDb, getUsersDb
 * @calls resolveWritableDataDir, resolveNamespacePaths, ensureNamespaceDir, openConfiguredDb, backfillTrackUids, registerDbShutdownHooks
 */
export function initDatabase(customPath?: string): Database.Database {
  if (coreDbInstance && cacheDbInstance && videoDbInstance && storeDbInstance && usersDbInstance) {
    return coreDbInstance;
  }
  const start = Date.now();
  const resolved = resolveWritableDataDir(customPath);
  const dataDir = rootDataDir || resolved.dataDir;
  const baseCorePath = rootCorePath || resolved.corePath;
  rootDataDir = dataDir;
  rootCorePath = baseCorePath;

  const nsTarget = resolveNamespacePaths(dataDir, baseCorePath, activeNamespace);
  let ensuredRemoteDir = false;

  logger.info('DB', `Initializing domain-split SQLite + FTS5 databases under ${dataDir}`, {
    namespaceKind: activeNamespace.kind,
    namespaceDir: nsTarget.namespaceDir,
  });

  if (!coreDbInstance) {
    if (activeNamespace.kind === 'standalone' && rootCoreDbInstance) {
      coreDbInstance = rootCoreDbInstance;
      dbFilePath = rootCoreFilePath || nsTarget.corePath;
    } else {
      if (activeNamespace.kind === 'remote' && !ensuredRemoteDir) {
        ensureNamespaceDir(nsTarget.namespaceDir);
        ensuredRemoteDir = true;
      }
      const coreOpened = openConfiguredDb(nsTarget.corePath, 'core.sqlite', nsTarget.fallbackSubdir);
      try {
        initCoreSchema(coreOpened.db);
      } catch (err) {
        closeDbSafe('core', coreOpened.db);
        throw err;
      }
      coreDbInstance = coreOpened.db;
      dbFilePath = coreOpened.actualPath;
      if (activeNamespace.kind === 'standalone' && !rootCoreDbInstance) {
        rootCoreDbInstance = coreOpened.db;
        rootCoreFilePath = coreOpened.actualPath;
      }
    }
  }

  if (!cacheDbInstance) {
    const cacheOpened = openConfiguredDb(path.join(dataDir, 'affinity_cache.sqlite'), 'affinity_cache.sqlite');
    try {
      initCacheSchema(cacheOpened.db);
    } catch (err) {
      closeDbSafe('affinity_cache', cacheOpened.db);
      throw err;
    }
    cacheDbInstance = cacheOpened.db;
    cacheDbFilePath = cacheOpened.actualPath;
  }

  if (!videoDbInstance) {
    if (activeNamespace.kind === 'remote' && !ensuredRemoteDir) {
      ensureNamespaceDir(nsTarget.namespaceDir);
      ensuredRemoteDir = true;
    }
    const videoOpened = openConfiguredDb(nsTarget.videoPath, 'video.sqlite', nsTarget.fallbackSubdir);
    try {
      initVideoSchema(videoOpened.db);
    } catch (err) {
      closeDbSafe('video', videoOpened.db);
      throw err;
    }
    videoDbInstance = videoOpened.db;
    videoDbFilePath = videoOpened.actualPath;
  }

  if (!storeDbInstance) {
    const storeOpened = openConfiguredDb(path.join(dataDir, 'store.sqlite'), 'store.sqlite');
    try {
      initStoreSchema(storeOpened.db);
    } catch (err) {
      closeDbSafe('store', storeOpened.db);
      throw err;
    }
    storeDbInstance = storeOpened.db;
    storeDbFilePath = storeOpened.actualPath;
  }

  if (!usersDbInstance) {
    const usersOpened = openConfiguredDb(path.join(dataDir, 'users.sqlite'), 'users.sqlite');
    try {
      initUsersSchema(usersOpened.db);
      // Idempotent migration guard for per-user Feedback & Rating Rules storage
      const userCols = usersOpened.db.prepare("PRAGMA table_info('users')").all() as { name: string }[];
      if (!userCols.some((c) => c.name === 'feedback_rules_json')) {
        usersOpened.db.exec("ALTER TABLE users ADD COLUMN feedback_rules_json TEXT DEFAULT ''");
      }
    } catch (err) {
      closeDbSafe('users', usersOpened.db);
      throw err;
    }
    usersDbInstance = usersOpened.db;
    usersDbFilePath = usersOpened.actualPath;
  }

  backfillTrackUids();
  registerDbShutdownHooks();
  logger.info(
    'DB',
    'Domain-split SQLite + FTS5 schemas verified and ready.',
    {
      namespaceKind: activeNamespace.kind,
      corePath: dbFilePath,
      cachePath: cacheDbFilePath,
      videoPath: videoDbFilePath,
      storePath: storeDbFilePath,
      usersPath: usersDbFilePath,
    },
    Date.now() - start
  );
  return coreDbInstance;
}

export function getCoreDb(): Database.Database {
  if (!coreDbInstance) {
    initDatabase();
  }
  return coreDbInstance!;
}

/**
 * Returns the root Standalone `core.sqlite` connection so global `AppSettings`
 * (`appMode`, `clientSource`, `dockerServerUrl`, `remoteServerToken`, secrets)
 * never drift into an isolated per-server remote mirror database.
 * @calledBy electron/settings.ts
 * @calls initDatabase, openConfiguredDb, initCoreSchema
 */
export function getRootCoreDb(): Database.Database {
  if (rootCoreDbInstance) {
    return rootCoreDbInstance;
  }
  if (!coreDbInstance) {
    initDatabase();
  }
  if (activeNamespace.kind === 'standalone' && coreDbInstance) {
    rootCoreDbInstance = coreDbInstance;
    rootCoreFilePath = dbFilePath;
    return rootCoreDbInstance;
  }
  const targetPath = rootCorePath || path.join(rootDataDir || resolveWritableDataDir().dataDir, 'core.sqlite');
  const opened = openConfiguredDb(targetPath, 'core.sqlite');
  try {
    initCoreSchema(opened.db);
  } catch (err) {
    closeDbSafe('root_core', opened.db);
    throw err;
  }
  rootCoreDbInstance = opened.db;
  rootCoreFilePath = opened.actualPath;
  return rootCoreDbInstance;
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
