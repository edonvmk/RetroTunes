import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { getRootCoreDb } from './db';
import { logger } from './logger';
import { platformDriver } from './platform';
import type { CallerContext } from './auth/callerContext';
import { encryptSecret, decryptSecret, isEncryptedSecret } from './auth/secretVault';

// Resolve bundled ffmpeg / ffprobe sidecar paths
let bundledFfmpegPath = '';
let bundledFfprobePath = '';
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const candidate = require('ffmpeg-static') || '';
  bundledFfmpegPath = candidate && fs.existsSync(candidate) ? candidate : '';
} catch {
  bundledFfmpegPath = '';
}
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ffprobeStatic = require('ffprobe-static');
  const candidate = ffprobeStatic?.path || '';
  bundledFfprobePath = candidate && fs.existsSync(candidate) ? candidate : '';
} catch {
  bundledFfprobePath = '';
}

export type AppProfile = 'client' | 'headless-client' | 'desktop-server' | 'headless-server';
export type ClientSource = 'local' | 'remote';
export type AuthMode = 'standalone' | 'local-accounts' | 'proxy-headers' | 'local-pin';
export type TranscoderUpdateSchedule = 'off' | 'daily' | 'weekly';
export type LyricImportMode = 'auto' | 'on_demand' | 'off';
export type LrclibAuthMode = 'generic' | 'user_agent' | 'app_id' | 'api_key';
export type LrclibRateLimitPreset = '45' | '90' | '180' | '6000' | 'custom';

export interface ServerSidebarVisibility {
  music: boolean;
  movies: boolean;
  tvShows: boolean;
  musicVideos: boolean;
  audiobooks: boolean;
  books: boolean;
  photos: boolean;
  store: boolean;
  devices: boolean;
  networkShares: boolean;
  genreMap: boolean;
}

export interface ResolvedRuntimeMode {
  appMode: AppProfile;
  isModeLocked: boolean;
  lockReason: 'docker' | 'cli' | null;
  isDocker: boolean;
  isHeadless: boolean;
  isServerRole: boolean;
  webUiEnabled: boolean;
  autoOpenBrowserOnHeadless: boolean;
  cliHost?: string;
  cliPort?: number;
}

export function isDockerContainer(): boolean {
  return (
    process.env.DOCKER_CONTAINER === 'true' ||
    process.env.container === 'docker' ||
    fs.existsSync('/.dockerenv')
  );
}

export function isServerProfile(mode: AppProfile): boolean {
  return mode === 'desktop-server' || mode === 'headless-server';
}

function readCliFlagValue(argv: string[], flag: string): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === flag && i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      return argv[i + 1];
    }
    if (arg.startsWith(`${flag}=`)) {
      return arg.slice(flag.length + 1);
    }
  }
  return undefined;
}

export function resolveAppMode(
  storedMode?: AppProfile | string,
  argv: string[] = process.argv
): ResolvedRuntimeMode {
  const webUiDisabled =
    argv.includes('--no-web-ui') ||
    process.env.RTUNES_WEB_UI === 'false' ||
    process.env.RTUNES_WEB_UI === '0';
  const explicitOpenBrowser =
    argv.includes('--open-browser') ||
    argv.includes('--open-web-ui') ||
    process.env.RTUNES_OPEN_BROWSER === 'true' ||
    process.env.RTUNES_OPEN_BROWSER === '1';
  const noOpenBrowser =
    argv.includes('--no-open-browser') ||
    argv.includes('--no-browser') ||
    process.env.RTUNES_OPEN_BROWSER === 'false' ||
    process.env.RTUNES_OPEN_BROWSER === '0';
  const cliHost = readCliFlagValue(argv, '--host') || process.env.RTUNES_HOST || process.env.HOST;
  const rawPort = readCliFlagValue(argv, '--port') || process.env.RTUNES_PORT || process.env.PORT;
  const parsedPort = rawPort ? Number(rawPort) : undefined;
  const cliPort = parsedPort && Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : undefined;

  if (isDockerContainer()) {
    return {
      appMode: 'headless-server',
      isModeLocked: true,
      lockReason: 'docker',
      isDocker: true,
      isHeadless: true,
      isServerRole: true,
      webUiEnabled: !webUiDisabled,
      autoOpenBrowserOnHeadless: false,
      cliHost,
      cliPort,
    };
  }

  const envMode = process.env.RTUNES_MODE;
  const hasHeadlessServer =
    argv.includes('--headless') ||
    argv.includes('--headless-server') ||
    envMode === 'headless-server';
  if (hasHeadlessServer) {
    return {
      appMode: 'headless-server',
      isModeLocked: true,
      lockReason: 'cli',
      isDocker: false,
      isHeadless: true,
      isServerRole: true,
      webUiEnabled: !webUiDisabled,
      autoOpenBrowserOnHeadless: !webUiDisabled && explicitOpenBrowser && !noOpenBrowser,
      cliHost,
      cliPort,
    };
  }

  const hasHeadlessClient =
    argv.includes('--headless-client') || envMode === 'headless-client';
  if (hasHeadlessClient) {
    return {
      appMode: 'headless-client',
      isModeLocked: true,
      lockReason: 'cli',
      isDocker: false,
      isHeadless: true,
      isServerRole: false,
      webUiEnabled: !webUiDisabled,
      autoOpenBrowserOnHeadless: !webUiDisabled && explicitOpenBrowser && !noOpenBrowser,
      cliHost,
      cliPort,
    };
  }

  const appMode: AppProfile =
    storedMode === 'desktop-server' ||
    storedMode === 'headless-server' ||
    storedMode === 'headless-client'
      ? storedMode
      : 'client';
  const isHeadless = appMode === 'headless-server' || appMode === 'headless-client';
  const isServerRole = appMode === 'desktop-server' || appMode === 'headless-server';
  return {
    appMode,
    isModeLocked: false,
    lockReason: null,
    isDocker: false,
    isHeadless,
    isServerRole,
    webUiEnabled: (isServerRole || isHeadless) && !webUiDisabled,
    autoOpenBrowserOnHeadless: !webUiDisabled && explicitOpenBrowser && !noOpenBrowser,
    cliHost,
    cliPort,
  };
}

