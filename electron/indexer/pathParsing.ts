import path from 'path';

export function parseTrackFromHierarchy(
  filePath: string,
  rootPath: string
): {
  title: string;
  artist: string;
  album: string;
  year: number | null;
  trackNum: number | null;
  discNum: number;
  format: string;
} {
  const ext = path.extname(filePath);
  const format = ext.replace('.', '').toUpperCase() || 'AUDIO';
  const rawBase = path.basename(filePath, ext);

  const rel = rootPath ? path.relative(rootPath, filePath) : filePath;
  const parts = rel.split(path.sep).filter(Boolean);

  let artist = 'Unknown Artist';
  let rawAlbumFolder = 'Unknown Album';

  // Detect if path includes /Music/<Artist>/<Album>/...
  const musicIdx = parts.findIndex((p) => /^(music|audio|audiobooks)$/i.test(p));
  if (musicIdx >= 0 && parts.length - musicIdx >= 4) {
    artist = parts[musicIdx + 1];
    rawAlbumFolder = parts[parts.length - 2];
  } else if (parts.length >= 3) {
    artist = parts[0];
    rawAlbumFolder = parts[parts.length - 2];
  } else if (parts.length === 2) {
    artist = parts[0];
    rawAlbumFolder = 'Singles';
  }

  // Extract (YYYY) or [YYYY] from album folder name: e.g., "Echoes In Eternity (2025)"
  let year: number | null = null;
  let album = rawAlbumFolder;
  const albumYearMatch = rawAlbumFolder.match(/^(.*?)\s*[([](19\d{2}|20\d{2})[)\]]\s*$/);
  if (albumYearMatch) {
    album = albumYearMatch[1].trim() || rawAlbumFolder;
    year = parseInt(albumYearMatch[2], 10);
  }

  let candidate = rawBase.trim();

  // Strip repeated leading Artist and/or Album prefixes in filenames:
  // e.g. "Aerosmith - Done With Mirrors - 01 - Let the Music Do the Talking"
  // or "Aerosmith_A Little South of Sanity_01-01_Eat the Rich"
  const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (artist && artist !== 'Unknown Artist') {
    const artistRe = new RegExp(`^${escapeRegex(artist)}\\s*[-_]+\\s*`, 'i');
    candidate = candidate.replace(artistRe, '');
  }
  if (album && album !== 'Unknown Album') {
    const albumRe = new RegExp(`^${escapeRegex(album)}\\s*[-_]+\\s*`, 'i');
    candidate = candidate.replace(albumRe, '');
  }
  if (rawAlbumFolder && rawAlbumFolder !== album) {
    const rawAlbumRe = new RegExp(`^${escapeRegex(rawAlbumFolder)}\\s*[-_]+\\s*`, 'i');
    candidate = candidate.replace(rawAlbumRe, '');
  }

  // Extract disc & track number from remaining filename: e.g. "01-01_Eat the Rich", "01 - Way of War", "1-04 - Song"
  let discNum = 1;
  let trackNum: number | null = null;
  let title = candidate;

  const discTrackMatch = candidate.match(/^(\d{1,2})[-.](\d{1,3})\s*[-._)\s]+\s*(.+)$/);
  if (discTrackMatch) {
    discNum = parseInt(discTrackMatch[1], 10);
    trackNum = parseInt(discTrackMatch[2], 10);
    title = discTrackMatch[3].trim();
  } else {
    const trackMatch = candidate.match(/^(\d{1,3})\s*[-._)\s]+\s*(.+)$/);
    if (trackMatch) {
      trackNum = parseInt(trackMatch[1], 10);
      title = trackMatch[2].trim();
    } else {
      // Fallback: if filename still had "Something - Something - 01 - Title"
      const trailingNumbered = candidate.match(/^(?:.+?[-_]\s*)+(\d{1,2})-(\d{1,3})\s*[-_.\s]+\s*(.+)$/);
      if (trailingNumbered) {
        discNum = parseInt(trailingNumbered[1], 10);
        trackNum = parseInt(trailingNumbered[2], 10);
        title = trailingNumbered[3].trim();
      } else {
        const trailingSingle = candidate.match(/^(?:.+?[-_]\s*)+(\d{1,3})\s*[-_.\s]+\s*(.+)$/);
        if (trailingSingle) {
          trackNum = parseInt(trailingSingle[1], 10);
          title = trailingSingle[2].trim();
        }
      }
    }
  }

  return {
    title: title || rawBase,
    artist,
    album,
    year,
    trackNum,
    discNum,
    format,
  };
}

