/**
 * Cross-platform OS Media Session controller (macOS MPNowPlayingInfoCenter /
 * MPRemoteCommandCenter, Windows SMTC, Linux MPRIS) backed by Chromium's
 * `navigator.mediaSession` API.
 *
 * Ensures:
 * 1. Live track metadata + verified loadable HTTP/data-URI album art (never
 *    broken `file://` URLs or blank grey placeholders).
 * 2. All hardware media key & Control Center action handlers (`play`, `pause`,
 *    `previoustrack`, `nexttrack`, `seekto`, `seekbackward`, `seekforward`)
 *    dispatch through a mutable ref so queue transitions never hit stale closures.
 * 3. Spec-safe `playbackState` and throttled `setPositionState` updates.
 */

export interface OsMediaSessionTrack {
  id: number | string;
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  artworkUrl?: string | null;
  duration?: number | null;
}

export interface OsMediaSessionHandlers {
  onPlay: () => void | Promise<void>;
  onPause: () => void;
  onPreviousTrack: () => void;
  onNextTrack: () => void;
  onSeekTo?: (seekTime: number, fastSeek?: boolean) => void;
  onSeekBackward?: (offsetSec: number) => void;
  onSeekForward?: (offsetSec: number) => void;
}

export interface OsMediaSessionPosition {
  duration: number;
  position: number;
  playbackRate?: number;
}

export interface OsMediaSessionController {
  attach: () => () => void;
  setTrackMetadata: (track: OsMediaSessionTrack | null) => void;
  setPlaybackState: (state: MediaSessionPlaybackState) => void;
  updatePositionState: (pos: OsMediaSessionPosition, force?: boolean) => void;
}

const ARTWORK_CACHE_LIMIT = 24;
const ARTWORK_MAX_DIM = 512;
const POSITION_THROTTLE_MS = 1000;
const DEFAULT_SEEK_OFFSET_SEC = 10;

const artworkDataUriCache = new Map<string, string>();
let cachedFallbackArtworkUri: string | null | undefined;

/**
 * Validates that a cover-art URL is safe and loadable by Chromium's MediaSession
 * bitmap fetcher (`http://`, `https://`, or `data:image/`). Explicitly rejects
 * empty paths, relative paths, and `file://` URIs that fail in Control Center.
 *
 * @calledBy createOsMediaSessionController, resolveArtworkToDataUri
 * @calls none
 */
export function isLoadableMediaArtworkUrl(url?: string | null): url is string {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (/^file:/i.test(trimmed)) return false;
  return /^https?:\/\//i.test(trimmed) || /^data:image\//i.test(trimmed);
}

/**
 * Infers an image MIME type from a data URI or HTTP URL path/query string.
 *
 * @calledBy createOsMediaSessionController
 * @calls none
 */
export function inferArtworkMimeType(url: string): string {
  const dataMatch = /^data:(image\/[a-z0-9.+-]+);/i.exec(url);
  if (dataMatch) return dataMatch[1].toLowerCase();

  const decoded = (() => {
    try {
      return decodeURIComponent(url);
    } catch {
      return url;
    }
  })().toLowerCase();

  if (decoded.includes('.png')) return 'image/png';
  if (decoded.includes('.webp')) return 'image/webp';
  if (decoded.includes('.gif')) return 'image/gif';
  return 'image/jpeg';
}

/**
 * Generates and caches a 512x512 Snow Leopard Aqua brushed-metal disc emblem as
 * a PNG data URI so OS Now Playing panels never render a blank grey square when
 * a track has no embedded artwork or its cover file is unreachable.
 *
 * @calledBy createOsMediaSessionController
 * @calls HTMLCanvasElement.toDataURL
 */