export function getDefaultServerSidebarVisibility(mode: AppProfile): ServerSidebarVisibility {
  const isHeadlessServer = mode === 'headless-server';
  return {
    music: true,
    movies: true,
    tvShows: true,
    musicVideos: true,
    audiobooks: true,
    books: true,
    photos: true,
    store: true,
    devices: !isHeadlessServer,
    networkShares: !isHeadlessServer,
    genreMap: true,
  };
}

export function hashLocalPin(pin: string, existingSalt?: string): string {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pin, salt, 32).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyLocalPin(pin: string, storedHash: string): boolean {
  const [salt, expectedHex] = storedHash.split(':');
  if (!salt || !expectedHex) return false;
  const actualBuf = crypto.scryptSync(pin, salt, 32);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export interface AppSettings {
  appMode: AppProfile;
  clientSource: ClientSource;
  dockerServerUrl?: string;
  remoteServerToken?: string;

  // Paths
  nfsSharePath: string;
  musicRootPath: string;
  videoRootPath: string;
  tvRootPath: string;
  musicVideosRootPath?: string;
  booksRootPath?: string;
  audiobooksRootPath?: string;
  photosRootPath?: string;
  localCachePath: string;
  ffmpegBinaryPath: string;
  ffprobeBinaryPath: string;
  handbrakeBinaryPath: string;

  // Cache Management & Server Transcode Scratch
  cacheMaxSizeGb: number;
  autoEvictLru: boolean;
  autoCachePlayback: boolean;
  enableClientLocalTranscoding: boolean;
  serverTranscodeTempPath: string;
  serverTranscodeMaxGb: number;
  sonicWorkerCount: number;
  transcoderUpdateSchedule: TranscoderUpdateSchedule;
  lastTranscoderUpdateCheckAt: number;
  hardwareAccelMode: 'auto' | 'vt_h264' | 'nvenc' | 'qsv' | 'vaapi' | 'software';
  metadataHydrationMode: 'hybrid' | 'on_demand';
  metadataFreshnessDays?: number;
  metadataFreshnessUnit?: 'hours' | 'days' | 'weeks' | 'months';
  metadataFreshnessScanMinutes?: number;
  lyricImportMode: LyricImportMode;
  lrclibAuthMode?: LrclibAuthMode;
  lrclibRateLimitPreset?: LrclibRateLimitPreset;
  lrclibRequestsPerMin?: number;
  lrclibUserAgent?: string;
  lrclibAppId?: string;
  lrclibApiKey?: string;
  tableColumnsJson: string;
  playlistColumnsJson?: string;
  egeniusPlaylistColumnsJson?: string;
  lastUsedEgeniusProfileId?: number | null;
  showOfflineDevices?: boolean;
  lcdArtistClickBehavior?: 'jump' | 'filter';
  shuffleEnabled?: boolean;
  repeatMode?: 'off' | 'all' | 'one';
  smartPlaylistVisibleFields?: string[];
  genreMapUseLastfm?: boolean;
  genreMapLastfmWeight?: number;
  lanServerPort?: number;
  apiPort?: number;
  restrictUiToLan?: boolean;
  transcoderEnabled?: boolean;
  sonicEnabled?: boolean;
  desktopServerWebUiEnabled?: boolean;
  desktopServerAutoOpenWebUi?: boolean;
  headlessAutoOpenBrowser?: boolean;
  uiScale?: number;
  serverSidebarVisibility: ServerSidebarVisibility;
  backgroundWatchers: boolean;

  // Authentication (Local Accounts / Proxy Headers / Local PIN)
  authGateEnabled: boolean;
  authMode: AuthMode;
  allowGuestRoadie: boolean;
  allowWanGuestRoadie?: boolean;
  guestRoleId?: number | null;
  guestRoleName?: string;
  openSubsonicEnabled: boolean;
  hasCompletedOnboarding: boolean;
  trustedProxyHeader: string;
  localPinHash?: string;
  localPinPlaintext?: string;
  hasLocalPin?: boolean;

  // API Keys & Integrations
  listenbrainzToken: string;
  listenbrainzUsername: string;
  personalListenbrainzToken?: string;
  personalListenbrainzUsername?: string;
  lastfmApiKey?: string;
  theAudioDbApiKey?: string;

  // Optional 3-state Feedback <-> Star Coupling (all null/disabled by default)
  autoStarOnLove?: number | null;
  autoStarOnDislike?: number | null;
  autoLoveOnStarMin?: number | null;
  autoDislikeOnStarMax?: number | null;

  lidarrUrl: string;
  lidarrApiKey: string;
  lidarrQualityProfileId: number;
  lidarrMetadataProfileId: number;
  lidarrRootFolderPath: string;

  radarrUrl: string;
  radarrApiKey: string;
  radarrQualityProfileId: number;
  radarrRootFolderPath: string;

  sonarrUrl: string;
  sonarrApiKey: string;
  sonarrQualityProfileId: number;
  sonarrRootFolderPath: string;

  chaptarrUrl?: string;
  chaptarrApiKey?: string;
  audiobookshelfUrl?: string;
  audiobookshelfToken?: string;
  immichUrl?: string;
  immichApiKey?: string;

  tmdbApiKey: string;
  tvdbApiKey: string;
}

const SECRET_KEYS: (keyof AppSettings)[] = [
  'remoteServerToken',
  'listenbrainzToken',
  'personalListenbrainzToken',
  'lastfmApiKey',
  'theAudioDbApiKey',
  'lrclibAppId',
  'lrclibApiKey',
  'lidarrApiKey',
  'radarrApiKey',
  'sonarrApiKey',
  'chaptarrApiKey',
  'audiobookshelfToken',
  'immichApiKey',
  'tmdbApiKey',
  'tvdbApiKey',
];

const KEYCHAIN_SERVICE = 'com.retrotunes.epodsuite';

const VALID_LRCLIB_AUTH_MODES = new Set<LrclibAuthMode>([
  'generic',
  'user_agent',
  'app_id',
  'api_key',
]);

const VALID_LRCLIB_RATE_PRESETS = new Set<LrclibRateLimitPreset>([
  '45',
  '90',
  '180',
  '6000',
  'custom',
]);

function normalizeLrclibAuthMode(val: unknown): LrclibAuthMode {
  return typeof val === 'string' && VALID_LRCLIB_AUTH_MODES.has(val as LrclibAuthMode)
    ? (val as LrclibAuthMode)
    : 'generic';
}

function normalizeLrclibRatePreset(val: unknown): LrclibRateLimitPreset {
  return typeof val === 'string' && VALID_LRCLIB_RATE_PRESETS.has(val as LrclibRateLimitPreset)
    ? (val as LrclibRateLimitPreset)
    : '45';
}

function clampLrclibRequestsPerMin(val: unknown, fallback = 45): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(1, Math.min(6000, Math.round(num)));
}

