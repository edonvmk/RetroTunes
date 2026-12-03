import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import readline from 'readline';
import { getCoreDb } from './db';
import { logger } from './logger';
import { emitRendererEvent, getAppPath } from './runtimeBus';
import { getSettings } from './settings';

export interface SonicFeaturesPayload {
  v: number[];
  bpm: number;
  lufs: number;
}

export interface SonicActiveTrack {
  workerId: number;
  trackId: number;
  title: string;
  artist: string;
  album: string;
  startedAt: number;
}

export interface SonicAnalysisStats {
  binaryPath: string | null;
  binaryAvailable: boolean;
  running: boolean;
  workerLimit: number;
  maxWorkers: number;
  totalCpus: number;
  activeWorkers: number;
  tracksPerMin?: number;
  activeTracks?: SonicActiveTrack[];
  totalTracks: number;
  analyzedTracks: number;
  pendingTracks: number;
  failedTracks?: number;
  cslsComputedTracks: number;
}

export interface SonicProgressEvent extends SonicAnalysisStats {
  sessionAnalyzed: number;
  sessionFailed: number;
  pausedByLimit?: boolean;
}

export interface SonicAnalysisRunResult {
  ok: boolean;
  skipped?: boolean;
  started?: boolean;
  binaryAvailable: boolean;
  analyzed: number;
  failed: number;
  remaining: number;
  cslsUpdated: number;
}

interface WorkerLineResult {
  path: string;
  ok: boolean;
  sonic_dna?: string;
  sonic_zorder?: number;
  features?: SonicFeaturesPayload;
  error?: string;
}

interface PendingTrackRow {
  id: number;
  title: string;
  artist: string;
  album: string;
  local_cache_path: string | null;
  remote_nfs_path: string;
}

interface QueuedTrack {
  id: number;
  title: string;
  artist: string;
  album: string;
  filePath: string;
}

let analysisRunning = false;
let cancelRequested = false;
let loggedMissingBinary = false;
let liveWorkerLimit = 2;
let liveSessionAnalyzed = 0;
let liveSessionFailed = 0;
let liveSessionStartedAt = 0;
let lastProgressEmitAt = 0;
const activeTracksMap = new Map<number, SonicActiveTrack>();
const liveWorkerProcs = new Set<ChildProcessWithoutNullStreams>();
let wakePoolController: (() => void) | null = null;

export function getMaxSonicWorkers(): { totalCpus: number; maxWorkers: number } {
  const totalCpus = Math.max(1, os.cpus()?.length || 2);
  const maxWorkers = Math.max(1, totalCpus - 1);
  return { totalCpus, maxWorkers };
}

export function clampSonicWorkerCount(raw: unknown): number {
  const { maxWorkers } = getMaxSonicWorkers();
  const n = Number(raw);
  if (!Number.isFinite(n)) return Math.min(2, maxWorkers);
  return Math.max(0, Math.min(maxWorkers, Math.round(n)));
}

export function encodeSonicDnaAndZOrder(v: number[]): {
  sonicDna: string;
  sonicZorder: number;
} {
  const nibbles: number[] = [];
  let hex = '';
  for (let i = 0; i < 8; i++) {
    const val = Number.isFinite(v[i]) ? Math.max(0, Math.min(1, v[i])) : 0.5;
    const q = Math.min(15, Math.max(0, Math.round(val * 15)));
    nibbles.push(q);
    hex += q.toString(16).toUpperCase();
  }

  let zorder = 0;
  for (let b = 0; b < 4; b++) {
    for (let d = 0; d < 8; d++) {
      const bit = (nibbles[d] >> b) & 1;
      const shift = b * 8 + (7 - d);
      if (bit) {
        zorder = (zorder | (1 << shift)) >>> 0;
      }
    }
  }

  return { sonicDna: hex, sonicZorder: zorder >>> 0 };
}