export function getFallbackAquaArtworkDataUri(): string | null {
  if (cachedFallbackArtworkUri !== undefined) {
    return cachedFallbackArtworkUri;
  }
  if (typeof document === 'undefined') {
    cachedFallbackArtworkUri = null;
    return null;
  }
  try {
    const canvas = document.createElement('canvas');
    canvas.width = ARTWORK_MAX_DIM;
    canvas.height = ARTWORK_MAX_DIM;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      cachedFallbackArtworkUri = null;
      return null;
    }

    // Brushed metallic Aqua backdrop
    const bgGrad = ctx.createLinearGradient(0, 0, 0, ARTWORK_MAX_DIM);
    bgGrad.addColorStop(0, '#dbe2ec');
    bgGrad.addColorStop(0.5, '#b6c0ce');
    bgGrad.addColorStop(1, '#8c97a8');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, ARTWORK_MAX_DIM, ARTWORK_MAX_DIM);

    // Classic glossy Aqua blue disc
    const cx = ARTWORK_MAX_DIM / 2;
    const cy = ARTWORK_MAX_DIM / 2;
    const discGrad = ctx.createRadialGradient(cx, cy - 80, 24, cx, cy, 195);
    discGrad.addColorStop(0, '#8cc2ff');
    discGrad.addColorStop(0.45, '#3b82e8');
    discGrad.addColorStop(0.85, '#1d4ea8');
    discGrad.addColorStop(1, '#15387a');
    ctx.beginPath();
    ctx.arc(cx, cy, 185, 0, Math.PI * 2);
    ctx.fillStyle = discGrad;
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = 'rgba(255,255,255,0.65)';
    ctx.stroke();

    // Upper Aqua glass highlight
    const glossGrad = ctx.createLinearGradient(0, cy - 180, 0, cy + 10);
    glossGrad.addColorStop(0, 'rgba(255,255,255,0.62)');
    glossGrad.addColorStop(1, 'rgba(255,255,255,0.03)');
    ctx.beginPath();
    ctx.ellipse(cx, cy - 75, 138, 82, 0, 0, Math.PI * 2);
    ctx.fillStyle = glossGrad;
    ctx.fill();

    // Musical eighth-note glyph in crisp white
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 18;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    ctx.beginPath();
    ctx.moveTo(cx - 42, cy + 68);
    ctx.lineTo(cx - 42, cy - 62);
    ctx.lineTo(cx + 62, cy - 86);
    ctx.lineTo(cx + 62, cy + 44);
    ctx.stroke();

    ctx.beginPath();
    ctx.ellipse(cx - 64, cy + 72, 32, 23, -0.3, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.ellipse(cx + 40, cy + 48, 32, 23, -0.3, 0, Math.PI * 2);
    ctx.fill();

    cachedFallbackArtworkUri = canvas.toDataURL('image/png');
    return cachedFallbackArtworkUri;
  } catch {
    cachedFallbackArtworkUri = null;
    return null;
  }
}

function setCachedArtworkUri(url: string, dataUri: string): void {
  if (artworkDataUriCache.has(url)) {
    artworkDataUriCache.delete(url);
  }
  artworkDataUriCache.set(url, dataUri);
  while (artworkDataUriCache.size > ARTWORK_CACHE_LIMIT) {
    const oldestKey = artworkDataUriCache.keys().next().value;
    if (oldestKey !== undefined) {
      artworkDataUriCache.delete(oldestKey);
    } else {
      break;
    }
  }
}

function blobToDataUrl(blob: Blob): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      resolve(typeof reader.result === 'string' ? reader.result : null);
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

/**
 * Fetches an HTTP(S) cover-art URL and rasterizes it into a bounded (<= 512px)
 * JPEG data URI cached in an LRU map. This guarantees macOS MPNowPlayingInfoCenter,
 * Windows SMTC, and Linux MPRIS reliably display cover art even from packaged
 * `file://` Electron builds or authenticated remote servers.
 *
 * @calledBy createOsMediaSessionController
 * @calls isLoadableMediaArtworkUrl, fetch, createImageBitmap, blobToDataUrl
 */
