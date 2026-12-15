import path from 'path';
import { initDatabase, getCoreDb, getVideoDb } from '../db';
import { runLibraryScan } from '../indexer';
import { getCacheStats } from '../cacheTranscoder';
import { out } from './shared';

export async function cmdDbStats(asJson: boolean) {
  initDatabase();
  const coreDb = getCoreDb();
  const videoDb = getVideoDb();
  const cache = getCacheStats();
  const stats = {
    tracks: (coreDb.prepare('SELECT COUNT(*) as c FROM tracks').get() as { c: number }).c,
    videos: (videoDb.prepare('SELECT COUNT(*) as c FROM videos').get() as { c: number }).c,
    books: (coreDb.prepare('SELECT COUNT(*) as c FROM books').get() as { c: number }).c,
    audiobooks: (coreDb.prepare('SELECT COUNT(*) as c FROM audiobooks').get() as { c: number }).c,
    photos: (coreDb.prepare('SELECT COUNT(*) as c FROM photos').get() as { c: number }).c,
    playlists: (coreDb.prepare('SELECT COUNT(*) as c FROM playlists').get() as { c: number }).c,
    devices: (coreDb.prepare('SELECT COUNT(*) as c FROM devices').get() as { c: number }).c,
    cache,
  };
  out(stats, asJson);
  return 0;
}

export async function cmdDbScan(flags: Record<string, string | boolean>, asJson: boolean) {
  initDatabase();
  const folder = typeof flags.path === 'string' ? path.resolve(flags.path) : undefined;
  const res = await runLibraryScan(folder ? [folder] : undefined);
  out({ ok: true, scannedPath: folder || null, result: res }, asJson);
  return 0;
}