export function parseSonicFeatures(raw?: string | null): SonicFeaturesPayload | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SonicFeaturesPayload>;
    if (!Array.isArray(parsed.v) || parsed.v.length < 8) return null;
    const v = parsed.v
      .slice(0, 8)
      .map((n) => (Number.isFinite(Number(n)) ? Math.max(0, Math.min(1, Number(n))) : 0.5));
    const bpm = Number.isFinite(Number(parsed.bpm)) ? Number(parsed.bpm) : 120;
    const lufs = Number.isFinite(Number(parsed.lufs)) ? Number(parsed.lufs) : -14;
    return { v, bpm, lufs };
  } catch {
    return null;
  }
}

export function cosineSimilarityUnit(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
  }
  return Math.max(0, Math.min(1, dot));
}

export function normalizeVector(v: number[]): number[] {
  let normSq = 0;
  for (let i = 0; i < v.length; i++) {
    normSq += v[i] * v[i];
  }
  if (normSq <= 1e-12) {
    const inv = 1 / Math.sqrt(Math.max(1, v.length));
    return v.map(() => inv);
  }
  const inv = 1 / Math.sqrt(normSq);
  return v.map((x) => x * inv);
}

export function resolveSonicBinaryPath(): string | null {
  const exeSuffix = process.platform === 'win32' ? '.exe' : '';
  const candidates = [
    process.env.RTUNES_SONIC_BIN?.trim() || '',
    '/usr/local/bin/rtunes-sonic',
    path.join(getAppPath(), '.toolchain', 'bin', `rtunes-sonic${exeSuffix}`),
    path.join(getAppPath(), 'native', 'bliss-analyzer', 'target', 'release', `rtunes-sonic${exeSuffix}`),
    path.join(process.cwd(), '.toolchain', 'bin', `rtunes-sonic${exeSuffix}`),
    path.join(process.cwd(), 'native', 'bliss-analyzer', 'target', 'release', `rtunes-sonic${exeSuffix}`),
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // skip
    }
  }
  return null;
}

function readConfiguredWorkerLimit(): number {
  if (analysisRunning) return liveWorkerLimit;
  try {
    return clampSonicWorkerCount(getSettings().sonicWorkerCount ?? 2);
  } catch {
    return clampSonicWorkerCount(2);
  }
}

export function getSonicAnalysisStats(): SonicAnalysisStats {
  const db = getCoreDb();
  const binaryPath = resolveSonicBinaryPath();
  const row = db
    .prepare(
      `SELECT
         COUNT(*) as total_tracks,
         SUM(CASE WHEN sonic_dna IS NOT NULL AND sonic_dna != '' THEN 1 ELSE 0 END) as analyzed_tracks,
         SUM(CASE WHEN (sonic_dna IS NULL OR sonic_dna = '') AND sonic_analyzed_at IS NULL THEN 1 ELSE 0 END) as pending_tracks,
         SUM(CASE WHEN (sonic_dna IS NULL OR sonic_dna = '') AND sonic_analyzed_at IS NOT NULL THEN 1 ELSE 0 END) as failed_tracks,
         SUM(CASE WHEN csls_r_k IS NOT NULL AND csls_r_k > 0 THEN 1 ELSE 0 END) as csls_tracks
       FROM tracks`
    )
    .get() as {
    total_tracks: number;
    analyzed_tracks: number;
    pending_tracks: number;
    failed_tracks: number;
    csls_tracks: number;
  };

  const { totalCpus, maxWorkers } = getMaxSonicWorkers();
  const workerLimit = readConfiguredWorkerLimit();
  const elapsedMin =
    analysisRunning && liveSessionStartedAt > 0
      ? Math.max(1 / 60, (Date.now() - liveSessionStartedAt) / 60000)
      : 0;
  const tracksPerMin =
    analysisRunning && liveSessionAnalyzed > 0 && elapsedMin > 0
      ? Math.round((liveSessionAnalyzed / elapsedMin) * 10) / 10
      : undefined;

  return {
    binaryPath,
    binaryAvailable: Boolean(binaryPath),
    running: analysisRunning,
    workerLimit,
    maxWorkers,
    totalCpus,
    activeWorkers: activeTracksMap.size,
    tracksPerMin,
    activeTracks: Array.from(activeTracksMap.values()).sort((a, b) => a.workerId - b.workerId),
    totalTracks: Number(row?.total_tracks || 0),
    analyzedTracks: Number(row?.analyzed_tracks || 0),
    pendingTracks: Number(row?.pending_tracks || 0),
    failedTracks: Number(row?.failed_tracks || 0),
    cslsComputedTracks: Number(row?.csls_tracks || 0),
  };
}

