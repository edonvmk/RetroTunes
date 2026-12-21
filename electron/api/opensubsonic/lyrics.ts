import fs from 'fs';
import { logger } from '../../logger';
import {
  SubsonicRequestContext,
  sendSubsonicResponse,
  parseNumericTrackId,
} from './format';

const MAX_LRC_FILE_BYTES = 2 * 1024 * 1024;
const LRC_TIMESTAMP_RE = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,6}))?\]/g;
const LRC_OFFSET_RE = /^\[offset:\s*([+-]?\d+)\s*\]$/i;
const LRC_META_TAG_RE = /^\[[a-zA-Z]{2,16}:.*\]$/;

export interface StructuredLyricLine {
  start?: number;
  value: string;
}

export interface ParsedLyrics {
  plain: string;
  synced: boolean;
  offset: number;
  lines: StructuredLyricLine[];
}

interface TrackLyricRow {
  id: number;
  artist: string | null;
  title: string | null;
  lrc_path: string | null;
}

/**
 * Safely reads a track's local `.lrc` file strictly from `tracks.lrc_path`.
 * Rejects non-files, unreadable files, and payloads exceeding `MAX_LRC_FILE_BYTES`.
 *
 * @param lrcPath - Absolute path stored in `tracks.lrc_path`.
 * @param trackId - Track ID for structured warning logs.
 * @returns UTF-8 file contents, or `null` if unavailable or unreadable.
 * @calledBy handleLyricsEndpoint
 * @calls fs.statSync, fs.accessSync, fs.readFileSync, logger.warn
 */
function readTrackLrcFile(lrcPath: string | null | undefined, trackId: number): string | null {
  const cleaned = typeof lrcPath === 'string' ? lrcPath.trim() : '';
  if (!cleaned) return null;

  try {
    const stat = fs.statSync(cleaned);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_LRC_FILE_BYTES) {
      return null;
    }
    fs.accessSync(cleaned, fs.constants.R_OK);
    return fs.readFileSync(cleaned, 'utf8');
  } catch (err) {
    const code =
      err && typeof err === 'object' && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    if (code !== 'ENOENT') {
      logger.warn(
        'API',
        'Failed to read track lyrics file for OpenSubsonic request',
        { trackId, code: code || 'READ_ERROR' },
        undefined,
        'opensubsonic'
      );
    }
    return null;
  }
}

/**
 * Converts a timestamp match `[mm:ss.xx]` / `[mm:ss.xxx]` into milliseconds.
 *
 * @param minutesRaw - Minutes component string.
 * @param secondsRaw - Seconds component string.
 * @param fracRaw - Optional fractional seconds component string.
 * @returns Timestamp offset in integer milliseconds.
 * @calledBy parseLrcContent
 * @calls none
 */
function timestampToMs(minutesRaw: string, secondsRaw: string, fracRaw?: string): number {
  const minutes = Number(minutesRaw) || 0;
  const seconds = Number(secondsRaw) || 0;
  let ms = 0;
  if (fracRaw) {
    if (fracRaw.length === 1) {
      ms = Number(fracRaw) * 100;
    } else if (fracRaw.length === 2) {
      ms = Number(fracRaw) * 10;
    } else {
      ms = Number(fracRaw.slice(0, 3)) || 0;
    }
  }
  return minutes * 60_000 + seconds * 1_000 + ms;
}

/**
 * Parses `.lrc` or plain-text lyric content into both legacy plain lyrics
 * and OpenSubsonic `structuredLyrics` lines.
 *
 * @param rawContent - Raw UTF-8 text loaded from a track's `.lrc` file.
 * @returns Parsed plain text, sync flag, LRC offset (ms), and structured lines.
 * @calledBy handleLyricsEndpoint
 * @calls timestampToMs
 */
export function parseLrcContent(rawContent: string): ParsedLyrics {
  const normalized = rawContent.replace(/^\uFEFF/, '');
  const rawLines = normalized.split(/\r?\n|\r/);

  let offset = 0;
  const syncedLines: Array<{ start: number; value: string }> = [];
  const plainLines: string[] = [];

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const offsetMatch = trimmed.match(LRC_OFFSET_RE);
    if (offsetMatch) {
      const parsedOffset = Number.parseInt(offsetMatch[1], 10);
      if (Number.isFinite(parsedOffset)) {
        offset = parsedOffset;
      }
      continue;
    }

    LRC_TIMESTAMP_RE.lastIndex = 0;
    const timestamps: number[] = [];
    let match: RegExpExecArray | null;
    while ((match = LRC_TIMESTAMP_RE.exec(trimmed)) !== null) {
      timestamps.push(timestampToMs(match[1], match[2], match[3]));
    }

    if (timestamps.length > 0) {
      const text = trimmed.replace(LRC_TIMESTAMP_RE, '').trim();
      if (!text) continue;
      plainLines.push(text);
      for (const start of timestamps) {
        syncedLines.push({ start, value: text });
      }
      continue;
    }

    if (LRC_META_TAG_RE.test(trimmed)) {
      continue;
    }

    plainLines.push(trimmed);
  }

  if (syncedLines.length > 0) {
    syncedLines.sort((a, b) => a.start - b.start);
    return {
      plain: plainLines.join('\n'),
      synced: true,
      offset,
      lines: syncedLines,
    };
  }

  return {
    plain: plainLines.join('\n'),
    synced: false,
    offset,
    lines: plainLines.map((value) => ({ value })),
  };
}

