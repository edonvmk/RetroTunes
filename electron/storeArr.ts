import { emitPendingApprovalsUpdate, getCoreDb, getStoreDb, getVideoDb } from './db';
import { AppSettings, getSettings } from './settings';
import { getAuthState } from './authOidc';
import { CallerContext, ForbiddenError, getCallerContext } from './auth/callerContext';
import { getUserById, resolvePersonalListenBrainzCredentials } from './auth/rbac';
import { logger } from './logger';
import {
  getStoreConfiguratorState,
  resolveCallerStoreRoleKey,
  checkUserStoreQuota,
  resolveOrCreateServarrTagIds,
} from './servarrEngine';

export type StoreMediaType = 'album' | 'movie' | 'series' | 'audiobook' | 'book';

export interface StoreServiceAvailability {
  music: boolean;
  movies: boolean;
  series: boolean;
  audiobooks: boolean;
  books: boolean;
  gateway: boolean;
}

export interface StoreCatalogItem {
  id: string;
  mediaType: StoreMediaType;
  title: string;
  subtitle: string;
  year: number | null;
  genre: string;
  overview: string;
  posterUrl: string | null;
  foreignId: string;
  artistMbid?: string;
  reasonBadge?: string; // e.g. "Because you listen to Agnostic Front" or "#1 Top Album"
  monitored?: boolean;
  alreadyInLibrary?: boolean;
  rawPayload?: Record<string, unknown>;
}

export interface StoreHomeData {
  availableStores: StoreServiceAvailability;
  featuredBanners: StoreCatalogItem[];
  recommendedForYou: StoreCatalogItem[];
  recommendationBasis: string[];
  topAlbums: StoreCatalogItem[];
  topMovies: StoreCatalogItem[];
  topSeries: StoreCatalogItem[];
  topAudiobooks: StoreCatalogItem[];
  topBooks: StoreCatalogItem[];
}

export interface ArrQueueItem {
  id: string;
  service: 'lidarr' | 'radarr' | 'sonarr' | 'chaptarr' | 'audiobookshelf';
  title: string;
  status: string;
  sizeBytes: number;
  sizeLeftBytes: number;
  progressPercent: number;
  timeleft: string;
  estimatedCompletionTime: string | null;
  downloadClient: string;
  protocol: string;
  quality: string;
}

export function getAvailableStores(
  settings: AppSettings = getSettings(),
  caller: CallerContext = getCallerContext()
): StoreServiceAvailability {
  const gateway = Boolean(
    settings.authMode === 'authentik' && (settings.homelabGatewayUrl || '').trim()
  );
  const musicConfigured = Boolean(
    ((settings.lidarrUrl || '').trim() && (settings.lidarrApiKey || '').trim()) || gateway
  );
  const moviesConfigured = Boolean(
    ((settings.radarrUrl || '').trim() && (settings.radarrApiKey || '').trim()) || gateway
  );
  const seriesConfigured = Boolean(
    ((settings.sonarrUrl || '').trim() && (settings.sonarrApiKey || '').trim()) || gateway
  );
  const audiobooksConfigured = Boolean(
    ((settings.audiobookshelfUrl || '').trim() && (settings.audiobookshelfToken || '').trim()) ||
      gateway
  );
  const booksConfigured = Boolean(
    ((settings.chaptarrUrl || '').trim() && (settings.chaptarrApiKey || '').trim()) || gateway
  );

  const allow = (permVal: number) => caller.isSuperAdmin || permVal >= 1;

  return {
    music: musicConfigured && allow(caller.permissions.libMusic),
    movies: moviesConfigured && allow(caller.permissions.libMovies),
    series: seriesConfigured && allow(caller.permissions.libTvShows),
    audiobooks: audiobooksConfigured && allow(caller.permissions.libAudiobooks),
    books: booksConfigured && allow(caller.permissions.libBooks),
    gateway,
  };
}

function checkIfBookInLocalDb(title: string, author?: string): boolean {
  try {
    const db = getVideoDb();
    if (author && author.trim()) {
      const row = db
        .prepare(
          'SELECT id FROM books WHERE LOWER(title) = LOWER(?) AND LOWER(author) = LOWER(?) LIMIT 1'
        )
        .get(title, author);
      if (row) return true;
    }
    const row = db
      .prepare('SELECT id FROM books WHERE LOWER(title) = LOWER(?) LIMIT 1')
      .get(title);
    return Boolean(row);
  } catch {
    return false;
  }
}

function checkIfAudiobookInLocalDb(title: string, author?: string): boolean {
  try {
    const db = getVideoDb();
    if (author && author.trim()) {
      const row = db
        .prepare(
          'SELECT id FROM audiobooks WHERE LOWER(title) = LOWER(?) AND LOWER(author) = LOWER(?) LIMIT 1'
        )
        .get(title, author);
      if (row) return true;
    }
    const row = db
      .prepare('SELECT id FROM audiobooks WHERE LOWER(title) = LOWER(?) LIMIT 1')
      .get(title);
    return Boolean(row);
  } catch {
    return false;
  }
}

function checkIfAlbumInLocalDb(artist: string, album: string): boolean {
  try {
    const db = getCoreDb();
    const row = db
      .prepare('SELECT id FROM tracks WHERE LOWER(artist) = LOWER(?) AND LOWER(album) = LOWER(?) LIMIT 1')
      .get(artist, album);
    return Boolean(row);
  } catch {
    return false;
  }
}

async function fetchTopAlbumsCatalog(limit = 18, genreId?: number): Promise<StoreCatalogItem[]> {
  try {
    const chartId = genreId || 0;
    const url = `https://api.deezer.com/chart/${chartId}/albums?limit=${limit}`;
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      data?: {
        id: number;
        title?: string;
        cover_big?: string;
        cover_medium?: string;
        artist?: { name?: string };
        record_type?: string;
      }[];
    };

    const entries = data.data || [];
    return entries.map((e, idx) => {
      const title = e.title || 'Unknown Album';
      const artist = e.artist?.name || 'Unknown Artist';
      const hiRes = e.cover_big || e.cover_medium || null;
      const genre = e.record_type ? e.record_type.toUpperCase() : 'Music';

      return {
        id: `dz-alb-${e.id || idx}`,
        mediaType: 'album',
        title,
        subtitle: artist,
        year: null,
        genre,
        overview: `${genre} • Trending Release`,
        posterUrl: hiRes,
        foreignId: '',
        reasonBadge: idx < 3 ? `#${idx + 1} Chart` : undefined,
        alreadyInLibrary: checkIfAlbumInLocalDb(artist, title),
      };
    });
  } catch {
    return [];
  }
}

const CURATED_TOP_MOVIES = [
  'Dune Part Two',
  'Oppenheimer',
  'Deadpool & Wolverine',
  'Gladiator II',
  'Alien Romulus',
  'The Batman',
  'Furiosa',
  'Civil War',
  'Blade Runner 2049',
  'Interstellar',
  'Spider-Man Across the Spider-Verse',
  'Everything Everywhere All at Once',
  'Top Gun Maverick',
  'The Substance',
  'Nosferatu',
  'Mad Max Fury Road',
];

async function searchImdbMovies(query: string, limit = 16): Promise<StoreCatalogItem[]> {
  try {
    const clean = query.trim();
    if (!clean) return [];
    const firstChar = (clean[0] || 'a').toLowerCase().replace(/[^a-z0-9]/, 'a');
    const res = await fetch(
      `https://v3.sg.media-imdb.com/suggestion/${firstChar}/${encodeURIComponent(clean)}.json`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      d?: {
        id: string;
        l?: string;
        y?: number;
        q?: string;
        qid?: string;
        s?: string;
        i?: { imageUrl?: string };
      }[];
    };
    const items = (data.d || []).filter(
      (x) => !x.qid || x.qid === 'movie' || x.q === 'feature' || x.q === 'TV movie'
    );
    return items.slice(0, limit).map((m) => ({
      id: `imdb-mov-${m.id}`,
      mediaType: 'movie',
      title: m.l || 'Unknown Movie',
      subtitle: m.s || 'Feature Film',
      year: m.y || null,
      genre: 'Feature Film',
      overview: m.s ? `Starring ${m.s}` : 'Feature Film',
      posterUrl: m.i?.imageUrl || null,
      foreignId: '',
    }));
  } catch {
    return [];
  }
}

async function fetchTopMoviesCatalog(limit = 16): Promise<StoreCatalogItem[]> {
  try {
    const seeds = CURATED_TOP_MOVIES.slice(0, limit);
    const results = await Promise.all(
      seeds.map(async (title, idx) => {
        const found = await searchImdbMovies(title, 1);
        const item = found[0];
        if (!item) return null;
        return {
          ...item,
          reasonBadge: idx < 3 ? `#${idx + 1} Box Office` : undefined,
        } as StoreCatalogItem;
      })
    );
    return results.filter((x): x is StoreCatalogItem => x !== null);
  } catch {
    return [];
  }
}

