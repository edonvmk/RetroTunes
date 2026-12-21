import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { getDb, TrackRow } from '../db';
import { getSettings, isServerProfile } from '../settings';
import { logger } from '../logger';
import { emitRendererEvent } from '../runtimeBus';
import { getEnabledProvidersForDomain } from '../metadataProviders';
import { resolveReachableTrackPath } from '../trackSources';
import {
  attemptedLyricTrackIds,
  broadcastBatchCommitted,
  emitHydrationProgress,
  indexerState,
  routeProviderPayload,
  yieldToEventLoop,
} from './state';

export interface BackgroundLyricImportResult {
  checked: number;
  imported: number;
  localLinked: number;
  skipped: number;
  failed: number;
}

type LyricCandidateTrack = Pick<
  TrackRow,
  'id' | 'title' | 'artist' | 'album' | 'duration' | 'remote_nfs_path' | 'local_cache_path' | 'alternate_paths'
>;

const SINGLE_TRACK_COOLDOWN_MS = 10 * 60 * 1000;
const DEFAULT_LRCLIB_USER_AGENT = 'RetroTunes/1.0.0 ( https://retrotunes.local )';
const DEFAULT_LRCLIB_REQUESTS_PER_MIN = 45;
const MAX_LRCLIB_REQUESTS_PER_MIN = 600;
const MAX_LRCLIB_BACKOFF_MS = 120_000;
const LRCLIB_RETRY_WAIT_CAP_MS = 30_000;
const LRCLIB_PRESET_RPM: Record<string, number> = {
  conservative: 20,
  polite: 30,
  balanced: 45,
  standard: 45,
  default: 45,
  fast: 60,
  aggressive: 90,
  authenticated: 120,
};

const inFlightLyricLookups = new Map<number, Promise<string | null>>();
const recentUnmatchedLyricLookups = new Map<number, number>();
let nextLrclibRequestAt = 0;
let lrclibBackoffStrikes = 0;

type LrclibAuthMode = 'generic' | 'user_agent' | 'app_id' | 'api_key';

interface LrclibRequestConfig {
  authMode: LrclibAuthMode;
  preset: string;
  requestsPerMin: number;
  rateLimitMs: number;
  headers: Record<string, string>;
}

interface ResolveLyricOutcome {
  status: 'local_linked' | 'imported' | 'unmatched' | 'rate_limited' | 'aborted';
  lyrics: string | null;
}

/**
 * Resolves effective LRCLIB rate-limit pacing and HTTP request headers from `AppSettings`.
 * Defaults to 45 requests/min (~1334ms spacing) when unconfigured. Secrets are never logged.
 */
function resolveLrclibRequestConfig(settings: ReturnType<typeof getSettings>): LrclibRequestConfig {
  const ext = settings as unknown as Record<string, unknown>;
  const rawMode =
    typeof ext.lrclibAuthMode === 'string' ? ext.lrclibAuthMode.trim().toLowerCase() : 'generic';
  const authMode: LrclibAuthMode =
    rawMode === 'user_agent' || rawMode === 'app_id' || rawMode === 'api_key'
      ? rawMode
      : 'generic';

  const preset =
    typeof ext.lrclibRateLimitPreset === 'string'
      ? ext.lrclibRateLimitPreset.trim().toLowerCase()
      : '';
  const rawRpm =
    typeof ext.lrclibRequestsPerMin === 'number'
      ? ext.lrclibRequestsPerMin
      : typeof ext.lrclibRequestsPerMin === 'string' && ext.lrclibRequestsPerMin.trim() !== ''
      ? Number(ext.lrclibRequestsPerMin)
      : NaN;

  let requestsPerMin = DEFAULT_LRCLIB_REQUESTS_PER_MIN;
  if (Number.isFinite(rawRpm) && rawRpm > 0) {
    requestsPerMin = Math.max(1, Math.min(MAX_LRCLIB_REQUESTS_PER_MIN, Math.round(rawRpm)));
  } else if (preset && LRCLIB_PRESET_RPM[preset]) {
    requestsPerMin = LRCLIB_PRESET_RPM[preset];
  }
  const rateLimitMs = Math.ceil(60_000 / Math.max(1, requestsPerMin));

  const userAgent =
    typeof ext.lrclibUserAgent === 'string' && ext.lrclibUserAgent.trim()
      ? ext.lrclibUserAgent.trim()
      : DEFAULT_LRCLIB_USER_AGENT;
  const appId = typeof ext.lrclibAppId === 'string' ? ext.lrclibAppId.trim() : '';
  const apiKey = typeof ext.lrclibApiKey === 'string' ? ext.lrclibApiKey.trim() : '';

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (authMode === 'user_agent') {
    headers['User-Agent'] = userAgent;
  } else if (authMode === 'app_id') {
    headers['User-Agent'] = userAgent;
    if (appId) headers['Lrclib-App-Id'] = appId;
  } else if (authMode === 'api_key') {
    headers['User-Agent'] = userAgent;
    if (apiKey) headers['Lrclib-Api-Key'] = apiKey;
  }

  return { authMode, preset, requestsPerMin, rateLimitMs, headers };
}

