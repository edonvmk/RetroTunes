import { getDb, recalculateArtistPopularityScores } from '../db';
import { getSettings, isServerProfile } from '../settings';
import { logger } from '../logger';
import { rebuildGenreMatrix } from '../egenius/genreMatrix';
import { getEnabledProvidersForDomain } from '../metadataProviders';
import {
  broadcastBatchCommitted,
  broadcastProgress,
  emitHydrationProgress,
  getProviderDelayMs,
  indexerState,
  isProviderEnabled,
  resolveMetadataFreshnessDays,
  resolveMetadataFreshnessMs,
  resolveMetadataFreshnessUnit,
  resolveMetadataProviderMap,
  routeProviderPayload,
} from './state';

const BODY_SNIPPET_MAX_CHARS = 240;
const MAX_POP_BACKOFF_MS = 30_000;
const DEFAULT_FETCH_TIMEOUT_MS = 10_000;
const LIDARR_TIMEOUT_MS = 6_000;
const LIDARR_THROTTLE_MS = 100;
const DEFAULT_SCAN_INTERVAL_MINUTES = 60;
const BACKLOG_INTER_BATCH_MS = 15_000;

/**
 * Resolves the configured automatic popularity scan cooldown in minutes (default `60`, clamped `5..10080`).
 *
 * @returns Scan cooldown interval in whole minutes.
 * @calledBy startBackgroundPopularitySync, scheduleBackgroundPopularitySync
 * @calls getSettings
 */
export function resolveMetadataFreshnessScanMinutes(): number {
  try {
    const settings = getSettings() as { metadataFreshnessScanMinutes?: unknown };
    const raw = Number(settings?.metadataFreshnessScanMinutes);
    if (!Number.isFinite(raw)) return DEFAULT_SCAN_INTERVAL_MINUTES;
    return Math.max(5, Math.min(10080, Math.round(raw)));
  } catch {
    return DEFAULT_SCAN_INTERVAL_MINUTES;
  }
}

interface FetchJsonContext {
  providerId: string;
  stage: string;
  artist?: string;
  trackId?: number;
  retries?: number;
  timeoutMs?: number;
  redactValues?: string[];
  allowStatuses?: number[];
}

interface LidarrArtistEntry {
  mbidArtist: string;
  lidarrId: string | null;
  name: string;
}

function normalizeSongTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/\((feat|ft|with|remaster|live|acoustic|bonus|deluxe|version|edit)[^)]*\)/gi, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}

function normalizeEntityName(value: string): string {
  return value
    .toLowerCase()
    .replace(/^the\s+/i, '')
    .replace(/\(.*?\)/g, '')
    .replace(/\[.*?\]/g, '')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}

function truncateAndRedact(text: string, secretValues: string[] = []): string {
  let cleaned = text.replace(/\s+/g, ' ').trim();
  for (const secret of secretValues) {
    if (secret && secret.length >= 3) {
      cleaned = cleaned.split(secret).join('[REDACTED]');
    }
  }
  if (cleaned.length <= BODY_SNIPPET_MAX_CHARS) return cleaned;
  return `${cleaned.slice(0, BODY_SNIPPET_MAX_CHARS)}…`;
}

function sanitizeUrlForLog(rawUrl: string, secretValues: string[] = []): string {
  try {
    const parsed = new URL(rawUrl);
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (/api[_-]?key|token|secret|auth/i.test(key)) {
        parsed.searchParams.set(key, '[REDACTED]');
      }
    }
    return truncateAndRedact(parsed.toString(), secretValues);
  } catch {
    return truncateAndRedact(rawUrl, secretValues);
  }
}

function parseRetryAfterMs(retryAfterHeader: string | null, attempt: number): number {
  if (retryAfterHeader) {
    const trimmed = retryAfterHeader.trim();
    const numericSec = Number(trimmed);
    if (Number.isFinite(numericSec) && numericSec >= 0) {
      return Math.min(MAX_POP_BACKOFF_MS, Math.max(1000, Math.round(numericSec * 1000)));
    }
    const parsedDate = Date.parse(trimmed);
    if (Number.isFinite(parsedDate)) {
      return Math.min(MAX_POP_BACKOFF_MS, Math.max(1000, parsedDate - Date.now()));
    }
  }
  return Math.min(MAX_POP_BACKOFF_MS, 1000 * Math.pow(2, Math.min(attempt, 5)));
}

async function sleepCancelable(ms: number): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, ms);
  while (Date.now() < deadline) {
    if (indexerState.cancelRequested || indexerState.hydrationPaused) return false;
    const chunk = Math.min(250, deadline - Date.now());
    await new Promise((r) => setTimeout(r, chunk));
  }
  return !indexerState.cancelRequested && !indexerState.hydrationPaused;
}

function formatErrorWithRedaction(err: unknown, timeoutMs: number, secretValues: string[] = []): string {
  if (err && typeof err === 'object') {
    const name = 'name' in err ? String((err as { name?: unknown }).name || '') : '';
    if (name === 'TimeoutError' || name === 'AbortError') {
      return `timeout (${timeoutMs}ms)`;
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  return truncateAndRedact(msg, secretValues);
}

/**
 * Fetches JSON with HTTP `429`/`503` `Retry-After` + exponential backoff, timeout protection,
 * secret-redacted URLs/bodies, and structured `LIBRARY [hydration]` warnings on every non-2xx or parse failure.
 *
 * @param url - Target request URL.
 * @param init - Standard `fetch` request options.
 * @param ctx - Provider/stage logging context and optional secret values to redact.
 * @returns Parsed JSON payload, or `null` if the request failed or was cancelled.
 * @calledBy syncListenBrainzPopularity, loadLidarrArtistIndex
 * @calls logger.warn, logger.debug, parseRetryAfterMs, sleepCancelable
 */
async function fetchJsonWithBackoff(
  url: string,
  init: RequestInit | undefined,
  ctx: FetchJsonContext
): Promise<unknown | null> {
  const retries = ctx.retries ?? 3;
  const timeoutMs = ctx.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const redactValues = ctx.redactValues || [];
  const safeUrl = sanitizeUrlForLog(url, redactValues);

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (indexerState.cancelRequested || indexerState.hydrationPaused) return null;
    try {
      const res = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });

      if ((res.status === 429 || res.status === 503) && attempt < retries) {
        const rawBody = await res.text().catch(() => '');
        const bodySnippet = truncateAndRedact(rawBody, redactValues);
        const waitMs = parseRetryAfterMs(res.headers.get('retry-after'), attempt);
        logger.warn(
          'LIBRARY',
          `${ctx.providerId} HTTP ${res.status} on ${ctx.stage}; retrying in ${Math.ceil(waitMs / 1000)}s.`,
          {
            providerId: ctx.providerId,
            stage: ctx.stage,
            status: res.status,
            retryAfterMs: waitMs,
            attempt: attempt + 1,
            maxAttempts: retries + 1,
            url: safeUrl,
            bodySnippet,
            ...(ctx.artist ? { artist: ctx.artist } : {}),
            ...(ctx.trackId !== undefined ? { trackId: ctx.trackId } : {}),
          },
          undefined,
          'hydration'
        );
        const ok = await sleepCancelable(waitMs);
        if (!ok) return null;
        continue;
      }

      if (!res.ok && !ctx.allowStatuses?.includes(res.status)) {
        const rawBody = await res.text().catch(() => '');
        const bodySnippet = truncateAndRedact(rawBody, redactValues);
        logger.warn(
          'LIBRARY',
          `${ctx.providerId} returned HTTP ${res.status} on ${ctx.stage}.`,
          {
            providerId: ctx.providerId,
            stage: ctx.stage,
            status: res.status,
            attempt: attempt + 1,
            url: safeUrl,
            bodySnippet,
            ...(ctx.artist ? { artist: ctx.artist } : {}),
            ...(ctx.trackId !== undefined ? { trackId: ctx.trackId } : {}),
          },
          undefined,
          'hydration'
        );
        return null;
      }

      const rawText = await res.text();
      try {
        return JSON.parse(rawText) as unknown;
      } catch {
        logger.warn(
          'LIBRARY',
          `${ctx.providerId} returned invalid JSON on ${ctx.stage}.`,
          {
            providerId: ctx.providerId,
            stage: ctx.stage,
            status: res.status,
            url: safeUrl,
            bodySnippet: truncateAndRedact(rawText, redactValues),
            ...(ctx.artist ? { artist: ctx.artist } : {}),
            ...(ctx.trackId !== undefined ? { trackId: ctx.trackId } : {}),
          },
          undefined,
          'hydration'
        );
        return null;
      }
    } catch (err) {
      const errMsg = formatErrorWithRedaction(err, timeoutMs, redactValues);
      if (attempt < retries && !indexerState.cancelRequested && !indexerState.hydrationPaused) {
        logger.debug(
          'LIBRARY',
          `${ctx.providerId} transient error on ${ctx.stage}; retrying.`,
          {
            providerId: ctx.providerId,
            stage: ctx.stage,
            attempt: attempt + 1,
            url: safeUrl,
            error: errMsg,
            ...(ctx.artist ? { artist: ctx.artist } : {}),
            ...(ctx.trackId !== undefined ? { trackId: ctx.trackId } : {}),
          },
          undefined,
          'hydration'
        );
        const ok = await sleepCancelable(500 * (attempt + 1));
        if (!ok) return null;
        continue;
      }
      logger.warn(
        'LIBRARY',
        `${ctx.providerId} request failed on ${ctx.stage}: ${errMsg}`,
        {
          providerId: ctx.providerId,
          stage: ctx.stage,
          attempt: attempt + 1,
          url: safeUrl,
          error: errMsg,
          ...(ctx.artist ? { artist: ctx.artist } : {}),
          ...(ctx.trackId !== undefined ? { trackId: ctx.trackId } : {}),
        },
        undefined,
        'hydration'
      );
      return null;
    }
  }
  return null;
}