async function fetchPopularSeries(limit = 16): Promise<StoreCatalogItem[]> {
  try {
    const res = await fetch('https://api.tvmaze.com/shows?page=0', {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return [];
    const shows = (await res.json()) as {
      id: number;
      name: string;
      premiered?: string;
      genres?: string[];
      summary?: string;
      rating?: { average?: number };
      network?: { name?: string };
      image?: { medium?: string; original?: string };
      externals?: { thetvdb?: number };
      weight?: number;
    }[];

    return shows
      .sort((a, b) => (b.weight || 0) - (a.weight || 0))
      .slice(0, limit)
      .map((s) => ({
        id: `tvmaze-${s.id}`,
        mediaType: 'series',
        title: s.name,
        subtitle: s.network?.name || (s.rating?.average ? `★ ${s.rating.average}/10` : 'TV Series'),
        year: s.premiered ? parseInt(s.premiered.slice(0, 4), 10) || null : null,
        genre: s.genres?.[0] || 'Drama',
        overview: (s.summary || '').replace(/<[^>]+>/g, ''),
        posterUrl: s.image?.medium || s.image?.original || null,
        foreignId: s.externals?.thetvdb ? String(s.externals.thetvdb) : '',
        reasonBadge: s.rating?.average && s.rating.average >= 8.5 ? `★ ${s.rating.average}` : undefined,
      }));
  } catch {
    return [];
  }
}

async function fetchAudiobookshelfLibraryTitles(settings: AppSettings): Promise<Set<string>> {
  const titles = new Set<string>();
  const base = (settings.audiobookshelfUrl || '').replace(/\/+$/, '');
  const token = (settings.audiobookshelfToken || '').trim();
  if (!base || !token) return titles;
  try {
    const libRes = await fetch(`${base}/api/libraries`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
    if (!libRes.ok) return titles;
    const libJson = (await libRes.json()) as { libraries?: { id: string; mediaType?: string }[] };
    const bookLibs = (libJson.libraries || []).filter((l) => !l.mediaType || l.mediaType === 'book');
    const targetLib = bookLibs[0] || libJson.libraries?.[0];
    if (!targetLib) return titles;
    const itemsRes = await fetch(
      `${base}/api/libraries/${encodeURIComponent(targetLib.id)}/items?limit=250&minified=1`,
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } }
    );
    if (!itemsRes.ok) return titles;
    const itemsJson = (await itemsRes.json()) as {
      results?: { media?: { metadata?: { title?: string } } }[];
    };
    for (const r of itemsJson.results || []) {
      const t = r.media?.metadata?.title?.trim().toLowerCase();
      if (t) titles.add(t);
    }
  } catch {
    // ignore ABS unreachable during catalog check
  }
  return titles;
}

async function fetchTopAudiobooksCatalog(
  settings: AppSettings,
  limit = 16
): Promise<StoreCatalogItem[]> {
  const absTitles = await fetchAudiobookshelfLibraryTitles(settings);
  try {
    const res = await fetch(
      `https://itunes.apple.com/search?media=audiobook&term=bestseller&limit=${limit}`,
      { headers: { Accept: 'application/json' } }
    );
    if (res.ok) {
      const data = (await res.json()) as {
        results?: {
          collectionId?: number;
          collectionName?: string;
          artistName?: string;
          releaseDate?: string;
          primaryGenreName?: string;
          description?: string;
          artworkUrl100?: string;
        }[];
      };
      const items = (data.results || [])
        .filter((r) => Boolean(r.collectionName))
        .slice(0, limit)
        .map((r, idx): StoreCatalogItem => {
          const title = String(r.collectionName || 'Unknown Audiobook');
          const author = String(r.artistName || 'Unknown Author');
          const poster = r.artworkUrl100
            ? r.artworkUrl100.replace('100x100bb', '600x600bb')
            : null;
          return {
            id: `ab-it-${r.collectionId || idx}`,
            mediaType: 'audiobook',
            title,
            subtitle: author,
            year: r.releaseDate ? parseInt(r.releaseDate.slice(0, 4), 10) || null : null,
            genre: r.primaryGenreName || 'Audiobook',
            overview: (r.description || '').replace(/<[^>]+>/g, '').slice(0, 320),
            posterUrl: poster,
            foreignId: r.collectionId ? String(r.collectionId) : '',
            reasonBadge: idx < 3 ? `#${idx + 1} Audiobook` : undefined,
            alreadyInLibrary:
              absTitles.has(title.toLowerCase()) || checkIfAudiobookInLocalDb(title, author),
          };
        });
      if (items.length > 0) return items;
    }
  } catch {
    // fall through to direct ABS library listing
  }

  // Fallback: show recent items directly from Audiobookshelf library
  const base = (settings.audiobookshelfUrl || '').replace(/\/+$/, '');
  const token = (settings.audiobookshelfToken || '').trim();
  if (!base || !token) return [];
  try {
    const libRes = await fetch(`${base}/api/libraries`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
    if (!libRes.ok) return [];
    const libJson = (await libRes.json()) as { libraries?: { id: string; mediaType?: string }[] };
    const targetLib =
      (libJson.libraries || []).find((l) => !l.mediaType || l.mediaType === 'book') ||
      libJson.libraries?.[0];
    if (!targetLib) return [];
    const itemsRes = await fetch(
      `${base}/api/libraries/${encodeURIComponent(targetLib.id)}/items?limit=${limit}&sort=addedAt&desc=1`,
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } }
    );
    if (!itemsRes.ok) return [];
    const itemsJson = (await itemsRes.json()) as {
      results?: {
        id: string;
        media?: {
          metadata?: {
            title?: string;
            authorName?: string;
            narratorName?: string;
            publishedYear?: string;
            genres?: string[];
            description?: string;
          };
        };
      }[];
    };
    return (itemsJson.results || []).map((item): StoreCatalogItem => {
      const md = item.media?.metadata || {};
      const title = md.title || 'Untitled Audiobook';
      const author = md.authorName || md.narratorName || 'Audiobookshelf';
      return {
        id: `abs-${item.id}`,
        mediaType: 'audiobook',
        title,
        subtitle: author,
        year: md.publishedYear ? parseInt(md.publishedYear, 10) || null : null,
        genre: md.genres?.[0] || 'Audiobook',
        overview: (md.description || '').replace(/<[^>]+>/g, '').slice(0, 320),
        posterUrl: `${base}/api/items/${encodeURIComponent(item.id)}/cover`,
        foreignId: item.id,
        alreadyInLibrary: true,
      };
    });
  } catch {
    return [];
  }
}

async function searchAudiobooksCatalog(
  settings: AppSettings,
  query: string
): Promise<StoreCatalogItem[]> {
  const trimmed = query.trim();
  if (!trimmed) return fetchTopAudiobooksCatalog(settings, 16);

  const absTitles = await fetchAudiobookshelfLibraryTitles(settings);
  const base = (settings.audiobookshelfUrl || '').replace(/\/+$/, '');
  const token = (settings.audiobookshelfToken || '').trim();

  // 1. Try Audiobookshelf Audible metadata search first if ABS is configured
  if (base && token) {
    try {
      const res = await fetch(
        `${base}/api/search/books?title=${encodeURIComponent(trimmed)}&provider=audible`,
        { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } }
      );
      if (res.ok) {
        const rows = (await res.json()) as {
          title?: string;
          author?: string;
          narrator?: string;
          publishedYear?: string;
          genres?: string[];
          description?: string;
          cover?: string;
          asin?: string;
          isbn?: string;
        }[];
        if (Array.isArray(rows) && rows.length > 0) {
          return rows.slice(0, 28).map((r, idx): StoreCatalogItem => {
            const title = r.title || 'Untitled Audiobook';
            const author = r.author || r.narrator || 'Unknown Author';
            return {
              id: `abs-search-${r.asin || r.isbn || idx}`,
              mediaType: 'audiobook',
              title,
              subtitle: r.narrator && r.author ? `${r.author} • Narrated by ${r.narrator}` : author,
              year: r.publishedYear ? parseInt(r.publishedYear, 10) || null : null,
              genre: r.genres?.[0] || 'Audiobook',
              overview: (r.description || '').replace(/<[^>]+>/g, '').slice(0, 320),
              posterUrl: r.cover || null,
              foreignId: r.asin || r.isbn || '',
              alreadyInLibrary:
                absTitles.has(title.toLowerCase()) || checkIfAudiobookInLocalDb(title, r.author),
              rawPayload: r as unknown as Record<string, unknown>,
            };
          });
        }
      }
    } catch {
      // fall back to iTunes Audiobook search
    }
  }

  // 2. Fallback: iTunes Audiobook search
  try {
    const res = await fetch(
      `https://itunes.apple.com/search?media=audiobook&term=${encodeURIComponent(trimmed)}&limit=24`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      results?: {
        collectionId?: number;
        collectionName?: string;
        artistName?: string;
        releaseDate?: string;
        primaryGenreName?: string;
        description?: string;
        artworkUrl100?: string;
      }[];
    };
    return (data.results || [])
      .filter((r) => Boolean(r.collectionName))
      .map((r, idx): StoreCatalogItem => {
        const title = String(r.collectionName || 'Unknown Audiobook');
        const author = String(r.artistName || 'Unknown Author');
        return {
          id: `ab-it-${r.collectionId || idx}`,
          mediaType: 'audiobook',
          title,
          subtitle: author,
          year: r.releaseDate ? parseInt(r.releaseDate.slice(0, 4), 10) || null : null,
          genre: r.primaryGenreName || 'Audiobook',
          overview: (r.description || '').replace(/<[^>]+>/g, '').slice(0, 320),
          posterUrl: r.artworkUrl100 ? r.artworkUrl100.replace('100x100bb', '600x600bb') : null,
          foreignId: r.collectionId ? String(r.collectionId) : '',
          alreadyInLibrary:
            absTitles.has(title.toLowerCase()) || checkIfAudiobookInLocalDb(title, author),
        };
      });
  } catch {
    return [];
  }
}