function parseRetryAfterMs(retryAfterHeader: string | null, rateLimitMs: number): number {
  if (retryAfterHeader) {
    const trimmed = retryAfterHeader.trim();
    const numericSec = Number(trimmed);
    if (Number.isFinite(numericSec) && numericSec >= 0) {
      return Math.min(MAX_LRCLIB_BACKOFF_MS, Math.max(1000, Math.round(numericSec * 1000)));
    }
    const parsedDate = Date.parse(trimmed);
    if (Number.isFinite(parsedDate)) {
      return Math.min(MAX_LRCLIB_BACKOFF_MS, Math.max(1000, parsedDate - Date.now()));
    }
  }
  const baseMs = Math.max(rateLimitMs, 2000);
  return Math.min(MAX_LRCLIB_BACKOFF_MS, baseMs * Math.pow(2, Math.min(lrclibBackoffStrikes, 5)));
}

async function sleepWithAbort(ms: number, shouldContinue?: () => boolean): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, ms);
  while (Date.now() < deadline) {
    if (shouldContinue && !shouldContinue()) return false;
    const chunk = Math.min(250, deadline - Date.now());
    await new Promise((r) => setTimeout(r, chunk));
  }
  return shouldContinue ? shouldContinue() : true;
}

async function waitForLrclibSlot(
  rateLimitMs: number,
  shouldContinue?: () => boolean
): Promise<boolean> {
  while (true) {
    if (shouldContinue && !shouldContinue()) return false;
    const now = Date.now();
    if (now >= nextLrclibRequestAt) {
      nextLrclibRequestAt = now + rateLimitMs;
      return true;
    }
    const ok = await sleepWithAbort(nextLrclibRequestAt - now, shouldContinue);
    if (!ok) return false;
  }
}