/**
 * Handles OpenSubsonic lyrics endpoints:
 * - `/rest/getLyrics.view` (legacy plain lyrics lookup by `artist` / `title`)
 * - `/rest/getLyricsBySongId.view` (OpenSubsonic `songLyrics` extension by `id`)
 *
 * Always responds with `status: "ok"` and empty containers when unmatched.
 *
 * @param ctx - Parsed OpenSubsonic request context.
 * @returns `true` if the endpoint was handled, otherwise `false`.
 * @calledBy handleOpenSubsonicRequest
 * @calls parseNumericTrackId, readTrackLrcFile, parseLrcContent, sendSubsonicResponse, logger.info
 */
export function handleLyricsEndpoint(ctx: SubsonicRequestContext): boolean {
  const { res, params, format, endpoint, db } = ctx;

  if (endpoint === 'getLyrics') {
    const artist = (params.get('artist') || '').trim();
    const title = (params.get('title') || '').trim();

    if (!artist && !title) {
      sendSubsonicResponse(res, format, { lyrics: {} });
      return true;
    }

    let row: TrackLyricRow | undefined;
    if (artist && title) {
      row = db
        .prepare(
          `SELECT id, artist, title, lrc_path FROM tracks
           WHERE lrc_path IS NOT NULL AND TRIM(lrc_path) != ''
             AND LOWER(artist) = LOWER(?) AND LOWER(title) = LOWER(?)
           LIMIT 1`
        )
        .get(artist, title) as TrackLyricRow | undefined;
    } else if (title) {
      row = db
        .prepare(
          `SELECT id, artist, title, lrc_path FROM tracks
           WHERE lrc_path IS NOT NULL AND TRIM(lrc_path) != ''
             AND LOWER(title) = LOWER(?)
           LIMIT 1`
        )
        .get(title) as TrackLyricRow | undefined;
    } else {
      row = db
        .prepare(
          `SELECT id, artist, title, lrc_path FROM tracks
           WHERE lrc_path IS NOT NULL AND TRIM(lrc_path) != ''
             AND LOWER(artist) = LOWER(?)
           LIMIT 1`
        )
        .get(artist) as TrackLyricRow | undefined;
    }

    const rawLrc = row ? readTrackLrcFile(row.lrc_path, row.id) : null;
    if (!row || !rawLrc) {
      logger.info(
        'API',
        'OpenSubsonic getLyrics unmatched',
        { artist, title, matchedTrackId: row?.id ?? null },
        undefined,
        'opensubsonic'
      );
      sendSubsonicResponse(res, format, { lyrics: {} });
      return true;
    }

    const parsed = parseLrcContent(rawLrc);
    if (!parsed.plain) {
      sendSubsonicResponse(res, format, { lyrics: {} });
      return true;
    }

    logger.info(
      'API',
      'OpenSubsonic getLyrics served',
      {
        trackId: row.id,
        syncedSource: parsed.synced,
        lineCount: parsed.lines.length,
      },
      undefined,
      'opensubsonic'
    );

    sendSubsonicResponse(res, format, {
      lyrics: {
        artist: row.artist || artist,
        title: row.title || title,
        value: parsed.plain,
      },
    });
    return true;
  }

  if (endpoint === 'getLyricsBySongId') {
    const trackId = parseNumericTrackId((params.get('id') || '').trim());
    if (!trackId) {
      sendSubsonicResponse(res, format, { lyricsList: { structuredLyrics: [] } });
      return true;
    }

    const row = db
      .prepare('SELECT id, artist, title, lrc_path FROM tracks WHERE id = ?')
      .get(trackId) as TrackLyricRow | undefined;

    const rawLrc = row ? readTrackLrcFile(row.lrc_path, row.id) : null;
    if (!row || !rawLrc) {
      logger.info(
        'API',
        'OpenSubsonic getLyricsBySongId unmatched',
        { trackId, foundTrack: Boolean(row) },
        undefined,
        'opensubsonic'
      );
      sendSubsonicResponse(res, format, { lyricsList: { structuredLyrics: [] } });
      return true;
    }

    const parsed = parseLrcContent(rawLrc);
    if (parsed.lines.length === 0) {
      sendSubsonicResponse(res, format, { lyricsList: { structuredLyrics: [] } });
      return true;
    }

    logger.info(
      'API',
      'OpenSubsonic getLyricsBySongId served',
      {
        trackId: row.id,
        synced: parsed.synced,
        lineCount: parsed.lines.length,
      },
      undefined,
      'opensubsonic'
    );

    sendSubsonicResponse(res, format, {
      lyricsList: {
        structuredLyrics: [
          {
            displayArtist: row.artist || 'Unknown Artist',
            displayTitle: row.title || 'Unknown Title',
            lang: 'und',
            offset: parsed.offset,
            synced: parsed.synced,
            line: parsed.lines,
          },
        ],
      },
    });
    return true;
  }

  return false;
}