function normalizeLrclibUserAgent(val: unknown): string {
  return typeof val === 'string' ? val.trim().slice(0, 256) : '';
}

/**
 * Normalizes a configured remote server URL down to `<protocol>//<host>` (including non-default `:port`),
 * stripping any embedded credentials, path, query string, or hash fragment.
 * Returns `''` for empty, placeholder, non-HTTP(S), or malformed URLs.
 * @calledBy getSettings, saveSettings, redactSettingsForCaller, resolveEffectiveRemoteServerUrl, electron/rpc/uac.ts, electron/rpc/settingsFields.ts
 * @calls URL
 */
export function normalizeConfiguredServerUrl(raw?: string | null): string {
  let cleaned = typeof raw === 'string' ? raw.trim() : '';
  if (!cleaned) return '';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(cleaned) && !/^https?:\/\//i.test(cleaned)) {
    return '';
  }
  if (!/^https?:\/\//i.test(cleaned)) {
    cleaned = `http://${cleaned}`;
  }
  try {
    const parsed = new URL(cleaned);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
      return '';
    }
    const origin = parsed.origin;
    if (origin === 'https://rtunes-server.local:8443') return '';
    return origin;
  } catch {
    return '';
  }
}

export function resolveEffectiveRemoteServerUrl(
  explicitUrl?: string | null,
  argv: string[] = process.argv
): string {
  return (
    normalizeConfiguredServerUrl(explicitUrl) ||
    normalizeConfiguredServerUrl(readCliFlagValue(argv, '--server')) ||
    normalizeConfiguredServerUrl(process.env.RTUNES_SERVER_URL) ||
    normalizeConfiguredServerUrl(getSettings().dockerServerUrl)
  );
}

export function resolveEffectiveRemoteServerToken(explicitToken?: string | null): string {
  return (
    (typeof explicitToken === 'string' ? explicitToken.trim() : '') ||
    (process.env.RTUNES_SERVER_TOKEN || '').trim() ||
    (getSettings().remoteServerToken || '').trim()
  );
}

export function setKeychainSecret(account: string, secret: string): boolean {
  try {
    return platformDriver.setSecret(KEYCHAIN_SERVICE, account, secret);
  } catch (err) {
    logger.debug('SYSTEM', `Keychain write fallback for ${account}`, { error: String(err) });
    return false;
  }
}

export function getKeychainSecret(account: string): string | null {
  return platformDriver.getSecret(KEYCHAIN_SERVICE, account);
}

/**
 * Builds default application settings including playback shuffle/repeat defaults.
 * @calledBy getSettings, electron/rpcHandlers.ts
 * @calls platformDriver.getDefaultCacheDir, resolveAppMode, getDefaultServerSidebarVisibility
 */
export function getDefaultSettings(): AppSettings {
  const defaultCacheDir = platformDriver.getDefaultCacheDir();
  const runtime = resolveAppMode('client');
  return {
    appMode: runtime.appMode,
    clientSource: 'local',
    dockerServerUrl: '',
    remoteServerToken: '',

    nfsSharePath: '',
    musicRootPath: '',
    videoRootPath: '',
    tvRootPath: '',
    musicVideosRootPath: '',
    booksRootPath: '',
    audiobooksRootPath: '',
    photosRootPath: '',
    localCachePath: defaultCacheDir,
    ffmpegBinaryPath:
      bundledFfmpegPath ||
      (process.platform === 'darwin'
        ? '/opt/homebrew/bin/ffmpeg'
        : process.platform === 'win32'
        ? 'ffmpeg.exe'
        : fs.existsSync('/usr/bin/ffmpeg')
        ? '/usr/bin/ffmpeg'
        : 'ffmpeg'),
    ffprobeBinaryPath:
      bundledFfprobePath ||
      (process.platform === 'darwin'
        ? '/opt/homebrew/bin/ffprobe'
        : process.platform === 'win32'
        ? 'ffprobe.exe'
        : fs.existsSync('/usr/bin/ffprobe')
        ? '/usr/bin/ffprobe'
        : 'ffprobe'),
    handbrakeBinaryPath:
      process.platform === 'darwin'
        ? '/opt/homebrew/bin/HandBrakeCLI'
        : process.platform === 'win32'
        ? 'HandBrakeCLI.exe'
        : 'HandBrakeCLI',

    cacheMaxSizeGb: 50,
    autoEvictLru: true,
    autoCachePlayback: true,
    enableClientLocalTranscoding: false,
    serverTranscodeTempPath: '',
    serverTranscodeMaxGb: 20,
    sonicWorkerCount: Math.max(1, Math.min(2, platformDriver.getAvailableCpuCores() - 1)),
    transcoderUpdateSchedule: 'weekly',
    lastTranscoderUpdateCheckAt: 0,
    hardwareAccelMode: 'auto',
    metadataHydrationMode: 'hybrid',
    metadataFreshnessDays: 7,
    metadataFreshnessUnit: 'days',
    metadataFreshnessScanMinutes: 60,
    lyricImportMode: 'auto',
    lrclibAuthMode: 'generic',
    lrclibRateLimitPreset: '45',
    lrclibRequestsPerMin: 45,
    lrclibUserAgent: '',
    lrclibAppId: '',
    lrclibApiKey: '',
    tableColumnsJson: '',
    playlistColumnsJson: '',
    egeniusPlaylistColumnsJson: '',
    lastUsedEgeniusProfileId: null,
    showOfflineDevices: false,
    lcdArtistClickBehavior: 'jump',
    shuffleEnabled: false,
    repeatMode: 'off',
    genreMapUseLastfm: false,
    genreMapLastfmWeight: 20,
    lanServerPort: 3000,
    apiPort: 3000,
    restrictUiToLan: false,
    transcoderEnabled: true,
    sonicEnabled: true,
    desktopServerWebUiEnabled: true,
    desktopServerAutoOpenWebUi: false,
    headlessAutoOpenBrowser: false,
    uiScale: 1,
    serverSidebarVisibility: getDefaultServerSidebarVisibility(runtime.appMode),
    backgroundWatchers: true,

    authGateEnabled: false,
    authMode: 'standalone',
    allowGuestRoadie: false,
    allowWanGuestRoadie: false,
    guestRoleId: null,
    guestRoleName: 'Roadie',
    openSubsonicEnabled: isServerProfile(runtime.appMode),
    hasCompletedOnboarding: false,
    trustedProxyHeader: 'X-Forwarded-User',
    localPinHash: '',
    localPinPlaintext: '',
    hasLocalPin: false,

    listenbrainzToken: '',
    listenbrainzUsername: '',
    personalListenbrainzToken: '',
    personalListenbrainzUsername: '',
    lastfmApiKey: '',
    theAudioDbApiKey: '123',
    autoStarOnLove: null,
    autoStarOnDislike: null,
    autoLoveOnStarMin: null,
    autoDislikeOnStarMax: null,

    lidarrUrl: 'http://localhost:8686',
    lidarrApiKey: '',
    lidarrQualityProfileId: 1,
    lidarrMetadataProfileId: 1,
    lidarrRootFolderPath: '',

    radarrUrl: 'http://localhost:7878',
    radarrApiKey: '',
    radarrQualityProfileId: 1,
    radarrRootFolderPath: '',

    sonarrUrl: 'http://localhost:8989',
    sonarrApiKey: '',
    sonarrQualityProfileId: 1,
    sonarrRootFolderPath: '',

    chaptarrUrl: 'http://localhost:8787',
    chaptarrApiKey: '',
    audiobookshelfUrl: 'http://localhost:13378',
    audiobookshelfToken: '',
    immichUrl: 'http://localhost:2283',
    immichApiKey: '',

    tmdbApiKey: '',
    tvdbApiKey: '',
  };
}