export async function resolveArtworkToDataUri(url: string): Promise<string | null> {
  if (!isLoadableMediaArtworkUrl(url)) return null;
  if (/^data:image\//i.test(url)) return url;

  const cached = artworkDataUriCache.get(url);
  if (cached) {
    setCachedArtworkUri(url, cached);
    return cached;
  }

  try {
    const response = await fetch(url, { mode: 'cors' });
    if (!response.ok) return null;
    const blob = await response.blob();
    if (!blob || blob.size === 0) return null;

    if (typeof createImageBitmap === 'function' && typeof document !== 'undefined') {
      let bitmap: ImageBitmap | null = null;
      try {
        bitmap = await createImageBitmap(blob);
        const scale = Math.min(1, ARTWORK_MAX_DIM / Math.max(1, bitmap.width, bitmap.height));
        const width = Math.max(1, Math.round(bitmap.width * scale));
        const height = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(bitmap, 0, 0, width, height);
          const dataUri = canvas.toDataURL('image/jpeg', 0.92);
          if (dataUri.startsWith('data:image/')) {
            setCachedArtworkUri(url, dataUri);
            return dataUri;
          }
        }
      } catch {
        // Fall through to raw FileReader data URI
      } finally {
        bitmap?.close();
      }
    }

    const fallbackUri = await blobToDataUrl(blob);
    if (fallbackUri && fallbackUri.startsWith('data:image/')) {
      setCachedArtworkUri(url, fallbackUri);
      return fallbackUri;
    }
    return null;
  } catch {
    return null;
  }
}

function getMediaSessionApi(): MediaSession | null {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
    return null;
  }
  return navigator.mediaSession || null;
}

function buildMediaMetadata(
  title: string,
  artist: string,
  album: string,
  artworkSrc: string | null
): MediaMetadata | null {
  if (typeof MediaMetadata === 'undefined') return null;
  const artwork: MediaImage[] = artworkSrc
    ? [
        {
          src: artworkSrc,
          sizes: '512x512',
          type: inferArtworkMimeType(artworkSrc),
        },
      ]
    : [];
  return new MediaMetadata({
    title,
    artist,
    album,
    artwork,
  });
}

/**
 * Creates a ref-backed OS Media Session controller for RetroTunes playback.
 * Binds `play`, `pause`, `previoustrack`, `nexttrack`, `seekto`, `seekbackward`,
 * and `seekforward` to live handler refs and keeps OS Now Playing metadata,
 * album art, playbackState, and positionState synchronized.
 *
 * @calledBy App
 * @calls isLoadableMediaArtworkUrl, resolveArtworkToDataUri, getFallbackAquaArtworkDataUri
 */