/**
 * Loads a read-only normalized artist index from Lidarr (`GET /api/v1/artist`) when
 * `settings.lidarrUrl` and `settings.lidarrApiKey` are configured. API keys are never logged.
 *
 * @param baseUrl - Normalized Lidarr base URL without trailing slash.
 * @param apiKey - Lidarr `X-Api-Key` secret.
 * @returns Artist lookup maps keyed by normalized name and MusicBrainz artist MBID.
 * @calledBy syncListenBrainzPopularity
 * @calls fetchJsonWithBackoff, routeProviderPayload, logger.info, logger.warn
 */
async function loadLidarrArtistIndex(
  baseUrl: string,
  apiKey: string
): Promise<{
  available: boolean;
  byName: Map<string, LidarrArtistEntry>;
  byMbid: Map<string, LidarrArtistEntry>;
}> {
  const byName = new Map<string, LidarrArtistEntry>();
  const byMbid = new Map<string, LidarrArtistEntry>();
  const raw = await fetchJsonWithBackoff(
    `${baseUrl}/api/v1/artist`,
    { headers: { 'X-Api-Key': apiKey, Accept: 'application/json' } },
    {
      providerId: 'lidarr',
      stage: 'lidarr-artist-index',
      retries: 1,
      timeoutMs: LIDARR_TIMEOUT_MS,
      redactValues: [apiKey],
    }
  );
  if (!Array.isArray(raw)) {
    if (raw !== null) {
      logger.warn(
        'LIBRARY',
        'Isolated malformed Lidarr artist index payload (expected JSON array).',
        { providerId: 'lidarr', stage: 'lidarr-artist-index', payloadType: typeof raw },
        undefined,
        'hydration'
      );
    }
    return { available: false, byName, byMbid };
  }

  let withMbid = 0;
  for (const item of raw) {
    const patch = routeProviderPayload('lidarr', 'music', item, { stage: 'lidarr-artist-index' });
    const mbidArtist = patch?.externalIds?.mbid_artist;
    if (!patch?.artist || !mbidArtist) continue;
    const entry: LidarrArtistEntry = {
      mbidArtist,
      lidarrId: patch.externalIds?.lidarr_id || null,
      name: patch.artist,
    };
    const key = normalizeEntityName(patch.artist);
    if (key && !byName.has(key)) byName.set(key, entry);
    byMbid.set(mbidArtist.toLowerCase(), entry);
    withMbid++;
  }

  logger.info(
    'LIBRARY',
    `Loaded Lidarr read-only artist index for Servarr-first MBID resolution (${withMbid}/${raw.length} artists with MBID).`,
    { providerId: 'lidarr', lidarrArtistsLoaded: raw.length, lidarrArtistsWithMbid: withMbid },
    undefined,
    'hydration'
  );
  return { available: true, byName, byMbid };
}

function resolveNextActiveStepAfterPopularity(): 'id3' | 'lyrics' | 'video_posters' | 'idle' {
  if (indexerState.backgroundHydrationRunning) return 'id3';
  if (indexerState.backgroundLyricImportRunning) return 'lyrics';
  if (indexerState.videoPosterHydrationRunning) return 'video_posters';
  return 'idle';
}

/**
 * Queries enabled music metadata providers (`ListenBrainz`, `Lidarr` read-only Servarr-first MBID
 * resolution → `MusicBrainz` fallback, `Last.fm`, `TheAudioDB`) via `routeProviderPayload`,
 * rotates unmatched artists via `popularity_last_checked_at`, and recalculates Artist-Relative
 * Median Popularity scores without modifying `tracks.genre` or user `play_count`.
 *
 * @param options - Optional `force` (ignore cooldown) and `limit` (Step 3 track batch size).
 * @returns Summary counts of tracks checked, MBIDs resolved, listen counts updated, and artists normalized.
 * @calledBy electron/rpc/library.ts (`indexer:syncPopularity`), electron/cli.ts (`db sync-popularity`)
 * @calls getDb, getSettings, resolveMetadataProviderMap, loadLidarrArtistIndex, fetchJsonWithBackoff, routeProviderPayload, recalculateArtistPopularityScores, rebuildGenreMatrix, broadcastProgress, broadcastBatchCommitted, emitHydrationProgress, logger.info, logger.warn
 */