let cachedSettings: AppSettings | null = null;

export function migratePlaintextSecrets(): void {
  const db = getRootCoreDb();
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  const upd = db.prepare("UPDATE settings SET value = ?, updated_at = datetime('now') WHERE key = ?");
  db.transaction(() => {
    for (const row of rows) {
      if (!SECRET_KEYS.includes(row.key as keyof AppSettings)) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(row.value);
      } catch {
        parsed = row.value;
      }
      if (typeof parsed === 'string' && parsed.length > 0 && !isEncryptedSecret(parsed)) {
        upd.run(JSON.stringify(encryptSecret(parsed)), row.key);
      }
    }
  })();
}

export function getSettings(forceReload = false): AppSettings {
  if (cachedSettings && !forceReload) {
    return cachedSettings;
  }
  const db = getRootCoreDb();
  migratePlaintextSecrets();
  const defaults = getDefaultSettings();
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  const stored: Record<string, unknown> = {};

  for (const row of rows) {
    let val: unknown;
    try {
      val = JSON.parse(row.value);
    } catch {
      val = row.value;
    }
    if (SECRET_KEYS.includes(row.key as keyof AppSettings) && typeof val === 'string') {
      val = decryptSecret(val);
    }
    stored[row.key] = val;
  }

  let legacyInferredMode: AppProfile | undefined;
  let legacyInferredRemote = false;
  if (
    stored.appMode === 'desktop-server' ||
    stored.appMode === 'client' ||
    stored.appMode === 'headless-client' ||
    stored.appMode === 'headless-server'
  ) {
    legacyInferredMode = stored.appMode;
  } else if (stored.enableLanServerMode === true || stored.backendMode === 'host_server') {
    legacyInferredMode = 'desktop-server';
  } else if (stored.backendMode === 'docker_server') {
    legacyInferredMode = 'client';
    legacyInferredRemote = true;
  }

  delete stored.enableLanServerMode;
  delete stored.backendMode;

  const runtime = resolveAppMode(legacyInferredMode);

  const merged: AppSettings = {
    ...defaults,
    ...(stored as Partial<AppSettings>),
    dockerServerUrl: normalizeConfiguredServerUrl(
      typeof stored.dockerServerUrl === 'string' ? stored.dockerServerUrl : defaults.dockerServerUrl
    ),
    lrclibAuthMode: normalizeLrclibAuthMode(stored.lrclibAuthMode),
    lrclibRateLimitPreset: normalizeLrclibRatePreset(stored.lrclibRateLimitPreset),
    lrclibRequestsPerMin: clampLrclibRequestsPerMin(
      stored.lrclibRequestsPerMin,
      defaults.lrclibRequestsPerMin
    ),
    lrclibUserAgent: normalizeLrclibUserAgent(stored.lrclibUserAgent),
    metadataFreshnessDays:
      stored.metadataFreshnessDays !== undefined && Number.isFinite(Number(stored.metadataFreshnessDays))
        ? Math.max(1, Math.min(365, Math.round(Number(stored.metadataFreshnessDays))))
        : defaults.metadataFreshnessDays,
    metadataFreshnessUnit:
      stored.metadataFreshnessUnit === 'hours' ||
      stored.metadataFreshnessUnit === 'days' ||
      stored.metadataFreshnessUnit === 'weeks' ||
      stored.metadataFreshnessUnit === 'months'
        ? stored.metadataFreshnessUnit
        : defaults.metadataFreshnessUnit,
    metadataFreshnessScanMinutes:
      stored.metadataFreshnessScanMinutes !== undefined &&
      Number.isFinite(Number(stored.metadataFreshnessScanMinutes))
        ? Math.max(5, Math.min(10080, Math.round(Number(stored.metadataFreshnessScanMinutes))))
        : defaults.metadataFreshnessScanMinutes,
    appMode: runtime.appMode,
    clientSource:
      stored.clientSource === 'remote' || (stored.clientSource === undefined && legacyInferredRemote)
        ? 'remote'
        : 'local',
    serverSidebarVisibility: {
      ...getDefaultServerSidebarVisibility(runtime.appMode),
      ...((stored.serverSidebarVisibility as Partial<ServerSidebarVisibility>) || {}),
    },
  };

  // Ensure bundled ffmpeg is populated if stored path doesn't exist
  if (
    (!merged.ffmpegBinaryPath || !fs.existsSync(merged.ffmpegBinaryPath)) &&
    bundledFfmpegPath &&
    fs.existsSync(bundledFfmpegPath)
  ) {
    merged.ffmpegBinaryPath = bundledFfmpegPath;
  }
  if (
    (!merged.ffprobeBinaryPath || !fs.existsSync(merged.ffprobeBinaryPath)) &&
    bundledFfprobePath &&
    fs.existsSync(bundledFfprobePath)
  ) {
    merged.ffprobeBinaryPath = bundledFfprobePath;
  }

  // Pull secrets from OS credential store if available
  for (const key of SECRET_KEYS) {
    const keychainVal = getKeychainSecret(key);
    if (keychainVal !== null && keychainVal.length > 0) {
      (merged as unknown as Record<string, unknown>)[key] = decryptSecret(keychainVal);
    }
  }

  if (stored.hasCompletedOnboarding === undefined) {
    const hasConfiguredPaths = Boolean(
      (typeof stored.musicRootPath === 'string' && stored.musicRootPath.trim()) ||
        (typeof stored.nfsSharePath === 'string' && stored.nfsSharePath.trim()) ||
        (typeof stored.dockerServerUrl === 'string' &&
          stored.dockerServerUrl.trim() &&
          stored.dockerServerUrl !== 'https://rtunes-server.local:8443')
    );
    let hasExistingTracks = false;
    if (!hasConfiguredPaths) {
      const row = db.prepare('SELECT 1 FROM tracks LIMIT 1').get();
      hasExistingTracks = Boolean(row);
    }
    merged.hasCompletedOnboarding = hasConfiguredPaths || hasExistingTracks;
  }

  const storedPinHash = typeof merged.localPinHash === 'string' ? merged.localPinHash : '';
  merged.hasLocalPin = storedPinHash.includes(':');
  merged.localPinHash = '';
  merged.localPinPlaintext = '';

  // Ensure localCachePath directory exists
  try {
    fs.mkdirSync(merged.localCachePath, { recursive: true });
    fs.mkdirSync(path.join(merged.localCachePath, 'audio'), { recursive: true });
    fs.mkdirSync(path.join(merged.localCachePath, 'video'), { recursive: true });
    fs.mkdirSync(path.join(merged.localCachePath, 'artwork'), { recursive: true });
  } catch {
    const fallbackCache = path.join(process.cwd(), '.cache');
    fs.mkdirSync(path.join(fallbackCache, 'audio'), { recursive: true });
    fs.mkdirSync(path.join(fallbackCache, 'video'), { recursive: true });
    fs.mkdirSync(path.join(fallbackCache, 'artwork'), { recursive: true });
    merged.localCachePath = fallbackCache;
  }

  cachedSettings = merged;
  return merged;
}