async function fetchLrclibWithBackoff(
  url: string,
  reqCfg: LrclibRequestConfig,
  context: { stage: 'get' | 'search'; trackId: number },
  shouldContinue?: () => boolean
): Promise<{ status: 'ok'; res: Response } | { status: 'rate_limited' | 'aborted' }> {
  const maxAttempts = 2;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const slotOk = await waitForLrclibSlot(reqCfg.rateLimitMs, shouldContinue);
    if (!slotOk) return { status: 'aborted' };

    const res = await fetch(url, {
      signal: AbortSignal.timeout(4000),
      headers: reqCfg.headers,
    });

    if (res.status !== 429) {
      lrclibBackoffStrikes = 0;
      return { status: 'ok', res };
    }

    const backoffMs = parseRetryAfterMs(res.headers.get('retry-after'), reqCfg.rateLimitMs);
    lrclibBackoffStrikes = Math.min(10, lrclibBackoffStrikes + 1);
    nextLrclibRequestAt = Math.max(nextLrclibRequestAt, Date.now() + backoffMs);

    const backoffMsg = `LRCLIB rate limited (HTTP 429); backing off ${Math.ceil(backoffMs / 1000)}s`;
    logger.warn(
      'LIBRARY',
      backoffMsg,
      {
        providerId: 'lrclib',
        stage: context.stage,
        trackId: context.trackId,
        status: 429,
        retryAfterMs: backoffMs,
        backoffStrikes: lrclibBackoffStrikes,
        authMode: reqCfg.authMode,
        requestsPerMin: reqCfg.requestsPerMin,
        attempt: attempt + 1,
      },
      undefined,
      'hydration'
    );
    emitHydrationProgress(
      {
        failedCount: indexerState.hydrationProgress.failedCount + 1,
        lastError: backoffMsg,
      },
      true
    );

    if (attempt + 1 < maxAttempts && backoffMs <= LRCLIB_RETRY_WAIT_CAP_MS) {
      const slept = await sleepWithAbort(backoffMs, shouldContinue);
      if (!slept) return { status: 'aborted' };
      continue;
    }
    return { status: 'rate_limited' };
  }
  return { status: 'rate_limited' };
}

/**
 * Clears in-memory lyric miss/cooldown caches and LRCLIB HTTP 429 backoff state so
 * previously skipped or rate-limited tracks are immediately eligible for retry.
 *
 * @calledBy electron/rpc/library.ts (`hydration:retryFailed`)
 * @calls attemptedLyricTrackIds.clear, recentUnmatchedLyricLookups.clear
 */
export function clearLyricRetryCaches(): void {
  attemptedLyricTrackIds.clear();
  recentUnmatchedLyricLookups.clear();
  lrclibBackoffStrikes = 0;
  nextLrclibRequestAt = 0;
}

/**
 * Shared helper that checks for a local `.lrc` sidecar and, if missing, queries enabled
 * `lyrics` providers (`LRCLIB`) via `routeProviderPayload`, persisting any match to disk and SQLite.
 */