export function cleanReleaseGroupNoise(str: string): string {
  return str
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(
      /\(\s*(?:2160p|1080p|720p|480p|360p|240p|4k|webdl|web-dl|webrip|bluray|bdrip|remux|hdtv|dvdrip|x264|x265|h264|h265|hevc)[^)]*\)/gi,
      ' '
    )
    .replace(
      /\b(2160p|1080p|720p|480p|360p|240p|4k|webdl|web-dl|webrip|bluray|bdrip|brrip|remux|hdtv|dvdrip|sdtv|x264|x265|h264|h265|hevc|avc|eac3|ac3|atmos|truehd|dts|aac|10bit|hdr|dv|proper|repack)\b.*/i,
      ''
    )
    // Strip trailing Sonarr/Radarr release group tags like "-iVy", "-PSA", "-NTb", "-FLUX", "-RARBG", "-Seed"
    .replace(/(?:\s+|\b)-(?:[A-Za-z0-9]{2,12})\s*$/, '')
    .replace(/[-._\s]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseVideoFilename(filePath: string, rootPath?: string): {
  title: string;
  type: 'movie' | 'tv';
  showName: string | null;
  season: number | null;
  episode: number | null;
  year: number | null;
  tvdbId: string | null;
  tmdbId: string | null;
  imdbId: string | null;
} {
  const base = path.basename(filePath, path.extname(filePath));
  const fullNormalized = filePath.split(path.sep).join('/');

  // Detect *arr / Sonarr TV Shows hierarchy:
  // e.g. /Volumes/PVE-Media/TV Shows/Bridgerton (2020) {tvdb-366668}/Season 1/...
  // or /Volumes/PVE-Media/TV Shows/Ed, Edd n Eddy (1999) {tvdb-77466}/Specials (2002-09)/...
  // or /Volumes/PVE-Media/TV Shows/Ed, Edd n Eddy (1999) {tvdb-77466}/EXTRAS/...
  let isUnderTvRoot = false;
  let folderShowName: string | null = null;
  let folderSeasonNum: number | null = null;
  let folderYear: number | null = null;
  let tvdbId: string | null = null;
  let tmdbId: string | null = null;
  let imdbId: string | null = null;

  const tvdbMatch = fullNormalized.match(/\{tvdb-(\d+)\}/i);
  if (tvdbMatch) {
    tvdbId = tvdbMatch[1];
    isUnderTvRoot = true;
  }
  const tmdbMatch = fullNormalized.match(/\{tmdb-(\d+)\}/i);
  if (tmdbMatch) {
    tmdbId = tmdbMatch[1];
  }
  const imdbMatch = fullNormalized.match(/\{imdb-(tt\d+)\}/i);
  if (imdbMatch) {
    imdbId = imdbMatch[1];
  }

  const segments = fullNormalized.split('/').filter(Boolean);
  const tvRootIdx = segments.findIndex((seg) =>
    /^(tv shows|tv|television|series|shows|anime)$/i.test(seg)
  );

  if (tvRootIdx >= 0) {
    isUnderTvRoot = true;
    if (segments.length > tvRootIdx + 1) {
      const rawShowFolder = segments[tvRootIdx + 1];
      const cleanedShow = rawShowFolder
        .replace(/\{[^}]*\}/g, '')
        .replace(/\[[^\]]*\]/g, '')
        .replace(/^Star Wars\s*-\s*/i, '')
        .trim();
      const ym = cleanedShow.match(/\((\d{4})\)/);
      if (ym) folderYear = parseInt(ym[1], 10);
      folderShowName = cleanedShow;
    }
    if (segments.length > tvRootIdx + 2) {
      const rawSeasonFolder = segments[tvRootIdx + 2];
      if (/^(specials|extras|bonus|tv movies|ova|movies|season\s*0+)$/i.test(rawSeasonFolder) || /^(specials|extras)/i.test(rawSeasonFolder)) {
        folderSeasonNum = 0;
      } else {
        const sm = rawSeasonFolder.match(/season\s*(\d{1,4})/i);
        if (sm) folderSeasonNum = parseInt(sm[1], 10);
      }
    }
  } else if (rootPath) {
    const rel = path.relative(rootPath, filePath);
    const parts = rel.split(path.sep).filter(Boolean);
    if (parts.length >= 2) {
      let candidateShow = parts[0];
      if (/^(tv|tv shows|series|shows)$/i.test(candidateShow) && parts.length >= 3) {
        isUnderTvRoot = true;
        candidateShow = parts[1];
      }
      if (!/^season\s*\d+/i.test(candidateShow)) {
        const cleanedShow = candidateShow
          .replace(/\{[^}]*\}/g, '')
          .replace(/\[[^\]]*\]/g, '')
          .replace(/^Star Wars\s*-\s*/i, '')
          .trim();
        const ym = cleanedShow.match(/\((\d{4})\)/);
        if (ym) folderYear = parseInt(ym[1], 10);
        folderShowName = cleanedShow;
      }
      const subFolder = parts[1] || '';
      if (/^(specials|extras|bonus|tv movies)/i.test(subFolder)) {
        isUnderTvRoot = true;
        folderSeasonNum = 0;
      } else if (/^season\s*\d+/i.test(subFolder)) {
        isUnderTvRoot = true;
        const sm = subFolder.match(/season\s*(\d{1,4})/i);
        if (sm) folderSeasonNum = parseInt(sm[1], 10);
      }
    }
  }

  // Match S01E01, S05 E23, S00E04, S2003E01, or 1x01
  const tvMatch =
    base.match(/^(.*?)[.\s_-]+[Ss](\d{1,4})\s*[Ee](\d{1,3})(?:[.\s_-]+(.*))?$/) ||
    base.match(/^(.*?)[.\s_-]+(\d{1,2})x(\d{1,3})(?:[.\s_-]+(.*))?$/);

  if (tvMatch) {
    const parsedShow = tvMatch[1]
      .replace(/[._]/g, ' ')
      .replace(/\{[^}]*\}/g, '')
      .replace(/^Star Wars\s*-\s*/i, '')
      .trim();
    const showName = folderShowName || parsedShow || 'Unknown Show';
    const season = parseInt(tvMatch[2], 10);
    const episode = parseInt(tvMatch[3], 10);
    const rawEp = tvMatch[4]
      ? tvMatch[4].replace(/^\s*-\s*/, '').replace(/[._]/g, ' ').trim()
      : `Episode ${episode}`;
    const epTitle = cleanReleaseGroupNoise(rawEp) || `Episode ${episode}`;
    const ym = showName.match(/\((\d{4})\)/);
    const year = folderYear || (ym ? parseInt(ym[1], 10) : null);
    return {
      title: epTitle,
      type: 'tv',
      showName,
      season,
      episode,
      year,
      tvdbId,
      tmdbId,
      imdbId,
    };
  }

  // If the file is inside a TV Shows directory (e.g., Specials / EXTRAS / TV Movies without SxxExx in filename),
  // keep it in TV Shows under Season 0 (Specials / Extras) instead of misclassifying it as a Movie!
  if (isUnderTvRoot && folderShowName) {
    const cleanShowPrefix = folderShowName.replace(/\(\d{4}\)/g, '').trim();
    let rawTitle = base.replace(/[._]/g, ' ').trim();
    if (cleanShowPrefix) {
      const prefixRe = new RegExp(`^${cleanShowPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[-_]+\\s*`, 'i');
      rawTitle = rawTitle.replace(prefixRe, '');
    }
    rawTitle = rawTitle.replace(/^EXTRA\s*[-_]+\s*/i, '');
    const epTitle = cleanReleaseGroupNoise(rawTitle) || base;
    return {
      title: epTitle,
      type: 'tv',
      showName: folderShowName,
      season: folderSeasonNum ?? 0,
      episode: 1,
      year: folderYear,
      tvdbId,
      tmdbId,
      imdbId,
    };
  }

  const movieMatch = base.match(/^(.*?)[.\s([_-]+(19\d{2}|20\d{2})[)\].\s_-]*/);
  if (movieMatch) {
    const cleanTitle = cleanReleaseGroupNoise(movieMatch[1].replace(/[._]/g, ' '));
    const year = parseInt(movieMatch[2], 10);
    return {
      title: cleanTitle || base,
      type: 'movie',
      showName: null,
      season: null,
      episode: null,
      year,
      tvdbId: null,
      tmdbId,
      imdbId,
    };
  }

  return {
    title: cleanReleaseGroupNoise(base.replace(/[._]/g, ' ')) || base,
    type: 'movie',
    showName: null,
    season: null,
    episode: null,
    year: null,
    tvdbId: null,
    tmdbId,
    imdbId,
  };
}

