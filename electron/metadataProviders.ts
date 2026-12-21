import { getCoreDb } from './db';
import { logger } from './logger';

export type MetadataDomain = 'music' | 'lyrics' | 'video' | 'books';

export interface MetadataProviderConfig {
  id: string;
  name: string;
  domain: MetadataDomain;
  enabled: boolean;
  priority: number;
  rateLimitMs: number;
  description: string;
}

export interface CanonicalMetadataPatch {
  title?: string;
  artist?: string;
  album?: string;
  year?: number | null;
  genre?: string;
  subgenre?: string;
  popularityScore?: number;
  globalPlays?: number;
  coverUrl?: string;
  syncedLyrics?: string;
  externalIds?: Record<string, string>;
  extraAttributesJson?: Record<string, unknown>;
}

const PROVIDERS_SETTINGS_KEY = 'metadata_providers_v1';

export const DEFAULT_METADATA_PROVIDERS: MetadataProviderConfig[] = [
  {
    id: 'musicbrainz',
    name: 'MusicBrainz',
    domain: 'music',
    enabled: true,
    priority: 1,
    rateLimitMs: 1100,
    description: 'Canonical recording/artist/release MBIDs, release years, and tags.',
  },
  {
    id: 'listenbrainz',
    name: 'ListenBrainz',
    domain: 'music',
    enabled: true,
    priority: 2,
    rateLimitMs: 350,
    description: 'Global listener counts and artist-relative popularity hydration.',
  },
  {
    id: 'lastfm',
    name: 'Last.fm',
    domain: 'music',
    enabled: true,
    priority: 3,
    rateLimitMs: 250,
    description: 'Community genre tags, playcounts, and artist similarity.',
  },
  {
    id: 'theaudiodb',
    name: 'TheAudioDB',
    domain: 'music',
    enabled: true,
    priority: 4,
    rateLimitMs: 500,
    description: 'Album/artist artwork, biographies, and genre/mood metadata.',
  },
  {
    id: 'coverartarchive',
    name: 'Cover Art Archive',
    domain: 'music',
    enabled: true,
    priority: 5,
    rateLimitMs: 500,
    description: 'High-resolution release cover art backed by MusicBrainz.',
  },
  {
    id: 'lrclib',
    name: 'LRCLIB',
    domain: 'lyrics',
    enabled: true,
    priority: 1,
    rateLimitMs: 300,
    description: 'Synchronized .LRC karaoke lyrics and plain lyrics.',
  },
  {
    id: 'tmdb',
    name: 'TMDB',
    domain: 'video',
    enabled: true,
    priority: 1,
    rateLimitMs: 250,
    description: 'Movie & TV show posters, overviews, and release years.',
  },
  {
    id: 'openlibrary',
    name: 'Audnexus / OpenLibrary',
    domain: 'books',
    enabled: true,
    priority: 1,
    rateLimitMs: 400,
    description: 'Book & audiobook covers, authors, and publication years.',
  },
];

/**
 * Loads the admin-configurable metadata provider registry from `core.sqlite` settings,
 * merged with `DEFAULT_METADATA_PROVIDERS` and sorted by ascending `priority`.
 *
 * @calledBy electron/rpcHandlers.ts (`metadata:getProviders`), electron/indexer.ts, saveMetadataProviders, getEnabledProvidersForDomain
 * @calls getCoreDb
 */
export function getMetadataProviders(): MetadataProviderConfig[] {
  try {
    const db = getCoreDb();
    const row = db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get(PROVIDERS_SETTINGS_KEY) as { value: string } | undefined;
    if (!row?.value) return DEFAULT_METADATA_PROVIDERS.map((p) => ({ ...p }));
    const parsed = JSON.parse(row.value);
    if (!Array.isArray(parsed)) return DEFAULT_METADATA_PROVIDERS.map((p) => ({ ...p }));
    const byId = new Map<string, Partial<MetadataProviderConfig>>();
    for (const item of parsed) {
      if (item && typeof item.id === 'string') {
        byId.set(item.id, item);
      }
    }
    return DEFAULT_METADATA_PROVIDERS.map((def) => {
      const saved = byId.get(def.id);
      return {
        ...def,
        enabled: saved?.enabled !== undefined ? Boolean(saved.enabled) : def.enabled,
        priority:
          typeof saved?.priority === 'number' && Number.isFinite(saved.priority)
            ? saved.priority
            : def.priority,
      };
    }).sort((a, b) => a.priority - b.priority);
  } catch {
    return DEFAULT_METADATA_PROVIDERS.map((p) => ({ ...p }));
  }
}