function emitSonicProgress(force = false, pausedByLimit = false): void {
  const now = Date.now();
  if (!force && now - lastProgressEmitAt < 150) return;
  lastProgressEmitAt = now;
  const stats = getSonicAnalysisStats();
  const payload: SonicProgressEvent = {
    ...stats,
    sessionAnalyzed: liveSessionAnalyzed,
    sessionFailed: liveSessionFailed,
    pausedByLimit,
  };
  emitRendererEvent('sonic:progress', payload);
}

export function updateSonicWorkerCount(workerCount: number): SonicAnalysisStats {
  liveWorkerLimit = clampSonicWorkerCount(workerCount);
  if (analysisRunning && liveWorkerLimit <= 0) {
    cancelRequested = true;
    for (const proc of Array.from(liveWorkerProcs)) {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }
  }
  if (wakePoolController) {
    wakePoolController();
  }
  if (analysisRunning) {
    emitSonicProgress(true, liveWorkerLimit <= 0);
  }
  return getSonicAnalysisStats();
}

export function stopBackgroundSonicAnalysis(): { ok: boolean; wasRunning: boolean } {
  const wasRunning = analysisRunning;
  cancelRequested = true;
  for (const proc of Array.from(liveWorkerProcs)) {
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }
  if (wakePoolController) {
    wakePoolController();
  }
  emitSonicProgress(true, false);
  return { ok: true, wasRunning };
}

