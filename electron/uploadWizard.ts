import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { getAppDataPath } from './runtimeBus';
import { getSettings } from './settings';
import { computeTrackUid, emitPendingApprovalsUpdate, getCoreDb, getStoreDb, getVideoDb } from './db';
import { ForbiddenError, getCallerContext } from './auth/callerContext';
import { logger } from './logger';
import { listNetworkShares } from './shareManager';

export type UploadMediaType =
  | 'music'
  | 'movie'
  | 'tv'
  | 'music_video'
  | 'book'
  | 'audiobook'
  | 'photo';

export interface UploadMetadataMatch {
  id: string;
  title: string;
  subtitle: string;
  year?: number;
  artistOrAuthor?: string;
  albumOrShow?: string;
  season?: number;
  episode?: number;
  coverUrl?: string;
  foreignId?: string;
}

export interface UploadPreviewPlan {
  mediaType: UploadMediaType;
  targetRootDir: string;
  namingSchemeSummary: string;
  items: {
    sourcePath: string;
    destinationPath: string;
    formattedRelativePath: string;
  }[];
}

/**
 * Step 2: Searches *arr / MusicBrainz / TVMaze / OpenLibrary public metadata APIs for official release matching.
 */
export async function searchUploadMetadata(
  mediaType: UploadMediaType,
  query: string
): Promise<UploadMetadataMatch[]> {
  const q = query.trim();
  if (!q) return [];
  const settings = getSettings();
  const results: UploadMetadataMatch[] = [];

  try {
    if (mediaType === 'movie') {
      if (settings.radarrUrl && settings.radarrApiKey) {
        const url = `${settings.radarrUrl.replace(/\/+$/, '')}/api/v3/movie/lookup?term=${encodeURIComponent(q)}`;
        const res = await fetch(url, {
          headers: { 'X-Api-Key': settings.radarrApiKey },
        });
        if (res.ok) {
          const data = (await res.json()) as {
            tmdbId?: number;
            title: string;
            year?: number;
            overview?: string;
            remotePoster?: string;
          }[];
          for (const item of data.slice(0, 12)) {
            results.push({
              id: String(item.tmdbId || item.title),
              title: item.title,
              subtitle: `Movie (${item.year || 'Unknown Year'}) • Radarr TMDB #${item.tmdbId || ''}`,
              year: item.year,
              coverUrl: item.remotePoster,
              foreignId: String(item.tmdbId || ''),
            });
          }
          if (results.length > 0) return results;
        }
      }
      // Fallback public lookup via TVMaze / OMDb-compatible query
      const res = await fetch(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(q)}`);
      if (res.ok) {
        const list = (await res.json()) as {
          show: { id: number; name: string; premiered?: string; image?: { medium?: string } };
        }[];
        for (const item of list.slice(0, 8)) {
          const yr = item.show.premiered ? parseInt(item.show.premiered.slice(0, 4), 10) : undefined;
          results.push({
            id: String(item.show.id),
            title: item.show.name,
            subtitle: `Feature (${yr || 'N/A'})`,
            year: yr,
            coverUrl: item.show.image?.medium,
          });
        }
      }
      return results;
    }

    if (mediaType === 'tv') {
      if (settings.sonarrUrl && settings.sonarrApiKey) {
        const url = `${settings.sonarrUrl.replace(/\/+$/, '')}/api/v3/series/lookup?term=${encodeURIComponent(q)}`;
        const res = await fetch(url, {
          headers: { 'X-Api-Key': settings.sonarrApiKey },
        });
        if (res.ok) {
          const data = (await res.json()) as {
            tvdbId?: number;
            title: string;
            year?: number;
            remotePoster?: string;
          }[];
          for (const item of data.slice(0, 12)) {
            results.push({
              id: String(item.tvdbId || item.title),
              title: item.title,
              subtitle: `TV Series (${item.year || 'N/A'}) • Sonarr TVDB #${item.tvdbId || ''}`,
              year: item.year,
              albumOrShow: item.title,
              season: 1,
              episode: 1,
              coverUrl: item.remotePoster,
              foreignId: String(item.tvdbId || ''),
            });
          }
          if (results.length > 0) return results;
        }
      }
      const res = await fetch(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(q)}`);
      if (res.ok) {
        const list = (await res.json()) as {
          show: { id: number; name: string; premiered?: string; image?: { medium?: string } };
        }[];
        for (const item of list.slice(0, 10)) {
          const yr = item.show.premiered ? parseInt(item.show.premiered.slice(0, 4), 10) : undefined;
          results.push({
            id: String(item.show.id),
            title: item.show.name,
            subtitle: `TV Series (${yr || 'N/A'})`,
            year: yr,
            albumOrShow: item.show.name,
            season: 1,
            episode: 1,
            coverUrl: item.show.image?.medium,
          });
        }
      }
      return results;
    }

    if (mediaType === 'music' || mediaType === 'music_video') {
      if (settings.lidarrUrl && settings.lidarrApiKey) {
        const url = `${settings.lidarrUrl.replace(/\/+$/, '')}/api/v1/album/lookup?term=${encodeURIComponent(q)}`;
        const res = await fetch(url, {
          headers: { 'X-Api-Key': settings.lidarrApiKey },
        });
        if (res.ok) {
          const data = (await res.json()) as {
            foreignAlbumId?: string;
            title: string;
            artist?: { artistName?: string };
            releaseDate?: string;
            remoteCover?: string;
          }[];
          for (const item of data.slice(0, 12)) {
            const artist = item.artist?.artistName || 'Unknown Artist';
            const yr = item.releaseDate ? parseInt(item.releaseDate.slice(0, 4), 10) : undefined;
            results.push({
              id: item.foreignAlbumId || `${artist}-${item.title}`,
              title: item.title,
              subtitle: `${artist} (${yr || 'N/A'}) • Lidarr`,
              year: yr,
              artistOrAuthor: artist,
              albumOrShow: item.title,
              coverUrl: item.remoteCover,
              foreignId: item.foreignAlbumId,
            });
          }
          if (results.length > 0) return results;
        }
      }
      // Fallback MusicBrainz release search
      const mbRes = await fetch(
        `https://musicbrainz.org/ws/2/release/?query=${encodeURIComponent(q)}&fmt=json&limit=10`,
        {
          headers: { 'User-Agent': 'RetroTunes/2.0.0 ( https://retrotunes.local )' },
        }
      );
      if (mbRes.ok) {
        const mbData = (await mbRes.json()) as {
          releases?: {
            id: string;
            title: string;
            date?: string;
            'artist-credit'?: { name: string }[];
          }[];
        };
        for (const rel of mbData.releases || []) {
          const artist = rel['artist-credit']?.[0]?.name || 'Unknown Artist';
          const yr = rel.date ? parseInt(rel.date.slice(0, 4), 10) : undefined;
          results.push({
            id: rel.id,
            title: rel.title,
            subtitle: `${artist} (${yr || 'N/A'}) • MusicBrainz`,
            year: yr,
            artistOrAuthor: artist,
            albumOrShow: rel.title,
            foreignId: rel.id,
          });
        }
      }
      return results;
    }

    if (mediaType === 'book' || mediaType === 'audiobook') {
      const olRes = await fetch(
        `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=10`
      );
      if (olRes.ok) {
        const olData = (await olRes.json()) as {
          docs?: {
            key: string;
            title: string;
            author_name?: string[];
            first_publish_year?: number;
            cover_i?: number;
          }[];
        };
        for (const doc of olData.docs || []) {
          const author = doc.author_name?.[0] || 'Unknown Author';
          results.push({
            id: doc.key,
            title: doc.title,
            subtitle: `${author} (${doc.first_publish_year || 'N/A'})`,
            year: doc.first_publish_year,
            artistOrAuthor: author,
            albumOrShow: doc.title,
            coverUrl: doc.cover_i
              ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg`
              : undefined,
          });
        }
      }
      return results;
    }

    // Photos
    results.push({
      id: q,
      title: q,
      subtitle: `Photo Album •Pictures/${q}`,
      albumOrShow: q,
    });
  } catch (err) {
    logger.warn('LIBRARY', `Metadata search fallback for ${mediaType} "${q}"`, {
      error: String(err),
    }, undefined, 'import');
  }

  return results;
}

/**
 * Step 3: Queries active *arr naming config & rootfolder (if configured) and builds the exact destination preview.
 */
export async function buildUploadPreviewPlan(params: {
  mediaType: UploadMediaType;
  filePaths: string[];
  match: UploadMetadataMatch;
  season?: number;
  episodeStart?: number;
}): Promise<UploadPreviewPlan> {
  const settings = getSettings();
  const { mediaType, filePaths, match } = params;

  let targetRootDir = '';
  let namingSchemeSummary = 'Standard *arr Hierarchy';

  const envMediaDir = process.env.RTUNES_MEDIA_DIR?.trim();
  const baseMusicOrNfs =
    settings.musicRootPath ||
    settings.nfsSharePath ||
    (envMediaDir ? path.join(envMediaDir, 'Music') : '') ||
    settings.localCachePath;

  if (mediaType === 'movie') {
    targetRootDir = settings.videoRootPath || path.join(baseMusicOrNfs, '..', 'Movies');
    if (settings.radarrUrl && settings.radarrApiKey) {
      try {
        const namingRes = await fetch(
          `${settings.radarrUrl.replace(/\/+$/, '')}/api/v3/config/naming`,
          { headers: { 'X-Api-Key': settings.radarrApiKey } }
        );
        if (namingRes.ok) {
          const naming = (await namingRes.json()) as {
            movieFolderFormat?: string;
            standardMovieFormat?: string;
          };
          if (naming.movieFolderFormat || naming.standardMovieFormat) {
            namingSchemeSummary = `Radarr: ${naming.movieFolderFormat || '{Movie Title} ({Release Year})'} / ${naming.standardMovieFormat || '{Movie Title} ({Release Year})'}`;
          }
        }
      } catch {
        // ignore
      }
    }
  } else if (mediaType === 'tv') {
    targetRootDir = settings.tvRootPath || path.join(baseMusicOrNfs, '..', 'TV Shows');
    if (settings.sonarrUrl && settings.sonarrApiKey) {
      try {
        const namingRes = await fetch(
          `${settings.sonarrUrl.replace(/\/+$/, '')}/api/v3/config/naming`,
          { headers: { 'X-Api-Key': settings.sonarrApiKey } }
        );
        if (namingRes.ok) {
          const naming = (await namingRes.json()) as {
            seriesFolderFormat?: string;
            seasonFolderFormat?: string;
            standardEpisodeFormat?: string;
          };
          if (naming.standardEpisodeFormat) {
            namingSchemeSummary = `Sonarr: ${naming.seriesFolderFormat || '{Series Title}'} / ${naming.seasonFolderFormat || 'Season {season:00}'} / ${naming.standardEpisodeFormat}`;
          }
        }
      } catch {
        // ignore
      }
    }
  } else if (mediaType === 'music') {
    targetRootDir = baseMusicOrNfs;
    if (settings.lidarrUrl && settings.lidarrApiKey) {
      try {
        const namingRes = await fetch(
          `${settings.lidarrUrl.replace(/\/+$/, '')}/api/v1/config/naming`,
          { headers: { 'X-Api-Key': settings.lidarrApiKey } }
        );
        if (namingRes.ok) {
          const naming = (await namingRes.json()) as {
            artistFolderFormat?: string;
            standardTrackFormat?: string;
          };
          if (naming.standardTrackFormat) {
            namingSchemeSummary = `Lidarr: ${naming.artistFolderFormat || '{Artist Name}'} / ${naming.standardTrackFormat}`;
          }
        }
      } catch {
        // ignore
      }
    }
  } else if (mediaType === 'music_video') {
    targetRootDir =
      settings.musicVideosRootPath || path.join(baseMusicOrNfs, '..', 'Music Videos');
  } else if (mediaType === 'book') {
    targetRootDir = settings.booksRootPath || path.join(baseMusicOrNfs, '..', 'Books');
  } else if (mediaType === 'audiobook') {
    targetRootDir =
      settings.audiobooksRootPath || path.join(baseMusicOrNfs, '..', 'Audiobooks');
  } else {
    targetRootDir = settings.photosRootPath || path.join(baseMusicOrNfs, '..', 'Photos');
  }

  const clean = (s: string) => s.replace(/[/\\?%*:|"<>]/g, '_').trim();
  const items: UploadPreviewPlan['items'] = [];

  filePaths.forEach((srcPath, idx) => {
    const ext = path.extname(srcPath);
    const baseNoExt = path.basename(srcPath, ext);
    let rel = '';

    if (mediaType === 'movie') {
      const folder = match.year
        ? `${clean(match.title)} (${match.year})`
        : clean(match.title);
      rel = path.join(folder, `${folder}${ext}`);
    } else if (mediaType === 'tv') {
      const showFolder = match.year
        ? `${clean(match.albumOrShow || match.title)} (${match.year})`
        : clean(match.albumOrShow || match.title);
      const seasonNum = params.season ?? match.season ?? 1;
      const epNum = (params.episodeStart ?? match.episode ?? 1) + idx;
      const seasonFolder = `Season ${String(seasonNum).padStart(2, '0')}`;
      const epCode = `S${String(seasonNum).padStart(2, '0')}E${String(epNum).padStart(2, '0')}`;
      rel = path.join(
        showFolder,
        seasonFolder,
        `${clean(match.albumOrShow || match.title)} - ${epCode} - ${clean(baseNoExt)}${ext}`
      );
    } else if (mediaType === 'music') {
      const artistFolder = clean(match.artistOrAuthor || 'Unknown Artist');
      const albumFolder = match.year
        ? `${clean(match.albumOrShow || match.title)} (${match.year})`
        : clean(match.albumOrShow || match.title);
      const trackNum = String(idx + 1).padStart(2, '0');
      const cleanTrack = clean(baseNoExt.replace(/^\d{1,3}\s*[-._)\s]+\s*/, '') || baseNoExt);
      rel = path.join(artistFolder, albumFolder, `${trackNum} - ${cleanTrack}${ext}`);
    } else if (mediaType === 'music_video') {
      const artist = clean(match.artistOrAuthor || 'Unknown Artist');
      const title = clean(match.title || baseNoExt);
      rel = path.join(artist, `${artist} - ${title}${ext}`);
    } else if (mediaType === 'book') {
      const author = clean(match.artistOrAuthor || 'Unknown Author');
      const bookTitle = clean(match.title || baseNoExt);
      rel = path.join(author, bookTitle, `${bookTitle}${ext}`);
    } else if (mediaType === 'audiobook') {
      const author = clean(match.artistOrAuthor || 'Unknown Author');
      const bookTitle = clean(match.title || baseNoExt);
      rel = path.join(author, bookTitle, `${clean(baseNoExt)}${ext}`);
    } else {
      const album = clean(match.albumOrShow || match.title || 'Uploads');
      rel = path.join(album, `${clean(baseNoExt)}${ext}`);
    }

    items.push({
      sourcePath: srcPath,
      formattedRelativePath: rel,
      destinationPath: path.join(targetRootDir, rel),
    });
  });

  return {
    mediaType,
    targetRootDir,
    namingSchemeSummary,
    items,
  };
}

/**
 * Step 4: Copies files to the formatted destination folder on the share,
 * indexes them into local SQLite immediately, and triggers the *arr API check-off command.
 */
async function cleanupStagedSources(plan: UploadPreviewPlan): Promise<void> {
  const stagingRoot = path.resolve(getAppDataPath(), 'staging');
  const candidateDirs = new Set<string>();
  for (const item of plan.items) {
    const resolved = path.resolve(item.sourcePath);
    if (!resolved.startsWith(`${stagingRoot}${path.sep}`)) continue;
    candidateDirs.add(path.dirname(resolved));
    await fsp.rm(resolved, { force: true }).catch(() => {});
  }
  for (const dir of candidateDirs) {
    if (dir === stagingRoot) continue;
    await fsp.rmdir(dir).catch(() => {});
  }
}

function normalizePathForCompare(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isPathWithinRoot(targetPath: string, rootPath: string): boolean {
  const normTarget = normalizePathForCompare(targetPath);
  const normRoot = normalizePathForCompare(rootPath).replace(/[\\/]+$/, '');
  return normTarget === normRoot || normTarget.startsWith(`${normRoot}${path.sep}`);
}

/**
 * Checks whether a POSIX mount point is backed by a mounted filesystem rather than
 * an empty/local directory on the parent filesystem by comparing `stat.dev`.
 * @param mountPoint Absolute mount point directory path.
 * @returns `true` if `mountPoint` exists as a directory on a different device than its parent.
 * @calledBy assertDestinationMountReady
 * @calls fs.existsSync, fs.statSync
 */
function isPosixMountPointActive(mountPoint: string): boolean {
  try {
    if (!fs.existsSync(mountPoint)) return false;
    const mountStat = fs.statSync(mountPoint);
    if (!mountStat.isDirectory()) return false;
    const parentDir = path.dirname(mountPoint);
    if (parentDir === mountPoint) return true;
    const parentStat = fs.statSync(parentDir);
    return mountStat.dev !== parentStat.dev;
  } catch {
    return false;
  }
}

/**
 * Verifies that an upload plan has at least one file and every source path exists on disk.
 * Throws and logs a structured `LIBRARY [import]` error on any missing file instead of silently skipping.
 * @param plan Upload preview plan containing source and destination paths.
 * @returns void
 * @calledBy commitUploadPlanToLibrary, executeUploadAndArrImport
 * @calls fs.existsSync, logger.error
 */
function assertUploadSourcesExist(plan: UploadPreviewPlan): void {
  if (!plan?.items || plan.items.length === 0) {
    logger.error(
      'LIBRARY',
      'Aborted Smart Upload: upload plan contains no files.',
      { mediaType: plan?.mediaType, targetRootDir: plan?.targetRootDir },
      undefined,
      'import'
    );
    throw new Error('Upload plan contains no files to import.');
  }

  const missingPaths = plan.items
    .map((item) => item.sourcePath)
    .filter((src) => !src || !fs.existsSync(src));

  if (missingPaths.length > 0) {
    logger.error(
      'LIBRARY',
      `Aborted Smart Upload: ${missingPaths.length} of ${plan.items.length} source file(s) missing on server.`,
      {
        mediaType: plan.mediaType,
        targetRootDir: plan.targetRootDir,
        missingCount: missingPaths.length,
        totalFiles: plan.items.length,
        sampleMissing: missingPaths.slice(0, 5),
      },
      undefined,
      'import'
    );
    const preview = missingPaths.slice(0, 3).join(', ');
    const suffix = missingPaths.length > 3 ? ` (+${missingPaths.length - 3} more)` : '';
    throw new Error(
      `Source file(s) not found on server (${missingPaths.length}/${plan.items.length}): ${preview}${suffix}. If uploading from a remote client, stage files to the server first.`
    );
  }
}

/**
 * Fails fast before writing when a destination path targets an unmounted `<appData>/mounts/<share>`
 * directory or a registered `network_shares` mount point, preventing accidental writes to local SSD.
 * @param plan Upload preview plan containing `targetRootDir` and destination items.
 * @returns void
 * @calledBy commitUploadPlanToLibrary, executeUploadAndArrImport
 * @calls getAppDataPath, listNetworkShares, isPosixMountPointActive, fs.existsSync, fs.readdirSync, logger.error
 */
function assertDestinationMountReady(plan: UploadPreviewPlan): void {
  if (!plan.targetRootDir || !plan.targetRootDir.trim()) {
    logger.error(
      'LIBRARY',
      'Aborted Smart Upload: no target media root directory configured.',
      { mediaType: plan.mediaType },
      undefined,
      'import'
    );
    throw new Error(`No target library root directory is configured for "${plan.mediaType}".`);
  }

  const mountsRoot = path.resolve(getAppDataPath(), 'mounts');
  let registeredShares: ReturnType<typeof listNetworkShares> = [];
  try {
    registeredShares = listNetworkShares();
  } catch {
    registeredShares = [];
  }

  const candidatePaths = Array.from(
    new Set([plan.targetRootDir, ...plan.items.map((item) => item.destinationPath)].filter(Boolean))
  );

  for (const candidate of candidatePaths) {
    const resolvedCandidate = path.resolve(candidate);

    // 1. Managed <appData>/mounts/<share> path guard
    if (isPathWithinRoot(resolvedCandidate, mountsRoot) && normalizePathForCompare(resolvedCandidate) !== normalizePathForCompare(mountsRoot)) {
      const rel = path.relative(mountsRoot, resolvedCandidate);
      const shareDirName = rel.split(path.sep).filter(Boolean)[0];
      if (shareDirName) {
        const mountPoint = path.join(mountsRoot, shareDirName);
        const matchedShare = registeredShares.find(
          (s) => s.mount_point && normalizePathForCompare(s.mount_point) === normalizePathForCompare(mountPoint)
        );
        const mounted =
          process.platform !== 'win32'
            ? isPosixMountPointActive(mountPoint)
            : Boolean(matchedShare?.is_mounted && fs.existsSync(mountPoint));
        if (!mounted) {
          logger.error(
            'LIBRARY',
            'Aborted Smart Upload: destination network share mount point is not mounted.',
            {
              mountPoint,
              targetPath: resolvedCandidate,
              shareName: matchedShare?.name,
              shareHost: matchedShare?.host,
            },
            undefined,
            'import'
          );
          throw new Error(
            `Destination network share${matchedShare ? ` "${matchedShare.name}"` : ''} is not mounted (${mountPoint}). Mount the share before uploading.`
          );
        }
      }
    }

    // 2. Any registered network_shares mount_point guard (e.g. /Volumes/..., /mnt/..., UNC)
    for (const share of registeredShares) {
      if (!share.mount_point) continue;
      if (!isPathWithinRoot(resolvedCandidate, share.mount_point)) continue;
      const resolvedMount = path.resolve(share.mount_point);
      let mounted = false;
      if (process.platform !== 'win32') {
        mounted = isPosixMountPointActive(resolvedMount);
      } else {
        try {
          mounted = Boolean(share.is_mounted && fs.existsSync(resolvedMount));
          if (mounted) fs.readdirSync(resolvedMount);
        } catch {
          mounted = false;
        }
      }
      if (!mounted) {
        logger.error(
          'LIBRARY',
          'Aborted Smart Upload: registered network share is not mounted.',
          {
            mountPoint: resolvedMount,
            targetPath: resolvedCandidate,
            shareName: share.name,
            shareHost: share.host,
            status: share.status,
          },
          undefined,
          'import'
        );
        throw new Error(
          `Destination network share "${share.name}" is not mounted (${resolvedMount}). Mount the share before uploading.`
        );
      }
    }
  }
}

/**
 * Copies staged/local upload files into the formatted destination library path,
 * indexes them into local SQLite, and triggers any configured *arr import scan.
 * Fails fast if any source file is missing, if a target network share is unmounted,
 * or if zero files are copied.
 * @param params Upload plan, matched release metadata, and optional TV season/episode start.
 * @returns Copy count, *arr trigger status, status message, and destination directory.
 * @calledBy executeUploadAndArrImport, approvePendingUpload
 * @calls assertUploadSourcesExist, assertDestinationMountReady, fsp.mkdir, fsp.copyFile, getCoreDb, getVideoDb, logger.error, logger.warn
 */
async function commitUploadPlanToLibrary(params: {
  plan: UploadPreviewPlan;
  match: UploadMetadataMatch;
  season?: number;
  episodeStart?: number;
}): Promise<{
  copiedCount: number;
  arrTriggered: boolean;
  arrMessage: string;
  firstDestDir: string;
}> {
  const { plan, match } = params;
  assertUploadSourcesExist(plan);
  assertDestinationMountReady(plan);

  const settings = getSettings();
  const coreDb = getCoreDb();
  const videoDb = getVideoDb();
  let copiedCount = 0;

  let targetOwnership: { uid: number; gid: number } | null = null;
  if (process.platform !== 'win32' && plan.targetRootDir) {
    let probeDir = path.resolve(plan.targetRootDir);
    while (probeDir && !fs.existsSync(probeDir)) {
      const parent = path.dirname(probeDir);
      if (parent === probeDir) break;
      probeDir = parent;
    }
    if (probeDir && fs.existsSync(probeDir)) {
      const st = fs.statSync(probeDir);
      targetOwnership = { uid: st.uid, gid: st.gid };
    }
  }

  const alignPosixPerms = async (targetPath: string, mode: number) => {
    if (process.platform === 'win32') return;
    await fsp.chmod(targetPath, mode).catch(() => {});
    if (targetOwnership) {
      await fsp.chown(targetPath, targetOwnership.uid, targetOwnership.gid).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'EPERM') throw err;
      });
    }
  };

  for (let i = 0; i < plan.items.length; i++) {
    const item = plan.items[i];
    if (!fs.existsSync(item.sourcePath)) {
      logger.error(
        'LIBRARY',
        `Smart Upload source file vanished before copy: ${item.sourcePath}`,
        { sourcePath: item.sourcePath, destinationPath: item.destinationPath, index: i },
        undefined,
        'import'
      );
      throw new Error(`Source file not found during copy: ${item.sourcePath}`);
    }
    const destDir = path.dirname(item.destinationPath);
    const rootResolved = path.resolve(plan.targetRootDir || destDir);
    const missingDirs: string[] = [];
    let cursor = path.resolve(destDir);
    while (cursor && !fs.existsSync(cursor)) {
      missingDirs.unshift(cursor);
      if (cursor === rootResolved) break;
      const parent = path.dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }
    await fsp.mkdir(destDir, { recursive: true, mode: 0o775 });
    for (const createdDir of missingDirs) {
      await alignPosixPerms(createdDir, 0o775);
    }
    await fsp.copyFile(item.sourcePath, item.destinationPath);
    await alignPosixPerms(item.destinationPath, 0o664);
    copiedCount++;

    const ext = path.extname(item.destinationPath).replace('.', '').toUpperCase();
    const baseTitle = path
      .basename(item.destinationPath, path.extname(item.destinationPath))
      .replace(/^\d{1,3}\s*[-._)\s]+\s*/, '');

    if (plan.mediaType === 'music') {
      const artistName = match.artistOrAuthor || 'Unknown Artist';
      const albumName = match.albumOrShow || match.title;
      const trackUid = computeTrackUid({
        artist: artistName,
        album: albumName,
        disc_num: 1,
        track_num: i + 1,
        title: baseTitle,
        duration: 0,
      });
      coreDb.prepare(`
        INSERT INTO tracks (
          track_uid, title, artist, album, genre, track_num, disc_num, year, duration,
          format, bitrate, remote_nfs_path, metadata_loaded
        ) VALUES (?, ?, ?, ?, '', ?, 1, ?, 0, ?, 0, ?, 0)
        ON CONFLICT(remote_nfs_path) DO UPDATE SET
          track_uid = COALESCE(tracks.track_uid, excluded.track_uid),
          title = excluded.title,
          artist = excluded.artist,
          album = excluded.album
      `).run(
        trackUid,
        baseTitle,
        artistName,
        albumName,
        i + 1,
        match.year || 0,
        ext,
        item.destinationPath
      );
    } else if (plan.mediaType === 'movie' || plan.mediaType === 'tv' || plan.mediaType === 'music_video') {
      const seasonNum = params.season ?? match.season ?? 1;
      const epNum = (params.episodeStart ?? match.episode ?? 1) + i;
      videoDb.prepare(`
        INSERT INTO videos (
          title, type, show_name, artist, season, episode, year, duration,
          format, remote_nfs_path
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
        ON CONFLICT(remote_nfs_path) DO UPDATE SET
          title = excluded.title,
          type = excluded.type
      `).run(
        plan.mediaType === 'movie' ? match.title : baseTitle,
        plan.mediaType,
        plan.mediaType === 'tv' ? match.albumOrShow || match.title : null,
        plan.mediaType === 'music_video' ? match.artistOrAuthor || 'Unknown Artist' : null,
        plan.mediaType === 'tv' ? seasonNum : null,
        plan.mediaType === 'tv' ? epNum : null,
        match.year || null,
        ext,
        item.destinationPath
      );
    } else if (plan.mediaType === 'book') {
      videoDb.prepare(`
        INSERT INTO books (title, author, year, format, remote_nfs_path)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(remote_nfs_path) DO UPDATE SET title = excluded.title
      `).run(
        match.title || baseTitle,
        match.artistOrAuthor || 'Unknown Author',
        match.year || null,
        ext,
        item.destinationPath
      );
    } else if (plan.mediaType === 'audiobook') {
      videoDb.prepare(`
        INSERT INTO audiobooks (title, author, remote_nfs_path)
        VALUES (?, ?, ?)
        ON CONFLICT(remote_nfs_path) DO UPDATE SET title = excluded.title
      `).run(
        match.title || baseTitle,
        match.artistOrAuthor || 'Unknown Author',
        item.destinationPath
      );
    } else if (plan.mediaType === 'photo') {
      videoDb.prepare(`
        INSERT INTO photos (title, album_name, remote_nfs_path)
        VALUES (?, ?, ?)
        ON CONFLICT(remote_nfs_path) DO UPDATE SET title = excluded.title
      `).run(baseTitle, match.albumOrShow || match.title || 'Uploads', item.destinationPath);
    }
  }

  if (copiedCount === 0) {
    logger.error(
      'LIBRARY',
      'Smart Upload failed: 0 files were copied to the destination library.',
      {
        mediaType: plan.mediaType,
        targetRootDir: plan.targetRootDir,
        plannedFiles: plan.items.length,
      },
      undefined,
      'import'
    );
    throw new Error(`Upload failed: 0 files were copied to ${plan.targetRootDir}.`);
  }

  // Trigger *arr check-off scan command
  let arrTriggered = false;
  let arrMessage = 'Indexed in local rTunes database.';
  const firstDestDir =
    plan.items.length > 0 ? path.dirname(plan.items[0].destinationPath) : plan.targetRootDir;

  try {
    if (plan.mediaType === 'movie' && settings.radarrUrl && settings.radarrApiKey) {
      const res = await fetch(`${settings.radarrUrl.replace(/\/+$/, '')}/api/v3/command`, {
        method: 'POST',
        headers: {
          'X-Api-Key': settings.radarrApiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: 'DownloadedMoviesScan',
          path: firstDestDir,
        }),
      });
      arrTriggered = res.ok;
      arrMessage = res.ok
        ? `Triggered Radarr DownloadedMoviesScan on ${firstDestDir}`
        : `Radarr scan returned HTTP ${res.status}`;
    } else if (plan.mediaType === 'tv' && settings.sonarrUrl && settings.sonarrApiKey) {
      const res = await fetch(`${settings.sonarrUrl.replace(/\/+$/, '')}/api/v3/command`, {
        method: 'POST',
        headers: {
          'X-Api-Key': settings.sonarrApiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: 'DownloadedEpisodesScan',
          path: firstDestDir,
        }),
      });
      arrTriggered = res.ok;
      arrMessage = res.ok
        ? `Triggered Sonarr DownloadedEpisodesScan on ${firstDestDir}`
        : `Sonarr scan returned HTTP ${res.status}`;
    } else if (plan.mediaType === 'music' && settings.lidarrUrl && settings.lidarrApiKey) {
      const res = await fetch(`${settings.lidarrUrl.replace(/\/+$/, '')}/api/v1/command`, {
        method: 'POST',
        headers: {
          'X-Api-Key': settings.lidarrApiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: 'DownloadedAlbumsScan',
          path: firstDestDir,
        }),
      });
      arrTriggered = res.ok;
      arrMessage = res.ok
        ? `Triggered Lidarr DownloadedAlbumsScan on ${firstDestDir}`
        : `Lidarr scan returned HTTP ${res.status}`;
    } else if (plan.mediaType === 'book' && settings.chaptarrUrl && settings.chaptarrApiKey) {
      const res = await fetch(`${settings.chaptarrUrl.replace(/\/+$/, '')}/api/v1/command`, {
        method: 'POST',
        headers: {
          'X-Api-Key': settings.chaptarrApiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: 'RescanAuthor',
        }),
      });
      arrTriggered = res.ok;
      arrMessage = res.ok
        ? 'Triggered Chaptarr RescanAuthor'
        : `Chaptarr scan returned HTTP ${res.status}`;
    }
  } catch (err) {
    logger.warn('LIBRARY', '*arr scan command failed', { error: String(err), firstDestDir }, undefined, 'import');
  }

  return {
    copiedCount,
    arrTriggered,
    arrMessage,
    firstDestDir,
  };
}

/**
 * Step 4: Either queues upload into staging for Label approval (`mediaUpload === 1`)
 * or copies files immediately to the library root, indexes them, and triggers *arr scan (`mediaUpload >= 2`).
 * Logs caller username, target root, and fails fast if source files or destination share mounts are invalid.
 * @param params Upload preview plan, release match metadata, and optional TV season/episode start.
 * @returns Import execution result including approval status, copy count, and *arr scan message.
 * @calledBy electron/rpc/store.ts (`upload:execute`)
 * @calls getCallerContext, assertUploadSourcesExist, assertDestinationMountReady, commitUploadPlanToLibrary, cleanupStagedSources, getStoreDb, emitPendingApprovalsUpdate, logger.info
 */
export async function executeUploadAndArrImport(params: {
  plan: UploadPreviewPlan;
  match: UploadMetadataMatch;
  season?: number;
  episodeStart?: number;
}): Promise<{
  ok: boolean;
  queuedForApproval?: boolean;
  approvalId?: number;
  copiedCount: number;
  arrTriggered: boolean;
  arrMessage: string;
}> {
  const caller = getCallerContext();
  const uploadLevel = caller.isSuperAdmin ? 2 : caller.permissions.mediaUpload;
  if (uploadLevel < 1) {
    throw new ForbiddenError('Your role does not allow media uploads.');
  }

  const { plan, match } = params;
  const firstDestDir =
    plan.items.length > 0 ? path.dirname(plan.items[0].destinationPath) : plan.targetRootDir;

  logger.info(
    'LIBRARY',
    `Starting Smart Upload (${plan.mediaType}) by "${caller.username}" -> "${plan.targetRootDir}" (${plan.items.length} file(s))`,
    {
      username: caller.username,
      mediaType: plan.mediaType,
      title: match.title,
      targetRootDir: plan.targetRootDir,
      destinationPath: firstDestDir || plan.targetRootDir,
      fileCount: plan.items.length,
      uploadLevel,
    },
    undefined,
    'import'
  );

  assertUploadSourcesExist(plan);
  assertDestinationMountReady(plan);

  if (uploadLevel === 1) {
    const info = getStoreDb()
      .prepare(
        `INSERT INTO upload_history (
           media_type, title, destination_path, file_count, arr_triggered,
           approval_status, requested_by_user_id, requested_by_username, staged_payload_json
         ) VALUES (?, ?, ?, ?, 0, 'pending', ?, ?, ?)`
      )
      .run(
        plan.mediaType,
        match.title,
        firstDestDir || plan.targetRootDir,
        plan.items.length,
        caller.userId,
        caller.username,
        JSON.stringify(params)
      );
    const approvalId = Number(info.lastInsertRowid);
    emitPendingApprovalsUpdate();
    logger.info(
      'LIBRARY',
      `Staged Smart Upload #${approvalId} (${plan.mediaType}) by "${caller.username}" awaiting Label approval.`,
      {
        approvalId,
        username: caller.username,
        mediaType: plan.mediaType,
        title: match.title,
        fileCount: plan.items.length,
        targetRootDir: plan.targetRootDir,
        destinationPath: firstDestDir || plan.targetRootDir,
      },
      undefined,
      'import'
    );
    return {
      ok: true,
      queuedForApproval: true,
      approvalId,
      copiedCount: 0,
      arrTriggered: false,
      arrMessage: 'Staged for Label approval before moving files into library.',
    };
  }

  const committed = await commitUploadPlanToLibrary(params);
  await cleanupStagedSources(plan);

  logger.info(
    'LIBRARY',
    `Completed Smart Upload (${plan.mediaType}) by "${caller.username}": ${committed.copiedCount} files copied to "${plan.targetRootDir}", arrTriggered=${committed.arrTriggered}`,
    {
      mediaType: plan.mediaType,
      title: match.title,
      copiedCount: committed.copiedCount,
      targetRootDir: plan.targetRootDir,
      destinationPath: committed.firstDestDir || plan.targetRootDir,
      arrTriggered: committed.arrTriggered,
      arrMessage: committed.arrMessage,
      username: caller.username,
    },
    undefined,
    'import'
  );

  try {
    getStoreDb()
      .prepare(
        `INSERT INTO upload_history (
           media_type, title, destination_path, file_count, arr_triggered,
           approval_status, requested_by_user_id, requested_by_username
         ) VALUES (?, ?, ?, ?, ?, 'approved', ?, ?)`
      )
      .run(
        plan.mediaType,
        match.title,
        committed.firstDestDir || plan.targetRootDir,
        committed.copiedCount,
        committed.arrTriggered ? 1 : 0,
        caller.userId,
        caller.username
      );
  } catch {
    // ignore upload history error
  }

  return {
    ok: true,
    queuedForApproval: false,
    copiedCount: committed.copiedCount,
    arrTriggered: committed.arrTriggered,
    arrMessage: committed.arrMessage,
  };
}

export async function approvePendingUpload(
  id: number,
  reviewer: { userId: number | null; username: string }
): Promise<{
  ok: boolean;
  copiedCount: number;
  arrTriggered: boolean;
  arrMessage: string;
}> {
  const db = getStoreDb();
  const row = db.prepare('SELECT * FROM upload_history WHERE id = ?').get(id) as any;
  if (!row) throw new Error(`Pending upload #${id} not found.`);
  if (row.approval_status !== 'pending') {
    throw new Error(`Upload #${id} is already "${row.approval_status}".`);
  }
  const staged = JSON.parse(row.staged_payload_json || '{}') as {
    plan: UploadPreviewPlan;
    match: UploadMetadataMatch;
    season?: number;
    episodeStart?: number;
  };
  if (!staged?.plan?.items) {
    throw new Error(`Upload #${id} is missing staged upload payload.`);
  }

  const committed = await commitUploadPlanToLibrary(staged);
  await cleanupStagedSources(staged.plan);

  db.prepare(
    `UPDATE upload_history SET
       approval_status = 'approved',
       destination_path = ?,
       file_count = ?,
       arr_triggered = ?,
       reviewed_by_user_id = ?,
       reviewed_at = datetime('now')
     WHERE id = ?`
  ).run(
    committed.firstDestDir || row.destination_path,
    committed.copiedCount,
    committed.arrTriggered ? 1 : 0,
    reviewer.userId,
    id
  );

  logger.info('LIBRARY', `Approved & imported staged upload #${id} by ${reviewer.username}`, {
    copiedCount: committed.copiedCount,
    destinationPath: committed.firstDestDir || row.destination_path,
    arrTriggered: committed.arrTriggered,
    arrMessage: committed.arrMessage,
  }, undefined, 'import');
  emitPendingApprovalsUpdate();

  return {
    ok: true,
    copiedCount: committed.copiedCount,
    arrTriggered: committed.arrTriggered,
    arrMessage: committed.arrMessage,
  };
}

export async function rejectPendingUpload(
  id: number,
  reviewer: { userId: number | null; username: string },
  reason?: string
): Promise<{ ok: boolean }> {
  const db = getStoreDb();
  const row = db.prepare('SELECT * FROM upload_history WHERE id = ?').get(id) as any;
  if (!row) throw new Error(`Pending upload #${id} not found.`);
  if (row.approval_status !== 'pending') {
    throw new Error(`Upload #${id} is already "${row.approval_status}".`);
  }
  try {
    const staged = JSON.parse(row.staged_payload_json || '{}') as { plan?: UploadPreviewPlan };
    if (staged?.plan) {
      await cleanupStagedSources(staged.plan);
    }
  } catch {
    // ignore invalid staged payload during rejection cleanup
  }
  db.prepare(
    `UPDATE upload_history SET
       approval_status = 'rejected',
       reviewed_by_user_id = ?,
       reviewed_at = datetime('now'),
       rejection_reason = ?
     WHERE id = ?`
  ).run(reviewer.userId, reason || '', id);
  logger.info('LIBRARY', `Rejected staged upload #${id} by ${reviewer.username}`, { reason }, undefined, 'import');
  emitPendingApprovalsUpdate();
  return { ok: true };
}
