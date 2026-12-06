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
      const title = typeof raw.title === 'string' ? raw.title.trim() : undefined;
      const firstRelease =
        typeof raw['first-release-date'] === 'string' ? raw['first-release-date'] : '';
      const year = firstRelease ? parseInt(firstRelease.slice(0, 4), 10) || null : undefined;
      const mbid = typeof raw.id === 'string' ? raw.id : undefined;
      if (!title && !mbid) {
        logger.warn(
          'INTEGRATIONS',
          'MusicBrainz payload missing title and id',
          { providerId, mediaType, keys: Object.keys(raw).slice(0, 8) },
          undefined,
          'metadata_router'
        );
        return null;
      }
      return {
        ...(title ? { title } : {}),
        ...(year !== undefined ? { year } : {}),
        ...(mbid ? { externalIds: { mbid_recording: mbid } } : {}),
      };
    }

    if (providerId === 'listenbrainz') {
      const totalListenCount = Number(raw.total_listen_count ?? raw.listen_count ?? 0);
      const userCount = Number(raw.total_user_count ?? raw.unique_listeners ?? 0);
      if (!Number.isFinite(totalListenCount) && !Number.isFinite(userCount)) {
        logger.warn(
          'INTEGRATIONS',
          'ListenBrainz payload missing numeric listen metrics',
          { providerId, mediaType, keys: Object.keys(raw).slice(0, 8) },
          undefined,
          'metadata_router'
        );
        return null;
      }
      return {
        globalPlays: Math.max(0, Math.round(totalListenCount || 0)),
        popularityScore: Math.max(0, Math.round(userCount || 0)),
      };
    }

    if (providerId === 'lastfm') {
      const trackObj = (raw.track && typeof raw.track === 'object' ? raw.track : raw) as Record<string, unknown>;
      const title = typeof trackObj.name === 'string' ? trackObj.name.trim() : undefined;
      const playcount = Number(trackObj.playcount ?? trackObj.listeners ?? 0);
      const topTags = (trackObj.toptags as { tag?: Array<{ name?: string }> } | undefined)?.tag;
      const genre = Array.isArray(topTags) && typeof topTags[0]?.name === 'string' ? topTags[0].name : undefined;
      if (!title && !genre && !playcount) {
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
        ...(playcount > 0 ? { globalPlays: playcount } : {}),
      };
    }

    if (providerId === 'theaudiodb') {
      const title = typeof raw.strAlbum === 'string' ? raw.strAlbum : typeof raw.strTrack === 'string' ? raw.strTrack : undefined;
      const artist = typeof raw.strArtist === 'string' ? raw.strArtist : undefined;
      const genre = typeof raw.strGenre === 'string' ? raw.strGenre : undefined;
      const coverUrl = typeof raw.strAlbumThumb === 'string' ? raw.strAlbumThumb : typeof raw.strArtistThumb === 'string' ? raw.strArtistThumb : undefined;
      const year = raw.intYearReleased ? parseInt(String(raw.intYearReleased), 10) || null : undefined;
      if (!title && !artist && !coverUrl) {
        logger.warn(
          'INTEGRATIONS',
          'TheAudioDB payload missing strAlbum/strArtist/strAlbumThumb',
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
      };
    }

    if (providerId === 'lrclib') {
      const syncedLyrics = typeof raw.syncedLyrics === 'string' ? raw.syncedLyrics : undefined;
      const plainLyrics = typeof raw.plainLyrics === 'string' ? raw.plainLyrics : undefined;
      if (!syncedLyrics && !plainLyrics) {
        return null;
      }
      return {
        syncedLyrics: syncedLyrics || plainLyrics,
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