const SECRET_LIKE_KEY_PATTERN = /(api[_-]?key|token|secret|password|hash)$/i;
const SECRET_KEY_SET = new Set<string>(SECRET_KEYS as string[]);

/**
 * Redacts credentials before returning `AppSettings` to any renderer or RPC caller.
 * Always deletes removed legacy `plexToken`, clears `remoteServerToken`, `localPinHash`, and
 * `localPinPlaintext` (even for `local-owner`), normalizes `dockerServerUrl`, clears `SECRET_KEYS`
 * for callers without `manageApiKeys`, and defensively strips any unknown key matching
 * `/(api[_-]?key|token|secret|password|hash)$/i` whose value is a non-empty string.
 * @param settings - Raw `AppSettings` snapshot.
 * @param caller - Authenticated caller context for RBAC scoping.
 * @returns Redacted shallow copy safe to return over IPC/HTTP.
 * @calledBy electron/rpc/settingsFields.ts, electron/main.ts
 * @calls normalizeConfiguredServerUrl
 */
export function redactSettingsForCaller(
  settings: AppSettings,
  caller: CallerContext
): AppSettings {
  const clone: AppSettings = {
    ...settings,
    dockerServerUrl: normalizeConfiguredServerUrl(settings.dockerServerUrl),
    localPinHash: '',
    localPinPlaintext: '',
    remoteServerToken: '',
  };
  const rec = clone as unknown as Record<string, unknown>;

  // BUG-020: Always strip removed legacy keys unconditionally (never leak ciphertext or plaintext).
  delete rec.plexToken;

  if (caller.userId !== null || caller.authSource !== 'local-owner') {
    clone.personalListenbrainzToken = '';
    clone.personalListenbrainzUsername = '';
  }

  if (!caller.isSuperAdmin && caller.permissions.manageApiKeys < 1) {
    const isLocalOwner = caller.userId === null && caller.authSource === 'local-owner';
    for (const key of SECRET_KEYS) {
      if (key === 'personalListenbrainzToken' && isLocalOwner) {
        continue;
      }
      rec[key] = '';
    }
    clone.listenbrainzToken = '';
    clone.listenbrainzUsername = '';

    // Defensively strip any unknown secret-like string key for non-admin callers.
    for (const key of Object.keys(rec)) {
      if (key === 'personalListenbrainzToken' && isLocalOwner) {
        continue;
      }
      if (SECRET_LIKE_KEY_PATTERN.test(key) && typeof rec[key] === 'string' && (rec[key] as string).length > 0) {
        if (SECRET_KEY_SET.has(key)) {
          rec[key] = '';
        } else {
          delete rec[key];
        }
      }
    }
  }

  return clone;
}

export function getStoredLocalPinHash(): string {
  const db = getRootCoreDb();
  const row = db
    .prepare("SELECT value FROM settings WHERE key = 'localPinHash'")
    .get() as { value: string } | undefined;
  if (!row) return '';
  try {
    const parsed = JSON.parse(row.value);
    return typeof parsed === 'string' ? parsed : '';
  } catch {
    return row.value;
  }
}