async function resolveAndPersistTrackLyrics(
  track: LyricCandidateTrack,
  lyricsDir: string,
  reqCfg: LrclibRequestConfig,
  options: { shouldContinue?: () => boolean; emitRendererUpdate?: boolean } = {}
): Promise<ResolveLyricOutcome> {
  const db = getDb();
  const updateLrcStmt = db.prepare('UPDATE tracks SET lrc_path = ? WHERE id = ?');

  // 1. Check asynchronously for a local sidecar .lrc next to the audio file first
  try {
    const audioPath = resolveReachableTrackPath(track);
    const sidecarLrc = audioPath.replace(/\.[^/.]+$/, '.lrc');
    if (sidecarLrc !== audioPath) {
      await fsp.access(sidecarLrc, fs.constants.R_OK);
      updateLrcStmt.run(sidecarLrc, track.id);
      const lyrics = await fsp.readFile(sidecarLrc, 'utf8');
      if (options.emitRendererUpdate) {
        emitRendererEvent('tracks:lyricsUpdated', { trackId: track.id, lyrics });
      }
      return { status: 'local_linked', lyrics };
    }
  } catch {
    // Sidecar does not exist; fall through to LRCLIB
  }

  // 2. Fetch from LRCLIB asynchronously with configurable pacing, headers, 429 backoff + normalization router
  let lyricsText: string | null = null;
  const params = new URLSearchParams({
    track_name: track.title,
    artist_name: track.artist,
  });
  if (track.album && track.album !== 'Unknown Album') {
    params.set('album_name', track.album);
  }
  if (track.duration && track.duration > 0) {
    params.set('duration', String(Math.round(track.duration)));
  }

  const getAttempt = await fetchLrclibWithBackoff(
    `https://lrclib.net/api/get?${params.toString()}`,
    reqCfg,
    { stage: 'get', trackId: track.id },
    options.shouldContinue
  );
  if (getAttempt.status === 'aborted') return { status: 'aborted', lyrics: null };
  if (getAttempt.status === 'rate_limited') return { status: 'rate_limited', lyrics: null };

  if (getAttempt.status === 'ok' && getAttempt.res.ok) {
    const rawGet: unknown = await getAttempt.res.json().catch(() => null);
    const isValidObject = rawGet !== null && typeof rawGet === 'object' && !Array.isArray(rawGet);
    const patch = routeProviderPayload(
      'lrclib',
      'lyrics',
      rawGet,
      { stage: 'get', trackId: track.id, artist: track.artist, title: track.title },
      { silentOnNull: isValidObject }
    );
    if (patch?.syncedLyrics) {
      lyricsText = patch.syncedLyrics;
    }
  }

  const canContinue = options.shouldContinue ? options.shouldContinue() : true;
  if (!lyricsText && canContinue) {
    const searchAttempt = await fetchLrclibWithBackoff(
      `https://lrclib.net/api/search?track_name=${encodeURIComponent(track.title)}&artist_name=${encodeURIComponent(track.artist)}`,
      reqCfg,
      { stage: 'search', trackId: track.id },
      options.shouldContinue
    );
    if (searchAttempt.status === 'aborted') return { status: 'aborted', lyrics: null };
    if (searchAttempt.status === 'rate_limited') return { status: 'rate_limited', lyrics: null };

    if (searchAttempt.status === 'ok' && searchAttempt.res.ok) {
      const rawList: unknown = await searchAttempt.res.json().catch(() => null);
      if (!Array.isArray(rawList)) {
        logger.warn(
          'LIBRARY',
          'Isolated malformed LRCLIB search response (expected JSON array).',
          { providerId: 'lrclib', stage: 'search', trackId: track.id, payloadType: typeof rawList },
          undefined,
          'hydration'
        );
      } else if (rawList.length > 0) {
        const preferred =
          rawList.find(
            (item) =>
              item &&
              typeof item === 'object' &&
              typeof (item as Record<string, unknown>).syncedLyrics === 'string' &&
              ((item as Record<string, unknown>).syncedLyrics as string).trim().length > 0
          ) ?? rawList[0];
        const isValidCandidate =
          preferred !== null && typeof preferred === 'object' && !Array.isArray(preferred);
        const patch = routeProviderPayload(
          'lrclib',
          'lyrics',
          preferred,
          { stage: 'search', trackId: track.id, artist: track.artist, title: track.title },
          { silentOnNull: isValidCandidate }
        );
        if (patch?.syncedLyrics) {
          lyricsText = patch.syncedLyrics;
        }
      }
    }
  }

  if (lyricsText) {
    await fsp.mkdir(lyricsDir, { recursive: true });
    const cachedLrcPath = path.join(lyricsDir, `${track.id}.lrc`);
    await fsp.writeFile(cachedLrcPath, lyricsText, 'utf8');
    updateLrcStmt.run(cachedLrcPath, track.id);
    if (options.emitRendererUpdate) {
      emitRendererEvent('tracks:lyricsUpdated', { trackId: track.id, lyrics: lyricsText });
    }
    return { status: 'imported', lyrics: lyricsText };
  }

  return { status: 'unmatched', lyrics: null };
}

/**
 * Non-blocking single-track lyric lookup that checks local `.lrc` sidecars and enabled `lyrics`
 * providers (`LRCLIB`) via `normalizeProviderPayload`, writes `.lrc` to `localCachePath/lyrics`,
 * updates `tracks.lrc_path`, deduplicates concurrent/cooldown lookups, and emits `tracks:lyricsUpdated`.
 *
 * @param trackId - SQLite track ID to import lyrics for.
 * @param options - Optional force/reason metadata for logging and cooldown bypass.
 * @returns The imported or existing `.lrc` text, or `null` if unavailable/disabled.
 * @calledBy electron/rpc/library.ts (`tracks:getLyrics`), electron/indexer/hydration.ts (`hydrateTrackMetadata`, `hydrateAlbumMetadata`)
 * @calls getSettings, getDb, getEnabledProvidersForDomain, resolveAndPersistTrackLyrics, emitRendererEvent, logger.info, logger.warn, logger.debug
 */
