import { getCacheDb, getCoreDb, TrackRow } from '../db';
import { getSettings } from '../settings';
import { logger } from '../logger';
import { createSharedArtistScorer } from './genreMatrix';
import {
  ArtistAffinityRecord,
  SimilarArtistEntry,
  SimilarTrackEntry,
  TagWeight,
  TrackAffinityRecord,
} from './types';

const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const FETCH_TIMEOUT_MS = 4000;
const USER_AGENT = 'RetroTunes/1.0.0 ( https://github.com/edonvmk/RetroTunes )';

export function normalizeArtistKey(artist: string): string {
  return (artist || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function normalizeTrackKey(track: Pick<TrackRow, 'mbid_recording' | 'artist' | 'title'>): string {
  if (track.mbid_recording && track.mbid_recording.trim()) {
    return track.mbid_recording.trim().toLowerCase();
  }
  return `${normalizeArtistKey(track.artist)}::${(track.title || '').trim().toLowerCase()}`;
}

async function fetchJsonWithHeaders(
  url: string,
  extraHeaders: Record<string, string> = {}
): Promise<any | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
        ...extraHeaders,
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function readCachedArtistAffinity(artistName: string): ArtistAffinityRecord | null {
  const key = normalizeArtistKey(artistName);
  if (!key) return null;
  const db = getCacheDb();
  const row = db
    .prepare(
      'SELECT artist_key, artist_name, similar_artists_json, top_tags_json, updated_at FROM artist_affinity_cache WHERE artist_key = ?'
    )
    .get(key) as
    | {
        artist_key: string;
        artist_name: string;
        similar_artists_json: string;
        top_tags_json: string;
        updated_at: number;
      }
    | undefined;
  if (!row) return null;
  if (Date.now() - row.updated_at > CACHE_TTL_MS) return null;

  try {
    return {
      artistKey: row.artist_key,
      artistName: row.artist_name,
      similarArtists: JSON.parse(row.similar_artists_json) as SimilarArtistEntry[],
      topTags: JSON.parse(row.top_tags_json) as TagWeight[],
      updatedAt: row.updated_at,
      fromCache: true,
    };
  } catch {
    return null;
  }
}

export function writeCachedArtistAffinity(record: Omit<ArtistAffinityRecord, 'fromCache'>): void {
  const db = getCacheDb();
  db.prepare(
    `INSERT OR REPLACE INTO artist_affinity_cache
       (artist_key, artist_name, similar_artists_json, top_tags_json, updated_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(
    record.artistKey,
    record.artistName,
    JSON.stringify(record.similarArtists),
    JSON.stringify(record.topTags),
    record.updatedAt
  );
}

function getLocalArtistMbid(artistName: string): string | null {
  try {
    const row = getCoreDb()
      .prepare(
        `SELECT mbid_artist FROM tracks
         WHERE LOWER(artist) = LOWER(?) AND mbid_artist IS NOT NULL AND mbid_artist != ''
         LIMIT 1`
      )
      .get(artistName) as { mbid_artist?: string } | undefined;
    return row?.mbid_artist || null;
  } catch {
    return null;
  }
}

async function resolveArtistMbid(artistName: string): Promise<string | null> {
  const local = getLocalArtistMbid(artistName);
  if (local) return local;
  const mbUrl = `https://musicbrainz.org/ws/2/artist/?query=artist:${encodeURIComponent(
    `"${artistName.replace(/"/g, '')}"`
  )}&limit=1&fmt=json`;
  const data = await fetchJsonWithHeaders(mbUrl);
  return data?.artists?.[0]?.id ? String(data.artists[0].id) : null;
}

function buildLocalSceneFallback(artistName: string): {
  similarArtists: SimilarArtistEntry[];
  topTags: TagWeight[];
} {
  try {
    const scorer = createSharedArtistScorer();
    const tags = scorer.getArtistGenres(artistName);
    const topTags: TagWeight[] = tags.slice(0, 12).map((t) => ({
      name: t.tag,
      count: Math.max(10, Math.min(100, Math.round(t.weight * 100))),
    }));
    const similarArtists: SimilarArtistEntry[] = [];
    const primaryGenre = tags[0]?.tag;
    if (primaryGenre) {
      const peers = scorer.getGenrePeers(primaryGenre, 0.35).slice(0, 20);
      for (const p of peers) {
        if (normalizeArtistKey(p.artistName) === normalizeArtistKey(artistName)) continue;
        similarArtists.push({
          name: p.artistName,
          match: Math.max(0.15, Math.min(0.95, p.sceneScore)),
        });
      }
    }
    return { similarArtists, topTags };
  } catch {
    return { similarArtists: [], topTags: [] };
  }
}

export async function resolveArtistAffinity(
  artistName: string,
  options: { offlineOnly?: boolean } = {}
): Promise<ArtistAffinityRecord> {
  const key = normalizeArtistKey(artistName);
  const cached = readCachedArtistAffinity(artistName);
  if (cached) return cached;

  const settings = getSettings();
  const lbToken = settings.listenbrainzToken?.trim() || '';
  const similarMap = new Map<string, SimilarArtistEntry>();
  const tagMap = new Map<string, number>();

  if (!options.offlineOnly && key) {
    try {
      const artistMbid = await resolveArtistMbid(artistName);
      if (artistMbid) {
        const lbHeaders: Record<string, string> = {};
        if (lbToken) {
          lbHeaders.Authorization = `Token ${lbToken}`;
        }

        const lbRadioUrl = `https://api.listenbrainz.org/1/lb-radio/artist/${encodeURIComponent(
          artistMbid
        )}?mode=easy&max_similar_artists=25&max_recordings_per_artist=2&pop_begin=0&pop_end=100`;
        const mbDetailUrl = `https://musicbrainz.org/ws/2/artist/${encodeURIComponent(
          artistMbid
        )}?inc=tags+genres+artist-rels&fmt=json`;

        const [lbData, mbData] = await Promise.all([
          fetchJsonWithHeaders(lbRadioUrl, lbHeaders),
          fetchJsonWithHeaders(mbDetailUrl),
        ]);

        // Extract ListenBrainz lb-radio artist similarity keys (map of artist_mbid -> recordings[])
        if (lbData && typeof lbData === 'object') {
          const entries = Object.values(lbData) as any[];
          let rankIdx = 0;
          for (const recList of entries) {
            if (!Array.isArray(recList) || recList.length === 0) continue;
            const first = recList[0] as {
              similar_artist_name?: string;
              similar_artist_mbid?: string;
              artist_name?: string;
              total_listen_count?: number;
            };
            const simName = (first.similar_artist_name || first.artist_name || '').trim();
            if (!simName || normalizeArtistKey(simName) === key) continue;
            const sk = normalizeArtistKey(simName);
            const score = Math.max(0.35, Math.min(0.96, 0.92 - rankIdx * 0.02));
            if (!similarMap.has(sk)) {
              similarMap.set(sk, {
                name: simName,
                match: score,
                mbid: first.similar_artist_mbid || undefined,
              });
              rankIdx++;
            }
          }
        }

        // Extract MusicBrainz genres, tags, and related artists
        for (const g of mbData?.genres || []) {
          const name = String(g?.name || '').trim().toLowerCase();
          if (name) {
            tagMap.set(name, Math.max(tagMap.get(name) || 0, Math.min(100, (Number(g.count) || 5) * 15)));
          }
        }
        for (const t of mbData?.tags || []) {
          const name = String(t?.name || '').trim().toLowerCase();
          if (name && name !== 'seen live') {
            tagMap.set(name, Math.max(tagMap.get(name) || 0, Math.min(100, (Number(t.count) || 3) * 12)));
          }
        }
        for (const rel of mbData?.relations || []) {
          const relArtist = rel?.artist;
          if (relArtist?.name) {
            const relName = String(relArtist.name).trim();
            const rk = normalizeArtistKey(relName);
            if (rk && rk !== key && !similarMap.has(rk)) {
              similarMap.set(rk, {
                name: relName,
                match: 0.65,
                mbid: relArtist.id ? String(relArtist.id) : undefined,
              });
            }
          }
        }
      }
    } catch (err) {
      logger.debug('INTEGRATIONS', `Affinity provider fallback for "${artistName}"`, {
        error: err instanceof Error ? err.message : String(err),
      }, undefined, 'listenbrainz');
    }
  }

  // Augment with local Genre Matrix scene priors when online returned sparse results
  if (similarMap.size < 6 || tagMap.size === 0) {
    const localFallback = buildLocalSceneFallback(artistName);
    for (const sim of localFallback.similarArtists) {
      const sk = normalizeArtistKey(sim.name);
      if (sk && !similarMap.has(sk)) similarMap.set(sk, sim);
    }
    for (const t of localFallback.topTags) {
      if (!tagMap.has(t.name)) tagMap.set(t.name, t.count);
    }
  }

  const similarArtists = Array.from(similarMap.values()).slice(0, 35);
  const topTags: TagWeight[] = Array.from(tagMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([name, count]) => ({ name, count }));

  const now = Date.now();
  if (!options.offlineOnly && (similarArtists.length > 0 || topTags.length > 0) && key) {
    writeCachedArtistAffinity({
      artistKey: key,
      artistName,
      similarArtists,
      topTags,
      updatedAt: now,
    });
  }

  return {
    artistKey: key,
    artistName,
    similarArtists,
    topTags,
    updatedAt: now,
    fromCache: false,
  };
}

export function readCachedTrackAffinity(
  track: Pick<TrackRow, 'mbid_recording' | 'artist' | 'title'>
): TrackAffinityRecord | null {
  const key = normalizeTrackKey(track);
  const db = getCacheDb();
  const row = db
    .prepare(
      'SELECT track_mbid_or_key, similar_tracks_json, updated_at FROM track_affinity_cache WHERE track_mbid_or_key = ?'
    )
    .get(key) as
    | {
        track_mbid_or_key: string;
        similar_tracks_json: string;
        updated_at: number;
      }
    | undefined;
  if (!row) return null;
  if (Date.now() - row.updated_at > CACHE_TTL_MS) return null;

  try {
    return {
      trackKey: row.track_mbid_or_key,
      similarTracks: JSON.parse(row.similar_tracks_json) as SimilarTrackEntry[],
      updatedAt: row.updated_at,
      fromCache: true,
    };
  } catch {
    return null;
  }
}

export async function resolveTrackAffinity(
  track: Pick<TrackRow, 'mbid_recording' | 'artist' | 'title'>,
  options: { offlineOnly?: boolean } = {}
): Promise<TrackAffinityRecord> {
  const key = normalizeTrackKey(track);
  const cached = readCachedTrackAffinity(track);
  if (cached) return cached;

  const similarTracks: SimilarTrackEntry[] = [];
  if (!options.offlineOnly && track.artist) {
    const artistAff = await resolveArtistAffinity(track.artist, options);
    const lbToken = getSettings().listenbrainzToken?.trim() || '';
    const artistMbid = await resolveArtistMbid(track.artist).catch(() => null);
    if (artistMbid) {
      const headers: Record<string, string> = {};
      if (lbToken) headers.Authorization = `Token ${lbToken}`;
      const lbData = await fetchJsonWithHeaders(
        `https://api.listenbrainz.org/1/lb-radio/artist/${encodeURIComponent(
          artistMbid
        )}?mode=easy&max_similar_artists=15&max_recordings_per_artist=2&pop_begin=0&pop_end=100`,
        headers
      );
      if (lbData && typeof lbData === 'object') {
        for (const recList of Object.values(lbData) as any[]) {
          if (!Array.isArray(recList)) continue;
          for (const rec of recList) {
            if (rec?.recording_name && rec?.similar_artist_name) {
              similarTracks.push({
                artist: String(rec.similar_artist_name),
                title: String(rec.recording_name),
                match: 0.72,
                mbid: rec.recording_mbid ? String(rec.recording_mbid) : undefined,
              });
            }
          }
        }
      }
    }
    if (similarTracks.length === 0 && artistAff.similarArtists.length > 0) {
      // Cache empty/local-backed marker only if online resolution succeeded cleanly
    }
  }

  const now = Date.now();
  if (similarTracks.length > 0) {
    getCacheDb()
      .prepare(
        `INSERT OR REPLACE INTO track_affinity_cache
           (track_mbid_or_key, similar_tracks_json, updated_at)
         VALUES (?, ?, ?)`
      )
      .run(key, JSON.stringify(similarTracks.slice(0, 40)), now);
  }

  return {
    trackKey: key,
    similarTracks: similarTracks.slice(0, 40),
    updatedAt: now,
    fromCache: false,
  };
}

export async function warmHop1Affinities(
  artistNames: string[],
  options: { offlineOnly?: boolean } = {}
): Promise<ArtistAffinityRecord[]> {
  const unique = Array.from(new Set(artistNames.filter(Boolean))).slice(0, 5);
  return await Promise.all(unique.map((name) => resolveArtistAffinity(name, options)));
}

const LB_RADIO_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export async function resolveListenBrainzRadio(
  seedTrack: Pick<TrackRow, 'artist' | 'mbid_artist' | 'title'>,
  mode: 'easy' | 'medium' | 'hard' = 'medium',
  options: { offlineOnly?: boolean; userToken?: string } = {}
): Promise<{
  artistScores: Record<string, number>;
  recordingScores: Record<string, number>;
  fromCache: boolean;
}> {
  const artistName = seedTrack.artist || '';
  const artistKey = normalizeArtistKey(artistName);
  const safeMode = mode === 'easy' || mode === 'hard' ? mode : 'medium';
  const cacheKey = `lb_radio:${safeMode}:${artistKey}`;
  const cacheDb = getCacheDb();

  if (artistKey) {
    try {
      const row = cacheDb
        .prepare('SELECT payload_json, updated_at FROM external_metadata_cache WHERE cache_key = ?')
        .get(cacheKey) as { payload_json: string; updated_at: number } | undefined;
      if (row && Date.now() - row.updated_at < LB_RADIO_CACHE_TTL_MS) {
        const parsed = JSON.parse(row.payload_json) as {
          artistScores?: Record<string, number>;
          recordingScores?: Record<string, number>;
        };
        return {
          artistScores: parsed.artistScores || {},
          recordingScores: parsed.recordingScores || {},
          fromCache: true,
        };
      }
    } catch {
      // ignore corrupt cache
    }
  }

  const artistScores: Record<string, number> = {};
  const recordingScores: Record<string, number> = {};

  if (!options.offlineOnly && artistName.trim()) {
    try {
      const mbid = (seedTrack.mbid_artist || '').trim() || (await resolveArtistMbid(artistName));
      if (mbid) {
        const token = (options.userToken || getSettings().listenbrainzToken || '').trim();
        const headers: Record<string, string> = {};
        if (token) headers.Authorization = `Token ${token}`;
        const url = `https://api.listenbrainz.org/1/lb-radio/artist/${encodeURIComponent(
          mbid
        )}?mode=${safeMode}&max_similar_artists=40&max_recordings_per_artist=4&pop_begin=0&pop_end=100`;
        const lbData = await fetchJsonWithHeaders(url, headers);
        if (lbData && typeof lbData === 'object') {
          const entries = Object.values(lbData) as any[];
          let rank = 0;
          for (const recList of entries) {
            if (!Array.isArray(recList) || recList.length === 0) continue;
            const artistBase = Math.max(0.3, Math.min(0.98, 0.96 - rank * 0.015));
            rank++;
            for (const rec of recList) {
              const simArtist = String(rec?.similar_artist_name || rec?.artist_name || '').trim();
              const ak = normalizeArtistKey(simArtist);
              if (ak && ak !== artistKey) {
                artistScores[ak] = Math.max(artistScores[ak] || 0, artistBase);
              }
              const recTitle = String(rec?.recording_name || '').trim().toLowerCase();
              if (ak && recTitle) {
                const tk = `${ak}::${recTitle}`;
                recordingScores[tk] = Math.max(recordingScores[tk] || 0, Math.min(1, artistBase + 0.04));
              }
              if (rec?.recording_mbid) {
                const mk = String(rec.recording_mbid).trim().toLowerCase();
                if (mk) recordingScores[`mbid:${mk}`] = Math.max(recordingScores[`mbid:${mk}`] || 0, Math.min(1, artistBase + 0.05));
              }
            }
          }
        }
      }
    } catch {
      // ignore network failure and fall through to local scene augmentation
    }
  }

  // Augment sparse/offline LB Radio results using cached artist affinity & local genre scene
  if (Object.keys(artistScores).length < 10 && artistName.trim()) {
    const aff = await resolveArtistAffinity(artistName, { offlineOnly: options.offlineOnly });
    const modeBias = safeMode === 'easy' ? 0.92 : safeMode === 'hard' ? 0.72 : 0.82;
    for (const sim of aff.similarArtists) {
      const ak = normalizeArtistKey(sim.name);
      if (ak && ak !== artistKey && !artistScores[ak]) {
        artistScores[ak] = Math.round(Math.max(0.25, Math.min(0.95, sim.match * modeBias)) * 1000) / 1000;
      }
    }
  }

  if (!options.offlineOnly && artistKey && Object.keys(artistScores).length > 0) {
    try {
      cacheDb
        .prepare(
          `INSERT OR REPLACE INTO external_metadata_cache (cache_key, source, payload_json, updated_at)
           VALUES (?, 'listenbrainz_radio', ?, ?)`
        )
        .run(cacheKey, JSON.stringify({ artistScores, recordingScores }), Date.now());
    } catch {
      // ignore cache write failure
    }
  }

  return { artistScores, recordingScores, fromCache: false };
}