/**
 * Persists sanitized partial application settings to SQLite and OS Keychain/AES-256-GCM vault.
 * @calledBy electron/rpcHandlers.ts, electron/cli.ts, electron/smartPlaylistSortEngine.ts
 * @calls getDb, resolveAppMode, setKeychainSecret, encryptSecret, getSettings
 */
export function saveSettings(partial: Partial<AppSettings>): AppSettings {
  const db = getRootCoreDb();
  const runtime = resolveAppMode();
  const sanitized: Record<string, unknown> = { ...(partial as Record<string, unknown>) };

  // Strip ephemeral / legacy / locked keys
  delete sanitized.hasLocalPin;
  delete sanitized.enableLanServerMode;
  delete sanitized.backendMode;

  if (runtime.isModeLocked) {
    if (sanitized.appMode !== undefined && sanitized.appMode !== runtime.appMode) {
      logger.warn('SYSTEM', `Ignored appMode change while locked by ${runtime.lockReason}.`, {
        requested: sanitized.appMode,
        lockedTo: runtime.appMode,
      });
    }
    delete sanitized.appMode;
  } else if (sanitized.appMode !== undefined) {
    if (
      sanitized.appMode !== 'client' &&
      sanitized.appMode !== 'desktop-server' &&
      sanitized.appMode !== 'headless-client' &&
      sanitized.appMode !== 'headless-server'
    ) {
      sanitized.appMode = 'client';
    }
  }

  if (sanitized.dockerServerUrl !== undefined) {
    sanitized.dockerServerUrl =
      typeof sanitized.dockerServerUrl === 'string'
        ? normalizeConfiguredServerUrl(sanitized.dockerServerUrl)
        : '';
  }

  if (sanitized.sonicWorkerCount !== undefined) {
    const rawWorkers = Number(sanitized.sonicWorkerCount);
    const maxWorkers = Math.max(1, platformDriver.getAvailableCpuCores() - 1);
    sanitized.sonicWorkerCount = Number.isFinite(rawWorkers)
      ? Math.max(0, Math.min(maxWorkers, Math.round(rawWorkers)))
      : Math.max(1, Math.min(2, maxWorkers));
  }

  if (sanitized.shuffleEnabled !== undefined) {
    sanitized.shuffleEnabled = Boolean(sanitized.shuffleEnabled);
  }
  if (sanitized.repeatMode !== undefined) {
    const rm = sanitized.repeatMode;
    sanitized.repeatMode = rm === 'all' || rm === 'one' ? rm : 'off';
  }
  if (sanitized.metadataHydrationMode !== undefined) {
    sanitized.metadataHydrationMode =
      sanitized.metadataHydrationMode === 'on_demand' ? 'on_demand' : 'hybrid';
  }
  if (sanitized.metadataFreshnessDays !== undefined) {
    const rawDays = Number(sanitized.metadataFreshnessDays);
    sanitized.metadataFreshnessDays = Number.isFinite(rawDays)
      ? Math.max(1, Math.min(365, Math.round(rawDays)))
      : 7;
  }
  if (sanitized.metadataFreshnessUnit !== undefined) {
    const u = sanitized.metadataFreshnessUnit;
    sanitized.metadataFreshnessUnit =
      u === 'hours' || u === 'days' || u === 'weeks' || u === 'months' ? u : 'days';
  }
  if (sanitized.metadataFreshnessScanMinutes !== undefined) {
    const rawMins = Number(sanitized.metadataFreshnessScanMinutes);
    sanitized.metadataFreshnessScanMinutes = Number.isFinite(rawMins)
      ? Math.max(5, Math.min(10080, Math.round(rawMins)))
      : 60;
  }
  if (sanitized.lyricImportMode !== undefined) {
    const lm = sanitized.lyricImportMode;
    sanitized.lyricImportMode = lm === 'on_demand' || lm === 'off' ? lm : 'auto';
  }
  if (sanitized.lrclibAuthMode !== undefined) {
    sanitized.lrclibAuthMode = normalizeLrclibAuthMode(sanitized.lrclibAuthMode);
  }
  if (sanitized.lrclibRateLimitPreset !== undefined) {
    const preset = normalizeLrclibRatePreset(sanitized.lrclibRateLimitPreset);
    sanitized.lrclibRateLimitPreset = preset;
    if (sanitized.lrclibRequestsPerMin === undefined && preset !== 'custom') {
      sanitized.lrclibRequestsPerMin = Number(preset);
    }
  }
  if (sanitized.lrclibRequestsPerMin !== undefined) {
    sanitized.lrclibRequestsPerMin = clampLrclibRequestsPerMin(sanitized.lrclibRequestsPerMin);
  }
  if (sanitized.lrclibUserAgent !== undefined) {
    sanitized.lrclibUserAgent = normalizeLrclibUserAgent(sanitized.lrclibUserAgent);
  }
  if (sanitized.smartPlaylistVisibleFields !== undefined) {
    if (Array.isArray(sanitized.smartPlaylistVisibleFields)) {
      sanitized.smartPlaylistVisibleFields = sanitized.smartPlaylistVisibleFields
        .filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
        .map((f) => f.trim());
    } else if (sanitized.smartPlaylistVisibleFields === null) {
      delete sanitized.smartPlaylistVisibleFields;
      db.prepare("DELETE FROM settings WHERE key = 'smartPlaylistVisibleFields'").run();
    } else {
      delete sanitized.smartPlaylistVisibleFields;
    }
  }

  if (typeof sanitized.localPinPlaintext === 'string' && sanitized.localPinPlaintext.trim().length > 0) {
    sanitized.localPinHash = hashLocalPin(sanitized.localPinPlaintext.trim());
  } else if (sanitized.localPinHash === '' || sanitized.localPinHash === '[SET]') {
    delete sanitized.localPinHash;
  }
  delete sanitized.localPinPlaintext;

  const upsert = db.prepare(`
    INSERT INTO settings (key, value, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
  `);

  const tx = db.transaction(() => {
    for (const [k, v] of Object.entries(sanitized)) {
      if (v === undefined) continue;
      if (SECRET_KEYS.includes(k as keyof AppSettings) && typeof v === 'string') {
        setKeychainSecret(k, v);
        upsert.run(k, JSON.stringify(v ? encryptSecret(v) : ''));
        continue;
      }
      upsert.run(k, JSON.stringify(v));
    }
  });

  tx();
  cachedSettings = null;
  logger.info('SYSTEM', 'Updated application settings in SQLite & OS Keychain.', {
    updatedKeys: Object.keys(sanitized),
  });
  return getSettings(true);
}