export async function importLyricsForTrack(
  trackId: number,
  options: { force?: boolean; reason?: string } = {}
): Promise<string | null> {
  if (!Number.isFinite(trackId) || trackId <= 0) return null;

  const settings = getSettings();
  if (!isServerProfile(settings.appMode) && settings.clientSource === 'remote') {
    return null;
  }
  if (settings.lyricImportMode === 'off') {
    return null;
  }

  const existingInFlight = inFlightLyricLookups.get(trackId);
  if (existingInFlight) {
    return existingInFlight;
  }

  if (!options.force) {
    const lastMissAt = recentUnmatchedLyricLookups.get(trackId);
    if (lastMissAt && Date.now() - lastMissAt < SINGLE_TRACK_COOLDOWN_MS) {
      return null;
    }
  }

  const task = (async (): Promise<string | null> => {
    const db = getDb();
    const track = db
      .prepare(
        `SELECT id, title, artist, album, duration, remote_nfs_path, local_cache_path, alternate_paths, lrc_path
         FROM tracks WHERE id = ?`
      )
      .get(trackId) as (LyricCandidateTrack & { lrc_path: string | null }) | undefined;

    if (!track) return null;
    if (track.lrc_path && fs.existsSync(track.lrc_path)) {
      try {
        return await fsp.readFile(track.lrc_path, 'utf8');
      } catch {
        // Fall through to re-resolve if unreadable
      }
    }

    if (
      !track.artist ||
      track.artist === 'Unknown Artist' ||
      !track.title
    ) {
      return null;
    }

    const enabledLyricProviders = getEnabledProvidersForDomain('lyrics');
    const lrclibProvider = enabledLyricProviders.find((p) => p.id === 'lrclib');
    if (!lrclibProvider) {
      logger.debug(
        'LIBRARY',
        'Single-track lyric lookup skipped (LRCLIB provider disabled in registry).',
        { trackId, reason: options.reason || 'on_demand' },
        undefined,
        'hydration'
      );
      return null;
    }

    const reqCfg = resolveLrclibRequestConfig(settings);
    const lyricsDir = path.join(settings.localCachePath, 'lyrics');
    try {
      const outcome = await resolveAndPersistTrackLyrics(track, lyricsDir, reqCfg, {
        emitRendererUpdate: true,
      });
      if (outcome.status === 'imported' || outcome.status === 'local_linked') {
        recentUnmatchedLyricLookups.delete(trackId);
        logger.info(
          'LIBRARY',
          `Imported lyrics (${outcome.status}) for "${track.artist} - ${track.title}".`,
          { trackId, status: outcome.status, reason: options.reason || 'on_demand', authMode: reqCfg.authMode },
          undefined,
          'hydration'
        );
        return outcome.lyrics;
      }
      if (outcome.status === 'rate_limited' || outcome.status === 'aborted') {
        return null;
      }

      if (recentUnmatchedLyricLookups.size > 5000) {
        recentUnmatchedLyricLookups.clear();
      }
      recentUnmatchedLyricLookups.set(trackId, Date.now());
      attemptedLyricTrackIds.add(trackId);
      return null;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (recentUnmatchedLyricLookups.size > 5000) {
        recentUnmatchedLyricLookups.clear();
      }
      recentUnmatchedLyricLookups.set(trackId, Date.now());
      emitHydrationProgress({
        failedCount: indexerState.hydrationProgress.failedCount + 1,
        lastError: errMsg,
      });
      logger.warn(
        'LIBRARY',
        `Single-track lyric import failed for "${track.artist} - ${track.title}".`,
        {
          trackId,
          providerId: 'lrclib',
          reason: options.reason || 'on_demand',
          authMode: reqCfg.authMode,
          error: errMsg,
        },
        undefined,
        'hydration'
      );
      return null;
    }
  })();

  inFlightLyricLookups.set(trackId, task);
  try {
    return await task;
  } finally {
    inFlightLyricLookups.delete(trackId);
  }
}