export async function syncListenBrainzPopularity(options: {
  force?: boolean;
  limit?: number;
} = {}): Promise<{
  tracksChecked: number;
  mbidsResolved: number;
  popularityUpdated: number;
  artistsNormalized: number;
}> {
  const start = Date.now();
  const runNowMs = start;
  const db = getDb();
  const settings = getSettings();
  const freshnessDays = resolveMetadataFreshnessDays();
  const freshnessUnit = resolveMetadataFreshnessUnit(settings);
  const freshCutoffMs = runNowMs - resolveMetadataFreshnessMs(settings);
  const providerMap = resolveMetadataProviderMap();
  const listenbrainzEnabled = isProviderEnabled(providerMap, 'listenbrainz');
  const musicbrainzEnabled = isProviderEnabled(providerMap, 'musicbrainz');
  const lastfmEnabled = isProviderEnabled(providerMap, 'lastfm');
  const audiodbEnabled = isProviderEnabled(providerMap, 'theaudiodb');
  const mbRateLimitMs = getProviderDelayMs(providerMap, 'musicbrainz', 1100);
  const lbRateLimitMs = getProviderDelayMs(providerMap, 'listenbrainz', 350);

  if (indexerState.popularitySyncRunning) {
    logger.debug(
      'LIBRARY',
      'Skipped popularity hydration start because another popularity pass is already running.',
      undefined,
      undefined,
      'hydration'
    );
    return { tracksChecked: 0, mbidsResolved: 0, popularityUpdated: 0, artistsNormalized: 0 };
  }

  const lbToken = settings.listenbrainzToken?.trim() || '';
  const lfmSettingKey = settings.lastfmApiKey?.trim() || '';
  const audiodbCustomKey = settings.theAudioDbApiKey?.trim() || '';
  const lidarrUrl = (settings.lidarrUrl || '').trim().replace(/\/+$/, '');
  const lidarrApiKey = (settings.lidarrApiKey || '').trim();
  const lidarrConfigured = Boolean(lidarrUrl && lidarrApiKey);

  const candidateStats = db
    .prepare(
      `SELECT
         COUNT(*) AS totalTracks,
         COALESCE(SUM(CASE WHEN mbid_recording IS NOT NULL AND mbid_recording != '' THEN 1 ELSE 0 END), 0) AS tracksWithMbid,
         COALESCE(SUM(CASE WHEN mbid_recording IS NULL OR mbid_recording = '' THEN 1 ELSE 0 END), 0) AS tracksMissingMbid,
         COALESCE(SUM(CASE WHEN popularity_last_checked_at IS NULL THEN 1 ELSE 0 END), 0) AS notHydrated,
         COALESCE(SUM(CASE WHEN popularity_last_checked_at IS NOT NULL AND popularity_last_checked_at < ? THEN 1 ELSE 0 END), 0) AS stale,
         COALESCE(SUM(CASE WHEN popularity_last_checked_at IS NOT NULL AND popularity_last_checked_at >= ? THEN 1 ELSE 0 END), 0) AS fresh
       FROM tracks`
    )
    .get(freshCutoffMs, freshCutoffMs) as {
      totalTracks: number;
      tracksWithMbid: number;
      tracksMissingMbid: number;
      notHydrated: number;
      stale: number;
      fresh: number;
    };
  const totalTracksCount = Number(candidateStats.totalTracks) || 0;
  const tracksWithMbidRows = Number(candidateStats.tracksWithMbid) || 0;
  const tracksMissingMbidRows = Number(candidateStats.tracksMissingMbid) || 0;
  const notHydratedRows = Number(candidateStats.notHydrated) || 0;
  const staleRows = Number(candidateStats.stale) || 0;
  const freshRows = Number(candidateStats.fresh) || 0;

  if (totalTracksCount === 0) {
    logger.info('LIBRARY', 'No tracks in database to fetch popularity metadata for.', undefined, undefined, 'hydration');
    return { tracksChecked: 0, mbidsResolved: 0, popularityUpdated: 0, artistsNormalized: 0 };
  }

  indexerState.popularitySyncRunning = true;
  let mbidsResolved = 0;
  let albumMbidsResolved = 0;
  let popularityUpdated = 0;
  let lidarrArtistsMatched = 0;
  let mbArtistsMatched = 0;
  let artistsUnresolved = 0;
  let lbBatchHits = 0;
  let lbBatchZeroHits = 0;
  let lbRouterDrops = 0;
  let titleNormMisses = 0;
  let lastfmUpdated = 0;
  let audiodbUpdated = 0;

  try {
    const forceFlag = options.force ? 1 : 0;
    const distinctMbids = db
      .prepare(
        `SELECT
           mbid_recording,
           MIN(CASE WHEN popularity_last_checked_at IS NULL THEN 0 WHEN popularity_last_checked_at < ? THEN 1 ELSE 2 END) AS freshness_tier,
           COALESCE(MIN(popularity_last_checked_at), 0) AS oldest_checked_at
         FROM tracks
         WHERE mbid_recording IS NOT NULL AND mbid_recording != ''
         GROUP BY mbid_recording
         HAVING ? = 1 OR freshness_tier < 2
         ORDER BY freshness_tier ASC, oldest_checked_at ASC`
      )
      .all(freshCutoffMs, forceFlag) as { mbid_recording: string }[];

    const artistsToSync = listenbrainzEnabled
      ? (db
          .prepare(
            `SELECT
               artist,
               MAX(NULLIF(mbid_artist, '')) AS mbid_artist,
               COUNT(*) AS cnt,
               SUM(CASE WHEN popularity_last_checked_at IS NULL THEN 1 ELSE 0 END) AS never_checked_cnt,
               SUM(CASE WHEN popularity_last_checked_at IS NOT NULL AND popularity_last_checked_at < ? THEN 1 ELSE 0 END) AS stale_cnt,
               SUM(CASE WHEN COALESCE(global_listen_count, 0) = 0 THEN 1 ELSE 0 END) AS zero_play_cnt,
               SUM(CASE WHEN mbid_release_group IS NULL OR mbid_release_group = '' THEN 1 ELSE 0 END) AS missing_album_mbid_cnt
             FROM tracks
             WHERE artist IS NOT NULL AND artist != '' AND artist != 'Unknown Artist'
             GROUP BY artist
             HAVING ? = 1 OR never_checked_cnt > 0 OR stale_cnt > 0
             ORDER BY
               CASE WHEN never_checked_cnt > 0 THEN 0 WHEN stale_cnt > 0 THEN 1 ELSE 2 END ASC,
               CASE WHEN zero_play_cnt > 0 THEN 0 ELSE 1 END ASC,
               COALESCE(MIN(popularity_last_checked_at), 0) ASC,
               CASE WHEN MAX(NULLIF(mbid_artist, '')) IS NOT NULL THEN 0 ELSE 1 END ASC,
               cnt DESC
             LIMIT 60`
          )
          .all(freshCutoffMs, forceFlag) as {
            artist: string;
            mbid_artist: string | null;
            cnt: number;
            never_checked_cnt: number;
            stale_cnt: number;
            zero_play_cnt: number;
            missing_album_mbid_cnt: number;
          }[])
      : [];

    broadcastProgress(
      {
        running: true,
        phase: 'popularity',
        processed: 0,
        total: Math.max(1, distinctMbids.length || artistsToSync.length || totalTracksCount),
        currentFile: 'Fetching global listen counts...',
      },
      true
    );
    emitHydrationProgress(
      { status: 'running', activeStep: 'popularity', currentItem: 'Syncing global plays & MBIDs...' },
      true
    );

    logger.info(
      'LIBRARY',
      `Starting multi-provider popularity hydration (${totalTracksCount} tracks: ${notHydratedRows} not hydrated, ${staleRows} stale, ${freshRows} fresh [window=${freshnessDays} ${freshnessUnit}]; ${distinctMbids.length} recording MBIDs, ${artistsToSync.length} artists queued).`,
      {
        totalTracks: totalTracksCount,
        tracksWithMbid: tracksWithMbidRows,
        distinctRecordingMbids: distinctMbids.length,
        tracksMissingMbid: tracksMissingMbidRows,
        metadataNotHydrated: notHydratedRows,
        metadataStale: staleRows,
        metadataFresh: freshRows,
        freshnessDays,
        freshnessUnit,
        artistsToSync: artistsToSync.length,
        force: Boolean(options.force),
        enabledProviders: {
          musicbrainz: musicbrainzEnabled,
          listenbrainz: listenbrainzEnabled,
          lastfm: lastfmEnabled,
          theaudiodb: audiodbEnabled,
        },
        tokensConfigured: {
          listenbrainz: Boolean(lbToken),
          lastfm: Boolean(lfmSettingKey),
          theaudiodbCustomKey: Boolean(audiodbCustomKey),
          lidarr: lidarrConfigured,
        },
      },
      undefined,
      'hydration'
    );

    const updateListenCountByMbid = db.prepare(
      `UPDATE tracks
       SET global_listen_count = CASE WHEN ? > 0 THEN ? ELSE COALESCE(global_listen_count, 0) END,
           lb_unique_listeners = COALESCE(?, lb_unique_listeners),
           popularity_last_checked_at = ?
       WHERE mbid_recording = ?`
    );
    const markMbidBatchCheckedStmt = db.prepare(
      'UPDATE tracks SET popularity_last_checked_at = ? WHERE mbid_recording = ?'
    );

    // STEP 1: Batch-query all tracks that already have mbid_recording in SQLite (100 MBIDs per request)
    if (listenbrainzEnabled && distinctMbids.length > 0) {
      const mbidList = distinctMbids.map((t) => t.mbid_recording);
      const batchSize = 100;
      const lbHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      };
      if (lbToken) {
        lbHeaders.Authorization = `Token ${lbToken}`;
      }

      for (let i = 0; i < mbidList.length; i += batchSize) {
        if (indexerState.cancelRequested || indexerState.hydrationPaused) break;
        const batch = mbidList.slice(i, i + batchSize);
        const batchIndex = Math.floor(i / batchSize) + 1;
        const rawPopData = await fetchJsonWithBackoff(
          'https://api.listenbrainz.org/1/popularity/recording',
          {
            method: 'POST',
            headers: lbHeaders,
            body: JSON.stringify({ recording_mbids: batch }),
          },
          {
            providerId: 'listenbrainz',
            stage: 'recording-batch',
            retries: 3,
            redactValues: lbToken ? [lbToken] : [],
          }
        );

        let batchHits = 0;
        let batchZeroOrNull = 0;
        let batchDrops = 0;
        const checkedAt = Date.now();
        const returnedMbids = new Set<string>();

        if (rawPopData !== null) {
          if (!Array.isArray(rawPopData)) {
            logger.warn(
              'LIBRARY',
              'Isolated malformed ListenBrainz batch popularity payload (expected JSON array).',
              { providerId: 'listenbrainz', stage: 'recording-batch', batchIndex, payloadType: typeof rawPopData },
              undefined,
              'hydration'
            );
          } else {
            const tx = db.transaction(() => {
              for (const item of rawPopData) {
                const patch = routeProviderPayload('listenbrainz', 'music', item, {
                  stage: 'recording-batch',
                  batchIndex,
                });
                if (!patch) {
                  batchDrops++;
                  lbRouterDrops++;
                  continue;
                }
                const recordingMbid = patch.externalIds?.mbid_recording;
                if (recordingMbid) returnedMbids.add(recordingMbid);
                if (recordingMbid && typeof patch.globalPlays === 'number' && patch.globalPlays > 0) {
                  const listeners =
                    typeof patch.popularityScore === 'number' ? patch.popularityScore : null;
                  const info = updateListenCountByMbid.run(
                    patch.globalPlays,
                    patch.globalPlays,
                    listeners,
                    checkedAt,
                    recordingMbid
                  );
                  popularityUpdated += info.changes;
                  batchHits++;
                  lbBatchHits++;
                } else {
                  batchZeroOrNull++;
                  lbBatchZeroHits++;
                  if (recordingMbid) {
                    markMbidBatchCheckedStmt.run(checkedAt, recordingMbid);
                  }
                }
              }
              for (const mbid of batch) {
                if (!returnedMbids.has(mbid)) {
                  markMbidBatchCheckedStmt.run(checkedAt, mbid);
                }
              }
            });
            tx();
          }
        }

        logger.info(
          'LIBRARY',
          `ListenBrainz batch #${batchIndex}: ${batchHits} hit(s), ${batchZeroOrNull} zero/null, ${batchDrops} dropped, ${Math.max(0, batch.length - returnedMbids.size)} absent (${batch.length} queried).`,
          {
            providerId: 'listenbrainz',
            stage: 'recording-batch',
            batchIndex,
            batchSize: batch.length,
            apiItemsReturned: Array.isArray(rawPopData) ? rawPopData.length : 0,
            fetchSucceeded: rawPopData !== null,
            hitsUpdated: batchHits,
            zeroOrNullHits: batchZeroOrNull,
            routerDropped: batchDrops,
            absentFromResponse: Math.max(0, batch.length - returnedMbids.size),
          },
          undefined,
          'hydration'
        );

        broadcastProgress({
          phase: 'popularity',
          processed: Math.min(mbidList.length, i + batchSize),
          total: mbidList.length,
          currentFile: `Updated ${popularityUpdated} tracks from recording MBIDs...`,
        });
        if (i + batchSize < mbidList.length) {
          await sleepCancelable(lbRateLimitMs);
        }
      }
      recalculateArtistPopularityScores();
      broadcastBatchCommitted();
    }

    // STEP 2: Artist-level Servarr-first (Lidarr -> MusicBrainz fallback) + ListenBrainz top-recordings
    const lidarrIndex =
      lidarrConfigured && artistsToSync.length > 0 && !indexerState.cancelRequested
        ? await loadLidarrArtistIndex(lidarrUrl, lidarrApiKey)
        : { available: false, byName: new Map<string, LidarrArtistEntry>(), byMbid: new Map<string, LidarrArtistEntry>() };

    const setArtistMbidStmt = db.prepare('UPDATE tracks SET mbid_artist = ? WHERE artist = ?');
    const setArtistLidarrIdStmt = db.prepare(
      'UPDATE tracks SET lidarr_id = COALESCE(lidarr_id, ?) WHERE artist = ?'
    );
    const setAlbumReleaseGroupStmt = db.prepare(
      `UPDATE tracks
       SET mbid_release_group = COALESCE(mbid_release_group, ?),
           lidarr_id = COALESCE(lidarr_id, ?)
       WHERE id = ?`
    );
    const getArtistTracksStmt = db.prepare(
      'SELECT id, title, album, mbid_recording, mbid_release_group, global_listen_count FROM tracks WHERE artist = ?'
    );
    const markArtistCheckedStmt = db.prepare(
      'UPDATE tracks SET popularity_last_checked_at = ? WHERE artist = ?'
    );
    const updateTrackPopAndMbid = db.prepare(
      `UPDATE tracks
       SET global_listen_count = CASE WHEN ? > 0 THEN ? ELSE COALESCE(global_listen_count, 0) END,
           lb_unique_listeners = COALESCE(?, lb_unique_listeners),
           mbid_recording = COALESCE(mbid_recording, ?),
           mbid_artist = COALESCE(mbid_artist, ?),
           popularity_last_checked_at = ?
       WHERE id = ?`
    );
    const updateArtistTotalsStmt = db.prepare(
      `UPDATE tracks
       SET artist_top_track_plays = MAX(COALESCE(artist_top_track_plays, 0), ?),
           artist_total_plays = MAX(COALESCE(artist_total_plays, 0), ?)
       WHERE artist = ?`
    );

    for (let idx = 0; idx < artistsToSync.length; idx++) {
      if (indexerState.cancelRequested || indexerState.hydrationPaused) break;
      const artRow = artistsToSync[idx];
      let artistMbid = artRow.mbid_artist;
      let mbidSource: 'existing' | 'lidarr' | 'musicbrainz' | 'unresolved' = artistMbid
        ? 'existing'
        : 'unresolved';
      let albumsMatched = 0;
      const checkedAt = Date.now();

      broadcastProgress({
        phase: 'popularity',
        processed: idx + 1,
        total: artistsToSync.length,
        currentFile: `Syncing artist catalog: ${artRow.artist} (${idx + 1}/${artistsToSync.length})`,
      });
      emitHydrationProgress({
        activeStep: 'popularity',
        currentItem: `Popularity: ${artRow.artist} (${idx + 1}/${artistsToSync.length})`,
      });

      const localTracks = getArtistTracksStmt.all(artRow.artist) as {
        id: number;
        title: string;
        album: string;
        mbid_recording: string | null;
        mbid_release_group: string | null;
        global_listen_count: number;
      }[];

      // Servarr-first Lidarr artist lookup (before falling back to public MusicBrainz)
      const lidarrMatch = lidarrIndex.available
        ? (artistMbid ? lidarrIndex.byMbid.get(artistMbid.toLowerCase()) : undefined) ??
          lidarrIndex.byName.get(normalizeEntityName(artRow.artist))
        : undefined;

      if (lidarrMatch) {
        if (!artistMbid && lidarrMatch.mbidArtist) {
          artistMbid = lidarrMatch.mbidArtist;
          mbidSource = 'lidarr';
          lidarrArtistsMatched++;
          setArtistMbidStmt.run(artistMbid, artRow.artist);
          mbidsResolved++;
        }
        if (lidarrMatch.lidarrId) {
          setArtistLidarrIdStmt.run(lidarrMatch.lidarrId, artRow.artist);
        }
        if (lidarrMatch.lidarrId && artRow.missing_album_mbid_cnt > 0 && !indexerState.cancelRequested) {
          await sleepCancelable(LIDARR_THROTTLE_MS);
          const rawAlbums = await fetchJsonWithBackoff(
            `${lidarrUrl}/api/v1/album?artistId=${encodeURIComponent(lidarrMatch.lidarrId)}`,
            { headers: { 'X-Api-Key': lidarrApiKey, Accept: 'application/json' } },
            {
              providerId: 'lidarr',
              stage: 'lidarr-album-lookup',
              artist: artRow.artist,
              retries: 1,
              timeoutMs: LIDARR_TIMEOUT_MS,
              redactValues: [lidarrApiKey],
            }
          );
          if (Array.isArray(rawAlbums)) {
            const albumMbidByNorm = new Map<string, { releaseGroupMbid: string; lidarrId: string | null }>();
            for (const alb of rawAlbums) {
              const albPatch = routeProviderPayload('lidarr', 'music', alb, {
                stage: 'lidarr-album-lookup',
                artist: artRow.artist,
              });
              const rgMbid = albPatch?.externalIds?.mbid_release_group;
              if (albPatch?.title && rgMbid) {
                const key = normalizeEntityName(albPatch.title);
                if (key && !albumMbidByNorm.has(key)) {
                  albumMbidByNorm.set(key, {
                    releaseGroupMbid: rgMbid,
                    lidarrId: albPatch.externalIds?.lidarr_id || lidarrMatch.lidarrId,
                  });
                }
              }
            }
            const albTx = db.transaction(() => {
              for (const lt of localTracks) {
                if (lt.mbid_release_group || !lt.album) continue;
                const matchedAlb = albumMbidByNorm.get(normalizeEntityName(lt.album));
                if (matchedAlb) {
                  setAlbumReleaseGroupStmt.run(matchedAlb.releaseGroupMbid, matchedAlb.lidarrId, lt.id);
                  albumsMatched++;
                  albumMbidsResolved++;
                }
              }
            });
            albTx();
          }
        }
      }

      // Fallback to public MusicBrainz artist search only if Lidarr did not resolve artist MBID
      if (!artistMbid && musicbrainzEnabled && !indexerState.cancelRequested) {
        const mbUrl = `https://musicbrainz.org/ws/2/artist/?query=artist:${encodeURIComponent(`"${artRow.artist.replace(/"/g, '')}"`)}&limit=1&fmt=json`;
        const mbRaw = await fetchJsonWithBackoff(
          mbUrl,
          {
            headers: {
              'User-Agent': 'RetroTunes/1.0.0 ( https://retrotunes.local )',
              Accept: 'application/json',
            },
          },
          {
            providerId: 'musicbrainz',
            stage: 'artist-search',
            artist: artRow.artist,
            retries: 3,
          }
        );
        if (mbRaw !== null) {
          const mbArtists =
            typeof mbRaw === 'object' && !Array.isArray(mbRaw)
              ? (mbRaw as { artists?: unknown }).artists
              : undefined;
          if (!Array.isArray(mbArtists)) {
            logger.warn(
              'LIBRARY',
              'Isolated malformed MusicBrainz artist search payload (missing artists array).',
              { providerId: 'musicbrainz', stage: 'artist-search', artist: artRow.artist },
              undefined,
              'hydration'
            );
          } else if (mbArtists.length > 0) {
            const mbPatch = routeProviderPayload('musicbrainz', 'music', mbArtists[0], {
              stage: 'artist-search',
              artist: artRow.artist,
            });
            const resolvedId = mbPatch?.externalIds?.mbid_artist || mbPatch?.externalIds?.mbid_recording;
            if (resolvedId) {
              artistMbid = resolvedId;
              mbidSource = 'musicbrainz';
              mbArtistsMatched++;
              setArtistMbidStmt.run(artistMbid, artRow.artist);
              mbidsResolved++;
            } else {
              lbRouterDrops++;
            }
          }
        }
        await sleepCancelable(mbRateLimitMs);
      }

      if (indexerState.cancelRequested) break;

      if (!artistMbid) {
        artistsUnresolved++;
        markArtistCheckedStmt.run(checkedAt, artRow.artist);
        logger.info(
          'LIBRARY',
          `Artist popularity unresolved for "${artRow.artist}" (missing_mbid).`,
          {
            artist: artRow.artist,
            mbidSource,
            lidarrChecked: lidarrIndex.available,
            musicbrainzEnabled,
            localTrackCount: localTracks.length,
            unmatchedReason: 'missing_mbid',
          },
          undefined,
          'hydration'
        );
        continue;
      }

      const lbHeaders: Record<string, string> = { Accept: 'application/json' };
      if (lbToken) {
        lbHeaders.Authorization = `Token ${lbToken}`;
      }
      const rawRecordings = await fetchJsonWithBackoff(
        `https://api.listenbrainz.org/1/popularity/top-recordings-for-artist/${encodeURIComponent(artistMbid)}`,
        { headers: lbHeaders },
        {
          providerId: 'listenbrainz',
          stage: 'artist-top-recordings',
          artist: artRow.artist,
          retries: 3,
          redactValues: lbToken ? [lbToken] : [],
        }
      );

      if (indexerState.cancelRequested) break;

      let artistMatchedTracks = 0;
      let artistRouterDrops = 0;
      let lbReturnedCount = 0;
      let unmatchedReason:
        | 'matched'
        | 'lb_fetch_failed'
        | 'lb_empty_response'
        | 'lb_all_zero_or_dropped'
        | 'title_normalization_miss' = 'matched';

      if (rawRecordings === null) {
        unmatchedReason = 'lb_fetch_failed';
        markArtistCheckedStmt.run(checkedAt, artRow.artist);
      } else if (!Array.isArray(rawRecordings)) {
        unmatchedReason = 'lb_fetch_failed';
        logger.warn(
          'LIBRARY',
          'Isolated malformed ListenBrainz artist top-recordings payload (expected JSON array).',
          { providerId: 'listenbrainz', stage: 'artist-top-recordings', artist: artRow.artist },
          undefined,
          'hydration'
        );
        markArtistCheckedStmt.run(checkedAt, artRow.artist);
      } else if (rawRecordings.length === 0) {
        unmatchedReason = 'lb_empty_response';
        markArtistCheckedStmt.run(checkedAt, artRow.artist);
      } else {
        lbReturnedCount = rawRecordings.length;
        const normMap = new Map<string, { mbid: string | null; count: number; listeners: number | null }>();
        let artistTopTrackPlays = 0;
        let artistTotalPlays = 0;

        for (const rec of rawRecordings) {
          const patch = routeProviderPayload('listenbrainz', 'music', rec, {
            stage: 'artist-top-recordings',
            artist: artRow.artist,
          });
          if (!patch) {
            artistRouterDrops++;
            lbRouterDrops++;
            continue;
          }
          if (typeof patch.globalPlays !== 'number' || patch.globalPlays <= 0) continue;
          artistTopTrackPlays = Math.max(artistTopTrackPlays, patch.globalPlays);
          artistTotalPlays += patch.globalPlays;
          if (!patch.title) continue;
          const key = normalizeSongTitle(patch.title);
          if (!key) continue;
          const existing = normMap.get(key);
          const listeners = typeof patch.popularityScore === 'number' ? patch.popularityScore : null;
          if (!existing || patch.globalPlays > existing.count) {
            normMap.set(key, {
              mbid: patch.externalIds?.mbid_recording || null,
              count: patch.globalPlays,
              listeners,
            });
          }
        }

        if (normMap.size === 0) {
          unmatchedReason = 'lb_all_zero_or_dropped';
          markArtistCheckedStmt.run(checkedAt, artRow.artist);
        } else {
          const tx = db.transaction(() => {
            if (artistTopTrackPlays > 0 || artistTotalPlays > 0) {
              updateArtistTotalsStmt.run(artistTopTrackPlays, artistTotalPlays, artRow.artist);
            }
            markArtistCheckedStmt.run(checkedAt, artRow.artist);
            for (const lt of localTracks) {
              const normTitle = normalizeSongTitle(lt.title);
              const matched = normMap.get(normTitle);
              if (matched) {
                updateTrackPopAndMbid.run(
                  matched.count,
                  matched.count,
                  matched.listeners,
                  matched.mbid,
                  artistMbid,
                  checkedAt,
                  lt.id
                );
                popularityUpdated++;
                artistMatchedTracks++;
                if (!lt.mbid_recording && matched.mbid) mbidsResolved++;
              } else {
                titleNormMisses++;
              }
            }
          });
          tx();
          if (artistMatchedTracks === 0) {
            unmatchedReason = 'title_normalization_miss';
          }
        }
      }

      logger.info(
        'LIBRARY',
        `Artist "${artRow.artist}" (${mbidSource}): matched ${artistMatchedTracks}/${localTracks.length} track(s) (${unmatchedReason}).`,
        {
          artist: artRow.artist,
          mbidSource,
          mbidArtist: artistMbid,
          albumsMatched,
          localTrackCount: localTracks.length,
          lbRecordingsReturned: lbReturnedCount,
          routerDropped: artistRouterDrops,
          matchedTracks: artistMatchedTracks,
          unmatchedTracks: Math.max(0, localTracks.length - artistMatchedTracks),
          unmatchedReason,
        },
        undefined,
        'hydration'
      );

      if ((idx + 1) % 5 === 0) {
        recalculateArtistPopularityScores();
        broadcastBatchCommitted();
      }
      await sleepCancelable(lbRateLimitMs);
    }

    // STEP 3: Multi-Source Global Plays (Last.fm track.getInfo + TheAudioDB searchtrack.php/track-mb.php)
    // Prioritizes Not Hydrated -> Stale -> Fresh based on popularity_last_checked_at & freshnessDays.
    const nowSec = Math.floor(Date.now() / 1000);
    const trackBatchLimit = Math.max(1, Math.min(500, options.limit ?? 120));
    let lastfmKey = lastfmEnabled ? lfmSettingKey : '';
    const audiodbKey = audiodbCustomKey || '123';
    let lastfmDisabledReasonLogged = false;
    const step3Providers = getEnabledProvidersForDomain('music')
      .filter((p) => p.id === 'lastfm' || p.id === 'theaudiodb')
      .map((p) => p.id);
    const step3DelayMs = Math.max(
      150,
      Math.min(
        getProviderDelayMs(providerMap, 'lastfm', 250),
        getProviderDelayMs(providerMap, 'theaudiodb', 500)
      )
    );

    const tracksToHydrate =
      step3Providers.length > 0
        ? (db
            .prepare(
              options.force
                ? `SELECT id, title, artist, mbid_recording, global_listen_count, lastfm_plays, audiodb_plays, COALESCE(audiodb_listeners, 0) as audiodb_listeners
                   FROM tracks
                   WHERE artist IS NOT NULL AND artist != '' AND title IS NOT NULL AND title != ''
                   ORDER BY
                     CASE WHEN popularity_last_checked_at IS NULL THEN 0 WHEN popularity_last_checked_at < ? THEN 1 ELSE 2 END ASC,
                     COALESCE(popularity_last_checked_at, 0) ASC,
                     artist_relative_popularity_score DESC,
                     id ASC
                   LIMIT ?`
                : `SELECT id, title, artist, mbid_recording, global_listen_count, lastfm_plays, audiodb_plays, COALESCE(audiodb_listeners, 0) as audiodb_listeners
                   FROM tracks
                   WHERE artist IS NOT NULL AND artist != '' AND title IS NOT NULL AND title != ''
                     AND (popularity_last_checked_at IS NULL OR popularity_last_checked_at < ?)
                   ORDER BY
                     CASE WHEN popularity_last_checked_at IS NULL THEN 0 ELSE 1 END ASC,
                     COALESCE(popularity_last_checked_at, 0) ASC,
                     artist_relative_popularity_score DESC,
                     id ASC
                   LIMIT ?`
            )
            .all(freshCutoffMs, trackBatchLimit) as {
            id: number;
            title: string;
            artist: string;
            mbid_recording: string | null;
            global_listen_count: number;
            lastfm_plays: number;
            audiodb_plays: number;
            audiodb_listeners: number;
          }[])
        : [];

    const updateMultiSourceStmt = db.prepare(`
      UPDATE tracks
      SET lastfm_plays = ?,
          audiodb_plays = ?,
          audiodb_listeners = ?,
          combined_global_plays = COALESCE(global_listen_count, 0) + ? + ?,
          popularity_updated_at = ?,
          popularity_last_checked_at = ?
      WHERE id = ?
    `);

    const CONCURRENCY = 4;
    for (let i = 0; i < tracksToHydrate.length; i += CONCURRENCY) {
      if (indexerState.cancelRequested || indexerState.hydrationPaused) break;
      const chunk = tracksToHydrate.slice(i, i + CONCURRENCY);
      await Promise.all(
        chunk.map(async (tr) => {
          let lfmPlays = tr.lastfm_plays || 0;
          let adbPlays = tr.audiodb_plays || 0;
          let adbListeners = tr.audiodb_listeners || 0;

          for (const providerId of step3Providers) {
            if (providerId === 'lastfm' && lastfmKey) {
              const lfmUrl = tr.mbid_recording
                ? `https://ws.audioscrobbler.com/2.0/?method=track.getInfo&mbid=${encodeURIComponent(
                    tr.mbid_recording
                  )}&api_key=${encodeURIComponent(lastfmKey)}&format=json`
                : `https://ws.audioscrobbler.com/2.0/?method=track.getInfo&artist=${encodeURIComponent(
                    tr.artist
                  )}&track=${encodeURIComponent(tr.title)}&autocorrect=1&api_key=${encodeURIComponent(
                    lastfmKey
                  )}&format=json`;
              const lfmRaw = await fetchJsonWithBackoff(
                lfmUrl,
                { headers: { Accept: 'application/json' } },
                {
                  providerId: 'lastfm',
                  stage: 'track-info',
                  artist: tr.artist,
                  trackId: tr.id,
                  retries: 2,
                  redactValues: [lastfmKey],
                  allowStatuses: [403],
                }
              );
              const lfmErrCode =
                lfmRaw && typeof lfmRaw === 'object' ? (lfmRaw as { error?: unknown }).error : undefined;
              if (lfmErrCode === 33 || lfmErrCode === 10 || lfmErrCode === 26) {
                lastfmKey = '';
                if (!lastfmDisabledReasonLogged) {
                  lastfmDisabledReasonLogged = true;
                  logger.warn(
                    'LIBRARY',
                    `Last.fm API returned Error ${String(lfmErrCode)}; skipping Last.fm track lookups for this pass.`,
                    { providerId: 'lastfm', errorCode: lfmErrCode },
                    undefined,
                    'hydration'
                  );
                }
              } else if (lfmRaw !== null) {
                const lfmPatch = routeProviderPayload('lastfm', 'music', lfmRaw, {
                  stage: 'track-info',
                  trackId: tr.id,
                  artist: tr.artist,
                  title: tr.title,
                });
                if (typeof lfmPatch?.globalPlays === 'number' && lfmPatch.globalPlays >= 0) {
                  lfmPlays = lfmPatch.globalPlays;
                }
              }
            }

            if (providerId === 'theaudiodb' && audiodbEnabled) {
              const adbRedact = audiodbCustomKey ? [audiodbCustomKey] : [];
              let adbRaw: unknown = null;
              if (tr.mbid_recording) {
                adbRaw = await fetchJsonWithBackoff(
                  `https://www.theaudiodb.com/api/v1/json/${encodeURIComponent(
                    audiodbKey
                  )}/track-mb.php?i=${encodeURIComponent(tr.mbid_recording)}`,
                  undefined,
                  {
                    providerId: 'theaudiodb',
                    stage: 'track-mb',
                    artist: tr.artist,
                    trackId: tr.id,
                    retries: 2,
                    redactValues: adbRedact,
                  }
                );
              }
              const firstTracks =
                adbRaw && typeof adbRaw === 'object' && !Array.isArray(adbRaw)
                  ? (adbRaw as { track?: unknown }).track
                  : undefined;
              if (!Array.isArray(firstTracks) || firstTracks.length === 0) {
                adbRaw = await fetchJsonWithBackoff(
                  `https://www.theaudiodb.com/api/v1/json/${encodeURIComponent(
                    audiodbKey
                  )}/searchtrack.php?s=${encodeURIComponent(tr.artist)}&t=${encodeURIComponent(tr.title)}`,
                  undefined,
                  {
                    providerId: 'theaudiodb',
                    stage: 'searchtrack',
                    artist: tr.artist,
                    trackId: tr.id,
                    retries: 2,
                    redactValues: adbRedact,
                  }
                );
              }
              if (adbRaw !== null) {
                if (typeof adbRaw !== 'object' || Array.isArray(adbRaw)) {
                  logger.warn(
                    'LIBRARY',
                    'Isolated malformed TheAudioDB response (expected JSON object).',
                    { providerId: 'theaudiodb', trackId: tr.id, payloadType: typeof adbRaw },
                    undefined,
                    'hydration'
                  );
                } else {
                  const adbTrackList = (adbRaw as { track?: unknown }).track;
                  if (adbTrackList !== null && adbTrackList !== undefined && !Array.isArray(adbTrackList)) {
                    logger.warn(
                      'LIBRARY',
                      'Isolated malformed TheAudioDB track field (expected array or null).',
                      { providerId: 'theaudiodb', trackId: tr.id, fieldType: typeof adbTrackList },
                      undefined,
                      'hydration'
                    );
                  } else if (Array.isArray(adbTrackList) && adbTrackList.length > 0) {
                    const adbPatch = routeProviderPayload('theaudiodb', 'music', adbTrackList[0], {
                      stage: 'track-lookup',
                      trackId: tr.id,
                      artist: tr.artist,
                      title: tr.title,
                    });
                    if (typeof adbPatch?.globalPlays === 'number' && adbPatch.globalPlays >= 0) {
                      adbPlays = adbPatch.globalPlays;
                    }
                    if (typeof adbPatch?.popularityScore === 'number' && adbPatch.popularityScore >= 0) {
                      adbListeners = adbPatch.popularityScore;
                    }
                  }
                }
              }
            }
          }

          updateMultiSourceStmt.run(
            lfmPlays,
            adbPlays,
            adbListeners,
            lfmPlays,
            adbPlays,
            nowSec,
            Date.now(),
            tr.id
          );
          if (lfmPlays > (tr.lastfm_plays || 0)) lastfmUpdated++;
          if (adbPlays > (tr.audiodb_plays || 0) || adbListeners > (tr.audiodb_listeners || 0)) {
            audiodbUpdated++;
          }
          if (
            lfmPlays > (tr.lastfm_plays || 0) ||
            adbPlays > (tr.audiodb_plays || 0) ||
            adbListeners > (tr.audiodb_listeners || 0)
          ) {
            popularityUpdated++;
          }
        })
      );

      broadcastProgress({
        phase: 'popularity',
        processed: Math.min(tracksToHydrate.length, i + CONCURRENCY),
        total: tracksToHydrate.length,
        currentFile: `Hydrating Last.fm & TheAudioDB plays (${Math.min(
          tracksToHydrate.length,
          i + CONCURRENCY
        )}/${tracksToHydrate.length})`,
      });
      await sleepCancelable(step3DelayMs);
    }

    const norm = recalculateArtistPopularityScores();
    rebuildGenreMatrix();

    broadcastProgress(
      {
        running: false,
        phase: 'done',
        processed: artistsToSync.length,
        total: artistsToSync.length,
        currentFile: `Updated ${popularityUpdated} tracks across ${norm.artistsUpdated} artists.`,
      },
      true
    );
    broadcastBatchCommitted();

    logger.info(
      'LIBRARY',
      `Multi-provider popularity sync finished: ${mbidsResolved} MBIDs (${lidarrArtistsMatched} Lidarr, ${mbArtistsMatched} MusicBrainz, ${albumMbidsResolved} album RG), ${popularityUpdated} listen counts updated, ${artistsUnresolved} unresolved artist(s), ${norm.artistsUpdated} artists normalized.`,
      {
        tracksChecked: totalTracksCount,
        tracksWithMbid: tracksWithMbidRows,
        tracksMissingMbid: tracksMissingMbidRows,
        artistsAttempted: artistsToSync.length,
        lidarrArtistsMatched,
        mbArtistsMatched,
        artistsUnresolved,
        albumMbidsResolved,
        mbidsResolved,
        popularityUpdated,
        lbBatchHits,
        lbBatchZeroHits,
        lbRouterDrops,
        titleNormMisses,
        lastfmUpdated,
        audiodbUpdated,
        artistsNormalized: norm.artistsUpdated,
      },
      Date.now() - start,
      'hydration'
    );

    return {
      tracksChecked: totalTracksCount,
      mbidsResolved,
      popularityUpdated,
      artistsNormalized: norm.artistsUpdated,
    };
  } finally {
    indexerState.popularitySyncRunning = false;
    emitHydrationProgress(
      {
        activeStep: resolveNextActiveStepAfterPopularity(),
        currentItem: indexerState.hydrationPaused ? 'Paused by user' : '',
      },
      true
    );
  }
}