export interface ConnectionTestResult {
  ok: boolean;
  target: string;
  message: string;
  latencyMs: number;
  details?: Record<string, unknown>;
}

export async function testIntegrationConnection(
  target:
    | 'paths'
    | 'binaries'
    | 'listenbrainz'
    | 'lidarr'
    | 'radarr'
    | 'sonarr'
    | 'audiobookshelf'
    | 'chaptarr'
    | 'tmdb'
    | 'tvdb',
  overrideConfig?: Partial<AppSettings>
): Promise<ConnectionTestResult> {
  const start = Date.now();
  const cfg: AppSettings = { ...getSettings(), ...(overrideConfig || {}) };

  try {
    switch (target) {
      case 'paths': {
        const results: Record<string, { exists: boolean; readable: boolean; path: string }> = {};
        const checkPath = (label: string, p: string) => {
          if (!p) {
            results[label] = { exists: false, readable: false, path: '(not set)' };
            return;
          }
          const exists = fs.existsSync(p);
          let readable = false;
          if (exists) {
            try {
              fs.accessSync(p, fs.constants.R_OK);
              readable = true;
            } catch {
              readable = false;
            }
          }
          results[label] = { exists, readable, path: p };
        };

        checkPath('nfsSharePath', cfg.nfsSharePath);
        checkPath('musicRootPath', cfg.musicRootPath);
        checkPath('videoRootPath', cfg.videoRootPath);
        checkPath('tvRootPath', cfg.tvRootPath);
        checkPath('localCachePath', cfg.localCachePath);

        const cacheOk = results.localCachePath.exists && results.localCachePath.readable;
        const mediaConfigured = Boolean(cfg.musicRootPath || cfg.videoRootPath || cfg.tvRootPath || cfg.nfsSharePath);
        const mediaOk =
          (cfg.musicRootPath ? results.musicRootPath.readable : true) &&
          (cfg.videoRootPath ? results.videoRootPath.readable : true) &&
          (cfg.tvRootPath ? results.tvRootPath.readable : true);

        const ok = cacheOk && mediaConfigured && mediaOk;
        const msg = !mediaConfigured
          ? 'Local cache is ready, but no Music/Video/NFS root path is configured yet.'
          : ok
          ? 'All configured media & local cache directories are accessible.'
          : 'One or more configured media directories do not exist or are not readable.';

        logger.info('SYSTEM', `Path connection test: ${msg}`, results, Date.now() - start);
        return { ok, target, message: msg, latencyMs: Date.now() - start, details: results };
      }

      case 'binaries': {
        let ffmpegOk = false;
        let ffmpegVersion = 'Not found';
        const hwEncoders: string[] = [];

        if (cfg.ffmpegBinaryPath && fs.existsSync(cfg.ffmpegBinaryPath)) {
          try {
            const verOut = execFileSync(cfg.ffmpegBinaryPath, ['-version'], { encoding: 'utf8' });
            ffmpegVersion = verOut.split('\n')[0] || 'FFmpeg available';
            ffmpegOk = true;

            const encOut = execFileSync(cfg.ffmpegBinaryPath, ['-encoders'], { encoding: 'utf8' });
            if (encOut.includes('h264_videotoolbox')) hwEncoders.push('h264_videotoolbox (macOS ARM64)');
            if (encOut.includes('h264_nvenc')) hwEncoders.push('h264_nvenc (NVIDIA)');
            if (encOut.includes('h264_qsv')) hwEncoders.push('h264_qsv (Intel QSV)');
            if (encOut.includes('libx264')) hwEncoders.push('libx264 (Software)');
          } catch (e) {
            ffmpegVersion = `Error: ${String(e)}`;
          }
        }

        let handbrakeOk = false;
        let handbrakeVersion = 'Not installed (using FFmpeg engine)';
        if (cfg.handbrakeBinaryPath && fs.existsSync(cfg.handbrakeBinaryPath)) {
          try {
            const hbOut = execFileSync(cfg.handbrakeBinaryPath, ['--version'], { encoding: 'utf8' });
            handbrakeVersion = hbOut.trim().split('\n')[0];
            handbrakeOk = true;
          } catch (e) {
            handbrakeVersion = `Error: ${String(e)}`;
          }
        }

        const ok = ffmpegOk || handbrakeOk;
        const message = ok
          ? `Transcode Engine Ready (${ffmpegVersion}; Encoders: ${hwEncoders.join(', ')})`
          : 'Neither FFmpeg nor HandBrakeCLI could be executed.';

        logger.info('TRANSCODE', message, { ffmpegOk, handbrakeOk, hwEncoders }, Date.now() - start);
        return {
          ok,
          target,
          message,
          latencyMs: Date.now() - start,
          details: { ffmpegOk, ffmpegVersion, handbrakeOk, handbrakeVersion, hwEncoders },
        };
      }

      case 'listenbrainz': {
        if (!cfg.listenbrainzToken) {
          return {
            ok: false,
            target,
            message: 'ListenBrainz token is empty.',
            latencyMs: Date.now() - start,
          };
        }
        const res = await fetch('https://api.listenbrainz.org/1/validate-token', {
          headers: {
            Authorization: `Token ${cfg.listenbrainzToken.trim()}`,
            Accept: 'application/json',
          },
        });
        const data = (await res.json()) as { valid?: boolean; user_name?: string; message?: string };
        if (res.ok && data.valid) {
          logger.info('INTEGRATIONS', `Token validated for user: ${data.user_name}`, data, Date.now() - start, 'listenbrainz');
          return {
            ok: true,
            target,
            message: `Authenticated as ListenBrainz user "${data.user_name}"`,
            latencyMs: Date.now() - start,
            details: { ...data, username: data.user_name || '' },
          };
        }
        logger.warn('INTEGRATIONS', 'ListenBrainz token validation failed', data, Date.now() - start, 'listenbrainz');
        return {
          ok: false,
          target,
          message: data.message || `Token invalid (HTTP ${res.status})`,
          latencyMs: Date.now() - start,
          details: data,
        };
      }

      case 'lidarr':
      case 'radarr':
      case 'sonarr':
      case 'chaptarr': {
        const apiVer = target === 'lidarr' || target === 'chaptarr' ? 'v1' : 'v3';
        const baseUrl = (
          (target === 'lidarr'
            ? cfg.lidarrUrl
            : target === 'radarr'
            ? cfg.radarrUrl
            : target === 'sonarr'
            ? cfg.sonarrUrl
            : cfg.chaptarrUrl) || ''
        ).replace(/\/+$/, '');
        const apiKey = (
          (target === 'lidarr'
            ? cfg.lidarrApiKey
            : target === 'radarr'
            ? cfg.radarrApiKey
            : target === 'sonarr'
            ? cfg.sonarrApiKey
            : cfg.chaptarrApiKey) || ''
        ).trim();

        if (!baseUrl || !apiKey) {
          return {
            ok: false,
            target,
            message: `${target.toUpperCase()} URL and API Key are required.`,
            latencyMs: Date.now() - start,
          };
        }

        const statusRes = await fetch(`${baseUrl}/api/${apiVer}/system/status`, {
          headers: { 'X-Api-Key': apiKey, Accept: 'application/json' },
        });
        if (!statusRes.ok) {
          throw new Error(`HTTP ${statusRes.status}: ${statusRes.statusText}`);
        }
        const statusData = (await statusRes.json()) as { appName?: string; version?: string };

        const profilesRes = await fetch(`${baseUrl}/api/${apiVer}/qualityprofile`, {
          headers: { 'X-Api-Key': apiKey, Accept: 'application/json' },
        });
        const profiles = profilesRes.ok
          ? ((await profilesRes.json()) as { id: number; name: string }[])
          : [];

        const rootRes = await fetch(`${baseUrl}/api/${apiVer}/rootfolder`, {
          headers: { 'X-Api-Key': apiKey, Accept: 'application/json' },
        });
        const rootFolders = rootRes.ok
          ? ((await rootRes.json()) as { id: number; path: string; freeSpace?: number }[])
          : [];

        const msg = `Connected to ${statusData.appName || target.toUpperCase()} v${statusData.version} (${profiles.length} quality profiles, ${rootFolders.length} root folders)`;
        logger.info('INTEGRATIONS', msg, { target, version: statusData.version, profiles, rootFolders }, Date.now() - start, 'store_arr');
        return {
          ok: true,
          target,
          message: msg,
          latencyMs: Date.now() - start,
          details: {
            version: statusData.version,
            profiles: profiles.map((p) => ({ id: p.id, name: p.name })),
            rootFolders: rootFolders.map((r) => ({ id: r.id, path: r.path, freeSpace: r.freeSpace })),
          },
        };
      }

      case 'audiobookshelf': {
        const baseUrl = (cfg.audiobookshelfUrl || '').replace(/\/+$/, '');
        const token = (cfg.audiobookshelfToken || '').trim();
        if (!baseUrl || !token) {
          return {
            ok: false,
            target,
            message: 'Audiobookshelf URL and API Token are required.',
            latencyMs: Date.now() - start,
          };
        }
        const libRes = await fetch(`${baseUrl}/api/libraries`, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
          },
        });
        if (!libRes.ok) {
          throw new Error(`HTTP ${libRes.status}: ${libRes.statusText}`);
        }
        const libData = (await libRes.json()) as {
          libraries?: { id: string; name: string; mediaType?: string }[];
        };
        const libs = Array.isArray(libData?.libraries) ? libData.libraries : [];
        const msg = `Connected to Audiobookshelf (${libs.length} ${libs.length === 1 ? 'library' : 'libraries'} found)`;
        logger.info('INTEGRATIONS', msg, { target, libraryCount: libs.length }, Date.now() - start, 'store_arr');
        return {
          ok: true,
          target,
          message: msg,
          latencyMs: Date.now() - start,
          details: {
            libraries: libs.map((l) => ({ id: l.id, name: l.name, mediaType: l.mediaType || 'book' })),
          },
        };
      }

      case 'tmdb': {
        const key = cfg.tmdbApiKey.trim();
        if (!key) {
          return { ok: false, target, message: 'TMDB API Key is empty.', latencyMs: Date.now() - start };
        }
        const isBearer = key.length > 60 || key.startsWith('eyJ');
        const url = isBearer
          ? 'https://api.themoviedb.org/3/configuration'
          : `https://api.themoviedb.org/3/configuration?api_key=${encodeURIComponent(key)}`;
        const res = await fetch(url, {
          headers: isBearer ? { Authorization: `Bearer ${key}`, Accept: 'application/json' } : { Accept: 'application/json' },
        });
        if (!res.ok) {
          throw new Error(`TMDB returned HTTP ${res.status}`);
        }
        logger.info('INTEGRATIONS', 'TMDB API connection verified.', {}, Date.now() - start, 'store_arr');
        return {
          ok: true,
          target,
          message: 'TMDB API v3 connection verified.',
          latencyMs: Date.now() - start,
        };
      }

      case 'tvdb': {
        const key = cfg.tvdbApiKey.trim();
        if (!key) {
          return { ok: false, target, message: 'TVDB API Key is empty.', latencyMs: Date.now() - start };
        }
        const res = await fetch('https://api4.thetvdb.com/v4/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ apikey: key }),
        });
        if (!res.ok) {
          throw new Error(`TVDB login returned HTTP ${res.status}`);
        }
        logger.info('INTEGRATIONS', 'TVDB API v4 connection verified.', {}, Date.now() - start, 'store_arr');
        return {
          ok: true,
          target,
          message: 'TVDB API v4 token authentication verified.',
          latencyMs: Date.now() - start,
        };
      }

    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    logger.error('SYSTEM', `Connection test failed for ${target}: ${errMsg}`, err, Date.now() - start);
    return {
      ok: false,
      target,
      message: errMsg,
      latencyMs: Date.now() - start,
    };
  }
}
