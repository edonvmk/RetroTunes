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
  batches: number;
  rateLimited: boolean;
}

type LyricCandidateTrack = Pick<
  TrackRow,
  'id' | 'title' | 'artist' | 'album' | 'duration' | 'remote_nfs_path' | 'local_cache_path' | 'alternate_paths'
> & { lyrics_last_checked_at?: number | null };

interface CompletedLyricEntry {
  id: number;
  artist: string;
  title: string;
  source: 'local_linked' | 'lrclib';
}

const SINGLE_TRACK_COOLDOWN_MS = 10 * 60 * 1000;
const LYRIC_RECHECK_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const INTER_BATCH_PAUSE_MS = 2_000;
const LRCLIB_TIMEOUT_MS = 8_000;
const DEFAULT_LRCLIB_USER_AGENT = 'RetroTunes/1.0.0 ( https://retrotunes.local )';
const DEFAULT_LRCLIB_REQUESTS_PER_MIN = 45;
const MAX_LRCLIB_REQUESTS_PER_MIN = 6000;
const MAX_LRCLIB_UNAUTH_REQUESTS_PER_MIN = 600;
const MAX_LRCLIB_BACKOFF_MS = 120_000;
const LRCLIB_RETRY_WAIT_CAP_MS = 30_000;
const BODY_SNIPPET_MAX_CHARS = 240;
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
  status: 'local_linked' | 'imported' | 'unmatched' | 'failed' | 'rate_limited' | 'aborted';
  lyrics: string | null;
  reason: string;
  retryAfterMs?: number;
}

function truncateBody(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= BODY_SNIPPET_MAX_CHARS) return cleaned;
  return `${cleaned.slice(0, BODY_SNIPPET_MAX_CHARS)}…`;
}

async function readTruncatedBody(res: Response): Promise<string> {
  try {
    return truncateBody(await res.text());
  } catch {
    return '';
  }
}

function formatFetchError(err: unknown): string {
  if (err && typeof err === 'object') {
    const name = 'name' in err ? String((err as { name?: unknown }).name || '') : '';
    if (name === 'TimeoutError' || name === 'AbortError') {
      return `timeout (${LRCLIB_TIMEOUT_MS}ms)`;
    }
  }
  return err instanceof Error ? err.message : String(err);
}

function resolveNextActiveStepAfterLyrics(): 'id3' | 'video_posters' | 'popularity' | 'idle' {
  if (indexerState.backgroundHydrationRunning) return 'id3';
  if (indexerState.videoPosterHydrationRunning) return 'video_posters';
  if (indexerState.popularitySyncRunning) return 'popularity';
  return 'idle';
}

function formatRecheckEtaMessage(db: ReturnType<typeof getDb>, nowMs: number): string {
  try {
    const row = db
      .prepare(
        `SELECT MIN(lyrics_last_checked_at) AS oldest_checked
         FROM tracks
         WHERE (lrc_path IS NULL OR lrc_path = '')
           AND artist IS NOT NULL AND artist != '' AND artist != 'Unknown Artist'
           AND title IS NOT NULL AND title != ''
           AND lyrics_last_checked_at IS NOT NULL`
      )
      .get() as { oldest_checked?: number | null } | undefined;
    if (row?.oldest_checked && Number.isFinite(row.oldest_checked)) {
      const remainingMs = Math.max(0, row.oldest_checked + LYRIC_RECHECK_COOLDOWN_MS - nowMs);
      const hours = Math.max(1, Math.ceil(remainingMs / (60 * 60 * 1000)));
      return `All missing-lyric tracks checked recently (next recheck in ~${hours}h)`;
    }
  } catch {
    // Ignore if DB unavailable
  }
  return 'All missing-lyric tracks checked recently.';
}

