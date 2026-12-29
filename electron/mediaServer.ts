import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { getCoreDb, getVideoDb, TrackRow, VideoRow } from './db';
import { getSettings } from './settings';
import { logger } from './logger';
import { resolveReachableTrackPath } from './trackSources';
import { detectHardwareEncoder } from './transcoder/binaryManager';

let serverPort = 0;
let mediaServerInstance: http.Server | null = null;

const MIME_MAP: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.aiff': 'audio/aiff',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
};

const DEFAULT_IMAGE_CACHE_CONTROL = 'private, max-age=86400, must-revalidate';

export interface ServeByteRangeOptions {
  /** Override Cache-Control header (defaults to private, max-age=86400, must-revalidate for image/*). */
  cacheControl?: string;
}

function buildWeakEtag(size: number, mtimeMs: number): string {
  return `W/"${size.toString(16)}-${Math.trunc(mtimeMs).toString(16)}"`;
}

function matchesIfNoneMatch(headerValue: string, etag: string): boolean {
  const trimmed = headerValue.trim();
  if (!trimmed) return false;
  if (trimmed === '*') return true;
  const normalize = (tag: string) => tag.trim().replace(/^W\//i, '');
  const target = normalize(etag);
  return trimmed.split(',').some((candidate) => normalize(candidate) === target);
}

function isNotModified(
  req: http.IncomingMessage,
  etag: string,
  mtimeMs: number
): boolean {
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return false;

  const ifNoneMatch = req.headers['if-none-match'];
  const inmStr = Array.isArray(ifNoneMatch) ? ifNoneMatch.join(',') : ifNoneMatch;
  if (inmStr && inmStr.trim()) {
    return matchesIfNoneMatch(inmStr, etag);
  }

  const ifModifiedSince = req.headers['if-modified-since'];
  const imsStr = Array.isArray(ifModifiedSince) ? ifModifiedSince[0] : ifModifiedSince;
  if (imsStr && imsStr.trim()) {
    const imsMs = Date.parse(imsStr);
    if (Number.isFinite(imsMs)) {
      // HTTP dates have 1-second resolution; truncate mtimeMs to whole seconds.
      const fileSecMs = Math.floor(mtimeMs / 1000) * 1000;
      return fileSecMs <= imsMs;
    }
  }

  return false;
}

/**
 * Streams a local media or artwork file with byte-range (`206`), conditional
 * revalidation (`ETag`, `Last-Modified`, `304 Not Modified`), and image caching
 * headers (`Cache-Control` for `image/*`).
 *
 * @param filePath Absolute path to the local file to serve.
 * @param req Incoming HTTP request (`range`, `if-none-match`, `if-modified-since`, `method`).
 * @param res Outgoing HTTP response.
 * @param options Optional response overrides (e.g., custom `cacheControl`).
 * @returns void
 * @calledBy handleMediaHttpRequest, handleMediaEndpoint (electron/api/opensubsonic/media.ts)
 * @calls buildWeakEtag, isNotModified, fs.statSync, fs.createReadStream
 */
export function serveByteRangeFile(
  filePath: string,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  options?: ServeByteRangeOptions
): void {
  const existingOrigin = res.getHeader('Access-Control-Allow-Origin');
  const corsHeader: Record<string, string> = existingOrigin
    ? {}
    : { 'Access-Control-Allow-Origin': '*' };

  if (!filePath || !fs.existsSync(filePath)) {
    res.writeHead(404, corsHeader);
    res.end('File not found');
    return;
  }

  const stat = fs.statSync(filePath);
  const total = stat.size;
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_MAP[ext] || 'application/octet-stream';
  const etag = buildWeakEtag(total, stat.mtimeMs);
  const lastModified = stat.mtime.toUTCString();
  const cacheControl =
    options?.cacheControl ??
    (contentType.startsWith('image/') ? DEFAULT_IMAGE_CACHE_CONTROL : undefined);

  const cacheHeaders: Record<string, string> = {
    ETag: etag,
    'Last-Modified': lastModified,
    ...(cacheControl ? { 'Cache-Control': cacheControl } : {}),
  };

  if (isNotModified(req, etag, stat.mtimeMs)) {
    res.writeHead(304, {
      ...cacheHeaders,
      ...corsHeader,
    });
    res.end();
    return;
  }

  const isHead = (req.method || 'GET').toUpperCase() === 'HEAD';
  const range = req.headers.range;

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const rawEnd = parts[1] ? parseInt(parts[1], 10) : total - 1;
    const end = Number.isFinite(rawEnd) ? Math.min(rawEnd, total - 1) : total - 1;

    if (!Number.isFinite(start) || start < 0 || start >= total || end < start) {
      res.writeHead(416, {
        'Content-Range': `bytes */${total}`,
        ...cacheHeaders,
        ...corsHeader,
      });
      res.end();
      return;
    }

    const chunkSize = end - start + 1;

    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': contentType,
      ...cacheHeaders,
      ...corsHeader,
    });

    if (isHead) {
      res.end();
      return;
    }

    const stream = fs.createReadStream(filePath, { start, end });
    stream.pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': total,
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      ...cacheHeaders,
      ...corsHeader,
    });

    if (isHead) {
      res.end();
      return;
    }

    fs.createReadStream(filePath).pipe(res);
  }
}