export async function recomputeCslsHubness(k = 10): Promise<{ updated: number }> {
  const start = Date.now();
  const db = getCoreDb();
  const rows = db
    .prepare(
      `SELECT id, sonic_zorder, sonic_features_json
       FROM tracks
       WHERE sonic_features_json IS NOT NULL AND sonic_features_json != ''
       ORDER BY sonic_zorder ASC, id ASC`
    )
    .all() as { id: number; sonic_zorder: number | null; sonic_features_json: string }[];

  const parsed: { id: number; unit: number[] }[] = [];
  for (const r of rows) {
    const feat = parseSonicFeatures(r.sonic_features_json);
    if (!feat) continue;
    parsed.push({ id: r.id, unit: normalizeVector(feat.v) });
  }

  if (parsed.length < 2) {
    return { updated: 0 };
  }

  const neighborCount = Math.min(k, parsed.length - 1);
  const results: { id: number; rk: number }[] = [];
  const exactMode = parsed.length <= 4000;
  const stride = Math.max(1, Math.floor(parsed.length / 96));

  for (let i = 0; i < parsed.length; i++) {
    const a = parsed[i].unit;
    const sims: number[] = [];

    if (exactMode) {
      for (let j = 0; j < parsed.length; j++) {
        if (i === j) continue;
        sims.push(cosineSimilarityUnit(a, parsed[j].unit));
      }
    } else {
      const seen = new Set<number>([i]);
      const lo = Math.max(0, i - 200);
      const hi = Math.min(parsed.length - 1, i + 200);
      for (let j = lo; j <= hi; j++) {
        if (j === i) continue;
        seen.add(j);
        sims.push(cosineSimilarityUnit(a, parsed[j].unit));
      }
      for (let j = 0; j < parsed.length; j += stride) {
        if (seen.has(j)) continue;
        seen.add(j);
        sims.push(cosineSimilarityUnit(a, parsed[j].unit));
      }
    }

    sims.sort((x, y) => y - x);
    const topK = sims.slice(0, neighborCount);
    const meanSim = topK.reduce((acc, val) => acc + val, 0) / Math.max(1, topK.length);
    results.push({ id: parsed[i].id, rk: Math.round(meanSim * 100000) / 100000 });

    if (i > 0 && i % 200 === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }

  const upd = db.prepare('UPDATE tracks SET csls_r_k = ? WHERE id = ?');
  const tx = db.transaction(() => {
    for (const item of results) {
      upd.run(item.rk, item.id);
    }
  });
  tx();

  logger.info(
    'INDEXER',
    `Recomputed CSLS hubness (K=${neighborCount}) across ${results.length} analyzed tracks.`,
    { analyzedCount: results.length, exactMode },
    Date.now() - start
  );
  return { updated: results.length };
}

class PersistentSonicWorker {
  private child: ChildProcessWithoutNullStreams | null = null;
  private pendingResolve: ((res: WorkerLineResult) => void) | null = null;
  private pendingPath = '';
  private stderrBuf = '';

  constructor(private readonly binaryPath: string) {}

  private ensureSpawned(): void {
    if (this.child && !this.child.killed && this.child.exitCode === null) {
      return;
    }
    this.stderrBuf = '';
    const proc = spawn(this.binaryPath, ['--batch-stdin'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = proc;
    liveWorkerProcs.add(proc);

    const rl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let parsed: WorkerLineResult | null = null;
      try {
        parsed = JSON.parse(trimmed) as WorkerLineResult;
      } catch {
        return;
      }
      if (this.pendingResolve) {
        const resFn = this.pendingResolve;
        this.pendingResolve = null;
        this.pendingPath = '';
        resFn(parsed);
      }
    });

    proc.stderr.on('data', (chunk) => {
      this.stderrBuf = (this.stderrBuf + String(chunk)).slice(-500);
    });

    const handleExit = (errMsg: string) => {
      liveWorkerProcs.delete(proc);
      if (this.child === proc) {
        this.child = null;
      }
      if (this.pendingResolve) {
        const resFn = this.pendingResolve;
        const fpath = this.pendingPath;
        this.pendingResolve = null;
        this.pendingPath = '';
        resFn({ path: fpath, ok: false, error: this.stderrBuf.trim() || errMsg });
      }
    };

    proc.once('error', (err) => handleExit(err.message));
    proc.once('close', (code) => handleExit(`rtunes-sonic exited (${code ?? 'null'})`));
  }

  analyzeOne(filePath: string): Promise<WorkerLineResult> {
    this.ensureSpawned();
    const proc = this.child!;
    return new Promise<WorkerLineResult>((resolve) => {
      this.pendingResolve = resolve;
      this.pendingPath = filePath;
      try {
        proc.stdin.write(`${filePath}\n`);
      } catch (err) {
        this.pendingResolve = null;
        this.pendingPath = '';
        resolve({
          path: filePath,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
  }

  dispose(): void {
    const proc = this.child;
    this.child = null;
    if (proc) {
      liveWorkerProcs.delete(proc);
      try {
        proc.stdin.end();
      } catch {
        // ignore
      }
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }
  }
}

export async function runBackgroundSonicAnalysis(
  options: {
    limit?: number;
    continuous?: boolean;
    workerCount?: number;
    recomputeCsls?: boolean;
  } = {}
): Promise<SonicAnalysisRunResult> {
  if (analysisRunning) {
    if (typeof options.workerCount === 'number') {
      updateSonicWorkerCount(options.workerCount);
    }
    const stats = getSonicAnalysisStats();
    return {
      ok: true,
      skipped: true,
      binaryAvailable: stats.binaryAvailable,
      analyzed: 0,
      failed: 0,
      remaining: stats.pendingTracks,
      cslsUpdated: 0,
    };
  }

  const binaryPath = resolveSonicBinaryPath();
  const db = getCoreDb();

  if (!binaryPath) {
    if (!loggedMissingBinary) {
      loggedMissingBinary = true;
      logger.info(
        'INDEXER',
        'rtunes-sonic binary not found; skipping local acoustic analysis (graceful fallback active).'
      );
    }
    const stats = getSonicAnalysisStats();
    return {
      ok: true,
      skipped: true,
      binaryAvailable: false,
      analyzed: 0,
      failed: 0,
      remaining: stats.pendingTracks,
      cslsUpdated: 0,
    };
  }

  let initialWorkers: number;
  if (typeof options.workerCount === 'number') {
    initialWorkers = clampSonicWorkerCount(options.workerCount);
  } else {
    try {
      initialWorkers = clampSonicWorkerCount(getSettings().sonicWorkerCount ?? 2);
    } catch {
      initialWorkers = clampSonicWorkerCount(2);
    }
  }

  if (initialWorkers <= 0 && !options.limit) {
    const stats = getSonicAnalysisStats();
    return {
      ok: true,
      skipped: true,
      binaryAvailable: true,
      analyzed: 0,
      failed: 0,
      remaining: stats.pendingTracks,
      cslsUpdated: 0,
    };
  }

  const { maxWorkers } = getMaxSonicWorkers();
  liveWorkerLimit = initialWorkers > 0 ? initialWorkers : clampSonicWorkerCount(2);
  cancelRequested = false;
  analysisRunning = true;
  liveSessionAnalyzed = 0;
  liveSessionFailed = 0;
  liveSessionStartedAt = Date.now();
  activeTracksMap.clear();

  const continuous = Boolean(options.continuous || !options.limit);
  const hardLimit = options.limit && options.limit > 0 ? Math.max(1, Number(options.limit)) : Infinity;

  let analyzed = 0;
  let failed = 0;
  let cslsUpdated = 0;
  let cslsSinceLast = 0;
  let dispatched = 0;
  const sampleErrors: { id: number; filePath: string; error: string }[] = [];

  try {
    const attemptedUnreachable = new Set<number>();
    const pendingQueue: QueuedTrack[] = [];
    let dbExhausted = false;

    const refillQueue = () => {
      if (dbExhausted || cancelRequested) return;
      const remainingBudget = hardLimit === Infinity ? 128 : Math.min(128, hardLimit - dispatched);
      if (remainingBudget <= 0) {
        dbExhausted = true;
        return;
      }
      const rows = db
        .prepare(
          `SELECT id, title, artist, album, local_cache_path, remote_nfs_path
           FROM tracks
           WHERE (sonic_dna IS NULL OR sonic_dna = '')
             AND sonic_analyzed_at IS NULL
           ORDER BY is_loved DESC, artist_relative_popularity_score DESC, id ASC
           LIMIT ?`
        )
        .all(Math.max(128, remainingBudget)) as PendingTrackRow[];

      if (rows.length === 0) {
        dbExhausted = true;
        return;
      }

      let added = 0;
      for (const row of rows) {
        if (attemptedUnreachable.has(row.id)) continue;
        const resolvedPath =
          row.local_cache_path && fs.existsSync(row.local_cache_path)
            ? row.local_cache_path
            : row.remote_nfs_path && fs.existsSync(row.remote_nfs_path)
            ? row.remote_nfs_path
            : null;
        if (!resolvedPath) {
          attemptedUnreachable.add(row.id);
          continue;
        }
        pendingQueue.push({
          id: row.id,
          title: row.title || path.basename(resolvedPath),
          artist: row.artist || 'Unknown Artist',
          album: row.album || 'Unknown Album',
          filePath: resolvedPath,
        });
        added++;
      }

      if (added === 0 && rows.length < 128) {
        dbExhausted = true;
      } else if (added === 0 && attemptedUnreachable.size >= 5000) {
        dbExhausted = true;
      }
    };

    const nextQueuedTrack = (): QueuedTrack | null => {
      if (cancelRequested || dispatched >= hardLimit) return null;
      while (pendingQueue.length === 0 && !dbExhausted && !cancelRequested) {
        refillQueue();
      }
      const item = pendingQueue.shift() || null;
      if (item) dispatched++;
      return item;
    };

    const updOk = db.prepare(
      `UPDATE tracks
       SET sonic_dna = ?,
           sonic_zorder = ?,
           sonic_features_json = ?,
           sonic_analyzed_at = datetime('now')
       WHERE id = ?`
    );
    const updFail = db.prepare(
      `UPDATE tracks
       SET sonic_analyzed_at = datetime('now')
       WHERE id = ?`
    );

    emitSonicProgress(true);

    const activeWorkerPromises = new Map<number, Promise<void>>();

    const runWorkerLoop = async (workerId: number) => {
      const worker = new PersistentSonicWorker(binaryPath);
      try {
        while (!cancelRequested) {
          if (liveWorkerLimit <= 0 || workerId > liveWorkerLimit) {
            break;
          }
          const item = nextQueuedTrack();
          if (!item) {
            break;
          }

          activeTracksMap.set(workerId, {
            workerId,
            trackId: item.id,
            title: item.title,
            artist: item.artist,
            album: item.album,
            startedAt: Date.now(),
          });
          emitSonicProgress(false);

          const out = await worker.analyzeOne(item.filePath);
          activeTracksMap.delete(workerId);

          if (out?.ok && out.sonic_dna && typeof out.sonic_zorder === 'number' && out.features) {
            updOk.run(
              out.sonic_dna.toUpperCase().slice(0, 8),
              out.sonic_zorder >>> 0,
              JSON.stringify(out.features),
              item.id
            );
            analyzed++;
            liveSessionAnalyzed++;
            cslsSinceLast++;
          } else if (!cancelRequested) {
            updFail.run(item.id);
            failed++;
            liveSessionFailed++;
            if (sampleErrors.length < 5) {
              sampleErrors.push({
                id: item.id,
                filePath: item.filePath,
                error: out?.error || (out ? 'invalid-payload' : 'no-output'),
              });
            }
          }

          if (cslsSinceLast >= 500 && options.recomputeCsls !== false && !cancelRequested) {
            cslsSinceLast = 0;
            const csls = await recomputeCslsHubness(10);
            cslsUpdated = csls.updated;
            emitRendererEvent('library:updated', { source: 'sonic-analysis' });
          }

          emitSonicProgress(false);
        }
      } finally {
        activeTracksMap.delete(workerId);
        worker.dispose();
        emitSonicProgress(false);
      }
    };

    // Orchestrator loop supports dynamically spawning extra workers when worker count slider increases mid-run
    await new Promise<void>((resolveAll) => {
      let resolving = false;

      const reconcilePool = () => {
        const cap = Math.min(maxWorkers, Math.max(0, liveWorkerLimit));

        if (!cancelRequested && !dbExhausted && dispatched < hardLimit) {
          for (let wid = 1; wid <= cap; wid++) {
            if (!activeWorkerPromises.has(wid)) {
              const p = runWorkerLoop(wid).finally(() => {
                activeWorkerPromises.delete(wid);
                reconcilePool();
              });
              activeWorkerPromises.set(wid, p);
            }
          }
        }

        if (activeWorkerPromises.size === 0 && !resolving) {
          resolving = true;
          wakePoolController = null;
          resolveAll();
        }
      };

      wakePoolController = reconcilePool;
      reconcilePool();
    });

    if ((analyzed > 0 || cslsSinceLast > 0) && options.recomputeCsls !== false) {
      const csls = await recomputeCslsHubness(10);
      cslsUpdated = csls.updated;
      emitRendererEvent('library:updated', { source: 'sonic-analysis' });
    }

    const stats = getSonicAnalysisStats();
    if (failed > 0 && sampleErrors.length > 0) {
      logger.warn(
        'INDEXER',
        `Sonic analysis had ${failed} decode failures (marked analyzed to prevent retries; showing first ${sampleErrors.length}).`,
        { binaryPath, sampleErrors }
      );
    }
    logger.info(
      'INDEXER',
      `Sonic analysis ${cancelRequested ? 'paused/stopped' : 'pass complete'}: ${analyzed} analyzed, ${failed} failed, ${stats.pendingTracks} remaining (${continuous ? 'continuous' : `limit=${hardLimit}`}).`,
      { analyzed, failed, remaining: stats.pendingTracks, cslsUpdated, workerLimit: liveWorkerLimit },
      Date.now() - liveSessionStartedAt
    );

    return {
      ok: true,
      binaryAvailable: true,
      analyzed,
      failed,
      remaining: stats.pendingTracks,
      cslsUpdated,
    };
  } finally {
    analysisRunning = false;
    activeTracksMap.clear();
    wakePoolController = null;
    emitSonicProgress(true, liveWorkerLimit <= 0);
  }
}