export function createOsMediaSessionController(handlersRef: {
  current: OsMediaSessionHandlers;
}): OsMediaSessionController {
  let metadataGen = 0;
  let lastPositionPushAt = 0;

  const setSafeActionHandler = (
    ms: MediaSession,
    action: MediaSessionAction,
    handler: MediaSessionActionHandler | null
  ) => {
    try {
      ms.setActionHandler(action, handler);
    } catch {
      // Action unsupported in this runtime; ignore cleanly
    }
  };

  const attach = (): (() => void) => {
    const ms = getMediaSessionApi();
    if (!ms) return () => {};

    setSafeActionHandler(ms, 'play', () => {
      void handlersRef.current.onPlay();
    });
    setSafeActionHandler(ms, 'pause', () => {
      handlersRef.current.onPause();
    });
    setSafeActionHandler(ms, 'previoustrack', () => {
      handlersRef.current.onPreviousTrack();
    });
    setSafeActionHandler(ms, 'nexttrack', () => {
      handlersRef.current.onNextTrack();
    });
    setSafeActionHandler(ms, 'seekto', (details) => {
      if (typeof details.seekTime === 'number' && Number.isFinite(details.seekTime)) {
        handlersRef.current.onSeekTo?.(details.seekTime, Boolean(details.fastSeek));
      }
    });
    setSafeActionHandler(ms, 'seekbackward', (details) => {
      const offset =
        typeof details.seekOffset === 'number' && details.seekOffset > 0
          ? details.seekOffset
          : DEFAULT_SEEK_OFFSET_SEC;
      handlersRef.current.onSeekBackward?.(offset);
    });
    setSafeActionHandler(ms, 'seekforward', (details) => {
      const offset =
        typeof details.seekOffset === 'number' && details.seekOffset > 0
          ? details.seekOffset
          : DEFAULT_SEEK_OFFSET_SEC;
      handlersRef.current.onSeekForward?.(offset);
    });

    return () => {
      metadataGen += 1;
      const actions: MediaSessionAction[] = [
        'play',
        'pause',
        'previoustrack',
        'nexttrack',
        'seekto',
        'seekbackward',
        'seekforward',
      ];
      for (const action of actions) {
        setSafeActionHandler(ms, action, null);
      }
      try {
        ms.metadata = null;
        ms.playbackState = 'none';
      } catch {
        // ignore cleanup errors
      }
    };
  };

  const setTrackMetadata = (track: OsMediaSessionTrack | null): void => {
    const ms = getMediaSessionApi();
    if (!ms) return;

    metadataGen += 1;
    const gen = metadataGen;

    if (!track) {
      try {
        ms.metadata = null;
        ms.playbackState = 'none';
      } catch {
        // ignore
      }
      return;
    }

    const title = track.title?.trim() || 'Unknown Title';
    const artist = track.artist?.trim() || 'Unknown Artist';
    const album = track.album?.trim() || 'RetroTunes';
    const candidateUrl = isLoadableMediaArtworkUrl(track.artworkUrl) ? track.artworkUrl.trim() : null;

    if (!candidateUrl) {
      ms.metadata = buildMediaMetadata(title, artist, album, getFallbackAquaArtworkDataUri());
      return;
    }

    if (/^data:image\//i.test(candidateUrl)) {
      ms.metadata = buildMediaMetadata(title, artist, album, candidateUrl);
      return;
    }

    const cachedUri = artworkDataUriCache.get(candidateUrl);
    if (cachedUri) {
      setCachedArtworkUri(candidateUrl, cachedUri);
      ms.metadata = buildMediaMetadata(title, artist, album, cachedUri);
      return;
    }

    // Apply immediate loadable HTTP(S) URL first, then upgrade to verified data URI
    ms.metadata = buildMediaMetadata(title, artist, album, candidateUrl);

    void resolveArtworkToDataUri(candidateUrl).then((resolvedUri) => {
      if (gen !== metadataGen) return;
      const liveMs = getMediaSessionApi();
      if (!liveMs) return;
      const finalArt = resolvedUri || getFallbackAquaArtworkDataUri();
      liveMs.metadata = buildMediaMetadata(title, artist, album, finalArt);
    });
  };

  const setPlaybackState = (state: MediaSessionPlaybackState): void => {
    const ms = getMediaSessionApi();
    if (!ms) return;
    try {
      ms.playbackState = state;
    } catch {
      // ignore
    }
  };

  const updatePositionState = (pos: OsMediaSessionPosition, force = false): void => {
    const ms = getMediaSessionApi();
    if (!ms || typeof ms.setPositionState !== 'function') return;

    const now = Date.now();
    if (!force && now - lastPositionPushAt < POSITION_THROTTLE_MS) {
      return;
    }

    const duration = Number(pos.duration);
    if (!Number.isFinite(duration) || duration <= 0) {
      return;
    }

    const rawRate = Number(pos.playbackRate);
    const playbackRate = Number.isFinite(rawRate) && rawRate > 0 ? rawRate : 1.0;
    const rawPosition = Number(pos.position);
    const position = Math.max(0, Math.min(duration, Number.isFinite(rawPosition) ? rawPosition : 0));

    try {
      ms.setPositionState({
        duration,
        playbackRate,
        position,
      });
      lastPositionPushAt = now;
    } catch {
      // Guard against transient NaN / duration race conditions
    }
  };

  return {
    attach,
    setTrackMetadata,
    setPlaybackState,
    updatePositionState,
  };
}