async function fetchTopBooksCatalog(limit = 16): Promise<StoreCatalogItem[]> {
  try {
    const res = await fetch(`https://openlibrary.org/trending/daily.json?limit=${limit}`, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      works?: {
        key?: string;
        title?: string;
        author_name?: string[];
        first_publish_year?: number;
        cover_i?: number;
      }[];
    };
    return (data.works || [])
      .filter((w) => Boolean(w.title))
      .slice(0, limit)
      .map((w, idx): StoreCatalogItem => {
        const title = w.title || 'Unknown Book';
        const author = w.author_name?.[0] || 'Unknown Author';
        return {
          id: `ol-book-${(w.key || String(idx)).replace(/[^a-zA-Z0-9_-]/g, '')}`,
          mediaType: 'book',
          title,
          subtitle: author,
          year: w.first_publish_year || null,
          genre: 'Book',
          overview: `Trending book by ${author}`,
          posterUrl: w.cover_i ? `https://covers.openlibrary.org/b/id/${w.cover_i}-L.jpg` : null,
          foreignId: w.key || '',
          reasonBadge: idx < 3 ? `#${idx + 1} Trending Book` : undefined,
          alreadyInLibrary: checkIfBookInLocalDb(title, author),
        };
      });
  } catch {
    return [];
  }
}

async function searchBooksCatalog(
  settings: AppSettings,
  query: string
): Promise<StoreCatalogItem[]> {
  const trimmed = query.trim();
  if (!trimmed) return fetchTopBooksCatalog(16);

  const base = (settings.chaptarrUrl || '').replace(/\/+$/, '');
  const apiKey = (settings.chaptarrApiKey || '').trim();

  // 1. Try Chaptarr (Readarr-compatible) lookup first
  if (base && apiKey) {
    try {
      const res = await fetch(`${base}/api/v1/book/lookup?term=${encodeURIComponent(trimmed)}`, {
        headers: { 'X-Api-Key': apiKey, Accept: 'application/json' },
      });
      if (res.ok) {
        const items = (await res.json()) as Record<string, unknown>[];
        if (Array.isArray(items) && items.length > 0) {
          return items.slice(0, 30).map((it): StoreCatalogItem => {
            const authorObj = it.author as { authorName?: string } | undefined;
            const images = (it.images as { coverType?: string; remoteUrl?: string; url?: string }[]) || [];
            const cover = images.find((img) => img.coverType === 'cover') || images[0];
            const relDate = typeof it.releaseDate === 'string' ? it.releaseDate : '';
            const authorName =
              authorObj?.authorName || String(it.authorTitle || 'Unknown Author');
            const title = String(it.title || 'Unknown Book');
            return {
              id: String(it.foreignBookId || it.id || Math.random()),
              mediaType: 'book',
              title,
              subtitle: authorName,
              year: relDate ? parseInt(relDate.slice(0, 4), 10) || null : null,
              genre:
                Array.isArray(it.genres) && it.genres.length > 0 ? String(it.genres[0]) : 'Book',
              overview: String(it.overview || ''),
              posterUrl:
                cover?.remoteUrl ||
                cover?.url ||
                (typeof it.remoteCover === 'string' ? it.remoteCover : null),
              foreignId: String(it.foreignBookId || ''),
              alreadyInLibrary:
                Boolean(it.id && Number(it.id) > 0) || checkIfBookInLocalDb(title, authorName),
              rawPayload: it,
            };
          });
        }
      }
    } catch {
      // fall back to OpenLibrary search
    }
  }

  // 2. Fallback: OpenLibrary search
  try {
    const res = await fetch(
      `https://openlibrary.org/search.json?q=${encodeURIComponent(trimmed)}&limit=24`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      docs?: {
        key?: string;
        title?: string;
        author_name?: string[];
        first_publish_year?: number;
        cover_i?: number;
        subject?: string[];
      }[];
    };
    return (data.docs || [])
      .filter((d) => Boolean(d.title))
      .map((d, idx): StoreCatalogItem => {
        const title = d.title || 'Unknown Book';
        const author = d.author_name?.[0] || 'Unknown Author';
        return {
          id: `ol-book-${(d.key || String(idx)).replace(/[^a-zA-Z0-9_-]/g, '')}`,
          mediaType: 'book',
          title,
          subtitle: author,
          year: d.first_publish_year || null,
          genre: d.subject?.[0] || 'Book',
          overview: d.subject?.slice(0, 3).join(' • ') || `Book by ${author}`,
          posterUrl: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg` : null,
          foreignId: d.key || '',
          alreadyInLibrary: checkIfBookInLocalDb(title, author),
        };
      });
  } catch {
    return [];
  }
}

/**
 * Builds personalized recommendations based on the user's own library artists,
 * loved/5-star tracks, and ListenBrainz listening profile!
 */
export async function getStorefrontHome(genreFilter?: string): Promise<StoreHomeData> {
  const start = Date.now();
  const db = getCoreDb();
  const settings = getSettings();
  const caller = getCallerContext();
  const availableStores = getAvailableStores(settings, caller);

  // 1. Inspect the user's top / favorite artists in their local library (only when Music store is available)
  let seedArtists: string[] = [];
  if (availableStores.music) {
    const topLocalArtists = db
      .prepare(
        `SELECT artist, COUNT(*) as track_cnt, MAX(is_loved) as loved, MAX(local_star_rating) as max_stars
         FROM tracks
         WHERE artist IS NOT NULL AND artist != '' AND artist != 'Unknown Artist'
         GROUP BY artist
         ORDER BY loved DESC, max_stars DESC, SUM(play_count) DESC, track_cnt DESC
         LIMIT 6`
      )
      .all() as { artist: string; track_cnt: number }[];

    seedArtists = topLocalArtists.map((a) => a.artist);

    // Also check ListenBrainz top artists for the user if personal ListenBrainz username is configured
    const personalLbUsername = resolvePersonalListenBrainzCredentials(caller).username;
    if (personalLbUsername && seedArtists.length < 4) {
      try {
        const lbRes = await fetch(
          `https://api.listenbrainz.org/1/stats/user/${encodeURIComponent(personalLbUsername)}/artists?range=all_time&count=5`
        );
        if (lbRes.ok) {
          const lbData = (await lbRes.json()) as {
            payload?: { artists?: { artist_name?: string }[] };
          };
          for (const a of lbData.payload?.artists || []) {
            if (a.artist_name && !seedArtists.includes(a.artist_name)) {
              seedArtists.push(a.artist_name);
            }
          }
        }
      } catch {
        // ignore
      }
    }
  }

  // Genre mapping for Deezer Charts if a genre pill is selected
  const GENRE_ID_MAP: Record<string, number> = {
    Alternative: 85,
    Rock: 152,
    'Punk / Hardcore': 152,
    Electronic: 106,
    'Hip-Hop': 116,
    Pop: 132,
    Metal: 464,
    Jazz: 129,
  };
  const genreId = genreFilter ? GENRE_ID_MAP[genreFilter] : undefined;

  const [topAlbums, topMovies, topSeries, topAudiobooks, topBooks] = await Promise.all([
    availableStores.music ? fetchTopAlbumsCatalog(18, genreId) : Promise.resolve([]),
    availableStores.movies ? fetchTopMoviesCatalog(16) : Promise.resolve([]),
    availableStores.series ? fetchPopularSeries(16) : Promise.resolve([]),
    availableStores.audiobooks ? fetchTopAudiobooksCatalog(settings, 16) : Promise.resolve([]),
    availableStores.books ? fetchTopBooksCatalog(16) : Promise.resolve([]),
  ]);

  // Fetch personalized album suggestions only when Music store is available
  const recommendedForYou: StoreCatalogItem[] = [];
  if (availableStores.music) {
    const searchSeeds = genreFilter
      ? [genreFilter]
      : seedArtists.length > 0
      ? seedArtists.slice(0, 4)
      : ['Turnstile', 'Blink-182', 'Deftones', 'The Cure'];

    await Promise.all(
      searchSeeds.map(async (seed) => {
        try {
          const res = await fetch(
            `https://api.deezer.com/search/album?q=${encodeURIComponent(seed)}&limit=5`
          );
          if (!res.ok) return;
          const data = (await res.json()) as {
            data?: {
              id: number;
              title: string;
              cover_big?: string;
              cover_medium?: string;
              artist?: { name?: string };
              record_type?: string;
            }[];
          };
          for (const alb of data.data || []) {
            const artistName = alb.artist?.name || seed;
            const inLib = checkIfAlbumInLocalDb(artistName, alb.title);
            recommendedForYou.push({
              id: `rec-alb-${alb.id}`,
              mediaType: 'album',
              title: alb.title,
              subtitle: artistName,
              year: null,
              genre: alb.record_type ? alb.record_type.toUpperCase() : 'Music',
              overview: `Recommended based on ${seed}`,
              posterUrl: alb.cover_big || alb.cover_medium || null,
              foreignId: '',
              reasonBadge: seedArtists.includes(seed) ? `Because you like ${seed}` : `Trending in ${seed}`,
              alreadyInLibrary: inLib,
            });
          }
        } catch {
          // ignore
        }
      })
    );
  }

  // De-duplicate recommendations and prioritize albums not already in the user's library
  const seenRec = new Set<string>();
  const uniqueRecs = recommendedForYou
    .filter((item) => {
      const k = `${item.subtitle.toLowerCase()}__${item.title.toLowerCase()}`;
      if (seenRec.has(k)) return false;
      seenRec.add(k);
      return true;
    })
    .sort((a, b) => Number(Boolean(a.alreadyInLibrary)) - Number(Boolean(b.alreadyInLibrary)))
    .slice(0, 12);

  const featuredBanners = [
    ...(uniqueRecs[0] ? [uniqueRecs[0]] : []),
    ...(topAlbums[0] ? [topAlbums[0]] : []),
    ...(topMovies[0] ? [topMovies[0]] : []),
    ...(topSeries[0] ? [topSeries[0]] : []),
    ...(topAudiobooks[0] ? [topAudiobooks[0]] : []),
    ...(topBooks[0] ? [topBooks[0]] : []),
  ].slice(0, 3);

  logger.debug(
    'ARR_STORE',
    `Loaded Storefront Home (${uniqueRecs.length} recommendations, ${topAlbums.length} albums, ${topMovies.length} movies, ${topSeries.length} series, ${topAudiobooks.length} audiobooks, ${topBooks.length} books)`,
    { seedArtists, availableStores },
    Date.now() - start
  );

  return {
    availableStores,
    featuredBanners,
    recommendedForYou: uniqueRecs,
    recommendationBasis: seedArtists,
    topAlbums,
    topMovies,
    topSeries,
    topAudiobooks,
    topBooks,
  };
}