export function handleMediaHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse
): boolean {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  if (
    url.pathname !== '/track' &&
    url.pathname !== '/video' &&
    url.pathname !== '/artwork'
  ) {
    return false;
  }

  if (url.pathname === '/track') {
    const uid = url.searchParams.get('uid')?.trim();
    const id = Number(url.searchParams.get('id'));
    const coreDb = getCoreDb();
    const track = (
      uid
        ? coreDb.prepare('SELECT * FROM tracks WHERE track_uid = ?').get(uid)
        : coreDb.prepare('SELECT * FROM tracks WHERE id = ?').get(id)
    ) as TrackRow | undefined;
    if (!track) {
      res.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
      res.end('Track not found');
      return true;
    }
    const filePath = resolveReachableTrackPath(track);
    if (track.local_cache_path) {
      getVideoDb()
        .prepare("UPDATE cache_jobs SET last_accessed = datetime('now') WHERE item_type = 'audio' AND item_id = ?")
        .run(track.id);
    }
    serveByteRangeFile(filePath, req, res);
    return true;
  }

  if (url.pathname === '/video') {
    const id = Number(url.searchParams.get('id'));
    const video = getVideoDb().prepare('SELECT * FROM videos WHERE id = ?').get(id) as VideoRow | undefined;
    if (!video) {
      res.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
      res.end('Video not found');
      return true;
    }

    const filePath =
      video.local_cache_path && fs.existsSync(video.local_cache_path)
        ? video.local_cache_path
        : video.remote_nfs_path;

    if (!filePath || !fs.existsSync(filePath)) {
      res.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
      res.end('Video file not found on disk');
      return true;
    }

    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.mkv' || ext === '.avi') {
      const settings = getSettings();
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Access-Control-Allow-Origin': '*',
      });

      const encoder = detectHardwareEncoder(settings.ffmpegBinaryPath, settings.hardwareAccelMode);
      const videoCodecArgs =
        encoder === 'libx264'
          ? ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23']
          : ['-c:v', encoder, '-b:v', '2500k'];

      const ff = spawn(settings.ffmpegBinaryPath, [
        '-i',
        filePath,
        ...videoCodecArgs,
        '-c:a',
        'aac',
        '-b:a',
        '160k',
        '-ac',
        '2',
        '-f',
        'mp4',
        '-movflags',
        'frag_keyframe+empty_moov+default_base_moof',
        'pipe:1',
      ]);

      ff.stdout.pipe(res);
      req.on('close', () => {
        ff.kill('SIGKILL');
      });
      return true;
    }

    serveByteRangeFile(filePath, req, res);
    return true;
  }

  const filePath = url.searchParams.get('path') || '';
  serveByteRangeFile(filePath, req, res);
  return true;
}

export function startMediaServer(): Promise<number> {
  if (mediaServerInstance && serverPort > 0) {
    return Promise.resolve(serverPort);
  }

  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        if (handleMediaHttpRequest(req, res)) return;
        res.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
        res.end('Not found');
      } catch (err) {
        logger.error('PLAYBACK', 'Media streaming server error', err);
        res.writeHead(500, { 'Access-Control-Allow-Origin': '*' });
        res.end('Internal Server Error');
      }
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        serverPort = addr.port;
        mediaServerInstance = server;
        logger.info('PLAYBACK', `Embedded local media streaming server listening on http://127.0.0.1:${serverPort}`);
        resolve(serverPort);
      } else {
        reject(new Error('Failed to bind media server port'));
      }
    });
  });
}

export function getMediaServerPort(): number {
  return serverPort;
}