export interface DiscoveredAlbumDir {
  rootPath: string;
  artistName: string;
  dirPath: string;
  audioFiles: string[];
  videoFiles: string[];
  lrcFiles: Set<string>;
  folderCoverPath: string | null;
}

export interface ScanRootConfig {
  rootPath: string;
  allowAudio: boolean;
  allowVideo: boolean;
}

export function normalizeRootComparisonPath(p: string): string {
  const trimmed = (p || '').trim();
  if (!trimmed) return '';
  let normalized = path.resolve(trimmed).replace(/\\/g, '/');
  if (normalized.length > 1 && !/^[a-zA-Z]:\/$/.test(normalized)) {
    normalized = normalized.replace(/\/+$/, '');
  }
  return /^[a-zA-Z]:\//.test(normalized) ? normalized.toLowerCase() : normalized;
}

export function isPathWithinRoot(filePath: string, rootDir: string): boolean {
  const normFile = normalizeRootComparisonPath(filePath);
  const normRoot = normalizeRootComparisonPath(rootDir);
  if (!normFile || !normRoot) return false;
  if (normRoot === '/') return normFile.startsWith('/');
  if (/^[a-z]:\/$/.test(normRoot)) return normFile.startsWith(normRoot);
  return normFile === normRoot || normFile.startsWith(`${normRoot}/`);
}

export function isPathWithinAnyRoot(filePath: string, roots: string[]): boolean {
  return roots.some((r) => isPathWithinRoot(filePath, r));
}

/**
 * Multi-Phase Non-Blocking Directory Scanner:
 * Phase 1: Scan top-level Artist / Show directories
 * Phase 2: Scan Album directories inside each Artist
 * Phase 3: Build Song & Video catalog from filenames/hierarchy in fast SQLite batches
 * Phase 4: Hydrate detailed ID3/Vorbis tags, lyrics, & Sonic DNA via non-blocking background workers
 *
 * @calledBy electron/rpcHandlers.ts (`indexer:scan`, `db:rebuild`), electron/main.ts, electron/server.ts, electron/cli.ts, reconcileBackgroundWatchers
 * @calls getSettings, getCoreDb, getVideoDb, parseTrackFromHierarchy, parseVideoFilename, backfillTrackUids, hydrateVideoArtwork, scanExtendedMediaSections, rebuildGenreMatrix, startBackgroundMetadataTrickle, scheduleBackgroundLyricImport, scheduleBackgroundSonicAnalysis
 */