/**
 * Counts how many tracks are currently `Not Hydrated` or `Stale` relative to the configured
 * `metadataFreshnessDays` window.
 *
 * @returns Pending track counts split into `notHydrated`, `stale`, and `fresh`.
 * @calledBy startBackgroundPopularitySync
 * @calls getDb, resolveMetadataFreshnessDays
 */
function countPendingPopularityTracks(): {
  notHydrated: number;
  stale: number;
  fresh: number;
  freshnessDays: number;
  freshnessUnit: string;
} {
  const freshnessDays = resolveMetadataFreshnessDays();
  const freshnessUnit = resolveMetadataFreshnessUnit();
  const freshCutoffMs = Date.now() - resolveMetadataFreshnessMs();
  const row = getDb()
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN popularity_last_checked_at IS NULL THEN 1 ELSE 0 END), 0) AS notHydrated,
         COALESCE(SUM(CASE WHEN popularity_last_checked_at IS NOT NULL AND popularity_last_checked_at < ? THEN 1 ELSE 0 END), 0) AS stale,
         COALESCE(SUM(CASE WHEN popularity_last_checked_at IS NOT NULL AND popularity_last_checked_at >= ? THEN 1 ELSE 0 END), 0) AS fresh
       FROM tracks`
    )
    .get(freshCutoffMs, freshCutoffMs) as
    | { notHydrated: number; stale: number; fresh: number }
    | undefined;
  return {
    notHydrated: Number(row?.notHydrated) || 0,
    stale: Number(row?.stale) || 0,
    fresh: Number(row?.fresh) || 0,
    freshnessDays,
    freshnessUnit,
  };
}

/**
 * Runs one polite automatic background popularity hydration pass (prioritizing `Not Hydrated` -> `Stale` -> `Fresh`)
 * and schedules the next pass respecting `metadataFreshnessScanMinutes` so MusicBrainz/ListenBrainz are never hammered.
 *
 * @param options - Optional Step 3 track batch limit.
 * @calledBy scheduleBackgroundPopularitySync
 * @calls getSettings, countPendingPopularityTracks, syncListenBrainzPopularity, scheduleBackgroundPopularitySync, resolveMetadataFreshnessScanMinutes, logger.info, logger.debug
 */
export async function startBackgroundPopularitySync(
  options: { limit?: number } = {}
): Promise<void> {
  if (
    indexerState.popularitySyncRunning ||
    indexerState.currentProgress.running ||
    indexerState.cancelRequested ||
    indexerState.hydrationPaused
  ) {
    return;
  }
  const settings = getSettings();
  const allowLocalWork = isServerProfile(settings.appMode) || settings.clientSource !== 'remote';
  if (!allowLocalWork || settings.metadataHydrationMode !== 'hybrid') {
    return;
  }

  const scanMinutes = resolveMetadataFreshnessScanMinutes();
  const scanIntervalMs = scanMinutes * 60_000;
  let beforeCounts: ReturnType<typeof countPendingPopularityTracks>;
  try {
    beforeCounts = countPendingPopularityTracks();
  } catch {
    return;
  }

  if (beforeCounts.notHydrated === 0 && beforeCounts.stale === 0) {
    logger.debug(
      'LIBRARY',
      `Automatic popularity hydration idle: all ${beforeCounts.fresh} track(s) are fresh (window=${beforeCounts.freshnessDays}d). Next check in ${scanMinutes}m.`,
      { ...beforeCounts, scanMinutes },
      undefined,
      'hydration'
    );
    scheduleBackgroundPopularitySync('freshness-cooldown', {
      delayMs: scanIntervalMs,
      limit: options.limit,
    });
    return;
  }

  logger.info(
    'LIBRARY',
    `Running automatic background popularity hydration (${beforeCounts.notHydrated} not hydrated, ${beforeCounts.stale} stale, ${beforeCounts.fresh} fresh; window=${beforeCounts.freshnessDays}d, interval=${scanMinutes}m).`,
    { ...beforeCounts, scanMinutes },
    undefined,
    'hydration'
  );

  await syncListenBrainzPopularity({ force: false, limit: options.limit ?? 80 });

  if (indexerState.cancelRequested || indexerState.hydrationPaused) {
    return;
  }

  let afterCounts: ReturnType<typeof countPendingPopularityTracks>;
  try {
    afterCounts = countPendingPopularityTracks();
  } catch {
    return;
  }

  const pendingAfter = afterCounts.notHydrated + afterCounts.stale;
  const madeProgress =
    pendingAfter < beforeCounts.notHydrated + beforeCounts.stale;

  if (pendingAfter > 0 && madeProgress) {
    scheduleBackgroundPopularitySync('backlog-continue', {
      delayMs: BACKLOG_INTER_BATCH_MS,
      limit: options.limit,
    });
  } else {
    scheduleBackgroundPopularitySync('freshness-cooldown', {
      delayMs: scanIntervalMs,
      limit: options.limit,
    });
  }
}

/**
 * Debounced, non-blocking background scheduler for `startBackgroundPopularitySync`.
 * Respects `metadataHydrationMode === 'hybrid'`, `paused`, `cancelRequested`, and never double-runs.
 *
 * @param reason - Caller reason label for diagnostics.
 * @param options - Optional debounce delay and batch limit.
 * @returns `true` if scheduled, `false` if skipped due to mode/cancellation/active run.
 * @calledBy startBackgroundMetadataTrickle, startBackgroundPopularitySync
 * @calls getSettings, startBackgroundPopularitySync, logger.warn, logger.debug
 */
export function scheduleBackgroundPopularitySync(
  reason: string,
  options: { delayMs?: number; limit?: number } = {}
): boolean {
  if (
    indexerState.cancelRequested ||
    indexerState.hydrationPaused ||
    indexerState.popularitySyncRunning
  ) {
    return false;
  }
  const settings = getSettings();
  const allowLocalWork = isServerProfile(settings.appMode) || settings.clientSource !== 'remote';
  if (!allowLocalWork || settings.metadataHydrationMode !== 'hybrid') {
    return false;
  }

  if (indexerState.popularityScheduleTimer) {
    clearTimeout(indexerState.popularityScheduleTimer);
    indexerState.popularityScheduleTimer = null;
  }

  const delayMs = Math.max(1000, options.delayMs ?? 5000);
  indexerState.popularityScheduleTimer = setTimeout(() => {
    indexerState.popularityScheduleTimer = null;
    if (
      indexerState.cancelRequested ||
      indexerState.hydrationPaused ||
      indexerState.popularitySyncRunning ||
      indexerState.currentProgress.running
    ) {
      return;
    }
    logger.debug(
      'LIBRARY',
      `Triggering deferred background popularity hydration (${reason}).`,
      { reason, delayMs, limit: options.limit ?? 80 },
      undefined,
      'hydration'
    );
    void startBackgroundPopularitySync({ limit: options.limit }).catch((err) => {
      logger.warn(
        'LIBRARY',
        `Deferred background popularity hydration error (${reason}).`,
        { reason, error: err instanceof Error ? err.message : String(err) },
        undefined,
        'hydration'
      );
    });
  }, delayMs);

  if (indexerState.popularityScheduleTimer.unref) {
    indexerState.popularityScheduleTimer.unref();
  }
  return true;
}

/**
 * Hydrates missing poster artwork for TV Shows and Movies from TVMaze API (for TV shows)
 * or IMDb suggestion API (for Movies), routing all payloads through `normalizeProviderPayload`
 * and respecting the `video` domain provider registry (`getMetadataProviders`).
 *
 * @calledBy runLibraryScan, cleanAndHydrateAllLibraryTitles, electron/main.ts, electron/rpcHandlers.ts (`videos:hydrateArtwork`)
 * @calls getVideoDb, getSettings, getEnabledProvidersForDomain, routeProviderPayload, broadcastBatchCommitted, logger.info, logger.warn
 */