/**
 * Returns enabled metadata providers for a specific domain, ordered by ascending priority.
 *
 * @calledBy electron/indexer.ts
 * @calls getMetadataProviders
 */
export function getEnabledProvidersForDomain(domain: MetadataDomain): MetadataProviderConfig[] {
  return getMetadataProviders().filter((p) => p.domain === domain && p.enabled);
}

/**
 * Persists enabled/priority overrides for metadata providers into `core.sqlite` settings.
 *
 * @calledBy electron/rpcHandlers.ts (`metadata:saveProviders`)
 * @calls getMetadataProviders, getCoreDb, logger.info
 */
export function saveMetadataProviders(
  providers: Array<Partial<MetadataProviderConfig> & { id: string }>
): MetadataProviderConfig[] {
  const current = getMetadataProviders();
  const patchMap = new Map(providers.map((p) => [p.id, p]));
  const merged = current
    .map((cur) => {
      const p = patchMap.get(cur.id);
      if (!p) return cur;
      return {
        ...cur,
        enabled: p.enabled !== undefined ? Boolean(p.enabled) : cur.enabled,
        priority:
          typeof p.priority === 'number' && Number.isFinite(p.priority)
            ? Math.max(1, Math.round(p.priority))
            : cur.priority,
      };
    })
    .sort((a, b) => a.priority - b.priority);

  const db = getCoreDb();
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(PROVIDERS_SETTINGS_KEY, JSON.stringify(merged));

  logger.info(
    'INTEGRATIONS',
    'Updated metadata provider registry',
    { count: merged.length, enabled: merged.filter((p) => p.enabled).map((p) => p.id) },
    undefined,
    'metadata_router'
  );
  return merged;
}

/**
 * Normalizes heterogeneous external metadata provider payloads into RetroTunes'
 * canonical `CanonicalMetadataPatch`. Safely isolates incompatible schemas and
 * logs a structured `INTEGRATIONS [metadata_router]` warning without stalling hydration.
 *
 * @calledBy electron/indexer.ts (`routeProviderPayload`)
 * @calls logger.warn
 */