function markTrackLyricChecked(db: ReturnType<typeof getDb>, trackId: number, checkedAtMs: number): void {
  db.prepare('UPDATE tracks SET lyrics_last_checked_at = ? WHERE id = ?').run(checkedAtMs, trackId);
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

  const effectiveCap =
    authMode === 'api_key' || authMode === 'app_id'
      ? MAX_LRCLIB_REQUESTS_PER_MIN
      : MAX_LRCLIB_UNAUTH_REQUESTS_PER_MIN;
  let requestsPerMin = DEFAULT_LRCLIB_REQUESTS_PER_MIN;
  if (Number.isFinite(rawRpm) && rawRpm > 0) {
    requestsPerMin = Math.max(1, Math.min(effectiveCap, Math.round(rawRpm)));
  } else if (preset && LRCLIB_PRESET_RPM[preset]) {
    requestsPerMin = Math.max(1, Math.min(effectiveCap, LRCLIB_PRESET_RPM[preset]));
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
  context: { stage: 'get' | 'search'; trackId: number; artist: string; title: string },
  shouldContinue?: () => boolean
): Promise<
  | { status: 'ok'; res: Response }
  | { status: 'rate_limited'; httpStatus: number; retryAfterMs: number; bodySnippet: string }
  | { status: 'aborted' }
> {
  const maxAttempts = 2;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const slotOk = await waitForLrclibSlot(reqCfg.rateLimitMs, shouldContinue);
    if (!slotOk) return { status: 'aborted' };

    const res = await fetch(url, {
      signal: AbortSignal.timeout(LRCLIB_TIMEOUT_MS),
      headers: reqCfg.headers,
    });

    if (res.status !== 429 && res.status !== 503) {
      lrclibBackoffStrikes = 0;
      return { status: 'ok', res };
    }

    const bodySnippet = await readTruncatedBody(res);
    const backoffMs = parseRetryAfterMs(res.headers.get('retry-after'), reqCfg.rateLimitMs);
    lrclibBackoffStrikes = Math.min(10, lrclibBackoffStrikes + 1);
    nextLrclibRequestAt = Math.max(nextLrclibRequestAt, Date.now() + backoffMs);

    const backoffMsg = `LRCLIB HTTP ${res.status} on ${context.stage}; backing off ${Math.ceil(backoffMs / 1000)}s`;
    logger.warn(
      'LIBRARY',
      backoffMsg,
      {
        providerId: 'lrclib',
        stage: context.stage,
        trackId: context.trackId,
        artist: context.artist,
        title: context.title,
        status: res.status,
        retryAfterMs: backoffMs,
        bodySnippet,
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
    return { status: 'rate_limited', httpStatus: res.status, retryAfterMs: backoffMs, bodySnippet };
  }
  return { status: 'rate_limited', httpStatus: 429, retryAfterMs: LRCLIB_RETRY_WAIT_CAP_MS, bodySnippet: '' };
}

/**
 * Clears in-memory lyric miss/cooldown caches, LRCLIB HTTP 429/503 backoff state, and
 * persisted SQLite `lyrics_last_checked_at` (for tracks missing lyrics) plus
 * `popularity_last_checked_at` (for tracks with zero ListenBrainz plays) so manual
 * "Retry Failed" immediately re-queues previously unmatched or failed items.
 *
 * @calledBy electron/rpc/library.ts (`hydration:retryFailed`)
 * @calls attemptedLyricTrackIds.clear, recentUnmatchedLyricLookups.clear, getDb
 */
export function clearLyricRetryCaches(): void {
  attemptedLyricTrackIds.clear();
  recentUnmatchedLyricLookups.clear();
  lrclibBackoffStrikes = 0;
  nextLrclibRequestAt = 0;
  try {
    const db = getDb();
    db.prepare("UPDATE tracks SET lyrics_last_checked_at = NULL WHERE lrc_path IS NULL OR lrc_path = ''").run();
    db.prepare('UPDATE tracks SET popularity_last_checked_at = NULL WHERE COALESCE(global_listen_count, 0) = 0').run();
  } catch {
    // Ignore if DB is not initialized yet or remote-client mode
  }
}

/**
 * Shared helper that checks for a local `.lrc` sidecar and, if missing, queries enabled
 * `lyrics` providers (`LRCLIB`) via `routeProviderPayload`, persisting any match and
 * `lyrics_last_checked_at` to SQLite.
 */
async function resolveAndPersistTrackLyrics(
  track: LyricCandidateTrack,
  lyricsDir: string,
  reqCfg: LrclibRequestConfig,
  options: { shouldContinue?: () => boolean; emitRendererUpdate?: boolean } = {}
): Promise<ResolveLyricOutcome> {
  const db = getDb();
  const checkedAt = Date.now();
  const updateLrcStmt = db.prepare(
    'UPDATE tracks SET lrc_path = ?, lyrics_last_checked_at = ? WHERE id = ?'
  );

  let localSidecarReason = 'no local .lrc';
  // 1. Check asynchronously for a local sidecar .lrc next to the audio file first
  try {
    const audioPath = resolveReachableTrackPath(track);
    const sidecarLrc = audioPath.replace(/\.[^/.]+$/, '.lrc');
    if (sidecarLrc !== audioPath) {
      await fsp.access(sidecarLrc, fs.constants.R_OK);
      updateLrcStmt.run(sidecarLrc, checkedAt, track.id);
      const lyrics = await fsp.readFile(sidecarLrc, 'utf8');
      if (options.emitRendererUpdate) {
        emitRendererEvent('tracks:lyricsUpdated', { trackId: track.id, lyrics });
      }
      return { status: 'local_linked', lyrics, reason: 'linked local .lrc sidecar' };
    }
  } catch (err) {
    const code =
      err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code || '') : '';
    localSidecarReason = code === 'ENOENT' ? 'no local .lrc' : `local .lrc inaccessible (${code || 'error'})`;
  }

  // 2. Fetch from LRCLIB asynchronously with configurable pacing, headers, 429/503 backoff + normalization router
  let lyricsText: string | null = null;
  let getReason = '';
  let searchReason = '';
  let sawHardFailure = false;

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

  try {
    const getAttempt = await fetchLrclibWithBackoff(
      `https://lrclib.net/api/get?${params.toString()}`,
      reqCfg,
      { stage: 'get', trackId: track.id, artist: track.artist, title: track.title },
      options.shouldContinue
    );
    if (getAttempt.status === 'aborted') return { status: 'aborted', lyrics: null, reason: 'aborted' };
    if (getAttempt.status === 'rate_limited') {
      return {
        status: 'rate_limited',
        lyrics: null,
        reason: `lrclib get HTTP ${getAttempt.httpStatus}${getAttempt.bodySnippet ? `: ${getAttempt.bodySnippet}` : ''}`,
        retryAfterMs: getAttempt.retryAfterMs,
      };
    }

    if (getAttempt.res.ok) {
      const rawText = await getAttempt.res.text();
      let rawGet: unknown = null;
      let parseFailed = false;
      try {
        rawGet = JSON.parse(rawText);
      } catch {
        parseFailed = true;
        sawHardFailure = true;
        getReason = `lrclib get invalid JSON: ${truncateBody(rawText)}`;
      }
      if (!parseFailed) {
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
        } else if (isValidObject && (rawGet as Record<string, unknown>).instrumental === true) {
          getReason = 'lrclib get instrumental (no lyrics)';
        } else {
          getReason = 'lrclib get returned no lyrics';
        }
      }
    } else if (getAttempt.res.status === 404) {
      getReason = 'lrclib get HTTP 404';
    } else {
      sawHardFailure = true;
      const bodySnippet = await readTruncatedBody(getAttempt.res);
      getReason = `lrclib get HTTP ${getAttempt.res.status}${bodySnippet ? `: ${bodySnippet}` : ''}`;
      logger.warn(
        'LIBRARY',
        `LRCLIB get returned HTTP ${getAttempt.res.status} for "${track.artist} - ${track.title}".`,
        {
          providerId: 'lrclib',
          stage: 'get',
          trackId: track.id,
          artist: track.artist,
          title: track.title,
          status: getAttempt.res.status,
          bodySnippet,
        },
        undefined,
        'hydration'
      );
    }
  } catch (err) {
    sawHardFailure = true;
    getReason = `lrclib get error: ${formatFetchError(err)}`;
  }

  const canContinue = options.shouldContinue ? options.shouldContinue() : true;
  if (!lyricsText && !canContinue) {
    return { status: 'aborted', lyrics: null, reason: 'aborted' };
  }

  if (!lyricsText && canContinue) {
    try {
      const searchAttempt = await fetchLrclibWithBackoff(
        `https://lrclib.net/api/search?track_name=${encodeURIComponent(track.title)}&artist_name=${encodeURIComponent(track.artist)}`,
        reqCfg,
        { stage: 'search', trackId: track.id, artist: track.artist, title: track.title },
        options.shouldContinue
      );
      if (searchAttempt.status === 'aborted') return { status: 'aborted', lyrics: null, reason: 'aborted' };
      if (searchAttempt.status === 'rate_limited') {
        return {
          status: 'rate_limited',
          lyrics: null,
          reason: `lrclib search HTTP ${searchAttempt.httpStatus}${searchAttempt.bodySnippet ? `: ${searchAttempt.bodySnippet}` : ''}`,
          retryAfterMs: searchAttempt.retryAfterMs,
        };
      }

      if (searchAttempt.res.ok) {
        const rawText = await searchAttempt.res.text();
        let rawList: unknown = null;
        let parseFailed = false;
        try {
          rawList = JSON.parse(rawText);
        } catch {
          parseFailed = true;
          sawHardFailure = true;
          searchReason = `lrclib search invalid JSON: ${truncateBody(rawText)}`;
          logger.warn(
            'LIBRARY',
            `LRCLIB search returned invalid JSON for "${track.artist} - ${track.title}".`,
            {
              providerId: 'lrclib',
              stage: 'search',
              trackId: track.id,
              artist: track.artist,
              title: track.title,
              bodySnippet: truncateBody(rawText),
            },
            undefined,
            'hydration'
          );
        }
        if (!parseFailed) {
          if (!Array.isArray(rawList)) {
            sawHardFailure = true;
            searchReason = 'lrclib search malformed payload (expected JSON array)';
            logger.warn(
              'LIBRARY',
              'Isolated malformed LRCLIB search response (expected JSON array).',
              {
                providerId: 'lrclib',
                stage: 'search',
                trackId: track.id,
                artist: track.artist,
                title: track.title,
                payloadType: typeof rawList,
              },
              undefined,
              'hydration'
            );
          } else if (rawList.length === 0) {
            searchReason = 'no match on lrclib';
          } else {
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
            } else if (isValidCandidate && (preferred as Record<string, unknown>).instrumental === true) {
              searchReason = 'lrclib search instrumental (no lyrics)';
            } else {
              searchReason = 'lrclib search candidates had no lyrics';
            }
          }
        }
      } else if (searchAttempt.res.status === 404) {
        searchReason = 'no match on lrclib (search HTTP 404)';
      } else {
        sawHardFailure = true;
        const bodySnippet = await readTruncatedBody(searchAttempt.res);
        searchReason = `lrclib search HTTP ${searchAttempt.res.status}${bodySnippet ? `: ${bodySnippet}` : ''}`;
        logger.warn(
          'LIBRARY',
          `LRCLIB search returned HTTP ${searchAttempt.res.status} for "${track.artist} - ${track.title}".`,
          {
            providerId: 'lrclib',
            stage: 'search',
            trackId: track.id,
            artist: track.artist,
            title: track.title,
            status: searchAttempt.res.status,
            bodySnippet,
          },
          undefined,
          'hydration'
        );
      }
    } catch (err) {
      sawHardFailure = true;
      searchReason = `lrclib search error: ${formatFetchError(err)}`;
    }
  }

  if (lyricsText) {
    await fsp.mkdir(lyricsDir, { recursive: true });
    const cachedLrcPath = path.join(lyricsDir, `${track.id}.lrc`);
    await fsp.writeFile(cachedLrcPath, lyricsText, 'utf8');
    updateLrcStmt.run(cachedLrcPath, checkedAt, track.id);
    if (options.emitRendererUpdate) {
      emitRendererEvent('tracks:lyricsUpdated', { trackId: track.id, lyrics: lyricsText });
    }
    return { status: 'imported', lyrics: lyricsText, reason: 'imported from lrclib' };
  }

  markTrackLyricChecked(db, track.id, checkedAt);
  const combinedReason = [localSidecarReason, getReason, searchReason].filter(Boolean).join('; ');
  if (sawHardFailure) {
    return { status: 'failed', lyrics: null, reason: combinedReason || 'lrclib lookup failed' };
  }
  return { status: 'unmatched', lyrics: null, reason: combinedReason || 'no match on lrclib' };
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
      if (outcome.status === 'failed') {
        emitHydrationProgress({
          failedCount: indexerState.hydrationProgress.failedCount + 1,
          lastError: outcome.reason,
        });
        logger.warn(
          'LIBRARY',
          `Single-track lyric lookup failed for "${track.artist} - ${track.title}": ${outcome.reason}`,
          {
            trackId,
            artist: track.artist,
            title: track.title,
            providerId: 'lrclib',
            reason: outcome.reason,
            trigger: options.reason || 'on_demand',
            authMode: reqCfg.authMode,
          },
          undefined,
          'hydration'
        );
      } else {
        logger.info(
          'LIBRARY',
          `Single-track lyric lookup unmatched for "${track.artist} - ${track.title}": ${outcome.reason}`,
          {
            trackId,
            artist: track.artist,
            title: track.title,
            providerId: 'lrclib',
            reason: outcome.reason,
            trigger: options.reason || 'on_demand',
            authMode: reqCfg.authMode,
          },
          undefined,
          'hydration'
        );
      }
      return null;
    } catch (err) {
      const errMsg = formatFetchError(err);
      try {
        markTrackLyricChecked(db, trackId, Date.now());
      } catch {
        // Ignore if DB unavailable
      }
      if (recentUnmatchedLyricLookups.size > 5000) {
        recentUnmatchedLyricLookups.clear();
      }
      recentUnmatchedLyricLookups.set(trackId, Date.now());
      attemptedLyricTrackIds.add(trackId);
      emitHydrationProgress({
        failedCount: indexerState.hydrationProgress.failedCount + 1,
        lastError: errMsg,
      });
      logger.warn(
        'LIBRARY',
        `Single-track lyric import failed for "${track.artist} - ${track.title}": ${errMsg}`,
        {
          trackId,
          artist: track.artist,
          title: track.title,
          providerId: 'lrclib',
          reason: errMsg,
          trigger: options.reason || 'on_demand',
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
 * Continuous asynchronous background lyric backfill sub-engine.
 * Chains prioritized batches (never-checked first, then oldest-checked via `lyrics_last_checked_at`)
 * for local sidecar `.lrc` files and enabled `lyrics` providers (`LRCLIB`) via `routeProviderPayload`,
 * respecting `lyricImportMode`, `lrclibRequestsPerMin`, cancel/pause state, and a 24h recheck cooldown.
 * Unmatched tracks are tracked separately from transport/HTTP failures (`failedCount`).
 *
 * @param options - Batch options (`limit`, `force`, `allowOnDemand`, `continuous`).
 * @returns Aggregate counts across processed batches plus `batches` and `rateLimited` flags.
 * @calledBy scheduleBackgroundLyricImport
 * @calls getSettings, getEnabledProvidersForDomain, getDb, resolveAndPersistTrackLyrics, broadcastBatchCommitted, emitHydrationProgress, scheduleBackgroundLyricImport, logger.info, logger.warn, logger.debug
 */
export async function startBackgroundLyricImport(
  options: { limit?: number; force?: boolean; allowOnDemand?: boolean; continuous?: boolean } = {}
): Promise<BackgroundLyricImportResult> {
  if (indexerState.backgroundLyricImportRunning || indexerState.currentProgress.running) {
    logger.debug(
      'LIBRARY',
      'Background lyric importer skipped (already running or library scan active).',
      { backgroundLyricImportRunning: indexerState.backgroundLyricImportRunning, scanRunning: indexerState.currentProgress.running },
      undefined,
      'hydration'
    );
    return { checked: 0, imported: 0, localLinked: 0, skipped: 0, failed: 0, batches: 0, rateLimited: false };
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
    return { checked: 0, imported: 0, localLinked: 0, skipped: 0, failed: 0, batches: 0, rateLimited: false };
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
    return { checked: 0, imported: 0, localLinked: 0, skipped: 0, failed: 0, batches: 0, rateLimited: false };
  }
  if (initialSettings.lyricImportMode === 'off') {
    logger.info(
      'LIBRARY',
      'Background lyric importer disabled (lyricImportMode=off).',
      { reason: 'off' },
      undefined,
      'hydration'
    );
    return { checked: 0, imported: 0, localLinked: 0, skipped: 0, failed: 0, batches: 0, rateLimited: false };
  }
  if (!options.allowOnDemand && initialSettings.lyricImportMode === 'on_demand') {
    logger.info(
      'LIBRARY',
      'Background lyric importer paused (on_demand lyric import mode).',
      { reason: 'on_demand' },
      undefined,
      'hydration'
    );
    return { checked: 0, imported: 0, localLinked: 0, skipped: 0, failed: 0, batches: 0, rateLimited: false };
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
    return { checked: 0, imported: 0, localLinked: 0, skipped: 0, failed: 0, batches: 0, rateLimited: false };
  }

  indexerState.backgroundLyricImportRunning = true;
  const runStartedAt = Date.now();
  const batchLimit = Math.max(1, Math.min(500, options.limit ?? 50));
  const continuous =
    options.continuous !== undefined
      ? options.continuous
      : initialSettings.lyricImportMode === 'auto';
  const db = getDb();
  const candidateStmt = db.prepare(
    `SELECT id, title, artist, album, duration, remote_nfs_path, local_cache_path, alternate_paths, lyrics_last_checked_at
     FROM tracks
     WHERE (lrc_path IS NULL OR lrc_path = '')
       AND artist IS NOT NULL AND artist != '' AND artist != 'Unknown Artist'
       AND title IS NOT NULL AND title != ''
       AND (lyrics_last_checked_at IS NULL OR lyrics_last_checked_at < ?)
     ORDER BY
       CASE WHEN lyrics_last_checked_at IS NULL THEN 0 ELSE 1 END ASC,
       lyrics_last_checked_at ASC,
       is_loved DESC,
       artist_relative_popularity_score DESC,
       id ASC
     LIMIT ?`
  );

  let checked = 0;
  let imported = 0;
  let localLinked = 0;
  let skipped = 0;
  let failed = 0;
  let batches = 0;
  let rateLimited = false;
  let rateLimitResumeDelayMs = 0;
  let completedByCooldown = false;

  const shouldContinueRun = (): boolean => {
    if (
      !indexerState.backgroundLyricImportRunning ||
      indexerState.cancelRequested ||
      indexerState.hydrationPaused ||
      indexerState.currentProgress.running
    ) {
      return false;
    }
    const s = getSettings();
    if (!isServerProfile(s.appMode) && s.clientSource === 'remote') return false;
    if (s.lyricImportMode === 'off') return false;
    if (!options.allowOnDemand && s.lyricImportMode === 'on_demand') return false;
    return true;
  };

  try {
    if (attemptedLyricTrackIds.size > 20_000) {
      attemptedLyricTrackIds.clear();
    }

    while (shouldContinueRun()) {
      const liveLyricProviders = getEnabledProvidersForDomain('lyrics');
      if (!liveLyricProviders.some((p) => p.id === 'lrclib')) {
        logger.info(
          'LIBRARY',
          'Background lyric auto-backfill stopped (LRCLIB provider disabled in registry).',
          { batches, checked, imported, localLinked },
          Date.now() - runStartedAt,
          'hydration'
        );
        break;
      }

      const nowMs = Date.now();
      const cutoffMs = options.force ? runStartedAt : nowMs - LYRIC_RECHECK_COOLDOWN_MS;
      const pending = candidateStmt.all(cutoffMs, batchLimit) as LyricCandidateTrack[];

      if (pending.length === 0) {
        completedByCooldown = true;
        logger.info(
          'LIBRARY',
          batches === 0
            ? 'Background lyric auto-backfill idle: all missing-lyric tracks checked within cooldown.'
            : `Background lyric auto-backfill complete after ${batches} batch(es): all missing-lyric tracks checked within cooldown.`,
          {
            batches,
            checked,
            imported,
            localLinked,
            skipped,
            failed,
            cooldownHours: Math.round(LYRIC_RECHECK_COOLDOWN_MS / (60 * 60 * 1000)),
          },
          Date.now() - runStartedAt,
          'hydration'
        );
        break;
      }

      batches++;
      const batchStart = Date.now();
      let batchChecked = 0;
      let batchImported = 0;
      let batchLocalLinked = 0;
      let batchSkipped = 0;
      let batchFailed = 0;
      let batchAborted = false;
      const completedSongs: CompletedLyricEntry[] = [];
      const liveBatchSettings = getSettings();
      const batchReqCfg = resolveLrclibRequestConfig(liveBatchSettings);
      const lyricsDir = path.join(liveBatchSettings.localCachePath, 'lyrics');
      const neverCheckedInBatch = pending.filter((t) => t.lyrics_last_checked_at == null).length;

      emitHydrationProgress(
        {
          status: 'running',
          activeStep: 'lyrics',
          currentItem: `Lyrics batch #${batches} (${pending.length} tracks)...`,
        },
        true
      );
      logger.info(
        'LIBRARY',
        `Background lyric batch #${batches} started for ${pending.length} track(s) (${neverCheckedInBatch} never-checked).`,
        {
          batchNumber: batches,
          candidates: pending.length,
          neverCheckedInBatch,
          continuous,
          provider: lrclibProvider.id,
          authMode: batchReqCfg.authMode,
          preset: batchReqCfg.preset || 'default',
          requestsPerMin: batchReqCfg.requestsPerMin,
          rateLimitMs: batchReqCfg.rateLimitMs,
        },
        undefined,
        'hydration'
      );

      for (const track of pending) {
        if (!shouldContinueRun()) {
          batchAborted = true;
          break;
        }
        const liveSettings = getSettings();
        await yieldToEventLoop();
        checked++;
        batchChecked++;
        const liveReqCfg = resolveLrclibRequestConfig(liveSettings);
        emitHydrationProgress({
          activeStep: 'lyrics',
          currentItem: `${track.artist} — ${track.title}`,
        });

        try {
          const outcome = await resolveAndPersistTrackLyrics(track, lyricsDir, liveReqCfg, {
            shouldContinue: shouldContinueRun,
            emitRendererUpdate: false,
          });
          if (outcome.status === 'aborted') {
            batchAborted = true;
            break;
          }
          if (outcome.status === 'rate_limited') {
            failed++;
            batchFailed++;
            rateLimited = true;
            rateLimitResumeDelayMs = Math.max(30_000, outcome.retryAfterMs ?? LRCLIB_RETRY_WAIT_CAP_MS);
            logger.warn(
              'LIBRARY',
              `Background lyric batch #${batches} paused on rate limit/503 for "${track.artist} - ${track.title}": ${outcome.reason}`,
              {
                batchNumber: batches,
                trackId: track.id,
                artist: track.artist,
                title: track.title,
                providerId: 'lrclib',
                reason: outcome.reason,
                resumeDelayMs: rateLimitResumeDelayMs,
              },
              undefined,
              'hydration'
            );
            break;
          }

          attemptedLyricTrackIds.add(track.id);
          if (outcome.status === 'local_linked') {
            localLinked++;
            batchLocalLinked++;
            completedSongs.push({ id: track.id, artist: track.artist, title: track.title, source: 'local_linked' });
            if ((imported + localLinked) % 10 === 0) {
              broadcastBatchCommitted();
            }
          } else if (outcome.status === 'imported') {
            imported++;
            batchImported++;
            completedSongs.push({ id: track.id, artist: track.artist, title: track.title, source: 'lrclib' });
            if ((imported + localLinked) % 10 === 0) {
              broadcastBatchCommitted();
            }
          } else if (outcome.status === 'failed') {
            failed++;
            batchFailed++;
            emitHydrationProgress({
              failedCount: indexerState.hydrationProgress.failedCount + 1,
              lastError: outcome.reason,
            });
            logger.warn(
              'LIBRARY',
              `Lyric lookup failed for "${track.artist} - ${track.title}": ${outcome.reason}`,
              {
                batchNumber: batches,
                trackId: track.id,
                artist: track.artist,
                title: track.title,
                providerId: 'lrclib',
                authMode: liveReqCfg.authMode,
                reason: outcome.reason,
              },
              undefined,
              'hydration'
            );
          } else {
            skipped++;
            batchSkipped++;
            logger.info(
              'LIBRARY',
              `Lyric lookup unmatched for "${track.artist} - ${track.title}": ${outcome.reason}`,
              {
                batchNumber: batches,
                trackId: track.id,
                artist: track.artist,
                title: track.title,
                providerId: 'lrclib',
                authMode: liveReqCfg.authMode,
                reason: outcome.reason,
              },
              undefined,
              'hydration'
            );
          }
        } catch (err) {
          const errMsg = formatFetchError(err);
          try {
            markTrackLyricChecked(db, track.id, Date.now());
          } catch {
            // Ignore if DB unavailable
          }
          attemptedLyricTrackIds.add(track.id);
          failed++;
          batchFailed++;
          emitHydrationProgress({
            failedCount: indexerState.hydrationProgress.failedCount + 1,
            lastError: errMsg,
          });
          logger.warn(
            'LIBRARY',
            `Background lyric import failed for "${track.artist} - ${track.title}": ${errMsg}`,
            {
              batchNumber: batches,
              trackId: track.id,
              artist: track.artist,
              title: track.title,
              providerId: 'lrclib',
              authMode: liveReqCfg.authMode,
              reason: errMsg,
              error: errMsg,
            },
            undefined,
            'hydration'
          );
        }
      }

      logger.info(
        'LIBRARY',
        `Background lyric batch #${batches} finished: ${batchImported} fetched, ${batchLocalLinked} local linked, ${batchSkipped} unmatched, ${batchFailed} failed (${batchChecked} checked).`,
        {
          batchNumber: batches,
          checked: batchChecked,
          imported: batchImported,
          localLinked: batchLocalLinked,
          skipped: batchSkipped,
          failed: batchFailed,
          completedSongs,
        },
        Date.now() - batchStart,
        'hydration'
      );

      if (batchImported > 0 || batchLocalLinked > 0) {
        broadcastBatchCommitted();
      }
      emitHydrationProgress(
        {
          activeStep: 'lyrics',
          currentItem: `Finished batch #${batches} (+${batchImported + batchLocalLinked} lyrics)`,
        },
        true
      );

      if (batchAborted || rateLimited || !continuous) {
        break;
      }

      const slept = await sleepWithAbort(INTER_BATCH_PAUSE_MS, shouldContinueRun);
      if (!slept) {
        break;
      }
    }

    if (batches > 1 || (batches === 1 && !completedByCooldown)) {
      logger.info(
        'LIBRARY',
        `Background lyric importer finished (${batches} batch(es)): ${imported} fetched, ${localLinked} local linked, ${skipped} unmatched, ${failed} failed (${checked} checked).`,
        { batches, checked, imported, localLinked, skipped, failed, rateLimited },
        Date.now() - runStartedAt,
        'hydration'
      );
    }

    return { checked, imported, localLinked, skipped, failed, batches, rateLimited };
  } finally {
    indexerState.backgroundLyricImportRunning = false;
    const nextStep = resolveNextActiveStepAfterLyrics();
    const idleItem = indexerState.hydrationPaused
      ? 'Paused by user'
      : rateLimited
      ? `LRCLIB backoff — retrying in ~${Math.ceil(rateLimitResumeDelayMs / 1000)}s`
      : completedByCooldown
      ? formatRecheckEtaMessage(db, Date.now())
      : '';
    emitHydrationProgress(
      {
        activeStep: nextStep,
        currentItem: idleItem,
      },
      true
    );
    if (imported > 0 || localLinked > 0) {
      broadcastBatchCommitted();
    }
    if (rateLimited && !indexerState.cancelRequested && !indexerState.hydrationPaused) {
      scheduleBackgroundLyricImport('lrclib-rate-limit-backoff', {
        delayMs: rateLimitResumeDelayMs,
        limit: batchLimit,
      });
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