/**
 * Asynchronous, non-blocking background lyric importer that checks for local sidecar `.lrc`
 * files and fetches missing synchronized/plain lyrics via enabled `lyrics` providers (`LRCLIB`),
 * routing all external payloads through `normalizeProviderPayload` with polite yielding and throttling.
 *
 * @param options - Batch options (`limit`, `force`, `allowOnDemand`).
 * @returns Summary counts of checked, imported, localLinked, skipped, and failed tracks.
 * @calledBy scheduleBackgroundLyricImport
 * @calls getSettings, getEnabledProvidersForDomain, getDb, resolveAndPersistTrackLyrics, broadcastBatchCommitted, logger.info, logger.warn, logger.debug
 */
export async function startBackgroundLyricImport(
  options: { limit?: number; force?: boolean; allowOnDemand?: boolean } = {}
): Promise<BackgroundLyricImportResult> {
  if (indexerState.backgroundLyricImportRunning || indexerState.currentProgress.running) {
    logger.debug(
      'LIBRARY',
      'Background lyric importer skipped (already running or library scan active).',
      { backgroundLyricImportRunning: indexerState.backgroundLyricImportRunning, scanRunning: indexerState.currentProgress.running },
      undefined,
      'hydration'
    );
    return { checked: 0, imported: 0, localLinked: 0, skipped: 0, failed: 0 };
  }
  if (indexerState.hydrationPaused) {
    logger.info(
      'LIBRARY',
      'Background lyric importer skipped (paused by user).',
      { reason: 'user-paused' },
      undefined,
      'hydration'
    );
    emitHydrationProgress({ status: 'paused', currentItem: 'Paused by user' }, true);
    return { checked: 0, imported: 0, localLinked: 0, skipped: 0, failed: 0 };
  }

  const initialSettings = getSettings();
  if (!isServerProfile(initialSettings.appMode) && initialSettings.clientSource === 'remote') {
    logger.info(
      'LIBRARY',
      'Background lyric importer skipped (remote client mode).',
      { reason: 'client-remote' },
      undefined,
      'hydration'
    );
    return { checked: 0, imported: 0, localLinked: 0, skipped: 0, failed: 0 };
  }
  if (initialSettings.lyricImportMode === 'off') {
    logger.info(
      'LIBRARY',
      'Background lyric importer disabled (lyricImportMode=off).',
      { reason: 'off' },
      undefined,
      'hydration'
    );
    return { checked: 0, imported: 0, localLinked: 0, skipped: 0, failed: 0 };
  }
  if (!options.allowOnDemand && initialSettings.lyricImportMode === 'on_demand') {
    logger.info(
      'LIBRARY',
      'Background lyric importer paused (on_demand lyric import mode).',
      { reason: 'on_demand' },
      undefined,
      'hydration'
    );
    return { checked: 0, imported: 0, localLinked: 0, skipped: 0, failed: 0 };
  }

  const enabledLyricProviders = getEnabledProvidersForDomain('lyrics');
  const lrclibProvider = enabledLyricProviders.find((p) => p.id === 'lrclib');
  if (!lrclibProvider) {
    logger.info(
      'LIBRARY',
      'Background lyric importer skipped (LRCLIB provider disabled in registry).',
      { domain: 'lyrics', enabledProviders: enabledLyricProviders.map((p) => p.id) },
      undefined,
      'hydration'
    );
    return { checked: 0, imported: 0, localLinked: 0, skipped: 0, failed: 0 };
  }

  indexerState.backgroundLyricImportRunning = true;
  const start = Date.now();
  const initialReqCfg = resolveLrclibRequestConfig(initialSettings);
  const batchLimit = Math.max(1, Math.min(500, options.limit ?? 50));
  const db = getDb();

  let checked = 0;
  let imported = 0;
  let localLinked = 0;
  let skipped = 0;
  let failed = 0;

  try {
    if (options.force || attemptedLyricTrackIds.size > 20_000) {
      attemptedLyricTrackIds.clear();
    }

    const candidates = db
      .prepare(
        `SELECT id, title, artist, album, duration, remote_nfs_path, local_cache_path, alternate_paths
         FROM tracks
         WHERE (lrc_path IS NULL OR lrc_path = '')
           AND artist IS NOT NULL AND artist != '' AND artist != 'Unknown Artist'
           AND title IS NOT NULL AND title != ''
         ORDER BY is_loved DESC, artist_relative_popularity_score DESC, id ASC
         LIMIT ?`
      )
      .all(batchLimit * 3) as LyricCandidateTrack[];

    const pending = candidates
      .filter((t) => options.force || !attemptedLyricTrackIds.has(t.id))
      .slice(0, batchLimit);

    if (pending.length === 0) {
      logger.debug(
        'LIBRARY',
        'Background lyric importer found 0 pending tracks without lyrics.',
        { attemptedCacheSize: attemptedLyricTrackIds.size },
        undefined,
        'hydration'
      );
      return { checked: 0, imported: 0, localLinked: 0, skipped: 0, failed: 0 };
    }

    emitHydrationProgress(
      { status: 'running', activeStep: 'lyrics', currentItem: 'Looking up missing lyrics...' },
      true
    );
    logger.info(
      'LIBRARY',
      `Background lyric importer started for ${pending.length} track(s).`,
      {
        candidates: pending.length,
        provider: lrclibProvider.id,
        authMode: initialReqCfg.authMode,
        preset: initialReqCfg.preset || 'default',
        requestsPerMin: initialReqCfg.requestsPerMin,
        rateLimitMs: initialReqCfg.rateLimitMs,
      },
      undefined,
      'hydration'
    );

    const lyricsDir = path.join(initialSettings.localCachePath, 'lyrics');

    for (const track of pending) {
      if (
        !indexerState.backgroundLyricImportRunning ||
        indexerState.cancelRequested ||
        indexerState.hydrationPaused
      ) {
        break;
      }
      const liveSettings = getSettings();
      if (
        liveSettings.lyricImportMode === 'off' ||
        (!options.allowOnDemand && liveSettings.lyricImportMode === 'on_demand')
      ) {
        logger.info(
          'LIBRARY',
          `Background lyric importer paused (lyricImportMode=${liveSettings.lyricImportMode}).`,
          { checked, imported, localLinked },
          Date.now() - start,
          'hydration'
        );
        break;
      }
      if (!isServerProfile(liveSettings.appMode) && liveSettings.clientSource === 'remote') {
        break;
      }

      await yieldToEventLoop();
      checked++;
      const liveReqCfg = resolveLrclibRequestConfig(liveSettings);
      emitHydrationProgress({
        activeStep: 'lyrics',
        currentItem: `${track.artist} — ${track.title}`,
      });

      try {
        const outcome = await resolveAndPersistTrackLyrics(track, lyricsDir, liveReqCfg, {
          shouldContinue: () =>
            !indexerState.cancelRequested &&
            !indexerState.hydrationPaused &&
            indexerState.backgroundLyricImportRunning,
          emitRendererUpdate: false,
        });
        if (outcome.status === 'aborted') {
          break;
        }
        if (outcome.status === 'rate_limited') {
          failed++;
          continue;
        }
        attemptedLyricTrackIds.add(track.id);
        if (outcome.status === 'local_linked') {
          localLinked++;
          if ((imported + localLinked) % 10 === 0) {
            broadcastBatchCommitted();
          }
          continue;
        }
        if (outcome.status === 'imported') {
          imported++;
          if ((imported + localLinked) % 10 === 0) {
            broadcastBatchCommitted();
          }
        } else {
          skipped++;
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        attemptedLyricTrackIds.add(track.id);
        failed++;
        emitHydrationProgress({
          failedCount: indexerState.hydrationProgress.failedCount + 1,
          lastError: errMsg,
        });
        logger.warn(
          'LIBRARY',
          `Background lyric import failed for "${track.artist} - ${track.title}".`,
          { trackId: track.id, providerId: 'lrclib', authMode: liveReqCfg.authMode, error: errMsg },
          undefined,
          'hydration'
        );
      }

      if (checked % 20 === 0) {
        logger.debug(
          'LIBRARY',
          `Background lyric importer progress: ${checked}/${pending.length} checked, ${imported} fetched, ${localLinked} local linked.`,
          { checked, total: pending.length, imported, localLinked, skipped, failed },
          Date.now() - start,
          'hydration'
        );
      }
    }

    logger.info(
      'LIBRARY',
      `Background lyric importer finished: ${imported} fetched, ${localLinked} local linked, ${skipped} unmatched, ${failed} failed (${checked} checked).`,
      { checked, imported, localLinked, skipped, failed },
      Date.now() - start,
      'hydration'
    );

    return { checked, imported, localLinked, skipped, failed };
  } finally {
    indexerState.backgroundLyricImportRunning = false;
    const nextStep = indexerState.backgroundHydrationRunning
      ? 'id3'
      : indexerState.videoPosterHydrationRunning
      ? 'video_posters'
      : 'idle';
    emitHydrationProgress(
      {
        activeStep: nextStep,
        currentItem: indexerState.hydrationPaused ? 'Paused by user' : '',
      },
      true
    );
    if (imported > 0 || localLinked > 0) {
      broadcastBatchCommitted();
    }
  }
}

/**
 * Debounced, non-blocking background scheduler for `startBackgroundLyricImport`.
 * Guarantees lyric fetching never blocks foreground IPC/indexing and never double-runs.
 *
 * @param reason - Caller reason label for diagnostics.
 * @param options - Optional debounce delay and batch limit.
 * @returns `true` if scheduled, `false` if skipped due to mode/cancellation/active run.
 * @calledBy runLibraryScan, reconcileBackgroundWatchers
 * @calls getSettings, startBackgroundLyricImport, logger.warn, logger.debug
 */
export function scheduleBackgroundLyricImport(
  reason: string,
  options: { delayMs?: number; limit?: number } = {}
): boolean {
  if (
    indexerState.cancelRequested ||
    indexerState.hydrationPaused ||
    indexerState.backgroundLyricImportRunning
  ) {
    return false;
  }
  const settings = getSettings();
  const allowLocalWork = isServerProfile(settings.appMode) || settings.clientSource !== 'remote';
  if (!allowLocalWork || settings.lyricImportMode !== 'auto') {
    return false;
  }

  if (indexerState.lyricImportScheduleTimer) {
    clearTimeout(indexerState.lyricImportScheduleTimer);
    indexerState.lyricImportScheduleTimer = null;
  }

  const delayMs = Math.max(500, options.delayMs ?? 2500);
  indexerState.lyricImportScheduleTimer = setTimeout(() => {
    indexerState.lyricImportScheduleTimer = null;
    if (
      indexerState.cancelRequested ||
      indexerState.hydrationPaused ||
      indexerState.backgroundLyricImportRunning ||
      indexerState.currentProgress.running
    ) {
      return;
    }
    logger.debug(
      'LIBRARY',
      `Triggering deferred background lyric import (${reason}).`,
      { reason, limit: options.limit ?? 50 },
      undefined,
      'hydration'
    );
    void startBackgroundLyricImport({ limit: options.limit }).catch((err) => {
      logger.warn(
        'LIBRARY',
        `Deferred background lyric import error (${reason}).`,
        { reason, error: err instanceof Error ? err.message : String(err) },
        undefined,
        'hydration'
      );
    });
  }, delayMs);

  if (indexerState.lyricImportScheduleTimer.unref) indexerState.lyricImportScheduleTimer.unref();
  return true;
}



