import { getDb, recalculateArtistPopularityScores } from '../db';
import { getSettings } from '../settings';
import { logger } from '../logger';
import { rebuildGenreMatrix } from '../egenius/genreMatrix';
import { getEnabledProvidersForDomain } from '../metadataProviders';
import {
  broadcastBatchCommitted,
  broadcastProgress,
  getProviderDelayMs,
  indexerState,
  isProviderEnabled,
  resolveMetadataProviderMap,
  routeProviderPayload,
} from './state';

function normalizeSongTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/\((feat|ft|with|remaster|live|acoustic|bonus|deluxe|version|edit)[^)]*\)/gi, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}

/**
 * Queries ListenBrainz & MusicBrainz APIs to populate global_listen_count
 * and mbid_recording for indexed tracks, then recalculates Artist-Relative
 * Median Popularity scores (Section 5).
 */
async function fetchJsonWithBackoff(url: string, init?: RequestInit, retries = 3): Promise<any | null> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, init);
      if (res.status === 429 && attempt < retries) {
        const waitMs = Math.min(8000, 600 * Math.pow(2, attempt));
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      if (!res.ok) return null;
      return await res.json();
    } catch {
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
        continue;
      }
      return null;
    }
  }
  return null;
}

/**
 * Queries enabled music metadata providers (`ListenBrainz`, `MusicBrainz`, `Last.fm`, `TheAudioDB`)
 * via the canonical metadata provider registry (`getMetadataProviders`) and normalization router
 * (`normalizeProviderPayload`), then recalculates Artist-Relative Median Popularity scores.
 *
 * @calledBy electron/rpcHandlers.ts (`indexer:syncPopularity`), electron/cli.ts (`db sync-popularity`)
 * @calls getDb, getSettings, resolveMetadataProviderMap, routeProviderPayload, recalculateArtistPopularityScores, rebuildGenreMatrix, broadcastProgress, broadcastBatchCommitted, logger.info, logger.warn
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
  const db = getDb();
  const settings = getSettings();
  const providerMap = resolveMetadataProviderMap();
  const listenbrainzEnabled = isProviderEnabled(providerMap, 'listenbrainz');
  const musicbrainzEnabled = isProviderEnabled(providerMap, 'musicbrainz');
  const lastfmEnabled = isProviderEnabled(providerMap, 'lastfm');
  const audiodbEnabled = isProviderEnabled(providerMap, 'theaudiodb');
  const mbRateLimitMs = getProviderDelayMs(providerMap, 'musicbrainz', 1100);
  const lbRateLimitMs = getProviderDelayMs(providerMap, 'listenbrainz', 350);
  const totalTracksCount = (db.prepare('SELECT COUNT(*) as c FROM tracks').get() as { c: number }).c;

  if (totalTracksCount === 0) {
    logger.info('LIBRARY', 'No tracks in database to fetch popularity metadata for.', undefined, undefined, 'hydration');
    return { tracksChecked: 0, mbidsResolved: 0, popularityUpdated: 0, artistsNormalized: 0 };
  }

  broadcastProgress(
    {
      running: true,
      phase: 'popularity',
      processed: 0,
      total: totalTracksCount,
      currentFile: 'Fetching ListenBrainz global listen counts for known MBIDs...',
    },
    true
  );

  logger.info(
    'LIBRARY',
    `Starting multi-provider popularity hydration for ${totalTracksCount} tracks.`,
    {
      enabledProviders: {
        musicbrainz: musicbrainzEnabled,
        listenbrainz: listenbrainzEnabled,
        lastfm: lastfmEnabled,
        theaudiodb: audiodbEnabled,
      },
    },
    undefined,
    'hydration'
  );

  let mbidsResolved = 0;
  let popularityUpdated = 0;

  const updateListenCountByMbid = db.prepare(
    'UPDATE tracks SET global_listen_count = ?, lb_unique_listeners = COALESCE(?, lb_unique_listeners) WHERE mbid_recording = ?'
  );

  // STEP 1: Immediately batch-query all tracks that already have mbid_recording in SQLite (100 MBIDs per request!)
  const tracksWithMbid = db
    .prepare("SELECT DISTINCT mbid_recording FROM tracks WHERE mbid_recording IS NOT NULL AND mbid_recording != ''")
    .all() as { mbid_recording: string }[];

  if (listenbrainzEnabled && tracksWithMbid.length > 0) {
    const mbidList = tracksWithMbid.map((t) => t.mbid_recording);
    const batchSize = 100;
    for (let i = 0; i < mbidList.length; i += batchSize) {
      if (indexerState.cancelRequested) break;
      const batch = mbidList.slice(i, i + batchSize);
      try {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        };
        if (settings.listenbrainzToken) {
          headers.Authorization = `Token ${settings.listenbrainzToken.trim()}`;
        }
        const res = await fetch('https://api.listenbrainz.org/1/popularity/recording', {
          method: 'POST',
          headers,
          body: JSON.stringify({ recording_mbids: batch }),
        });

        if (res.ok) {
          const rawPopData: unknown = await res.json().catch(() => null);
          if (!Array.isArray(rawPopData)) {
            logger.warn(
              'LIBRARY',
              'Isolated malformed ListenBrainz batch popularity payload (expected JSON array).',
              { providerId: 'listenbrainz', stage: 'recording-batch', payloadType: typeof rawPopData },
              undefined,
              'hydration'
            );
          } else {
            const tx = db.transaction(() => {
              for (const item of rawPopData) {
                const patch = routeProviderPayload('listenbrainz', 'music', item, {
                  stage: 'recording-batch',
                });
                const recordingMbid = patch?.externalIds?.mbid_recording;
                if (recordingMbid && typeof patch.globalPlays === 'number') {
                  const listeners =
                    typeof patch.popularityScore === 'number' ? patch.popularityScore : null;
                  const info = updateListenCountByMbid.run(patch.globalPlays, listeners, recordingMbid);
                  popularityUpdated += info.changes;
                }
              }
            });
            tx();
          }
        }
      } catch (err) {
        logger.warn(
          'LIBRARY',
          'ListenBrainz popularity batch fetch error',
          { providerId: 'listenbrainz', error: String(err) },
          undefined,
          'hydration'
        );
      }
      broadcastProgress({
        phase: 'popularity',
        processed: Math.min(mbidList.length, i + batchSize),
        total: mbidList.length,
        currentFile: `Updated ${popularityUpdated} tracks from recording MBIDs...`,
      });
    }
    recalculateArtistPopularityScores();
    broadcastBatchCommitted();
  }

  // STEP 2: Artist-level bulk resolution via ListenBrainz top-recordings-for-artist
  // Resolves entire artist catalogs (all songs at once) instead of 1 track per second!
  const artistsToSync = listenbrainzEnabled
    ? (db
        .prepare(
          `SELECT artist, MAX(mbid_artist) as mbid_artist, COUNT(*) as cnt
           FROM tracks
           WHERE artist IS NOT NULL AND artist != '' AND artist != 'Unknown Artist'
             AND global_listen_count = 0
           GROUP BY artist
           ORDER BY (CASE WHEN MAX(mbid_artist) IS NOT NULL AND MAX(mbid_artist) != '' THEN 0 ELSE 1 END), cnt DESC
           LIMIT 60`
        )
        .all() as { artist: string; mbid_artist: string | null; cnt: number }[])
    : [];

  const setArtistMbidStmt = db.prepare('UPDATE tracks SET mbid_artist = ? WHERE artist = ?');
  const getArtistTracksStmt = db.prepare(
    'SELECT id, title, mbid_recording, global_listen_count FROM tracks WHERE artist = ?'
  );
  const updateTrackPopAndMbid = db.prepare(
    `UPDATE tracks
     SET global_listen_count = ?,
         lb_unique_listeners = COALESCE(?, lb_unique_listeners),
         mbid_recording = COALESCE(mbid_recording, ?),
         mbid_artist = COALESCE(mbid_artist, ?)
     WHERE id = ?`
  );
  const updateArtistTotalsStmt = db.prepare(
    `UPDATE tracks
     SET artist_top_track_plays = MAX(COALESCE(artist_top_track_plays, 0), ?),
         artist_total_plays = MAX(COALESCE(artist_total_plays, 0), ?)
     WHERE artist = ?`
  );

  for (let idx = 0; idx < artistsToSync.length; idx++) {
    if (indexerState.cancelRequested) break;
    const artRow = artistsToSync[idx];
    let artistMbid = artRow.mbid_artist;

    broadcastProgress({
      phase: 'popularity',
      processed: idx + 1,
      total: artistsToSync.length,
      currentFile: `Syncing artist catalog: ${artRow.artist} (${idx + 1}/${artistsToSync.length})`,
    });

    // Resolve artist MBID via MusicBrainz if missing & enabled
    if (!artistMbid && musicbrainzEnabled) {
      try {
        const mbUrl = `https://musicbrainz.org/ws/2/artist/?query=artist:${encodeURIComponent(`"${artRow.artist.replace(/"/g, '')}"`)}&limit=1&fmt=json`;
        const mbRes = await fetch(mbUrl, {
          headers: {
            'User-Agent': 'RetroTunes/1.0.0 ( https://retrotunes.local )',
            Accept: 'application/json',
          },
        });
        if (mbRes.ok) {
          const mbRaw: unknown = await mbRes.json().catch(() => null);
          const mbArtists =
            mbRaw && typeof mbRaw === 'object' && !Array.isArray(mbRaw)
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
              setArtistMbidStmt.run(artistMbid, artRow.artist);
            }
          }
        }
        await new Promise((r) => setTimeout(r, mbRateLimitMs));
      } catch (err) {
        logger.debug(
          'LIBRARY',
          `MusicBrainz artist lookup skipped for ${artRow.artist}`,
          { providerId: 'musicbrainz', error: String(err) },
          undefined,
          'hydration'
        );
      }
    }

    if (!artistMbid) continue;

    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (settings.listenbrainzToken) {
        headers.Authorization = `Token ${settings.listenbrainzToken.trim()}`;
      }
      const lbRes = await fetch(
        `https://api.listenbrainz.org/1/popularity/top-recordings-for-artist/${artistMbid}`,
        { headers }
      );
      if (lbRes.ok) {
        const rawRecordings: unknown = await lbRes.json().catch(() => null);
        if (!Array.isArray(rawRecordings)) {
          logger.warn(
            'LIBRARY',
            'Isolated malformed ListenBrainz artist top-recordings payload (expected JSON array).',
            { providerId: 'listenbrainz', stage: 'artist-top-recordings', artist: artRow.artist },
            undefined,
            'hydration'
          );
        } else if (rawRecordings.length > 0) {
          const normMap = new Map<string, { mbid: string | null; count: number; listeners: number | null }>();
          let artistTopTrackPlays = 0;
          let artistTotalPlays = 0;
          for (const rec of rawRecordings) {
            const patch = routeProviderPayload('listenbrainz', 'music', rec, {
              stage: 'artist-top-recordings',
              artist: artRow.artist,
            });
            if (!patch || typeof patch.globalPlays !== 'number') continue;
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

          const localTracks = getArtistTracksStmt.all(artRow.artist) as {
            id: number;
            title: string;
            mbid_recording: string | null;
            global_listen_count: number;
          }[];

          const tx = db.transaction(() => {
            if (artistTopTrackPlays > 0 || artistTotalPlays > 0) {
              updateArtistTotalsStmt.run(artistTopTrackPlays, artistTotalPlays, artRow.artist);
            }
            for (const lt of localTracks) {
              const normTitle = normalizeSongTitle(lt.title);
              const matched = normMap.get(normTitle);
              if (matched) {
                updateTrackPopAndMbid.run(
                  matched.count,
                  matched.listeners,
                  matched.mbid,
                  artistMbid,
                  lt.id
                );
                popularityUpdated++;
                if (!lt.mbid_recording && matched.mbid) mbidsResolved++;
              }
            }
          });
          tx();
        }
      }
      await new Promise((r) => setTimeout(r, lbRateLimitMs));
    } catch (err) {
      logger.debug(
        'LIBRARY',
        `Artist popularity fetch skipped for ${artRow.artist}`,
        { providerId: 'listenbrainz', error: String(err) },
        undefined,
        'hydration'
      );
    }

    if ((idx + 1) % 5 === 0) {
      recalculateArtistPopularityScores();
      broadcastBatchCommitted();
    }
  }

  // STEP 3: Multi-Source Global Plays (Last.fm track.getInfo + TheAudioDB searchtrack.php/track-mb.php)
  const nowSec = Math.floor(Date.now() / 1000);
  const ttlCutoff = nowSec - 30 * 24 * 60 * 60;
  const trackBatchLimit = Math.max(1, Math.min(500, options.limit ?? 120));
  let lastfmKey = lastfmEnabled ? settings.lastfmApiKey?.trim() || '' : '';
  const audiodbKey = settings.theAudioDbApiKey?.trim() || '123';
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
                 ORDER BY artist_relative_popularity_score DESC, id ASC
                 LIMIT ?`
              : `SELECT id, title, artist, mbid_recording, global_listen_count, lastfm_plays, audiodb_plays, COALESCE(audiodb_listeners, 0) as audiodb_listeners
                 FROM tracks
                 WHERE artist IS NOT NULL AND artist != '' AND title IS NOT NULL AND title != ''
                   AND COALESCE(popularity_updated_at, 0) < ?
                 ORDER BY COALESCE(popularity_updated_at, 0) ASC, id ASC
                 LIMIT ?`
          )
          .all(...(options.force ? [trackBatchLimit] : [ttlCutoff, trackBatchLimit])) as {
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
        popularity_updated_at = ?
    WHERE id = ?
  `);

  const CONCURRENCY = 4;
  for (let i = 0; i < tracksToHydrate.length; i += CONCURRENCY) {
    if (indexerState.cancelRequested) break;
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
            try {
              const lfmRes = await fetch(lfmUrl, { headers: { Accept: 'application/json' } });
              const lfmRaw: unknown = await lfmRes.json().catch(() => null);
              const lfmErrCode =
                lfmRaw && typeof lfmRaw === 'object' ? (lfmRaw as { error?: unknown }).error : undefined;
              if (lfmRes.status === 403 || lfmErrCode === 33) {
                lastfmKey = '';
                if (!lastfmDisabledReasonLogged) {
                  lastfmDisabledReasonLogged = true;
                  logger.warn(
                    'LIBRARY',
                    'Last.fm API returned Error 33 (Pro Required); skipping Last.fm track lookups for this pass.',
                    { providerId: 'lastfm' },
                    undefined,
                    'hydration'
                  );
                }
              } else if (lfmRes.ok) {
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
            } catch {
              // ignore transient Last.fm error
            }
          }

          if (providerId === 'theaudiodb' && audiodbEnabled) {
            let adbRaw: unknown = null;
            if (tr.mbid_recording) {
              adbRaw = await fetchJsonWithBackoff(
                `https://www.theaudiodb.com/api/v1/json/${encodeURIComponent(
                  audiodbKey
                )}/track-mb.php?i=${encodeURIComponent(tr.mbid_recording)}`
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
                )}/searchtrack.php?s=${encodeURIComponent(tr.artist)}&t=${encodeURIComponent(tr.title)}`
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

        updateMultiSourceStmt.run(lfmPlays, adbPlays, adbListeners, lfmPlays, adbPlays, nowSec, tr.id);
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
    await new Promise((r) => setTimeout(r, step3DelayMs));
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
    `Multi-provider popularity sync finished: ${mbidsResolved} MBIDs resolved, ${popularityUpdated} listen counts updated, ${norm.artistsUpdated} artists normalized.`,
    { mbidsResolved, popularityUpdated, artistsNormalized: norm.artistsUpdated },
    Date.now() - start,
    'hydration'
  );

  return {
    tracksChecked: totalTracksCount,
    mbidsResolved,
    popularityUpdated,
    artistsNormalized: norm.artistsUpdated,
  };
}

/**
 * Hydrates missing poster artwork for TV Shows and Movies from TVMaze API (for TV shows)
 * or IMDb suggestion API (for Movies), routing all payloads through `normalizeProviderPayload`
 * and respecting the `video` domain provider registry (`getMetadataProviders`).
 *
 * @calledBy runLibraryScan, cleanAndHydrateAllLibraryTitles, electron/main.ts, electron/rpcHandlers.ts (`videos:hydrateArtwork`)
 * @calls getVideoDb, getSettings, getEnabledProvidersForDomain, routeProviderPayload, broadcastBatchCommitted, logger.info, logger.warn
 */