export async function searchStoreCatalog(
  category: StoreMediaType,
  query: string
): Promise<StoreCatalogItem[]> {
  const start = Date.now();
  const settings = getSettings();
  const trimmed = query.trim();

  if (!trimmed) {
    const home = await getStorefrontHome();
    if (category === 'album') return home.topAlbums;
    if (category === 'movie') return home.topMovies;
    if (category === 'series') return home.topSeries;
    if (category === 'audiobook') return home.topAudiobooks;
    return home.topBooks;
  }

  try {
    if (category === 'album') {
      // 1. Try Lidarr lookup first if Lidarr is configured
      if (settings.lidarrUrl && settings.lidarrApiKey) {
        try {
          const base = settings.lidarrUrl.replace(/\/+$/, '');
          const res = await fetch(
            `${base}/api/v1/album/lookup?term=${encodeURIComponent(trimmed)}`,
            {
              headers: { 'X-Api-Key': settings.lidarrApiKey.trim(), Accept: 'application/json' },
            }
          );
          if (res.ok) {
            const items = (await res.json()) as Record<string, unknown>[];
            if (items.length > 0) {
              return items.slice(0, 30).map((it) => {
                const artistObj = it.artist as { artistName?: string; foreignArtistId?: string } | undefined;
                const images = (it.images as { coverType?: string; remoteUrl?: string; url?: string }[]) || [];
                const cover = images.find((img) => img.coverType === 'cover') || images[0];
                const relDate = typeof it.releaseDate === 'string' ? it.releaseDate : '';
                const artistName = artistObj?.artistName || String(it.artistTitle || 'Unknown Artist');
                const title = String(it.title || 'Unknown Album');
                return {
                  id: String(it.foreignAlbumId || it.id || Math.random()),
                  mediaType: 'album',
                  title,
                  subtitle: artistName,
                  year: relDate ? parseInt(relDate.slice(0, 4), 10) || null : null,
                  genre: Array.isArray(it.genres) && it.genres.length > 0 ? String(it.genres[0]) : 'Music',
                  overview: String(it.overview || `${it.albumType || 'Album'} release`),
                  posterUrl: cover?.remoteUrl || cover?.url || null,
                  foreignId: String(it.foreignAlbumId || ''),
                  artistMbid: artistObj?.foreignArtistId,
                  monitored: Boolean(it.monitored),
                  trackFileCount: Number((it.statistics as { trackFileCount?: number } | undefined)?.trackFileCount || 0),
                  alreadyInLibrary:
                    Number((it.statistics as { trackFileCount?: number } | undefined)?.trackFileCount || 0) > 0 ||
                    checkIfAlbumInLocalDb(artistName, title),
                  rawPayload: it,
                };
              });
            }
          }
        } catch {
          // fallback to Deezer / MusicBrainz search
        }
      }

      // 2. Fast Deezer Album Search (instant artwork + release metadata)
      const dRes = await fetch(
        `https://api.deezer.com/search/album?q=${encodeURIComponent(trimmed)}&limit=28`
      );
      if (dRes.ok) {
        const dData = (await dRes.json()) as {
          data?: {
            id: number;
            title: string;
            cover_big?: string;
            cover_medium?: string;
            nb_tracks?: number;
            record_type?: string;
            artist?: { name?: string };
          }[];
        };
        if (dData.data && dData.data.length > 0) {
          return dData.data.map((alb) => {
            const artistName = alb.artist?.name || 'Unknown Artist';
            return {
              id: `dz-alb-${alb.id}`,
              mediaType: 'album',
              title: alb.title,
              subtitle: artistName,
              year: null,
              genre: alb.record_type ? alb.record_type.toUpperCase() : 'Music',
              overview: `${alb.nb_tracks || ''} Tracks • ${alb.record_type || 'Album'}`,
              posterUrl: alb.cover_big || alb.cover_medium || null,
              foreignId: '',
              alreadyInLibrary: checkIfAlbumInLocalDb(artistName, alb.title),
            };
          });
        }
      }
    }

    if (category === 'movie') {
      // 1. Try Radarr lookup if configured
      if (settings.radarrUrl && settings.radarrApiKey) {
        try {
          const base = settings.radarrUrl.replace(/\/+$/, '');
          const res = await fetch(
            `${base}/api/v3/movie/lookup?term=${encodeURIComponent(trimmed)}`,
            {
              headers: { 'X-Api-Key': settings.radarrApiKey.trim(), Accept: 'application/json' },
            }
          );
          if (res.ok) {
            const items = (await res.json()) as Record<string, unknown>[];
            if (items.length > 0) {
              return items.slice(0, 30).map((it) => {
                const images = (it.images as { coverType?: string; remoteUrl?: string }[]) || [];
                const poster = images.find((i) => i.coverType === 'poster') || images[0];
                return {
                  id: String(it.tmdbId || it.id || Math.random()),
                  mediaType: 'movie',
                  title: String(it.title || 'Unknown Movie'),
                  subtitle: String(it.studio || (it.year ? `Released ${it.year}` : 'Feature Film')),
                  year: typeof it.year === 'number' ? it.year : null,
                  genre: Array.isArray(it.genres) && it.genres.length > 0 ? String(it.genres[0]) : 'Movie',
                  overview: String(it.overview || ''),
                  posterUrl: poster?.remoteUrl || (typeof it.remotePoster === 'string' ? it.remotePoster : null),
                  foreignId: String(it.tmdbId || ''),
                  monitored: Boolean(it.monitored),
                  alreadyInLibrary: Boolean(it.hasFile) || Number((it.movieFile as { id?: number } | undefined)?.id || 0) > 0,
                  rawPayload: it,
                };
              });
            }
          }
        } catch {
          // fallback to IMDb movie search
        }
      }

      // 2. IMDb Movie Search (works out of the box with zero API keys!)
      return await searchImdbMovies(trimmed, 28);
    }

    if (category === 'series') {
      // 1. Try Sonarr lookup if configured
      if (settings.sonarrUrl && settings.sonarrApiKey) {
        try {
          const base = settings.sonarrUrl.replace(/\/+$/, '');
          const res = await fetch(
            `${base}/api/v3/series/lookup?term=${encodeURIComponent(trimmed)}`,
            {
              headers: { 'X-Api-Key': settings.sonarrApiKey.trim(), Accept: 'application/json' },
            }
          );
          if (res.ok) {
            const items = (await res.json()) as Record<string, unknown>[];
            if (items.length > 0) {
              return items.slice(0, 30).map((it) => {
                const images = (it.images as { coverType?: string; remoteUrl?: string }[]) || [];
                const poster = images.find((i) => i.coverType === 'poster') || images[0];
                return {
                  id: String(it.tvdbId || it.id || Math.random()),
                  mediaType: 'series',
                  title: String(it.title || 'Unknown Series'),
                  subtitle: String(it.network || (it.year ? `Series (${it.year})` : 'TV Series')),
                  year: typeof it.year === 'number' ? it.year : null,
                  genre: Array.isArray(it.genres) && it.genres.length > 0 ? String(it.genres[0]) : 'TV Show',
                  overview: String(it.overview || ''),
                  posterUrl: poster?.remoteUrl || (typeof it.remotePoster === 'string' ? it.remotePoster : null),
                  foreignId: String(it.tvdbId || ''),
                  monitored: Boolean(it.monitored),
                  alreadyInLibrary: Number((it.statistics as { episodeFileCount?: number } | undefined)?.episodeFileCount || 0) > 0,
                  rawPayload: it,
                };
              });
            }
          }
        } catch {
          // fallback to TVMaze
        }
      }

      // 2. TVMaze Search API (works out of the box with zero API keys and includes thetvdb IDs!)
      const tvRes = await fetch(
        `https://api.tvmaze.com/search/shows?q=${encodeURIComponent(trimmed)}`
      );
      if (tvRes.ok) {
        const tvData = (await tvRes.json()) as {
          show: {
            id: number;
            name: string;
            premiered?: string;
            genres?: string[];
            summary?: string;
            network?: { name?: string };
            image?: { medium?: string; original?: string };
            externals?: { thetvdb?: number };
          };
        }[];
        return tvData.map(({ show }) => ({
          id: `tvmaze-${show.id}`,
          mediaType: 'series',
          title: show.name,
          subtitle: show.network?.name || 'TV Series',
          year: show.premiered ? parseInt(show.premiered.slice(0, 4), 10) || null : null,
          genre: show.genres?.[0] || 'TV Show',
          overview: (show.summary || '').replace(/<[^>]+>/g, ''),
          posterUrl: show.image?.medium || show.image?.original || null,
          foreignId: show.externals?.thetvdb ? String(show.externals.thetvdb) : '',
        }));
      }
    }

    if (category === 'audiobook') {
      return await searchAudiobooksCatalog(settings, trimmed);
    }

    if (category === 'book') {
      return await searchBooksCatalog(settings, trimmed);
    }

    return [];
  } catch (err) {
    logger.error('ARR_STORE', `Store catalog search failed (${category}: "${trimmed}")`, err, Date.now() - start);
    throw err;
  }
}

