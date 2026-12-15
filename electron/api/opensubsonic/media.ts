import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { TrackRow } from '../../db';
import { logger } from '../../logger';
import { serveByteRangeFile } from '../../mediaServer';
import { resolveReachableTrackPath } from '../../trackSources';
import {
  SubsonicRequestContext,
  sendSubsonicError,
  decodeArtistId,
  decodeAlbumId,
  parseNumericTrackId,
} from './format';

export function handleMediaEndpoint(ctx: SubsonicRequestContext): boolean {
  const { req, res, params, format, endpoint, scopes, db, settings } = ctx;

  if (endpoint === 'stream' || endpoint === 'download') {
    if (scopes && !scopes.includes('music:stream')) {
      sendSubsonicError(res, format, 50, 'API key lacks music:stream scope.', 403);
      return true;
    }
    const tid = parseNumericTrackId(params.get('id') || '');
    if (!tid) {
      sendSubsonicError(res, format, 10, 'Missing song id.', 400);
      return true;
    }
    const track = db.prepare('SELECT * FROM tracks WHERE id = ?').get(tid) as
      | TrackRow
      | undefined;
    if (!track) {
      sendSubsonicError(res, format, 70, 'Song not found.', 404);
      return true;
    }
    const filePath = resolveReachableTrackPath(track);
    if (!filePath || !fs.existsSync(filePath)) {
      sendSubsonicError(res, format, 70, 'Audio file unavailable on host.', 404);
      return true;
    }

    if (endpoint === 'download') {
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${path.basename(filePath).replace(/"/g, '')}"`
      );
      serveByteRangeFile(filePath, req, res);
      return true;
    }

    const maxBitRate = Number(params.get('maxBitRate')) || 0;
    const reqFormat = (params.get('format') || 'raw').toLowerCase();
    const ffmpegBin = settings.ffmpegBinaryPath || 'ffmpeg';
    const shouldTranscode =
      settings.transcoderEnabled !== false &&
      reqFormat !== 'raw' &&
      maxBitRate > 0 &&
      (track.bitrate <= 0 || maxBitRate < track.bitrate) &&
      (ffmpegBin === 'ffmpeg' || fs.existsSync(ffmpegBin));

    if (shouldTranscode) {
      const targetFormat = reqFormat === 'opus' ? 'opus' : reqFormat === 'aac' ? 'adts' : 'mp3';
      const mime =
        targetFormat === 'opus'
          ? 'audio/ogg'
          : targetFormat === 'adts'
          ? 'audio/aac'
          : 'audio/mpeg';
      res.writeHead(200, {
        'Content-Type': mime,
        'Access-Control-Allow-Origin': '*',
      });
      const ff = spawn(ffmpegBin, [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        filePath,
        '-vn',
        '-b:a',
        `${maxBitRate}k`,
        '-f',
        targetFormat,
        'pipe:1',
      ]);
      ff.stdout.pipe(res);
      ff.on('error', (err) => {
        logger.warn(
          'API',
          'OpenSubsonic FFmpeg transcode error',
          { error: err.message },
          undefined,
          'opensubsonic'
        );
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
      req.on('close', () => {
        ff.kill('SIGKILL');
      });
      return true;
    }

    serveByteRangeFile(filePath, req, res);
    return true;
  }

  if (endpoint === 'getCoverArt') {
    const rawId = (params.get('id') || '').trim();
    let coverPath = '';

    const tid = parseNumericTrackId(rawId);
    if (tid) {
      const row = db
        .prepare('SELECT cover_art_path FROM tracks WHERE id = ?')
        .get(tid) as { cover_art_path: string | null } | undefined;
      coverPath = row?.cover_art_path || '';
    } else if (rawId.startsWith('al_')) {
      const decoded = decodeAlbumId(rawId);
      if (decoded) {
        const row = db
          .prepare(
            "SELECT cover_art_path FROM tracks WHERE artist = ? AND album = ? AND cover_art_path IS NOT NULL AND cover_art_path != '' LIMIT 1"
          )
          .get(decoded.artist, decoded.album) as { cover_art_path: string } | undefined;
        coverPath = row?.cover_art_path || '';
      }
    } else if (rawId.startsWith('ar_')) {
      const artistName = decodeArtistId(rawId);
      if (artistName) {
        const row = db
          .prepare(
            "SELECT cover_art_path FROM tracks WHERE artist = ? AND cover_art_path IS NOT NULL AND cover_art_path != '' LIMIT 1"
          )
          .get(artistName) as { cover_art_path: string } | undefined;
        coverPath = row?.cover_art_path || '';
      }
    }

    if (!coverPath || !fs.existsSync(coverPath)) {
      sendSubsonicError(res, format, 70, 'Cover art not found.', 404);
      return true;
    }
    serveByteRangeFile(coverPath, req, res);
    return true;
  }


  return false;
}