export function normalizeProviderPayload(
  providerId: string,
  mediaType: MetadataDomain,
  rawPayload: unknown
): CanonicalMetadataPatch | null {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    logger.warn(
      'INTEGRATIONS',
      `Skipped incompatible payload from provider "${providerId}"`,
      { providerId, mediaType, reason: 'Payload is not a JSON object' },
      undefined,
      'metadata_router'
    );
    return null;
  }

  const raw = rawPayload as Record<string, unknown>;

  try {
    if (providerId === 'musicbrainz') {
      const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : undefined;
      const artist = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : undefined;
      const firstRelease =
        typeof raw['first-release-date'] === 'string' ? raw['first-release-date'] : '';
      const year = firstRelease ? parseInt(firstRelease.slice(0, 4), 10) || null : undefined;
      const mbid = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : undefined;
      if (!title && !artist && !mbid) {
        logger.warn(
          'INTEGRATIONS',
          'MusicBrainz payload missing title, name, and id',
          { providerId, mediaType, keys: Object.keys(raw).slice(0, 8) },
          undefined,
          'metadata_router'
        );
        return null;
      }
      const externalIds: Record<string, string> = {};
      if (mbid) {
        if (title || !artist) {
          externalIds.mbid_recording = mbid;
        }
        if (artist && !title) {
          externalIds.mbid_artist = mbid;
        }
      }
      return {
        ...(title ? { title } : {}),
        ...(artist ? { artist } : {}),
        ...(year !== undefined ? { year } : {}),
        ...(Object.keys(externalIds).length > 0 ? { externalIds } : {}),
      };
    }

    if (providerId === 'lidarr') {
      const artist =
        typeof raw.artistName === 'string' && raw.artistName.trim()
          ? raw.artistName.trim()
          : undefined;
      const title =
        typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : undefined;
      const releaseDate = typeof raw.releaseDate === 'string' ? raw.releaseDate : '';
      const year = releaseDate ? parseInt(releaseDate.slice(0, 4), 10) || null : undefined;
      const foreignArtistId =
        typeof raw.foreignArtistId === 'string' && raw.foreignArtistId.trim()
          ? raw.foreignArtistId.trim()
          : undefined;
      const foreignAlbumId =
        typeof raw.foreignAlbumId === 'string' && raw.foreignAlbumId.trim()
          ? raw.foreignAlbumId.trim()
          : undefined;
      const lidarrId =
        typeof raw.id === 'number' && Number.isFinite(raw.id)
          ? String(raw.id)
          : typeof raw.id === 'string' && raw.id.trim()
          ? raw.id.trim()
          : undefined;

      const externalIds: Record<string, string> = {};
      if (foreignArtistId) externalIds.mbid_artist = foreignArtistId;
      if (foreignAlbumId) externalIds.mbid_release_group = foreignAlbumId;
      if (lidarrId) externalIds.lidarr_id = lidarrId;

      if (!artist && !title && Object.keys(externalIds).length === 0) {
        logger.warn(
          'INTEGRATIONS',
          'Lidarr payload missing artistName/title and MusicBrainz foreign IDs',
          { providerId, mediaType, keys: Object.keys(raw).slice(0, 8) },
          undefined,
          'metadata_router'
        );
        return null;
      }
      return {
        ...(artist ? { artist } : {}),
        ...(title ? { title } : {}),
        ...(year !== undefined ? { year } : {}),
        ...(Object.keys(externalIds).length > 0 ? { externalIds } : {}),
      };
    }

    if (providerId === 'listenbrainz') {
      const rawListen = raw.total_listen_count !== undefined ? raw.total_listen_count : raw.listen_count;
      const rawUsers = raw.total_user_count !== undefined ? raw.total_user_count : raw.unique_listeners;
      const mbid =
        typeof raw.recording_mbid === 'string' && raw.recording_mbid.trim()
          ? raw.recording_mbid.trim()
          : undefined;
      const title =
        typeof raw.recording_name === 'string' && raw.recording_name.trim()
          ? raw.recording_name.trim()
          : undefined;

      const listenInvalid =
        rawListen !== undefined &&
        rawListen !== null &&
        (typeof rawListen === 'boolean' || !Number.isFinite(Number(rawListen)));
      const usersInvalid =
        rawUsers !== undefined &&
        rawUsers !== null &&
        (typeof rawUsers === 'boolean' || !Number.isFinite(Number(rawUsers)));

      if (listenInvalid || usersInvalid) {
        logger.warn(
          'INTEGRATIONS',
          'ListenBrainz payload contains non-numeric listen metrics',
          { providerId, mediaType, keys: Object.keys(raw).slice(0, 8) },
          undefined,
          'metadata_router'
        );
        return null;
      }

      const hasListen = rawListen !== undefined && rawListen !== null;
      const hasUsers = rawUsers !== undefined && rawUsers !== null;

      if (!hasListen && !hasUsers && !mbid) {
        logger.warn(
          'INTEGRATIONS',
          'ListenBrainz payload missing numeric listen metrics and recording_mbid',
          { providerId, mediaType, keys: Object.keys(raw).slice(0, 8) },
          undefined,
          'metadata_router'
        );
        return null;
      }

      return {
        ...(title ? { title } : {}),
        ...(hasListen ? { globalPlays: Math.max(0, Math.round(Number(rawListen))) } : {}),
        ...(hasUsers ? { popularityScore: Math.max(0, Math.round(Number(rawUsers))) } : {}),
        ...(mbid ? { externalIds: { mbid_recording: mbid } } : {}),
      };
    }

    if (providerId === 'lastfm') {
      if (raw.error !== undefined) {
        logger.warn(
          'INTEGRATIONS',
          'Last.fm payload returned API error object',
          { providerId, mediaType, errorCode: raw.error, message: raw.message },
          undefined,
          'metadata_router'
        );
        return null;
      }
      const trackObj = (raw.track && typeof raw.track === 'object' ? raw.track : raw) as Record<string, unknown>;
      const title = typeof trackObj.name === 'string' && trackObj.name.trim() ? trackObj.name.trim() : undefined;
      const rawPlaycount = trackObj.playcount;
      const rawListeners = trackObj.listeners;
      const parsedPlaycount =
        rawPlaycount !== undefined && rawPlaycount !== null && rawPlaycount !== ''
          ? Number(rawPlaycount)
          : NaN;
      const parsedListeners =
        rawListeners !== undefined && rawListeners !== null && rawListeners !== ''
          ? Number(rawListeners)
          : NaN;
      const hasPlaycount = Number.isFinite(parsedPlaycount) && parsedPlaycount >= 0;
      const hasListeners = Number.isFinite(parsedListeners) && parsedListeners >= 0;
      const topTags = (trackObj.toptags as { tag?: Array<{ name?: string }> } | undefined)?.tag;
      const genre = Array.isArray(topTags) && typeof topTags[0]?.name === 'string' ? topTags[0].name : undefined;
      if (!title && !genre && !hasPlaycount && !hasListeners) {
        logger.warn(
          'INTEGRATIONS',
          'Last.fm payload missing recognizable track/tag fields',
          { providerId, mediaType, keys: Object.keys(raw).slice(0, 8) },
          undefined,
          'metadata_router'
        );
        return null;
      }
      return {
        ...(title ? { title } : {}),
        ...(genre ? { genre } : {}),
        ...(hasPlaycount ? { globalPlays: Math.floor(parsedPlaycount) } : {}),
        ...(hasListeners ? { popularityScore: Math.floor(parsedListeners) } : {}),
      };
    }

    if (providerId === 'theaudiodb') {
      const title =
        typeof raw.strTrack === 'string' && raw.strTrack.trim()
          ? raw.strTrack.trim()
          : typeof raw.strAlbum === 'string' && raw.strAlbum.trim()
          ? raw.strAlbum.trim()
          : undefined;
      const artist = typeof raw.strArtist === 'string' && raw.strArtist.trim() ? raw.strArtist.trim() : undefined;
      const genre = typeof raw.strGenre === 'string' && raw.strGenre.trim() ? raw.strGenre.trim() : undefined;
      const coverUrl =
        typeof raw.strAlbumThumb === 'string' && raw.strAlbumThumb.trim()
          ? raw.strAlbumThumb.trim()
          : typeof raw.strArtistThumb === 'string' && raw.strArtistThumb.trim()
          ? raw.strArtistThumb.trim()
          : undefined;
      const year = raw.intYearReleased ? parseInt(String(raw.intYearReleased), 10) || null : undefined;
      const rawPlays =
        raw.intTotalPlays !== undefined && raw.intTotalPlays !== null && raw.intTotalPlays !== ''
          ? Number(raw.intTotalPlays)
          : NaN;
      const rawListeners =
        raw.intTotalListeners !== undefined && raw.intTotalListeners !== null && raw.intTotalListeners !== ''
          ? Number(raw.intTotalListeners)
          : NaN;
      const hasPlays = Number.isFinite(rawPlays) && rawPlays >= 0;
      const hasListeners = Number.isFinite(rawListeners) && rawListeners >= 0;
      const externalIds: Record<string, string> = {};
      if (typeof raw.idTrack === 'string' && raw.idTrack.trim()) externalIds.theaudiodb_track = raw.idTrack.trim();
      if (typeof raw.idArtist === 'string' && raw.idArtist.trim()) externalIds.theaudiodb_artist = raw.idArtist.trim();
      if (typeof raw.idAlbum === 'string' && raw.idAlbum.trim()) externalIds.theaudiodb_album = raw.idAlbum.trim();

      if (!title && !artist && !coverUrl && !hasPlays && !hasListeners) {
        logger.warn(
          'INTEGRATIONS',
          'TheAudioDB payload missing strTrack/strAlbum/strArtist/strAlbumThumb/play metrics',
          { providerId, mediaType, keys: Object.keys(raw).slice(0, 8) },
          undefined,
          'metadata_router'
        );
        return null;
      }
      return {
        ...(title ? { title } : {}),
        ...(artist ? { artist } : {}),
        ...(genre ? { genre } : {}),
        ...(coverUrl ? { coverUrl } : {}),
        ...(year !== undefined ? { year } : {}),
        ...(hasPlays ? { globalPlays: Math.floor(rawPlays) } : {}),
        ...(hasListeners ? { popularityScore: Math.floor(rawListeners) } : {}),
        ...(Object.keys(externalIds).length > 0 ? { externalIds } : {}),
      };
    }

    if (providerId === 'lrclib') {
      const syncedLyrics =
        typeof raw.syncedLyrics === 'string' && raw.syncedLyrics.trim() ? raw.syncedLyrics.trim() : undefined;
      const plainLyrics =
        typeof raw.plainLyrics === 'string' && raw.plainLyrics.trim() ? raw.plainLyrics.trim() : undefined;
      if (!syncedLyrics && !plainLyrics) {
        const recognizedEmpty =
          raw.instrumental === true ||
          typeof raw.trackName === 'string' ||
          typeof raw.id === 'number';
        if (!recognizedEmpty) {
          logger.warn(
            'INTEGRATIONS',
            'LRCLIB payload missing syncedLyrics/plainLyrics and recognizable schema fields',
            { providerId, mediaType, keys: Object.keys(raw).slice(0, 8) },
            undefined,
            'metadata_router'
          );
        }
        return null;
      }
      return {
        syncedLyrics: syncedLyrics || plainLyrics,
        extraAttributesJson: { synced: Boolean(syncedLyrics) },
      };
    }

    if (providerId === 'tmdb') {
      const title = typeof raw.title === 'string' ? raw.title : typeof raw.name === 'string' ? raw.name : undefined;
      const posterPath = typeof raw.poster_path === 'string' ? `https://image.tmdb.org/t/p/w500${raw.poster_path}` : undefined;
      const rel = typeof raw.release_date === 'string' ? raw.release_date : typeof raw.first_air_date === 'string' ? raw.first_air_date : '';
      const year = rel ? parseInt(rel.slice(0, 4), 10) || null : undefined;
      if (!title && !posterPath) {
        logger.warn(
          'INTEGRATIONS',
          'TMDB payload missing title/poster_path',
          { providerId, mediaType, keys: Object.keys(raw).slice(0, 8) },
          undefined,
          'metadata_router'
        );
        return null;
      }
      return {
        ...(title ? { title } : {}),
        ...(posterPath ? { coverUrl: posterPath } : {}),
        ...(year !== undefined ? { year } : {}),
      };
    }

    if (providerId === 'tvmaze') {
      const title = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : undefined;
      const imageObj = raw.image && typeof raw.image === 'object' ? (raw.image as Record<string, unknown>) : null;
      const coverUrl =
        typeof imageObj?.medium === 'string' && imageObj.medium.trim()
          ? imageObj.medium.trim()
          : typeof imageObj?.original === 'string' && imageObj.original.trim()
          ? imageObj.original.trim()
          : undefined;
      const premiered = typeof raw.premiered === 'string' ? raw.premiered : '';
      const year = premiered ? parseInt(premiered.slice(0, 4), 10) || null : undefined;
      if (!title && !coverUrl) {
        logger.warn(
          'INTEGRATIONS',
          'TVMaze payload missing name/image',
          { providerId, mediaType, keys: Object.keys(raw).slice(0, 8) },
          undefined,
          'metadata_router'
        );
        return null;
      }
      return {
        ...(title ? { title } : {}),
        ...(coverUrl ? { coverUrl } : {}),
        ...(year !== undefined ? { year } : {}),
      };
    }

    if (providerId === 'imdb') {
      const title = typeof raw.l === 'string' && raw.l.trim() ? raw.l.trim() : undefined;
      const imageObj = raw.i && typeof raw.i === 'object' ? (raw.i as Record<string, unknown>) : null;
      const coverUrl =
        typeof imageObj?.imageUrl === 'string' && imageObj.imageUrl.trim()
          ? imageObj.imageUrl.trim()
          : undefined;
      const year = typeof raw.y === 'number' && Number.isFinite(raw.y) ? Math.round(raw.y) : undefined;
      if (!title && !coverUrl) {
        logger.warn(
          'INTEGRATIONS',
          'IMDb suggestion payload missing title/imageUrl',
          { providerId, mediaType, keys: Object.keys(raw).slice(0, 8) },
          undefined,
          'metadata_router'
        );
        return null;
      }
      return {
        ...(title ? { title } : {}),
        ...(coverUrl ? { coverUrl } : {}),
        ...(year !== undefined ? { year } : {}),
      };
    }

    if (providerId === 'openlibrary') {
      const title = typeof raw.title === 'string' ? raw.title : undefined;
      if (!title) {
        logger.warn(
          'INTEGRATIONS',
          'OpenLibrary payload missing title',
          { providerId, mediaType, keys: Object.keys(raw).slice(0, 8) },
          undefined,
          'metadata_router'
        );
        return null;
      }
      return { title };
    }

    logger.warn(
      'INTEGRATIONS',
      `Unknown metadata provider "${providerId}"`,
      { providerId, mediaType },
      undefined,
      'metadata_router'
    );
    return null;
  } catch (err) {
    logger.warn(
      'INTEGRATIONS',
      `Metadata normalization error for "${providerId}"`,
      { providerId, mediaType, error: err instanceof Error ? err.message : String(err) },
      undefined,
      'metadata_router'
    );
    return null;
  }
}
