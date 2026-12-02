import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import readline from 'readline';
import { getCoreDb } from './db';
import { logger } from './logger';
import { emitRendererEvent, getAppPath } from './runtimeBus';

export interface SonicFeaturesPayload {
  v: number[];
  bpm: number;
  lufs: number;
}

export interface SonicAnalysisStats {
  binaryPath: string | null;
  binaryAvailable: boolean;
  running: boolean;
  totalTracks: number;
  analyzedTracks: number;
  pendingTracks: number;
  cslsComputedTracks: number;
}

export interface SonicAnalysisRunResult {
  ok: boolean;
  skipped?: boolean;
  binaryAvailable: boolean;
  analyzed: number;
  failed: number;
  remaining: number;
  cslsUpdated: number;
}

let analysisRunning = false;
let loggedMissingBinary = false;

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
    const v = parsed.v.slice(0, 8).map((n) => (Number.isFinite(Number(n)) ? Math.max(0, Math.min(1, Number(n))) : 0.5));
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

export function getSonicAnalysisStats(): SonicAnalysisStats {
  const db = getCoreDb();
  const binaryPath = resolveSonicBinaryPath();
  const row = db
    .prepare(
      `SELECT
         COUNT(*) as total_tracks,
         SUM(CASE WHEN sonic_dna IS NOT NULL AND sonic_dna != '' THEN 1 ELSE 0 END) as analyzed_tracks,
         SUM(CASE WHEN csls_r_k IS NOT NULL AND csls_r_k > 0 THEN 1 ELSE 0 END) as csls_tracks
       FROM tracks`
    )
    .get() as { total_tracks: number; analyzed_tracks: number; csls_tracks: number };

  const totalTracks = Number(row?.total_tracks || 0);
  const analyzedTracks = Number(row?.analyzed_tracks || 0);
  return {
    binaryPath,
    binaryAvailable: Boolean(binaryPath),
    running: analysisRunning,
    totalTracks,
    analyzedTracks,
    pendingTracks: Math.max(0, totalTracks - analyzedTracks),
    cslsComputedTracks: Number(row?.csls_tracks || 0),
  };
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

interface WorkerLineResult {
  path: string;
  ok: boolean;
  sonic_dna?: string;
  sonic_zorder?: number;
  features?: SonicFeaturesPayload;
  error?: string;
}

async function analyzeBatchWithBinary(
  binaryPath: string,
  items: { id: number; filePath: string }[]
): Promise<Map<string, WorkerLineResult>> {
  const results = new Map<string, WorkerLineResult>();
  if (items.length === 0) return results;

  await new Promise<void>((resolve) => {
    const child = spawn(binaryPath, ['--batch-stdin'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const parsed = JSON.parse(trimmed) as WorkerLineResult;
        if (parsed?.path) {
          results.set(parsed.path, parsed);
        }
      } catch {
        // ignore non-json noise
      }
    });

    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });

    child.once('error', (err) => {
      logger.warn('INDEXER', 'Failed to run rtunes-sonic worker', { error: err.message });
      resolve();
    });

    child.once('close', (code) => {
      if ((code && code !== 0) || (results.size === 0 && items.length > 0)) {
        logger.warn('INDEXER', `rtunes-sonic batch exited with code ${code ?? 'null'} (${results.size}/${items.length} results)`, {
          binaryPath,
          stderr: stderr.trim().slice(0, 500) || '(empty)',
        });
      }
      resolve();
    });

    for (const item of items) {
      child.stdin.write(`${item.filePath}\n`);
    }
    child.stdin.end();
  });

  return results;
}

export async function runBackgroundSonicAnalysis(
  options: { limit?: number; batchSize?: number; concurrency?: number; recomputeCsls?: boolean } = {}
): Promise<SonicAnalysisRunResult> {
  if (analysisRunning) {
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

  analysisRunning = true;
  const start = Date.now();
  const limit = Math.max(1, Math.min(5000, Number(options.limit) || 250));
  const batchSize = Math.max(4, Math.min(256, Number(options.batchSize) || 64));
  const concurrency = Math.max(
    1,
    Math.min(4, Number(options.concurrency) || Math.max(1, (os.cpus()?.length || 2) - 1))
  );
  let analyzed = 0;
  let failed = 0;
  const sampleErrors: { id: number; filePath: string; error: string }[] = [];

  try {
    const candidates = db
      .prepare(
        `SELECT id, local_cache_path, remote_nfs_path
         FROM tracks
         WHERE sonic_dna IS NULL OR sonic_dna = ''
         ORDER BY is_loved DESC, artist_relative_popularity_score DESC, id ASC
         LIMIT ?`
      )
      .all(limit) as { id: number; local_cache_path: string | null; remote_nfs_path: string }[];

    const runnable: { id: number; filePath: string }[] = [];
    for (const row of candidates) {
      const localPath = row.local_cache_path && fs.existsSync(row.local_cache_path)
        ? row.local_cache_path
        : row.remote_nfs_path && fs.existsSync(row.remote_nfs_path)
        ? row.remote_nfs_path
        : null;
      if (localPath) {
        runnable.push({ id: row.id, filePath: localPath });
      }
    }

    const upd = db.prepare(
      `UPDATE tracks
       SET sonic_dna = ?,
           sonic_zorder = ?,
           sonic_features_json = ?,
           sonic_analyzed_at = datetime('now')
       WHERE id = ?`
    );

    for (let i = 0; i < runnable.length; i += batchSize) {
      const slice = runnable.slice(i, i + batchSize);
      const chunks: { id: number; filePath: string }[][] = [];
      const chunkLen = Math.max(1, Math.ceil(slice.length / concurrency));
      for (let c = 0; c < slice.length; c += chunkLen) {
        chunks.push(slice.slice(c, c + chunkLen));
      }

      const chunkMaps = await Promise.all(
        chunks.map((chunk) => analyzeBatchWithBinary(binaryPath, chunk))
      );
      const batchRes = new Map<string, WorkerLineResult>();
      for (const m of chunkMaps) {
        for (const [k, v] of m.entries()) {
          batchRes.set(k, v);
        }
      }

      const tx = db.transaction(() => {
        for (const item of slice) {
          const out = batchRes.get(item.filePath);
          if (out?.ok && out.sonic_dna && typeof out.sonic_zorder === 'number' && out.features) {
            upd.run(
              out.sonic_dna.toUpperCase().slice(0, 8),
              out.sonic_zorder >>> 0,
              JSON.stringify(out.features),
              item.id
            );
            analyzed++;
          } else {
            failed++;
            if (sampleErrors.length < 5) {
              sampleErrors.push({
                id: item.id,
                filePath: item.filePath,
                error: out?.error || (out ? 'invalid-payload' : 'no-output'),
              });
            }
          }
        }
      });
      tx();
    }

    let cslsUpdated = 0;
    if (analyzed > 0 && options.recomputeCsls !== false) {
      const csls = await recomputeCslsHubness(10);
      cslsUpdated = csls.updated;
      emitRendererEvent('library:updated', { source: 'sonic-analysis' });
    }

    const stats = getSonicAnalysisStats();
    if (failed > 0 && sampleErrors.length > 0) {
      logger.warn(
        'INDEXER',
        `Sonic analysis had ${failed} failures (showing first ${sampleErrors.length}).`,
        { binaryPath, sampleErrors }
      );
    }
    logger.info(
      'INDEXER',
      `Sonic analysis pass complete: ${analyzed} analyzed, ${failed} skipped/failed, ${stats.pendingTracks} remaining.`,
      { analyzed, failed, remaining: stats.pendingTracks, cslsUpdated },
      Date.now() - start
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
  }
}