async function dispatchStoreRequestExternal(
  item: StoreCatalogItem,
  requesterRoleKey = 'label'
): Promise<{ service: string; payloadJson: string; message: string }> {
  const settings = getSettings();
  const auth = getAuthState();
  const cfgAll = getStoreConfiguratorState();

  if (settings.authMode === 'authentik' && settings.homelabGatewayUrl && auth.accessToken) {
    const gwBase = settings.homelabGatewayUrl.replace(/\/+$/, '');
    const res = await fetch(`${gwBase}/api/requests/${item.mediaType}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${auth.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(item),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Gateway returned HTTP ${res.status}: ${text}`);
    }
    return {
      service: 'gateway',
      payloadJson: JSON.stringify(item),
      message: `Requested "${item.title}" (${auth.user?.username || 'User'})`,
    };
  }

  if (item.mediaType === 'album') {
    const base = settings.lidarrUrl.replace(/\/+$/, '');
    const apiKey = settings.lidarrApiKey.trim();
    if (!base || !apiKey) {
      throw new Error('Configure your Music download service in Preferences -> API Keys to download albums.');
    }

    let rootFolder = settings.lidarrRootFolderPath;
    if (!rootFolder) {
      const rfRes = await fetch(`${base}/api/v1/rootfolder`, {
        headers: { 'X-Api-Key': apiKey },
      });
      if (rfRes.ok) {
        const rfs = (await rfRes.json()) as { path: string }[];
        rootFolder = rfs[0]?.path || '/music';
      }
    }

    const lookupTerm = item.foreignId
      ? `lidarr:${item.foreignId}`
      : `${item.subtitle} ${item.title}`;
    const lookupRes = await fetch(
      `${base}/api/v1/album/lookup?term=${encodeURIComponent(lookupTerm)}`,
      { headers: { 'X-Api-Key': apiKey } }
    );
    const lookupItems = lookupRes.ok ? ((await lookupRes.json()) as Record<string, unknown>[]) : [];
    const basePayload = lookupItems[0] || item.rawPayload;
    if (!basePayload) {
      throw new Error(`Could not find matching release metadata for "${item.title}" by ${item.subtitle}.`);
    }

    const svcCfg = cfgAll.lidarr;
    const binding = svcCfg.roleBindings[requesterRoleKey] || svcCfg.roleBindings.band;
    const resolvedRoot = rootFolder || svcCfg.rootFolderPath || '/music';
    const qualityId = binding?.qualityProfileId || settings.lidarrQualityProfileId || 1;
    const metaId = svcCfg.metadataProfileId || settings.lidarrMetadataProfileId || 1;
    const tagLabels = [
      svcCfg.autoTag || 'rtunes',
      ...(svcCfg.appendRoleTag ? [`${svcCfg.autoTag || 'rtunes'}-${requesterRoleKey}`] : []),
    ].filter(Boolean);
    const tagIds = await resolveOrCreateServarrTagIds('lidarr', tagLabels);

    const artistPayload = (basePayload.artist as Record<string, unknown>) || {};
    const postBody = {
      ...basePayload,
      monitored: true,
      addOptions: svcCfg.scopeSingleAlbum && item.foreignId
        ? { monitor: 'none', albumsToMonitor: [item.foreignId], searchForMissingAlbums: true }
        : { searchForNewAlbum: true },
      artist: {
        ...artistPayload,
        qualityProfileId: qualityId,
        metadataProfileId: metaId,
        rootFolderPath: resolvedRoot,
        monitored: true,
        ...(tagIds.length > 0 ? { tags: tagIds } : {}),
      },
    };

    const postRes = await fetch(`${base}/api/v1/album`, {
      method: 'POST',
      headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(postBody),
    });

    if (!postRes.ok) {
      const errText = await postRes.text();
      const fAlbumId = (postBody as Record<string, unknown>).foreignAlbumId;
      if (postRes.status === 400 && /already been added|ForeignAlbumId/i.test(errText) && fAlbumId) {
        const lookupExisting = await fetch(
          `${base}/api/v1/album?foreignAlbumId=${encodeURIComponent(String(fAlbumId))}`,
          { headers: { 'X-Api-Key': apiKey, Accept: 'application/json' } }
        );
        if (lookupExisting.ok) {
          const existingList = (await lookupExisting.json()) as Array<{ id?: number }>;
          const existingId = Array.isArray(existingList) ? existingList.find((a) => Number(a.id) > 0)?.id : undefined;
          if (existingId) {
            await fetch(`${base}/api/v1/album/monitor`, {
              method: 'PUT',
              headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
              body: JSON.stringify({ albumIds: [existingId], monitored: true }),
            });
            await fetch(`${base}/api/v1/command`, {
              method: 'POST',
              headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: 'AlbumSearch', albumIds: [existingId] }),
            });
            return {
              service: 'lidarr',
              payloadJson: JSON.stringify({ promotedAlbumId: existingId, monitored: true }),
              message: `"${item.title}" by ${item.subtitle} promoted to Monitored & search triggered.`,
            };
          }
        }
      }
      throw new Error(`Request returned HTTP ${postRes.status}: ${errText.slice(0, 180)}`);
    }

    return {
      service: 'lidarr',
      payloadJson: JSON.stringify(postBody),
      message: `"${item.title}" by ${item.subtitle} has been added to your download queue.`,
    };
  }

  if (item.mediaType === 'movie') {
    const base = settings.radarrUrl.replace(/\/+$/, '');
    const apiKey = settings.radarrApiKey.trim();
    if (!base || !apiKey) {
      throw new Error('Configure your Movie download service in Preferences -> API Keys to download movies.');
    }

    let rootFolder = settings.radarrRootFolderPath;
    if (!rootFolder) {
      const rfRes = await fetch(`${base}/api/v3/rootfolder`, {
        headers: { 'X-Api-Key': apiKey },
      });
      if (rfRes.ok) {
        const rfs = (await rfRes.json()) as { path: string }[];
        rootFolder = rfs[0]?.path || '/movies';
      }
    }

    let basePayload = item.rawPayload;
    if (!basePayload || !item.foreignId) {
      const lookupRes = await fetch(
        `${base}/api/v3/movie/lookup?term=${encodeURIComponent(`${item.title} ${item.year || ''}`)}`,
        { headers: { 'X-Api-Key': apiKey } }
      );
      const list = lookupRes.ok ? ((await lookupRes.json()) as Record<string, unknown>[]) : [];
      basePayload = list[0];
    }

    if (!basePayload) {
      throw new Error(`Could not resolve movie "${item.title}" in catalog.`);
    }

    const svcCfg = cfgAll.radarr;
    const binding = svcCfg.roleBindings[requesterRoleKey] || svcCfg.roleBindings.band;
    const resolvedRoot = rootFolder || svcCfg.rootFolderPath || '/movies';
    const qualityId = binding?.qualityProfileId || settings.radarrQualityProfileId || 1;
    const tagLabels = [
      svcCfg.autoTag || 'rtunes',
      ...(svcCfg.appendRoleTag ? [`${svcCfg.autoTag || 'rtunes'}-${requesterRoleKey}`] : []),
    ].filter(Boolean);
    const tagIds = await resolveOrCreateServarrTagIds('radarr', tagLabels);

    const postBody = {
      ...basePayload,
      qualityProfileId: qualityId,
      rootFolderPath: resolvedRoot,
      monitored: true,
      addOptions: { searchForMovie: true },
      ...(tagIds.length > 0 ? { tags: tagIds } : {}),
    };

    const postRes = await fetch(`${base}/api/v3/movie`, {
      method: 'POST',
      headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(postBody),
    });

    if (!postRes.ok) {
      const errText = await postRes.text();
      const fAlbumId = (postBody as Record<string, unknown>).foreignAlbumId;
      if (postRes.status === 400 && /already been added|ForeignAlbumId/i.test(errText) && fAlbumId) {
        const lookupExisting = await fetch(
          `${base}/api/v1/album?foreignAlbumId=${encodeURIComponent(String(fAlbumId))}`,
          { headers: { 'X-Api-Key': apiKey, Accept: 'application/json' } }
        );
        if (lookupExisting.ok) {
          const existingList = (await lookupExisting.json()) as Array<{ id?: number }>;
          const existingId = Array.isArray(existingList) ? existingList.find((a) => Number(a.id) > 0)?.id : undefined;
          if (existingId) {
            await fetch(`${base}/api/v1/album/monitor`, {
              method: 'PUT',
              headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
              body: JSON.stringify({ albumIds: [existingId], monitored: true }),
            });
            await fetch(`${base}/api/v1/command`, {
              method: 'POST',
              headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: 'AlbumSearch', albumIds: [existingId] }),
            });
            return {
              service: 'lidarr',
              payloadJson: JSON.stringify({ promotedAlbumId: existingId, monitored: true }),
              message: `"${item.title}" by ${item.subtitle} promoted to Monitored & search triggered.`,
            };
          }
        }
      }
      throw new Error(`Request returned HTTP ${postRes.status}: ${errText.slice(0, 180)}`);
    }

    return {
      service: 'radarr',
      payloadJson: JSON.stringify(postBody),
      message: `"${item.title}" has been added to your movie download queue.`,
    };
  }

  if (item.mediaType === 'series') {
    const base = settings.sonarrUrl.replace(/\/+$/, '');
    const apiKey = settings.sonarrApiKey.trim();
    if (!base || !apiKey) {
      throw new Error('Configure your TV Series download service in Preferences -> API Keys to download shows.');
    }

    let rootFolder = settings.sonarrRootFolderPath;
    if (!rootFolder) {
      const rfRes = await fetch(`${base}/api/v3/rootfolder`, {
        headers: { 'X-Api-Key': apiKey },
      });
      if (rfRes.ok) {
        const rfs = (await rfRes.json()) as { path: string }[];
        rootFolder = rfs[0]?.path || '/tv';
      }
    }

    let basePayload = item.rawPayload;
    if (!basePayload) {
      const term = item.foreignId ? `tvdb:${item.foreignId}` : item.title;
      const lookupRes = await fetch(
        `${base}/api/v3/series/lookup?term=${encodeURIComponent(term)}`,
        { headers: { 'X-Api-Key': apiKey } }
      );
      const list = lookupRes.ok ? ((await lookupRes.json()) as Record<string, unknown>[]) : [];
      basePayload = list[0];
    }

    if (!basePayload) {
      throw new Error(`Could not resolve series "${item.title}" in catalog.`);
    }

    const svcCfg = cfgAll.sonarr;
    const binding = svcCfg.roleBindings[requesterRoleKey] || svcCfg.roleBindings.band;
    const resolvedRoot = rootFolder || svcCfg.rootFolderPath || '/tv';
    const qualityId = binding?.qualityProfileId || settings.sonarrQualityProfileId || 1;
    const tagLabels = [
      svcCfg.autoTag || 'rtunes',
      ...(svcCfg.appendRoleTag ? [`${svcCfg.autoTag || 'rtunes'}-${requesterRoleKey}`] : []),
    ].filter(Boolean);
    const tagIds = await resolveOrCreateServarrTagIds('sonarr', tagLabels);

    const postBody = {
      ...basePayload,
      qualityProfileId: qualityId,
      languageProfileId: 1,
      rootFolderPath: resolvedRoot,
      monitored: true,
      seasonFolder: true,
      addOptions: { searchForMissingEpisodes: true },
      ...(tagIds.length > 0 ? { tags: tagIds } : {}),
    };

    const postRes = await fetch(`${base}/api/v3/series`, {
      method: 'POST',
      headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(postBody),
    });

    if (!postRes.ok) {
      const errText = await postRes.text();
      const fAlbumId = (postBody as Record<string, unknown>).foreignAlbumId;
      if (postRes.status === 400 && /already been added|ForeignAlbumId/i.test(errText) && fAlbumId) {
        const lookupExisting = await fetch(
          `${base}/api/v1/album?foreignAlbumId=${encodeURIComponent(String(fAlbumId))}`,
          { headers: { 'X-Api-Key': apiKey, Accept: 'application/json' } }
        );
        if (lookupExisting.ok) {
          const existingList = (await lookupExisting.json()) as Array<{ id?: number }>;
          const existingId = Array.isArray(existingList) ? existingList.find((a) => Number(a.id) > 0)?.id : undefined;
          if (existingId) {
            await fetch(`${base}/api/v1/album/monitor`, {
              method: 'PUT',
              headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
              body: JSON.stringify({ albumIds: [existingId], monitored: true }),
            });
            await fetch(`${base}/api/v1/command`, {
              method: 'POST',
              headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: 'AlbumSearch', albumIds: [existingId] }),
            });
            return {
              service: 'lidarr',
              payloadJson: JSON.stringify({ promotedAlbumId: existingId, monitored: true }),
              message: `"${item.title}" by ${item.subtitle} promoted to Monitored & search triggered.`,
            };
          }
        }
      }
      throw new Error(`Request returned HTTP ${postRes.status}: ${errText.slice(0, 180)}`);
    }

    return {
      service: 'sonarr',
      payloadJson: JSON.stringify(postBody),
      message: `"${item.title}" has been added to your TV download queue.`,
    };
  }

  if (item.mediaType === 'book' || item.mediaType === 'audiobook') {
    const chaptarrBase = (settings.chaptarrUrl || '').replace(/\/+$/, '');
    const chaptarrKey = (settings.chaptarrApiKey || '').trim();
    const absBase = (settings.audiobookshelfUrl || '').replace(/\/+$/, '');
    const absToken = (settings.audiobookshelfToken || '').trim();

    // Books always go to Chaptarr; Audiobooks prefer Chaptarr when configured and fallback to Audiobookshelf scan/request
    if (chaptarrBase && chaptarrKey) {
      let rootFolder = '';
      let qualityProfileId = 1;
      let metadataProfileId = 1;

      const [rfRes, qpRes, mpRes] = await Promise.all([
        fetch(`${chaptarrBase}/api/v1/rootfolder`, { headers: { 'X-Api-Key': chaptarrKey } }).catch(() => null),
        fetch(`${chaptarrBase}/api/v1/qualityprofile`, { headers: { 'X-Api-Key': chaptarrKey } }).catch(() => null),
        fetch(`${chaptarrBase}/api/v1/metadataprofile`, { headers: { 'X-Api-Key': chaptarrKey } }).catch(() => null),
      ]);
      if (rfRes?.ok) {
        const rfs = (await rfRes.json()) as { path: string }[];
        rootFolder = rfs[0]?.path || (item.mediaType === 'audiobook' ? '/audiobooks' : '/books');
      } else {
        rootFolder = item.mediaType === 'audiobook' ? '/audiobooks' : '/books';
      }
      if (qpRes?.ok) {
        const qps = (await qpRes.json()) as { id: number }[];
        if (qps[0]?.id) qualityProfileId = qps[0].id;
      }
      if (mpRes?.ok) {
        const mps = (await mpRes.json()) as { id: number }[];
        if (mps[0]?.id) metadataProfileId = mps[0].id;
      }

      let basePayload =
        item.rawPayload && (item.rawPayload.foreignBookId || item.rawPayload.author)
          ? item.rawPayload
          : undefined;

      if (!basePayload) {
        const lookupTerm = `${item.title} ${item.subtitle || ''}`.trim();
        const lookupRes = await fetch(
          `${chaptarrBase}/api/v1/book/lookup?term=${encodeURIComponent(lookupTerm)}`,
          { headers: { 'X-Api-Key': chaptarrKey, Accept: 'application/json' } }
        );
        const list = lookupRes.ok ? ((await lookupRes.json()) as Record<string, unknown>[]) : [];
        basePayload = list[0];
      }

      if (basePayload) {
        const authorPayload = (basePayload.author as Record<string, unknown>) || {};
        const postBody = {
          ...basePayload,
          monitored: true,
          addOptions: { searchForNewBook: true },
          author: {
            ...authorPayload,
            qualityProfileId,
            metadataProfileId,
            rootFolderPath: rootFolder,
            monitored: true,
          },
        };

        const postRes = await fetch(`${chaptarrBase}/api/v1/book`, {
          method: 'POST',
          headers: { 'X-Api-Key': chaptarrKey, 'Content-Type': 'application/json' },
          body: JSON.stringify(postBody),
        });
        if (!postRes.ok) {
          const errText = await postRes.text();
          throw new Error(`Chaptarr returned HTTP ${postRes.status}: ${errText.slice(0, 180)}`);
        }

        return {
          service: 'chaptarr',
          payloadJson: JSON.stringify(postBody),
          message: `"${item.title}" has been added to your Chaptarr ${
            item.mediaType === 'audiobook' ? 'audiobook' : 'book'
          } download queue.`,
        };
      }

      if (item.mediaType === 'book') {
        throw new Error(`Could not resolve book "${item.title}" in Chaptarr.`);
      }
    }

    if (item.mediaType === 'book') {
      throw new Error('Configure Chaptarr in Preferences -> Store & API Keys to request books.');
    }

    // Audiobook fallback via Audiobookshelf
    if (!absBase || !absToken) {
      throw new Error(
        'Configure Audiobookshelf (or Chaptarr) in Preferences -> Store & API Keys to request audiobooks.'
      );
    }

    const libRes = await fetch(`${absBase}/api/libraries`, {
      headers: { Authorization: `Bearer ${absToken}`, Accept: 'application/json' },
    });
    if (!libRes.ok) {
      throw new Error(`Audiobookshelf returned HTTP ${libRes.status}: ${libRes.statusText}`);
    }
    const libJson = (await libRes.json()) as { libraries?: { id: string; mediaType?: string }[] };
    const bookLib =
      (libJson.libraries || []).find((l) => !l.mediaType || l.mediaType === 'book') ||
      libJson.libraries?.[0];
    if (bookLib?.id) {
      await fetch(`${absBase}/api/libraries/${encodeURIComponent(bookLib.id)}/scan`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${absToken}` },
      }).catch(() => {});
    }

    return {
      service: 'audiobookshelf',
      payloadJson: JSON.stringify(item),
      message: `Logged "${item.title}" audiobook request for Audiobookshelf and triggered a library scan.`,
    };
  }

  throw new Error('Unsupported media type.');
}

export async function requestStoreItem(item: StoreCatalogItem): Promise<{
  ok: boolean;
  queuedForApproval?: boolean;
  requestId?: number;
  message: string;
}> {
  const start = Date.now();
  const caller = getCallerContext();
  const storeLevel = caller.isSuperAdmin ? 2 : caller.permissions.storeRequest;
  if (storeLevel < 1) {
    throw new ForbiddenError('Your role does not allow requesting media from the Store.');
  }

  const serviceKey =
    item.mediaType === 'album' ? 'lidarr' : item.mediaType === 'movie' ? 'radarr' : item.mediaType === 'series' ? 'sonarr' : null;
  const serviceBindings = serviceKey ? getStoreConfiguratorState()[serviceKey].roleBindings : undefined;
  const callerRoleKey = resolveCallerStoreRoleKey(caller, serviceBindings);
  if (serviceKey && serviceBindings && caller.userId !== null) {
    const binding = serviceBindings[callerRoleKey] || serviceBindings.band;
    const quota = checkUserStoreQuota(caller.userId, binding);
    if (!quota.allowed) {
      throw new ForbiddenError(
        quota.limit === 0
          ? `Store requests for ${serviceKey} are disabled for your role.`
          : `Request quota reached (${quota.used}/${quota.limit} per ${quota.period}).`
      );
    }
  }

  try {
    if (storeLevel === 1) {
      const targetService =
        item.mediaType === 'album'
          ? 'lidarr'
          : item.mediaType === 'movie'
          ? 'radarr'
          : item.mediaType === 'series'
          ? 'sonarr'
          : item.mediaType === 'book'
          ? 'chaptarr'
          : 'audiobookshelf';
      const serialized = JSON.stringify(item);
      const info = getStoreDb()
        .prepare(
          `INSERT INTO store_requests (
             media_type, title, subtitle, foreign_id, service, status,
             payload_json, approval_status, requested_by_user_id, requested_by_username, staged_payload_json
           ) VALUES (?, ?, ?, ?, ?, 'pending', ?, 'pending', ?, ?, ?)`
        )
        .run(
          item.mediaType,
          item.title,
          item.subtitle,
          item.foreignId || '',
          targetService,
          serialized,
          caller.userId,
          caller.username,
          serialized
        );
      const requestId = Number(info.lastInsertRowid);
      const msg = `"${item.title}" submitted for Manager/Label approval (Request #${requestId}).`;
      emitPendingApprovalsUpdate();
      logger.info('ARR_STORE', msg, { requester: caller.username }, Date.now() - start);
      return { ok: true, queuedForApproval: true, requestId, message: msg };
    }

    const dispatched = await dispatchStoreRequestExternal(item, callerRoleKey);
    getStoreDb()
      .prepare(
        `INSERT INTO store_requests (
           media_type, title, subtitle, foreign_id, service, status,
           payload_json, approval_status, requested_by_user_id, requested_by_username
         ) VALUES (?, ?, ?, ?, ?, 'requested', ?, 'approved', ?, ?)`
      )
      .run(
        item.mediaType,
        item.title,
        item.subtitle,
        item.foreignId || '',
        dispatched.service,
        dispatched.payloadJson,
        caller.userId,
        caller.username
      );
    logger.info('ARR_STORE', dispatched.message, { title: item.title }, Date.now() - start);
    return { ok: true, queuedForApproval: false, message: dispatched.message };
  } catch (err) {
    if (err instanceof ForbiddenError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('ARR_STORE', `Store request failed for "${item.title}": ${msg}`, err);
    return { ok: false, message: msg };
  }
}

export async function approvePendingStoreRequest(
  id: number,
  reviewer: { userId: number | null; username: string }
): Promise<{ ok: boolean; message: string }> {
  const db = getStoreDb();
  const row = db.prepare('SELECT * FROM store_requests WHERE id = ?').get(id) as any;
  if (!row) throw new Error(`Pending store request #${id} not found.`);
  if (row.approval_status !== 'pending') {
    throw new Error(`Store request #${id} is already "${row.approval_status}".`);
  }
  const item = JSON.parse(row.staged_payload_json || row.payload_json || '{}') as StoreCatalogItem;
  if (!item?.mediaType || !item?.title) {
    throw new Error(`Store request #${id} is missing staged request item payload.`);
  }
  let requesterRoleKey = 'band';
  const reqUser = row.requested_by_user_id ? getUserById(Number(row.requested_by_user_id)) : null;
  if (reqUser) {
    const svcKey = item.mediaType === 'album' ? 'lidarr' : item.mediaType === 'movie' ? 'radarr' : item.mediaType === 'series' ? 'sonarr' : null;
    const bindings = svcKey ? getStoreConfiguratorState()[svcKey].roleBindings : undefined;
    requesterRoleKey = resolveCallerStoreRoleKey(
      {
        userId: reqUser.id,
        username: reqUser.username,
        displayName: reqUser.displayName,
        roles: reqUser.roles.map((r) => r.name),
        isSuperAdmin: reqUser.roles.some((r) => r.isSuperAdmin),
        isGuest: false,
        authSource: 'local',
        permissions: reqUser.effectivePermissions,
      },
      bindings
    );
  }
  const dispatched = await dispatchStoreRequestExternal(item, requesterRoleKey);
  db.prepare(
    `UPDATE store_requests SET
       status = 'requested',
       approval_status = 'approved',
       service = ?,
       payload_json = ?,
       reviewed_by_user_id = ?,
       reviewed_at = datetime('now')
     WHERE id = ?`
  ).run(dispatched.service, dispatched.payloadJson, reviewer.userId, id);
  logger.info('ARR_STORE', `Approved store request #${id} by ${reviewer.username}`, { title: item.title });
  emitPendingApprovalsUpdate();
  return { ok: true, message: dispatched.message };
}

export function rejectPendingStoreRequest(
  id: number,
  reviewer: { userId: number | null; username: string },
  reason?: string
): { ok: boolean } {
  const db = getStoreDb();
  const row = db.prepare('SELECT * FROM store_requests WHERE id = ?').get(id) as any;
  if (!row) throw new Error(`Pending store request #${id} not found.`);
  if (row.approval_status !== 'pending') {
    throw new Error(`Store request #${id} is already "${row.approval_status}".`);
  }
  db.prepare(
    `UPDATE store_requests SET
       status = 'rejected',
       approval_status = 'rejected',
       reviewed_by_user_id = ?,
       reviewed_at = datetime('now'),
       rejection_reason = ?
     WHERE id = ?`
  ).run(reviewer.userId, reason || '', id);
  logger.info('ARR_STORE', `Rejected store request #${id} by ${reviewer.username}`, { reason });
  emitPendingApprovalsUpdate();
  return { ok: true };
}

export async function getArrLiveQueue(): Promise<ArrQueueItem[]> {
  const settings = getSettings();
  const combined: ArrQueueItem[] = [];

  const fetchServiceQueue = async (
    service: 'lidarr' | 'radarr' | 'sonarr' | 'chaptarr',
    baseUrl: string,
    apiKey: string,
    apiVer: 'v1' | 'v3'
  ) => {
    if (!baseUrl || !apiKey) return;
    try {
      const base = baseUrl.replace(/\/+$/, '');
      const res = await fetch(`${base}/api/${apiVer}/queue?page=1&pageSize=50`, {
        headers: { 'X-Api-Key': apiKey.trim(), Accept: 'application/json' },
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        records?: {
          id: number;
          title?: string;
          status?: string;
          size?: number;
          sizeleft?: number;
          timeleft?: string;
          estimatedCompletionTime?: string;
          downloadClient?: string;
          protocol?: string;
          quality?: { quality?: { name?: string } };
        }[];
      };
      for (const r of data.records || []) {
        const sz = Number(r.size || 0);
        const left = Number(r.sizeleft || 0);
        const pct = sz > 0 ? Math.min(100, Math.max(0, Math.round(((sz - left) / sz) * 100))) : 0;
        combined.push({
          id: `${service}-${r.id}`,
          service,
          title: r.title || 'Downloading item...',
          status: r.status || 'downloading',
          sizeBytes: sz,
          sizeLeftBytes: left,
          progressPercent: pct,
          timeleft: r.timeleft || '--:--:--',
          estimatedCompletionTime: r.estimatedCompletionTime || null,
          downloadClient: r.downloadClient || service.toUpperCase(),
          protocol: r.protocol || 'download',
          quality: r.quality?.quality?.name || 'Standard',
        });
      }
    } catch {
      // silently skip unreachable local service during background poll
    }
  };

  await Promise.all([
    fetchServiceQueue('lidarr', settings.lidarrUrl, settings.lidarrApiKey, 'v1'),
    fetchServiceQueue('radarr', settings.radarrUrl, settings.radarrApiKey, 'v3'),
    fetchServiceQueue('sonarr', settings.sonarrUrl, settings.sonarrApiKey, 'v3'),
    fetchServiceQueue('chaptarr', settings.chaptarrUrl || '', settings.chaptarrApiKey || '', 'v1'),
  ]);

  try {
    getStoreDb()
      .prepare(
        'INSERT OR REPLACE INTO arr_sync_cache (cache_key, service, payload_json, updated_at) VALUES (?, ?, ?, ?)'
      )
      .run('arr_live_queue', 'all', JSON.stringify(combined), Date.now());
  } catch {
    // ignore store cache error
  }

  return combined;
}

export interface ChartTrackItem {
  rank: number;
  title: string;
  artist: string;
  album: string;
  playCount?: number;
  relativeScore?: number;
  posterUrl?: string | null;
  source: 'deezer' | 'lastfm' | 'theaudiodb' | 'library_relative';
  alreadyInLibrary: boolean;
}

function checkIfTrackInLocalDb(artist: string, title: string): {
  inLibrary: boolean;
  album?: string;
  relativeScore?: number;
  plays?: number;
} {
  try {
    const db = getCoreDb();
    const row = db
      .prepare(
        'SELECT album, artist_relative_popularity_score, global_listen_count, play_count FROM tracks WHERE LOWER(artist) = LOWER(?) AND LOWER(title) = LOWER(?) LIMIT 1'
      )
      .get(artist, title) as
      | {
          album: string;
          artist_relative_popularity_score: number;
          global_listen_count: number;
          play_count: number;
        }
      | undefined;
    if (!row) return { inLibrary: false };
    return {
      inLibrary: true,
      album: row.album,
      relativeScore: row.artist_relative_popularity_score,
      plays: (row.global_listen_count || 0) + (row.play_count || 0),
    };
  } catch {
    return { inLibrary: false };
  }
}

/**
 * Priority 5.3: Multi-Source Top Charts (Deezer Public API, Last.fm API, TheAudioDB API, & Library Relative Standouts).
 */
export async function getMultiSourceTopCharts(
  source: 'deezer' | 'lastfm' | 'theaudiodb' | 'library_relative' = 'deezer'
): Promise<ChartTrackItem[]> {
  const settings = getSettings();
  const db = getCoreDb();

  if (source === 'library_relative') {
    const rows = db
      .prepare(
        `SELECT title, artist, album, global_listen_count, play_count, artist_relative_popularity_score
         FROM tracks
         WHERE artist_relative_popularity_score > 0 OR global_listen_count > 0 OR play_count > 0
         ORDER BY artist_relative_popularity_score DESC, global_listen_count DESC, play_count DESC
         LIMIT 40`
      )
      .all() as {
      title: string;
      artist: string;
      album: string;
      global_listen_count: number;
      play_count: number;
      artist_relative_popularity_score: number;
    }[];

    return rows.map((r, idx) => ({
      rank: idx + 1,
      title: r.title,
      artist: r.artist,
      album: r.album || 'Single',
      playCount: (r.global_listen_count || 0) + (r.play_count || 0),
      relativeScore: Number((r.artist_relative_popularity_score || 0).toFixed(2)),
      posterUrl: null,
      source: 'library_relative',
      alreadyInLibrary: true,
    }));
  }

  if (source === 'lastfm' && settings.lastfmApiKey) {
    try {
      const url = `https://ws.audioscrobbler.com/2.0/?method=chart.gettoptracks&api_key=${encodeURIComponent(
        settings.lastfmApiKey.trim()
      )}&format=json&limit=30`;
      const res = await fetch(url);
      if (res.ok) {
        const data = (await res.json()) as {
          tracks?: {
            track?: {
              name: string;
              playcount?: string;
              listeners?: string;
              artist?: { name?: string };
              image?: { '#text'?: string; size?: string }[];
            }[];
          };
        };
        const list = data.tracks?.track || [];
        if (list.length > 0) {
          return list.map((t, idx) => {
            const artist = t.artist?.name || 'Unknown Artist';
            const localMatch = checkIfTrackInLocalDb(artist, t.name);
            const img =
              t.image?.find((i) => i.size === 'extralarge' || i.size === 'large')?.['#text'] ||
              null;
            return {
              rank: idx + 1,
              title: t.name,
              artist,
              album: localMatch.album || 'Top Chart Single',
              playCount: parseInt(t.playcount || t.listeners || '0', 10) || undefined,
              relativeScore: localMatch.relativeScore,
              posterUrl: img || null,
              source: 'lastfm',
              alreadyInLibrary: localMatch.inLibrary,
            };
          });
        }
      }
    } catch {
      // fallback below
    }
  }

  if (source === 'theaudiodb') {
    try {
      const key = (settings.theAudioDbApiKey || '2').trim();
      const res = await fetch(
        `https://www.theaudiodb.com/api/v1/json/${encodeURIComponent(key)}/mostloved.php?format=track`
      );
      if (res.ok) {
        const data = (await res.json()) as {
          loved?: {
            strTrack: string;
            strArtist: string;
            strAlbum?: string;
            intTotalPlays?: string;
            intLoved?: string;
            strTrackThumb?: string;
          }[];
        };
        if (data.loved && data.loved.length > 0) {
          return data.loved.slice(0, 30).map((t, idx) => {
            const localMatch = checkIfTrackInLocalDb(t.strArtist, t.strTrack);
            return {
              rank: idx + 1,
              title: t.strTrack,
              artist: t.strArtist,
              album: t.strAlbum || localMatch.album || 'TheAudioDB Loved',
              playCount: parseInt(t.intTotalPlays || t.intLoved || '0', 10) || undefined,
              relativeScore: localMatch.relativeScore,
              posterUrl: t.strTrackThumb || null,
              source: 'theaudiodb',
              alreadyInLibrary: localMatch.inLibrary,
            };
          });
        }
      }
    } catch {
      // fallback to Deezer chart
    }
  }

  // Default / Deezer Public API (https://api.deezer.com/chart)
  try {
    const res = await fetch('https://api.deezer.com/chart/0/tracks?limit=30');
    if (res.ok) {
      const data = (await res.json()) as {
        data?: {
          title: string;
          rank?: number;
          artist?: { name?: string };
          album?: { title?: string; cover_big?: string; cover_medium?: string };
        }[];
      };
      return (data.data || []).map((t, idx) => {
        const artist = t.artist?.name || 'Unknown Artist';
        const album = t.album?.title || 'Single';
        const localMatch = checkIfTrackInLocalDb(artist, t.title);
        return {
          rank: idx + 1,
          title: t.title,
          artist,
          album,
          playCount: t.rank || undefined,
          relativeScore: localMatch.relativeScore,
          posterUrl: t.album?.cover_big || t.album?.cover_medium || null,
          source,
          alreadyInLibrary: localMatch.inLibrary,
        };
      });
    }
  } catch {
    // ignore
  }
  return [];
}
