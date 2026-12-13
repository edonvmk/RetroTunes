import fs from 'fs';
import os from 'os';
import path from 'path';
import { emitRendererEvent, openExternalUrl } from './runtimeBus';
import {
  getDb,
  getCoreDb,
  getStoreDb,
  getVideoDb,
  getDeltaSyncBatch,
  applyPlaybackDeltaSync,
  getLibraryRevision,
  PlaybackDeltaUpdate,
  searchTracksFts,
  searchVideosFts,
  recalculateArtistPopularityScores,
  getDatabaseDiagnostics,
  rebuildMediaDatabase,
  TrackRow,
  PlaylistRow,
} from './db';
import {
  getSettings,
  saveSettings,
  redactSettingsForCaller,
  resolveAppMode,
  normalizeConfiguredServerUrl,
  resolveEffectiveRemoteServerUrl,
  resolveEffectiveRemoteServerToken,
  verifyLocalPin,
  getStoredLocalPinHash,
  testIntegrationConnection,
  AppSettings,
} from './settings';
import {
  CallerContext,
  ForbiddenError,
  getCallerContext,
  RolePermissions,
  UnauthorizedError,
} from './auth/callerContext';
import {
  listUserApiKeys,
  mintUserApiKey,
  revokeUserApiKey,
  sanitizeRequestedScopes,
} from './auth/apiKeys';
import {
  changeUserPassword,
  computeEffectivePermissions,
  createRole,
  createUser,
  deleteRole,
  deleteUser,
  generateResetCode,
  getUserById,
  listRoles,
  listUsers,
  resolvePersonalListenBrainzCredentials,
  revokeAllUserSessionsAndKeys,
  setUserOverrides,
  setUserRoles,
  updateRole,
  updateUser,
} from './auth/rbac';
import {
  recordUserPlay,
  submitNowPlaying,
  getScrobbleQueueStats,
  flushPendingScrobbles,
} from './scrobbler';
import {
  getSonicAnalysisStats,
  runBackgroundSonicAnalysis,
  stopBackgroundSonicAnalysis,
  updateSonicWorkerCount,
} from './sonicAnalyzer';
import { invalidateUserTasteProfile } from './egenius/tasteProfile';
import {
  runLibraryScan,
  getIndexProgress,
  cancelLibraryScan,
  hydrateTrackMetadata,
  hydrateAlbumMetadata,
  hydrateVideoArtwork,
  syncListenBrainzPopularity,
  cleanAndHydrateAllLibraryTitles,
  deduplicateLibraryTracks,
  pruneOutOfScopeLibraryItems,
  syncPlexAndAudiobookshelfProgress,
  updateVideoPlaybackProgress,
  updateAudiobookPlaybackProgress,
  scanExtendedMediaSections,
  reconcileBackgroundWatchers,
} from './indexer';
import {
  getCacheStats,
  clearLocalCache,
  queueTrackCache,
  queueVideoTranscode,
} from './cacheTranscoder';
import {
  evaluateSmartPlaylist,
  getPlaylistTrackCountFast,
  getPlaylistTracks,
  getPlaylistVideoCountFast,
  getPlaylistVideos,
  regenerateSmartPlaylist,
  ignoreTrackInSmartPlaylist,
  excludeTrackFromAllSmartPlaylists,
  getSmartPlaylistExclusions,
  restoreSmartPlaylistExclusion,
  getDistinctSmartFieldValues,
  introspectTrackSchema,
  getUserSmartPlaylistFieldPrefs,
  saveUserSmartPlaylistFieldPrefs,
  SmartField,
  SmartRuleGroup,
} from './smartPlaylists';
import {
  getTranscoderBinaryStatus,
  checkAndUpdateTranscoderBinaries,
} from './transcoder/binaryManager';
import {
  getAiModelCacheStatus,
  prepareAiModel,
  cancelPrepareAiModel,
  disposeAiModel,
  runAiAgentTurn,
  rerunAiStandardPlaylist,
} from './ai/llamaService';
import {
  generateMix as generateEGeniusMix,
  refreshMix as refreshEGeniusMix,
  previewCandidates as previewEGeniusCandidates,
  explainTrack as explainEGeniusTrack,
  listEGeniusProfiles,
  saveEGeniusProfile,
  deleteEGeniusProfile,
  validateEGeniusExpression,
  EGeniusProfileConfig,
  getGenreMatrixData,
  rebuildGenreMatrix,
  setGenreMatrixCell,
  resetGenreMatrixCell,
  testArtistsAgainstGenre,
  computeGenreArtistSlice,
  RebuildGenreMatrixOptions,
  MixDepthMode,
} from './egenius';
import {
  approvePendingStoreRequest,
  getStorefrontHome,
  searchStoreCatalog,
  requestStoreItem,
  rejectPendingStoreRequest,
  getArrLiveQueue,
  getMultiSourceTopCharts,
  StoreCatalogItem,
} from './storeArr';
import {
  listNetworkShares,
  saveNetworkShare,
  deleteNetworkShare,
  mountNetworkShare,
  unmountNetworkShare,
  autoDetectShareFolders,
  discoverNetworkSharesOnHost,
  NetworkShareInput,
} from './shareManager';
import {
  approvePendingUpload,
  searchUploadMetadata,
  buildUploadPreviewPlan,
  executeUploadAndArrImport,
  rejectPendingUpload,
  UploadMediaType,
} from './uploadWizard';
import { getMediaServerPort } from './mediaServer';
import { logger, LogLevel, LogSubsystem } from './logger';
import { platformDriver } from './platform';
import { reexportSyncedPlaylistM3u8 } from './deviceSync';
import { remoteServerProvider } from './providers/remoteServer';
import {
  getMetadataProviders,
  saveMetadataProviders,
  MetadataProviderConfig,
} from './metadataProviders';
import {
  getStoreConfiguratorState,
  saveStoreConfiguratorState,
  pullServiceMetadata,
  getCachedServiceMetadata,
  buildOutboundPayload,
  ServarrServiceId,
  StoreRoleKey,
  StoreConfiguratorState,
} from './servarrEngine';

export type RpcHandlerFn = (...args: any[]) => Promise<any> | any;
export type RpcRegisterFn = (channel: string, fn: RpcHandlerFn) => void;

const CHANNEL_MIN_PERMISSION: Record<string, { key: keyof RolePermissions; min: number }> = {
  'db:rebuild': { key: 'rebuildDb', min: 1 },
  'indexer:scan': { key: 'rescanLibrary', min: 1 },
  'indexer:cancel': { key: 'rescanLibrary', min: 1 },
  'indexer:syncPopularity': { key: 'rescanLibrary', min: 1 },
  'indexer:recalculateMedians': { key: 'rescanLibrary', min: 1 },
  'indexer:cleanAllTitles': { key: 'manageServerSettings', min: 1 },
  'indexer:deduplicate': { key: 'rescanLibrary', min: 1 },
  'indexer:pruneOutOfScope': { key: 'rescanLibrary', min: 1 },
  'indexer:scanExtended': { key: 'rescanLibrary', min: 1 },
  'logs:get': { key: 'viewServerLogs', min: 1 },
  'logs:clear': { key: 'viewServerLogs', min: 1 },
  'logs:testEvent': { key: 'viewServerLogs', min: 1 },
  'indexer:analyzeSonic': { key: 'manageServerSettings', min: 1 },
  'indexer:stopSonic': { key: 'manageServerSettings', min: 1 },
  'transcoder:checkUpdateBinaries': { key: 'manageServerSettings', min: 1 },
  'transcoder:checkUpdates': { key: 'manageServerSettings', min: 1 },
  'cache:clear': { key: 'localCacheTier', min: 1 },
  'cache:precacheAllPlaylists': { key: 'localCacheTier', min: 1 },
  'cache:toggleTrack': { key: 'localCacheTier', min: 1 },
  'cache:toggleAlbum': { key: 'localCacheTier', min: 1 },
  'cache:toggleVideo': { key: 'localCacheTier', min: 1 },
  'cache:toggleShow': { key: 'localCacheTier', min: 1 },
  'tracks:hydrate': { key: 'libMusic', min: 2 },
  'tracks:hydrateAlbum': { key: 'libMusic', min: 2 },
  'books:list': { key: 'libBooks', min: 1 },
  'audiobooks:list': { key: 'libAudiobooks', min: 1 },
  'audiobooks:updateProgress': { key: 'libAudiobooks', min: 1 },
  'photos:list': { key: 'libPhotos', min: 1 },
  'musicVideos:list': { key: 'libMusicVideos', min: 1 },
  'egenius:createPlaylist': { key: 'featEgenius', min: 1 },
  'egenius:refreshPlaylist': { key: 'featEgenius', min: 1 },
  'egenius:convertToStandard': { key: 'featEgenius', min: 1 },
  'egenius:explainTrack': { key: 'featEgenius', min: 1 },
  'egenius:previewCandidates': { key: 'featEgenius', min: 1 },
  'egenius:listProfiles': { key: 'featEgenius', min: 1 },
  'egenius:saveProfile': { key: 'featEgenius', min: 1 },
  'egenius:deleteProfile': { key: 'featEgenius', min: 1 },
  'egenius:validateExpression': { key: 'featEgenius', min: 1 },
  'playlists:rerunAi': { key: 'featEgenius', min: 1 },
  'ai:prepare-model': { key: 'featEgenius', min: 1 },
  'ai:agent-turn': { key: 'featEgenius', min: 1 },
  'genreMatrix:get': { key: 'featGenreMap', min: 1 },
  'genreMatrix:testArtists': { key: 'featGenreMap', min: 1 },
  'genreMatrix:getArtistSlice': { key: 'featGenreMap', min: 1 },
  'genreMatrix:setCell': { key: 'featGenreMap', min: 2 },
  'genreMatrix:resetCell': { key: 'featGenreMap', min: 2 },
  'genreMatrix:rebuild': { key: 'featGenreMap', min: 2 },
  'upload:searchMetadata': { key: 'mediaUpload', min: 1 },
  'upload:previewPlan': { key: 'mediaUpload', min: 1 },
  'upload:execute': { key: 'mediaUpload', min: 1 },
  'store:home': { key: 'storeRequest', min: 1 },
  'store:search': { key: 'storeRequest', min: 1 },
  'store:charts': { key: 'storeRequest', min: 1 },
  'store:request': { key: 'storeRequest', min: 1 },
  'arr:queue': { key: 'storeRequest', min: 1 },
  'playlists:save': { key: 'playlists', min: 1 },
  'playlists:delete': { key: 'playlists', min: 1 },
  'playlists:reorderTracks': { key: 'playlists', min: 1 },
  'playlists:addTrack': { key: 'playlists', min: 1 },
  'playlists:removeTrack': { key: 'playlists', min: 1 },
  'playlists:addVideo': { key: 'playlists', min: 1 },
  'playlists:removeVideo': { key: 'playlists', min: 1 },
  'playlists:addShow': { key: 'playlists', min: 1 },
  'playlists:regenerate': { key: 'playlists', min: 1 },
  'playlists:ignoreTrack': { key: 'playlists', min: 1 },
  'playlists:excludeTrackGlobally': { key: 'playlists', min: 1 },
  'playlists:restoreExclusion': { key: 'playlists', min: 1 },
  'uac:createUser': { key: 'manageUac', min: 1 },
  'uac:updateUser': { key: 'manageUac', min: 1 },
  'uac:deleteUser': { key: 'manageUac', min: 1 },
  'uac:generateResetCode': { key: 'manageUac', min: 1 },
  'uac:createRole': { key: 'manageUac', min: 1 },
  'uac:updateRole': { key: 'manageUac', min: 1 },
  'uac:deleteRole': { key: 'manageUac', min: 1 },
  'uac:setUserRoles': { key: 'manageUac', min: 1 },
  'uac:setUserOverrides': { key: 'manageUac', min: 1 },
};

const REMOTE_RBAC_ADMIN_WRITE_CHANNELS = new Set([
  'uac:createUser',
  'uac:updateUser',
  'uac:deleteUser',
  'uac:generateResetCode',
  'uac:createRole',
  'uac:updateRole',
  'uac:deleteRole',
  'uac:setUserRoles',
  'uac:setUserOverrides',
]);

const STANDALONE_LOCKED_UAC_CHANNELS = new Set([
  'uac:listUsers',
  'uac:listRoles',
  'uac:listPendingApprovals',
  'uac:approvePendingItem',
  'uac:rejectPendingItem',
  ...REMOTE_RBAC_ADMIN_WRITE_CHANNELS,
]);

export function assertChannelPermission(channel: string, caller: CallerContext): void {
  if (STANDALONE_LOCKED_UAC_CHANNELS.has(channel) && getSettings().authMode === 'standalone') {
    throw new ForbiddenError(
      'Access Control (RBAC) is disabled while Authentication Mode is set to Standalone.'
    );
  }

  if (caller.isSuperAdmin) return;

  if (channel === 'uac:listUsers' || channel === 'uac:listRoles') {
    if (caller.isRemoteSession) {
      if (caller.permissions.viewRemoteRbac < 1) {
        throw new ForbiddenError(
          `Permission denied for ${channel} (requires viewRemoteRbac in remote sessions).`
        );
      }
      return;
    }
    if (caller.permissions.manageUac < 1 && caller.permissions.viewRemoteRbac < 1) {
      throw new ForbiddenError(`Permission denied for ${channel} (requires manageUac or viewRemoteRbac).`);
    }
    return;
  }

  if (caller.isRemoteSession && REMOTE_RBAC_ADMIN_WRITE_CHANNELS.has(channel)) {
    if (caller.permissions.viewRemoteRbac < 1) {
      throw new ForbiddenError(
        `Permission denied for ${channel} (requires viewRemoteRbac in remote sessions).`
      );
    }
  }

  const exact = CHANNEL_MIN_PERMISSION[channel];
  if (exact) {
    const level = Number(caller.permissions[exact.key] ?? 0);
    if (level < exact.min) {
      throw new ForbiddenError(`Permission denied for ${channel} (requires ${exact.key} >= ${exact.min}).`);
    }
    return;
  }

  if (channel.startsWith('shares:') && caller.permissions.manageServerSettings < 1) {
    throw new ForbiddenError(`Permission denied for ${channel} (requires manageServerSettings).`);
  }
  if (channel.startsWith('devices:') && caller.permissions.featDevicesSync < 1) {
    throw new ForbiddenError(`Permission denied for ${channel} (requires featDevicesSync).`);
  }
  if (
    channel === 'videos:hydrateArtwork' &&
    Math.max(caller.permissions.libMovies, caller.permissions.libTvShows, caller.permissions.libMusicVideos) < 2
  ) {
    throw new ForbiddenError('Permission denied for video artwork editing.');
  }
  if (
    channel === 'uac:listPendingApprovals' &&
    caller.permissions.approveUploads < 1 &&
    caller.permissions.approveStore < 1 &&
    (caller.permissions.manageUac < 1 || (caller.isRemoteSession && caller.permissions.viewRemoteRbac < 1))
  ) {
    throw new ForbiddenError('Permission denied for viewing approval queue.');
  }
}

function assertPlaylistWriteAccess(playlistId: number): void {
  const caller = getCallerContext();
  if (caller.isSuperAdmin) return;
  if (caller.permissions.playlists < 1) {
    throw new ForbiddenError('Your role has Read-Only playlist permissions.');
  }
  const pl = getDb()
    .prepare('SELECT owner_user_id FROM playlists WHERE id = ?')
    .get(playlistId) as { owner_user_id?: number | null } | undefined;
  if (!pl) return;
  if (pl.owner_user_id !== caller.userId && caller.permissions.playlists < 2) {
    throw new ForbiddenError('Your role can only modify your own personal playlists.');
  }
}

const UNSUPPORTED_SERVER_CHANNEL = () => ({ supported: false, mode: 'server' as const });

export function isRemoteClientSettings(cfg: AppSettings): boolean {
  return (
    (cfg.appMode === 'client' || cfg.appMode === 'headless-client') &&
    cfg.clientSource === 'remote'
  );
}

export function triggerBackgroundRemoteSync(saved: AppSettings): void {
  if (!isRemoteClientSettings(saved)) return;
  const url = resolveEffectiveRemoteServerUrl(saved.dockerServerUrl);
  if (!url) return;
  void remoteServerProvider.syncDeltaFromRemoteServer(url).catch((err) => {
    logger.warn('SYSTEM', 'Background remote delta sync error', { error: String(err) });
  });
}

export interface RemoteAuthRpcAction {
  kind: 'password' | 'setup' | 'reset' | 'remote-logout';
  serverUrl?: string;
  username?: string;
  password?: string;
  displayName?: string;
  email?: string;
  accessMode?: 'local-accounts' | 'guest-lan' | 'authentik';
  allowGuestRoadie?: boolean;
  code?: string;
  newPassword?: string;
  token?: string;
}

export async function handleRemoteAuthRpcAction(action: RemoteAuthRpcAction): Promise<any> {
  const base = normalizeConfiguredServerUrl(action?.serverUrl) || resolveEffectiveRemoteServerUrl();
  if (!base) {
    if (action?.kind === 'remote-logout') {
      saveSettings({ remoteServerToken: '' });
      return { ok: true };
    }
    return { ok: false, error: 'Missing remote server URL.' };
  }

  try {
    if (action.kind === 'remote-logout') {
      const tok =
        (typeof action.token === 'string' && action.token.trim()) ||
        resolveEffectiveRemoteServerToken();
      if (tok) {
        try {
          await fetch(`${base}/api/auth/logout`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${tok}`,
            },
            signal: AbortSignal.timeout(5000),
          });
        } catch {
          // ignore network errors on logout
        }
      }
      saveSettings({ remoteServerToken: '' });
      return { ok: true };
    }

    if (action.kind === 'password') {
      const res = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: action.username || '',
          password: action.password || '',
        }),
        signal: AbortSignal.timeout(10000),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        token?: string;
        user?: any;
        permissions?: any;
        error?: string;
      };
      if (res.ok && json.ok && json.token) {
        const saved = saveSettings({
          remoteServerToken: String(json.token).trim(),
          dockerServerUrl: base,
          clientSource: 'remote',
        });
        triggerBackgroundRemoteSync(saved);
      }
      return res.ok ? json : { ok: false, error: json.error || `HTTP ${res.status}` };
    }

    if (action.kind === 'setup') {
      const res = await fetch(`${base}/api/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: action.username || '',
          displayName: action.displayName,
          email: action.email,
          password: action.password || '',
          accessMode: action.accessMode,
          allowGuestRoadie: action.allowGuestRoadie,
        }),
        signal: AbortSignal.timeout(10000),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        token?: string;
        user?: any;
        permissions?: any;
        error?: string;
      };
      if (res.ok && json.ok && json.token) {
        const saved = saveSettings({
          remoteServerToken: String(json.token).trim(),
          dockerServerUrl: base,
          clientSource: 'remote',
        });
        triggerBackgroundRemoteSync(saved);
      }
      return res.ok ? json : { ok: false, error: json.error || `HTTP ${res.status}` };
    }

    if (action.kind === 'reset') {
      const res = await fetch(`${base}/api/auth/reset-with-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: action.username || '',
          code: action.code || '',
          newPassword: action.newPassword || '',
        }),
        signal: AbortSignal.timeout(10000),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };
      return res.ok ? json : { ok: false, error: json.error || `HTTP ${res.status}` };
    }

    return { ok: false, error: `Unsupported remote auth action: ${String((action as any)?.kind)}` };
  } catch (err: any) {
    return { ok: false, error: err?.message || String(err) };
  }
}

/**
 * Registers all shared Electron-free RPC channels (settings, library, playlists,
 * Smart Playlist schema/preferences, eGenius, UAC, store, shares, transcoder, AI).
 * @calledBy electron/main.ts, electron/server.ts
 * @calls getSettings, saveSettings, introspectTrackSchema, getUserSmartPlaylistFieldPrefs, saveUserSmartPlaylistFieldPrefs
 */
export function registerCoreRpcHandlers(
  registerChannel: RpcRegisterFn,
  options: { isDev?: boolean; mediaPortGetter?: () => number } = {}
): void {
  const isDev = Boolean(options.isDev);
  const getPort = options.mediaPortGetter || getMediaServerPort;

  // --- System & Diagnostics ---
  registerChannel('system:isDev', () => isDev);
  registerChannel('system:runtimeInfo', () => {
    const settings = getSettings();
    const runtime = resolveAppMode(settings.appMode);
    const webUiEnabled =
      runtime.appMode === 'desktop-server'
        ? runtime.webUiEnabled && settings.desktopServerWebUiEnabled !== false
        : runtime.webUiEnabled;
    return {
      ...runtime,
      webUiEnabled,
      serverName: os.hostname(),
    };
  });
  registerChannel('system:openWebUi', (customUrl?: string) => {
    const settings = getSettings();
    const port = Number(settings.lanServerPort) || 3000;
    const targetUrl =
      typeof customUrl === 'string' && (customUrl.startsWith('http://') || customUrl.startsWith('https://'))
        ? customUrl
        : `http://127.0.0.1:${port}`;
    const opened = openExternalUrl(targetUrl);
    return { ok: opened, url: targetUrl };
  });
  registerChannel('media:port', () => getPort());
  registerChannel(
    'logs:get',
    (filter?: { level?: LogLevel; subsystem?: LogSubsystem; search?: string; limit?: number }) => ({
      entries: logger.getEntries(filter),
      paths: logger.getLogPaths(),
      dbDiagnostics: getDatabaseDiagnostics(),
    })
  );
  registerChannel('logs:clear', () => {
    logger.clearEntries();
    return { ok: true };
  });
  registerChannel('logs:testEvent', (level: LogLevel, subsystem: LogSubsystem, message: string) =>
    logger.log(level, subsystem, message, { triggeredBy: 'User Diagnostic Test' })
  );
  registerChannel('system:credentialStoreLabel', () => platformDriver.credentialStoreLabel);

  // --- Desktop-only stubs in headless server mode (overridden by electron/main.ts in GUI) ---
  registerChannel('dialog:selectDirectory', UNSUPPORTED_SERVER_CHANNEL);
  registerChannel('dialog:selectFile', UNSUPPORTED_SERVER_CHANNEL);
  registerChannel('dialog:selectFiles', UNSUPPORTED_SERVER_CHANNEL);
  registerChannel('shell:showItemInFolder', UNSUPPORTED_SERVER_CHANNEL);

  // --- Settings & Connection Testers ---
  const API_KEY_SETTINGS_FIELDS = new Set<string>([
    'listenbrainzToken',
    'listenbrainzUsername',
    'lastfmApiKey',
    'theAudioDbApiKey',
    'plexUrl',
    'plexToken',
    'lidarrUrl',
    'lidarrApiKey',
    'lidarrQualityProfileId',
    'lidarrMetadataProfileId',
    'lidarrRootFolderPath',
    'radarrUrl',
    'radarrApiKey',
    'radarrQualityProfileId',
    'radarrRootFolderPath',
    'sonarrUrl',
    'sonarrApiKey',
    'sonarrQualityProfileId',
    'sonarrRootFolderPath',
    'chaptarrUrl',
    'chaptarrApiKey',
    'audiobookshelfUrl',
    'audiobookshelfToken',
    'immichUrl',
    'immichApiKey',
    'tmdbApiKey',
    'tvdbApiKey',
  ]);
  const SERVER_HOST_SETTINGS_FIELDS = new Set<string>([
    'appMode',
    'nfsSharePath',
    'musicRootPath',
    'videoRootPath',
    'tvRootPath',
    'musicVideosRootPath',
    'booksRootPath',
    'audiobooksRootPath',
    'photosRootPath',
    'ffmpegBinaryPath',
    'ffprobeBinaryPath',
    'handbrakeBinaryPath',
    'serverTranscodeTempPath',
    'serverTranscodeMaxGb',
    'sonicWorkerCount',
    'transcoderUpdateSchedule',
    'lastTranscoderUpdateCheckAt',
    'hardwareAccelMode',
    'metadataHydrationMode',
    'lanServerPort',
    'apiPort',
    'restrictUiToLan',
    'transcoderEnabled',
    'sonicEnabled',
    'desktopServerWebUiEnabled',
    'desktopServerAutoOpenWebUi',
    'headlessAutoOpenBrowser',
    'serverSidebarVisibility',
    'backgroundWatchers',
    'authGateEnabled',
    'authMode',
    'allowGuestRoadie',
    'allowWanGuestRoadie',
    'guestRoleId',
    'guestRoleName',
    'openSubsonicEnabled',
    'authentikIssuerUrl',
    'authentikClientId',
    'authentikRedirectUri',
    'homelabGatewayUrl',
    'trustedProxyHeader',
    'localPinHash',
    'localPinPlaintext',
  ]);
  const CLIENT_LOCAL_SETTINGS_FIELDS = new Set<string>([
    'uiScale',
    'lcdArtistClickBehavior',
    'shuffleEnabled',
    'repeatMode',
    'smartPlaylistVisibleFields',
    'tableColumnsJson',
    'playlistColumnsJson',
    'egeniusPlaylistColumnsJson',
    'lastUsedEgeniusProfileId',
    'autoStarOnLove',
    'autoStarOnDislike',
    'autoLoveOnStarMin',
    'autoDislikeOnStarMax',
    'showOfflineDevices',
    'localCachePath',
    'cacheMaxSizeGb',
    'autoEvictLru',
    'autoCachePlayback',
    'enableClientLocalTranscoding',
    'clientSource',
    'dockerServerUrl',
    'hasCompletedOnboarding',
    'personalListenbrainzToken',
    'personalListenbrainzUsername',
    'genreMapUseLastfm',
    'genreMapLastfmWeight',
  ]);

  registerChannel('settings:get', () => redactSettingsForCaller(getSettings(), getCallerContext()));
  registerChannel('settings:save', (partial: Partial<AppSettings>) => {
    const caller = getCallerContext();
    const sanitizedPartial = { ...(partial || {}) };
    delete sanitizedPartial.remoteServerToken;

    if (!caller.isSuperAdmin) {
      for (const [key, val] of Object.entries(sanitizedPartial)) {
        if (val === undefined) continue;
        if (API_KEY_SETTINGS_FIELDS.has(key)) {
          if (caller.permissions.manageApiKeys < 1) {
            throw new ForbiddenError(`Permission denied modifying "${key}" (requires manageApiKeys).`);
          }
          continue;
        }
        if (SERVER_HOST_SETTINGS_FIELDS.has(key)) {
          if (caller.permissions.manageServerSettings < 1) {
            throw new ForbiddenError(
              `Permission denied modifying "${key}" (requires manageServerSettings).`
            );
          }
          continue;
        }
        if (CLIENT_LOCAL_SETTINGS_FIELDS.has(key)) {
          continue;
        }
        if (caller.permissions.manageServerSettings < 1 && caller.permissions.manageApiKeys < 1) {
          throw new ForbiddenError(
            `Permission denied modifying "${key}" (requires manageServerSettings or manageApiKeys).`
          );
        }
      }
    }

    const saved = saveSettings(sanitizedPartial);
    if (sanitizedPartial.sonicEnabled === false) {
      stopBackgroundSonicAnalysis();
    } else if (sanitizedPartial.sonicWorkerCount !== undefined) {
      updateSonicWorkerCount(saved.sonicWorkerCount ?? 2);
    }
    reconcileBackgroundWatchers(saved.appMode);
    triggerBackgroundRemoteSync(saved);
    return redactSettingsForCaller(saved, caller);
  });
  registerChannel('settings:testConnection', (target: any, overrideConfig?: Partial<AppSettings>) => {
    const caller = getCallerContext();
    if (!caller.isSuperAdmin) {
      if (target === 'paths' || target === 'binaries') {
        if (caller.permissions.manageServerSettings < 1) {
          throw new ForbiddenError(
            `Permission denied for settings:testConnection (${target} requires manageServerSettings).`
          );
        }
      } else if (caller.permissions.manageApiKeys < 1) {
        throw new ForbiddenError(
          `Permission denied for settings:testConnection (${String(target)} requires manageApiKeys).`
        );
      }
    }
    return testIntegrationConnection(target, overrideConfig);
  });

  // --- Library Tracks & Videos (SQLite + FTS5) ---
  registerChannel('tracks:search', (query = '', limit = 200000) => {
    const caller = getCallerContext();
    if (!caller.isSuperAdmin && caller.permissions.libMusic < 1) return [];
    return searchTracksFts(query, limit);
  });
  registerChannel(
    'tracks:rate',
    async (
      trackId: number,
      rating?: number | null,
      isLoved?: boolean | -1 | 0 | 1 | null
    ) => {
      const db = getDb();
      const caller = getCallerContext();
      if (!caller.isSuperAdmin && caller.permissions.libMusic < 1) {
        throw new ForbiddenError('Music library access is disabled for your role.');
      }
      const current = db.prepare('SELECT * FROM tracks WHERE id = ?').get(trackId) as TrackRow | undefined;
      if (!current) return null;

      const explicitRating =
        typeof rating === 'number' && Number.isFinite(rating)
          ? Math.max(0, Math.min(5, Math.round(rating * 2) / 2))
          : undefined;
      const explicitLoved: -1 | 0 | 1 | undefined =
        typeof isLoved === 'number'
          ? isLoved < 0
            ? -1
            : isLoved > 0
            ? 1
            : 0
          : typeof isLoved === 'boolean'
          ? isLoved
            ? 1
            : 0
          : undefined;

      const settings = getSettings();
      let newRating = explicitRating ?? current.local_star_rating ?? 0;
      let newLoved: number = explicitLoved ?? current.is_loved ?? 0;

      // Optional feedback <-> star coupling (only active when explicitly enabled in settings)
      if (
        explicitLoved === 1 &&
        explicitRating === undefined &&
        (current.local_star_rating ?? 0) === 0 &&
        settings.autoStarOnLove != null
      ) {
        newRating = Math.max(0, Math.min(5, Math.round(Number(settings.autoStarOnLove) * 2) / 2));
      } else if (
        explicitLoved === -1 &&
        explicitRating === undefined &&
        settings.autoStarOnDislike != null
      ) {
        newRating = Math.max(0, Math.min(5, Math.round(Number(settings.autoStarOnDislike) * 2) / 2));
      } else if (explicitLoved === undefined && explicitRating !== undefined) {
        if (settings.autoLoveOnStarMin != null && newRating >= Number(settings.autoLoveOnStarMin)) {
          newLoved = 1;
        } else if (
          settings.autoDislikeOnStarMax != null &&
          newRating > 0 &&
          newRating <= Number(settings.autoDislikeOnStarMax)
        ) {
          newLoved = -1;
        }
      }

      db.prepare('UPDATE tracks SET local_star_rating = ?, is_loved = ? WHERE id = ?').run(
        newRating,
        newLoved,
        trackId
      );
      if (caller.userId !== null && current.track_uid) {
        db.prepare(`
          INSERT INTO user_track_state (user_id, track_uid, loved, rating)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(user_id, track_uid) DO UPDATE SET loved = excluded.loved, rating = excluded.rating
        `).run(caller.userId, current.track_uid, newLoved, newRating);
      }

      invalidateUserTasteProfile(caller.userId ?? 0);

      const lbToken = resolvePersonalListenBrainzCredentials(caller).token;
      if (lbToken && current.mbid_recording && explicitLoved !== undefined) {
        try {
          const score = newLoved < 0 ? -1 : newLoved > 0 ? 1 : 0;
          await fetch('https://api.listenbrainz.org/1/feedback/recording-feedback', {
            method: 'POST',
            headers: {
              Authorization: `Token ${lbToken.trim()}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              recording_mbid: current.mbid_recording,
              score,
            }),
          });
          logger.info('LISTENBRAINZ', `Synced 3-state feedback to ListenBrainz for "${current.title}"`, {
            mbid: current.mbid_recording,
            score,
          });
        } catch (err) {
          logger.warn('LISTENBRAINZ', 'ListenBrainz feedback sync error', { error: String(err) });
        }
      }

      emitRendererEvent('library:updated', {
        current_rev: getLibraryRevision(),
        source: 'local-track-state',
      });
      return db.prepare('SELECT * FROM tracks WHERE id = ?').get(trackId);
    }
  );

  registerChannel('tracks:recordPlay', async (trackId: number) => {
    const db = getDb();
    const caller = getCallerContext();
    db.prepare("UPDATE tracks SET play_count = play_count + 1, last_played = datetime('now') WHERE id = ?").run(
      trackId
    );
    const tRow = db
      .prepare('SELECT id, track_uid, artist, title, album, mbid_recording, duration FROM tracks WHERE id = ?')
      .get(trackId) as TrackRow | undefined;

    if (caller.userId !== null && tRow?.track_uid) {
      db.prepare(`
        INSERT INTO user_track_state (user_id, track_uid, play_count, last_played_at)
        VALUES (?, ?, 1, datetime('now'))
        ON CONFLICT(user_id, track_uid) DO UPDATE SET
          play_count = user_track_state.play_count + 1,
          last_played_at = datetime('now')
      `).run(caller.userId, tRow.track_uid);
    }
    if (tRow) {
      void recordUserPlay(caller, tRow);
    }
    if (getSettings().autoCachePlayback) {
      queueTrackCache(trackId, true);
    }
    emitRendererEvent('library:updated', {
      current_rev: getLibraryRevision(),
      source: 'local-track-state',
    });
    return await hydrateTrackMetadata(trackId, true);
  });

  registerChannel('tracks:nowPlaying', async (trackIdOrTrack: number | Partial<TrackRow>) => {
    const caller = getCallerContext();
    if (typeof trackIdOrTrack === 'number') {
      const db = getDb();
      const row = db
        .prepare('SELECT id, track_uid, artist, title, album, mbid_recording, duration FROM tracks WHERE id = ?')
        .get(trackIdOrTrack) as TrackRow | undefined;
      if (!row) return { ok: false, sent: false };
      return submitNowPlaying(caller, row);
    }
    if (trackIdOrTrack && typeof trackIdOrTrack === 'object' && trackIdOrTrack.title) {
      return submitNowPlaying(caller, {
        track_uid: trackIdOrTrack.track_uid || '',
        artist: trackIdOrTrack.artist || 'Unknown Artist',
        title: trackIdOrTrack.title || 'Unknown Track',
        album: trackIdOrTrack.album || '',
        mbid_recording: trackIdOrTrack.mbid_recording || '',
        duration: trackIdOrTrack.duration || 0,
      });
    }
    return { ok: false, sent: false };
  });

  registerChannel('tracks:hydrate', (trackId: number) => hydrateTrackMetadata(trackId, true));
  registerChannel('tracks:hydrateAlbum', (artist: string, album: string) =>
    hydrateAlbumMetadata(artist, album)
  );
  registerChannel('videos:hydrateArtwork', () => hydrateVideoArtwork());

  registerChannel('tracks:getLyrics', (trackId: number) => {
    const db = getDb();
    const track = db.prepare('SELECT * FROM tracks WHERE id = ?').get(trackId) as TrackRow | undefined;
    if (!track || !track.lrc_path || !fs.existsSync(track.lrc_path)) return null;
    return fs.readFileSync(track.lrc_path, 'utf8');
  });

  registerChannel('videos:search', (query = '', typeFilter?: 'movie' | 'tv') => {
    const rows = searchVideosFts(query, typeFilter);
    const caller = getCallerContext();
    if (caller.isSuperAdmin) return rows;
    return rows.filter((v) => {
      if (v.type === 'movie') return caller.permissions.libMovies >= 1;
      if (v.type === 'tv') return caller.permissions.libTvShows >= 1;
      return caller.permissions.libMusicVideos >= 1;
    });
  });
  registerChannel('videos:markWatched', (videoId: number, watched: boolean) => {
    const db = getVideoDb();
    db.prepare('UPDATE videos SET watched = ? WHERE id = ?').run(watched ? 1 : 0, videoId);
    if (watched && getSettings().autoCachePlayback) {
      queueVideoTranscode(videoId, true);
    }
    return db.prepare('SELECT * FROM videos WHERE id = ?').get(videoId);
  });

  registerChannel('cache:toggleShow', (showName: string, keepCached: boolean) => {
    const db = getVideoDb();
    const eps = db
      .prepare("SELECT id FROM videos WHERE type = 'tv' AND show_name = ?")
      .all(showName) as { id: number }[];
    for (const ep of eps) {
      queueVideoTranscode(ep.id, keepCached);
    }
    return getCacheStats();
  });

  // --- Indexer & ListenBrainz Popularity ---
  registerChannel('indexer:scan', (customPaths?: string[]) => {
    if ((!customPaths || customPaths.length === 0) && isRemoteClientSettings(getSettings())) {
      return remoteServerProvider.syncDeltaFromRemoteServer();
    }
    return runLibraryScan(customPaths);
  });
  registerChannel('db:rebuild', () => {
    if (isRemoteClientSettings(getSettings())) {
      rebuildMediaDatabase({ skipCheckpoint: true });
      void remoteServerProvider
        .syncDeltaFromRemoteServer(undefined, undefined, { forceFull: true })
        .catch((err) => logger.warn('SYSTEM', 'Post-rebuild remote sync error', { error: String(err) }));
      return { ok: true, started: true, mode: 'remote' };
    }
    rebuildMediaDatabase();
    void runLibraryScan().then(() => scanExtendedMediaSections());
    return { ok: true, started: true };
  });
  registerChannel('indexer:cancel', () => {
    cancelLibraryScan();
    return { ok: true };
  });
  registerChannel('indexer:progress', () => getIndexProgress());
  registerChannel('indexer:syncPopularity', () => syncListenBrainzPopularity());
  registerChannel('indexer:recalculateMedians', () => recalculateArtistPopularityScores());
  registerChannel('indexer:cleanAllTitles', (triggerTagSweep = true) =>
    cleanAndHydrateAllLibraryTitles(triggerTagSweep)
  );
  registerChannel('indexer:deduplicate', () => deduplicateLibraryTracks());
  registerChannel('indexer:pruneOutOfScope', () => pruneOutOfScopeLibraryItems());
  registerChannel(
    'indexer:analyzeSonic',
    (options?: { limit?: number; continuous?: boolean; workerCount?: number; recomputeCsls?: boolean }) => {
      const opts = options || {};
      if (opts.continuous) {
        const stats = getSonicAnalysisStats();
        const targetWorkers = opts.workerCount ?? stats.workerLimit;
        if (!stats.binaryAvailable || targetWorkers <= 0) {
          return {
            ok: true,
            skipped: true,
            binaryAvailable: stats.binaryAvailable,
            analyzed: 0,
            failed: 0,
            remaining: stats.pendingTracks,
            cslsUpdated: 0,
          };
        }
        if (!stats.running) {
          void runBackgroundSonicAnalysis(opts).catch((err) => {
            logger.warn('INDEXER', 'Continuous sonic analysis run error', {
              error: err instanceof Error ? err.message : String(err),
            });
          });
        } else if (typeof opts.workerCount === 'number') {
          updateSonicWorkerCount(opts.workerCount);
        }
        return {
          ok: true,
          started: true,
          binaryAvailable: true,
          analyzed: 0,
          failed: 0,
          remaining: stats.pendingTracks,
          cslsUpdated: 0,
        };
      }
      return runBackgroundSonicAnalysis(opts);
    }
  );
  registerChannel('indexer:stopSonic', () => stopBackgroundSonicAnalysis());
  registerChannel('indexer:getSonicStats', () => getSonicAnalysisStats());

  // --- Local Pre-Cache & 360p Video Transcoder ---
  registerChannel('cache:stats', () => getCacheStats());
  registerChannel('cache:clear', () => clearLocalCache());
  registerChannel('cache:toggleTrack', (trackId: number, keepCached: boolean) => {
    queueTrackCache(trackId, keepCached);
    return getCacheStats();
  });
  registerChannel('cache:toggleAlbum', (artist: string, album: string, keepCached: boolean) => {
    const db = getDb();
    const tracks = db
      .prepare('SELECT id FROM tracks WHERE artist = ? AND album = ?')
      .all(artist, album) as { id: number }[];
    for (const t of tracks) {
      queueTrackCache(t.id, keepCached);
    }
    return getCacheStats();
  });
  registerChannel('cache:toggleVideo', (videoId: number, keepCached: boolean) => {
    queueVideoTranscode(videoId, keepCached);
    return getCacheStats();
  });
  registerChannel('cache:precacheAllPlaylists', () => {
    const db = getDb();
    const playlists = db.prepare('SELECT id FROM playlists').all() as { id: number }[];
    let queued = 0;
    for (const pl of playlists) {
      const tracks = getPlaylistTracks(pl.id);
      for (const t of tracks) {
        queueTrackCache(t.id, true);
        queued++;
      }
    }
    logger.info('CACHE', `Queued ${queued} playlist tracks for proactive local SSD caching.`);
    return getCacheStats();
  });

  // --- Regular, Smart, eGenius, GenreMap & AI Playlists ---
  registerChannel('playlists:list', () => {
    const db = getDb();
    const caller = getCallerContext();
    const rows = (
      caller.isSuperAdmin || caller.userId === null
        ? db.prepare('SELECT * FROM playlists ORDER BY is_smart DESC, name ASC').all()
        : db
            .prepare(
              'SELECT * FROM playlists WHERE owner_user_id IS NULL OR owner_user_id = ? OR COALESCE(is_shared, 0) = 1 ORDER BY is_smart DESC, name ASC'
            )
            .all(caller.userId)
    ) as PlaylistRow[];
    return rows.map((pl) => {
      const tCount = getPlaylistTrackCountFast(pl);
      const vCount = getPlaylistVideoCountFast(pl.id);
      return {
        ...pl,
        media_type: pl.media_type || 'music',
        trackCount: tCount + vCount,
        audioCount: tCount,
        videoCount: vCount,
      };
    });
  });
  registerChannel('playlists:getTracks', (playlistId: number) => getPlaylistTracks(playlistId));
  registerChannel('playlists:getVideos', (playlistId: number) => getPlaylistVideos(playlistId));
  registerChannel(
    'playlists:previewSmart',
    (
      rulesGroup: SmartRuleGroup,
      limitType: string,
      limitValue: number | null,
      selectionMethod: string
    ) => evaluateSmartPlaylist(rulesGroup, limitType, limitValue, selectionMethod)
  );
  registerChannel(
    'playlists:save',
    (payload: {
      id?: number;
      name: string;
      isSmart: boolean;
      mediaType?: 'music' | 'video' | 'mixed';
      smartRules?: SmartRuleGroup;
      limitType?: string;
      limitValue?: number | null;
      selectionMethod?: string;
      keepCached?: boolean;
      isShared?: boolean;
      aiPrompt?: string | null;
      aiMode?: 'standard' | 'smart' | null;
    }) => {
      const db = getDb();
      const caller = getCallerContext();
      const rulesJson = payload.smartRules ? JSON.stringify(payload.smartRules) : null;
      const mediaType = payload.mediaType || 'music';
      const isShared = (caller.isSuperAdmin || caller.permissions.playlists >= 2) && Boolean(payload.isShared) ? 1 : 0;
      if (payload.id) {
        assertPlaylistWriteAccess(payload.id);
        db.prepare(`
          UPDATE playlists
          SET name = ?, is_smart = ?, media_type = ?, smart_rules_json = ?, limit_type = ?, limit_value = ?, track_limit = ?, selection_method = ?, keep_cached = ?, is_shared = COALESCE(?, is_shared), cached_track_ids_json = NULL, last_regenerated_at = NULL
          WHERE id = ?
        `).run(
          payload.name,
          payload.isSmart ? 1 : 0,
          mediaType,
          rulesJson,
          payload.limitType || 'tracks',
          payload.limitValue ?? null,
          payload.limitType === 'tracks' ? payload.limitValue ?? null : null,
          payload.selectionMethod || 'popularity_desc',
          payload.keepCached ? 1 : 0,
          payload.isShared !== undefined ? isShared : null,
          payload.id
        );
        if (payload.keepCached) {
          for (const t of getPlaylistTracks(payload.id)) {
            queueTrackCache(t.id, true);
          }
        }
        return payload.id;
      }
      const res = db
        .prepare(`
          INSERT INTO playlists (name, is_smart, media_type, smart_rules_json, limit_type, limit_value, track_limit, selection_method, keep_cached, owner_user, owner_user_id, is_shared, ai_prompt, ai_mode)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          payload.name,
          payload.isSmart ? 1 : 0,
          mediaType,
          rulesJson,
          payload.limitType || 'tracks',
          payload.limitValue ?? null,
          payload.limitType === 'tracks' ? payload.limitValue ?? null : null,
          payload.selectionMethod || 'popularity_desc',
          payload.keepCached ? 1 : 0,
          caller.username,
          caller.userId,
          isShared,
          payload.aiPrompt ?? null,
          payload.aiMode ?? null
        );
      const newId = Number(res.lastInsertRowid);
      if (payload.keepCached) {
        for (const t of getPlaylistTracks(newId)) {
          queueTrackCache(t.id, true);
        }
      }
      return newId;
    }
  );
  registerChannel('playlists:regenerate', (playlistId: number) => regenerateSmartPlaylist(playlistId));
  registerChannel('playlists:rerunAi', (playlistId: number) => {
    const db = getDb();
    const pl = db.prepare('SELECT * FROM playlists WHERE id = ?').get(playlistId) as PlaylistRow | undefined;
    if (!pl) return [];
    if (pl.is_smart) {
      return regenerateSmartPlaylist(playlistId);
    }
    const existingRows = db
      .prepare('SELECT track_id FROM playlist_tracks WHERE playlist_id = ?')
      .all(playlistId) as { track_id: number }[];
    const excludeIds = existingRows.map((r) => r.track_id);
    const prompt = pl.ai_prompt || pl.name;
    const nextTracks = rerunAiStandardPlaylist(prompt, excludeIds, Math.max(15, excludeIds.length || 25));
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ?').run(playlistId);
      const ins = db.prepare('INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?)');
      nextTracks.forEach((t, idx) => ins.run(playlistId, t.id, idx + 1));
    });
    tx();
    logger.info('SYSTEM', `Reran AI playlist "${pl.name}" (${nextTracks.length} tracks)`, { playlistId });
    return nextTracks;
  });
  registerChannel(
    'egenius:createPlaylist',
    async (payload: {
      trackId: number;
      limit?: number;
      mode?: MixDepthMode;
      sceneThreshold?: number;
      profileId?: number;
      profile?: EGeniusProfileConfig;
    }) => {
      const db = getDb();
      const caller = getCallerContext();
      const mix = await generateEGeniusMix({
        seedTrackId: payload.trackId,
        limit: payload.limit,
        mode: payload.mode || 'balanced',
        sceneThreshold: payload.sceneThreshold ?? 0.55,
        profileId: payload.profileId,
        profile: payload.profile,
        userId: caller.userId ?? 0,
      });
      const plName = `eGenius: ${mix.seedTrack.title}`;
      const res = db
        .prepare(
          `INSERT INTO playlists (
             name, is_smart, media_type, limit_type, limit_value, track_limit,
             selection_method, egenius_seed_track_id, egenius_mode, egenius_scene_threshold, egenius_profile_id
           ) VALUES (?, 0, 'music', 'tracks', ?, ?, 'egenius', ?, ?, ?, ?)`
        )
        .run(
          plName,
          mix.limit,
          mix.limit,
          mix.seedTrack.id,
          mix.mode,
          mix.sceneThreshold,
          mix.profileId ?? null
        );
      const newId = Number(res.lastInsertRowid);
      const scoredMap = new Map(mix.scored.map((s) => [s.track.id, s.breakdown]));
      const seedBreakdownJson = JSON.stringify({
        graphScore: 1,
        tagScore: 1,
        eraScore: 1,
        relDepthScore: 1,
        variantScore: 1,
        sonicScore: 1,
        tasteScore: 1,
        contributions: { sonic: 1, genre: 1, scene: 1, popularity: 1, era: 1, taste: 1 },
        compositeScore: 1,
        hopLevel: 0,
        variantType: mix.seedVariant,
        reasons: ['Seed track — origin of this eGenius Radio mix'],
      });
      const ins = db.prepare(
        `INSERT INTO playlist_tracks (playlist_id, track_id, position, egenius_score, egenius_reason, egenius_breakdown_json)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      const tx = db.transaction(() => {
        mix.tracks.forEach((t, idx) => {
          if (t.id === mix.seedTrack.id) {
            ins.run(
              newId,
              t.id,
              idx + 1,
              1.0,
              'Seed track — origin of this eGenius Radio mix',
              seedBreakdownJson
            );
            return;
          }
          const bd = scoredMap.get(t.id);
          ins.run(
            newId,
            t.id,
            idx + 1,
            bd ? Number(bd.compositeScore) : null,
            bd ? bd.reasons.join(' · ') : null,
            bd ? JSON.stringify(bd) : null
          );
        });
      });
      tx();
      return { playlistId: newId, mix };
    }
  );
  registerChannel(
    'egenius:refreshPlaylist',
    async (payload: {
      playlistId: number;
      limit?: number;
      mode?: MixDepthMode;
      sceneThreshold?: number;
      profileId?: number;
      profile?: EGeniusProfileConfig;
    }) => {
      const mix = await refreshEGeniusMix(payload.playlistId, {
        limit: payload.limit,
        mode: payload.mode,
        sceneThreshold: payload.sceneThreshold,
        profileId: payload.profileId,
        profile: payload.profile,
      });
      return { playlistId: payload.playlistId, mix };
    }
  );
  registerChannel('egenius:convertToStandard', (playlistId: number) => {
    getDb()
      .prepare('UPDATE playlists SET egenius_seed_track_id = NULL, egenius_mode = NULL WHERE id = ?')
      .run(playlistId);
    return { ok: true };
  });
  registerChannel(
    'egenius:explainTrack',
    (payload: {
      seedTrackId: number;
      candidateTrackId: number;
      mode?: MixDepthMode;
      profileId?: number;
      profile?: EGeniusProfileConfig;
    }) =>
      explainEGeniusTrack(payload.seedTrackId, payload.candidateTrackId, payload.mode || 'balanced', {
        profileId: payload.profileId,
        profile: payload.profile,
      })
  );
  registerChannel(
    'egenius:previewCandidates',
    (payload: {
      seedTrackId: number;
      profileId?: number;
      profile?: EGeniusProfileConfig;
      limit?: number;
      mode?: MixDepthMode;
      sceneThreshold?: number;
    }) => {
      const caller = getCallerContext();
      return previewEGeniusCandidates({
        seedTrackId: payload.seedTrackId,
        profileId: payload.profileId,
        profile: payload.profile,
        limit: payload.limit,
        mode: payload.mode,
        sceneThreshold: payload.sceneThreshold,
        userId: caller.userId ?? 0,
      });
    }
  );
  registerChannel('egenius:listProfiles', () => {
    const caller = getCallerContext();
    return listEGeniusProfiles(caller.userId ?? 0);
  });
  registerChannel(
    'egenius:saveProfile',
    (input: {
      id?: number;
      name: string;
      description?: string;
      config: EGeniusProfileConfig;
      isDefault?: boolean;
    }) => {
      const caller = getCallerContext();
      return saveEGeniusProfile(caller.userId ?? 0, input);
    }
  );
  registerChannel('egenius:deleteProfile', (profileId: number) => {
    const caller = getCallerContext();
    return deleteEGeniusProfile(caller.userId ?? 0, profileId);
  });
  registerChannel(
    'egenius:validateExpression',
    (payload: { mode: 'expression' | 'script'; code: string }) => validateEGeniusExpression(payload)
  );
  registerChannel('genreMatrix:get', (options?: { search?: string; limit?: number }) =>
    getGenreMatrixData(options || {})
  );
  registerChannel('genreMatrix:rebuild', (options?: RebuildGenreMatrixOptions) => {
    const currentSettings = getSettings();
    const hasKey = Boolean(currentSettings.lastfmApiKey && currentSettings.lastfmApiKey.trim().length > 0);
    if (options && (options.useLastfm !== undefined || options.lastfmWeight !== undefined)) {
      saveSettings({
        genreMapUseLastfm: hasKey ? Boolean(options.useLastfm) : false,
        genreMapLastfmWeight:
          typeof options.lastfmWeight === 'number'
            ? Math.max(0, Math.min(100, Math.round(options.lastfmWeight)))
            : currentSettings.genreMapLastfmWeight ?? 20,
      });
    }
    return rebuildGenreMatrix({
      useLastfm: hasKey ? options?.useLastfm : false,
      lastfmWeight: options?.lastfmWeight,
      resetStuckMetadata: options?.resetStuckMetadata,
    });
  });
  registerChannel(
    'genreMatrix:getArtistSlice',
    (payload: {
      targetGenre: string;
      minThreshold?: number;
      artistFilter?: string;
      useLastfm?: boolean;
      lastfmWeight?: number;
      maxArtists?: number;
    }) => computeGenreArtistSlice(payload)
  );
  registerChannel(
    'genreMatrix:setCell',
    (payload: { genreX: string; genreY: string; similarity: number; isLocked: boolean }) =>
      setGenreMatrixCell(payload.genreX, payload.genreY, payload.similarity, payload.isLocked)
  );
  registerChannel('genreMatrix:resetCell', (payload: { genreX: string; genreY: string }) =>
    resetGenreMatrixCell(payload.genreX, payload.genreY)
  );
  registerChannel(
    'genreMatrix:testArtists',
    (payload: { targetGenre: string; artistQuery?: string; minScore?: number; limit?: number }) =>
      testArtistsAgainstGenre(payload.targetGenre, {
        artistQuery: payload.artistQuery,
        minScore: payload.minScore,
        limit: payload.limit,
      })
  );
  registerChannel('playlists:delete', (playlistId: number) => {
    assertPlaylistWriteAccess(playlistId);
    getDb().prepare('DELETE FROM playlists WHERE id = ?').run(playlistId);
    return { ok: true };
  });
  registerChannel('playlists:reorderTracks', (playlistId: number, trackIds: number[]) => {
    assertPlaylistWriteAccess(playlistId);
    const db = getDb();
    const del = db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ?');
    const ins = db.prepare(
      'INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?)'
    );
    const tx = db.transaction(() => {
      del.run(playlistId);
      trackIds.forEach((tid, idx) => {
        ins.run(playlistId, tid, idx + 1);
      });
    });
    tx();
    return { ok: true };
  });
  registerChannel('playlists:addTrack', (playlistId: number, trackId: number) => {
    assertPlaylistWriteAccess(playlistId);
    const db = getDb();
    const existingCount = (
      db
        .prepare('SELECT COUNT(*) as c FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?')
        .get(playlistId, trackId) as { c: number }
    ).c;
    const maxPos = (
      db
        .prepare('SELECT COALESCE(MAX(position), 0) as m FROM playlist_tracks WHERE playlist_id = ?')
        .get(playlistId) as { m: number }
    ).m;
    db.prepare(
      'INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?)'
    ).run(playlistId, trackId, maxPos + 1);
    return { ok: true, duplicate: existingCount > 0, count: existingCount + 1 };
  });
  registerChannel('playlists:removeTrack', (playlistId: number, trackId: number) => {
    assertPlaylistWriteAccess(playlistId);
    const db = getDb();
    const compactTx = db.transaction(() => {
      db.prepare(
        `DELETE FROM playlist_tracks
         WHERE id = (
           SELECT id FROM playlist_tracks
           WHERE playlist_id = ? AND track_id = ?
           ORDER BY position ASC, id ASC
           LIMIT 1
         )`
      ).run(playlistId, trackId);
      const remaining = db
        .prepare('SELECT id FROM playlist_tracks WHERE playlist_id = ? ORDER BY position ASC, id ASC')
        .all(playlistId) as { id: number }[];
      const updatePos = db.prepare('UPDATE playlist_tracks SET position = ? WHERE id = ?');
      remaining.forEach((row, idx) => {
        updatePos.run(idx + 1, row.id);
      });
    });
    compactTx();
    void reexportSyncedPlaylistM3u8(playlistId);
    return { ok: true };
  });
  registerChannel('playlists:getExclusions', (playlistId: number | string) =>
    getSmartPlaylistExclusions(playlistId)
  );
  registerChannel('playlists:ignoreTrack', (playlistId: number | string, trackId: number) =>
    ignoreTrackInSmartPlaylist(playlistId, trackId)
  );
  registerChannel('playlists:excludeTrackGlobally', (trackId: number) =>
    excludeTrackFromAllSmartPlaylists(trackId, true)
  );
  registerChannel(
    'playlists:restoreExclusion',
    (playlistId: number | string, trackId: number, scope: 'playlist' | 'global') =>
      restoreSmartPlaylistExclusion(playlistId, trackId, scope)
  );
  registerChannel('playlists:addVideo', (playlistId: number, videoId: number) => {
    assertPlaylistWriteAccess(playlistId);
    const coreDb = getCoreDb();
    const videoDb = getVideoDb();
    const pl = coreDb.prepare('SELECT * FROM playlists WHERE id = ?').get(playlistId) as
      | PlaylistRow
      | undefined;
    if (pl && pl.media_type === 'music') {
      coreDb.prepare("UPDATE playlists SET media_type = 'mixed' WHERE id = ?").run(playlistId);
    }
    const maxPos = (
      videoDb
        .prepare('SELECT COALESCE(MAX(position), 0) as m FROM playlist_videos WHERE playlist_id = ?')
        .get(playlistId) as { m: number }
    ).m;
    videoDb
      .prepare('INSERT OR IGNORE INTO playlist_videos (playlist_id, video_id, position) VALUES (?, ?, ?)')
      .run(playlistId, videoId, maxPos + 1);
    return { ok: true };
  });
  registerChannel('playlists:removeVideo', (playlistId: number, videoId: number) => {
    assertPlaylistWriteAccess(playlistId);
    getVideoDb()
      .prepare('DELETE FROM playlist_videos WHERE playlist_id = ? AND video_id = ?')
      .run(playlistId, videoId);
    return { ok: true };
  });
  registerChannel('playlists:addShow', (playlistId: number, showName: string) => {
    assertPlaylistWriteAccess(playlistId);
    const coreDb = getCoreDb();
    const videoDb = getVideoDb();
    coreDb
      .prepare("UPDATE playlists SET media_type = 'mixed' WHERE id = ? AND media_type = 'music'")
      .run(playlistId);
    const eps = videoDb
      .prepare(
        "SELECT id FROM videos WHERE type = 'tv' AND show_name = ? ORDER BY season ASC, episode ASC"
      )
      .all(showName) as { id: number }[];
    let maxPos = (
      videoDb
        .prepare('SELECT COALESCE(MAX(position), 0) as m FROM playlist_videos WHERE playlist_id = ?')
        .get(playlistId) as { m: number }
    ).m;
    const ins = videoDb.prepare(
      'INSERT OR IGNORE INTO playlist_videos (playlist_id, video_id, position) VALUES (?, ?, ?)'
    );
    const tx = videoDb.transaction(() => {
      for (const ep of eps) {
        maxPos++;
        ins.run(playlistId, ep.id, maxPos);
      }
    });
    tx();
    return { ok: true, added: eps.length };
  });
  registerChannel('playlists:getDistinctFieldValues', (field: SmartField, search?: string) =>
    getDistinctSmartFieldValues(field, search)
  );
  registerChannel('smartPlaylists:getSchema', () => introspectTrackSchema());
  registerChannel('smartPlaylists:getUserFieldPrefs', () =>
    getUserSmartPlaylistFieldPrefs(getCallerContext())
  );
  registerChannel('smartPlaylists:saveUserFieldPrefs', (visibleFields: string[] | null) =>
    saveUserSmartPlaylistFieldPrefs(visibleFields, getCallerContext())
  );

  // --- Transcoder & AI Playlist Agent ---
  registerChannel('transcoder:getBinaryStatus', () => getTranscoderBinaryStatus());
  registerChannel(
    'transcoder:checkUpdateBinaries',
    (opts?: { forceDownload?: boolean; autoDownload?: boolean }) =>
      checkAndUpdateTranscoderBinaries(opts)
  );
  registerChannel('transcoder:checkUpdates', () =>
    checkAndUpdateTranscoderBinaries({ forceDownload: false, autoDownload: true })
  );
  registerChannel('ai:model-cache-status', (models: { id: string; filename?: string }[]) =>
    getAiModelCacheStatus(models)
  );
  registerChannel(
    'ai:prepare-model',
    (params: { modelId: string; uri: string; filename: string; contextWindow?: number }) =>
      prepareAiModel(params)
  );
  registerChannel('ai:cancel-prepare', () => cancelPrepareAiModel());
  registerChannel('ai:dispose-model', () => disposeAiModel());
  registerChannel(
    'ai:agent-turn',
    (input: {
      prompt: string;
      history?: { role: 'user' | 'assistant'; content: string }[];
      excludedTrackIds?: number[];
    }) => runAiAgentTurn(input)
  );

  // --- Headless stubs for desktop-only hardware channels (overridden by electron/main.ts in GUI) ---
  for (const ch of [
    'devices:volumes',
    'devices:list',
    'devices:provision',
    'devices:updateProfile',
    'devices:migrateToMtp',
    'devices:sync',
    'devices:delete',
    'devices:getCatalog',
    'devices:removeItem',
    'devices:cancelSync',
    'devices:syncProgress',
    'devices:eject',
    'devices:getAutoOpenOnMtp',
    'devices:setAutoOpenOnMtp',
  ]) {
    registerChannel(ch, UNSUPPORTED_SERVER_CHANNEL);
  }

  // --- Network Shares, Upload Wizard & Storefront ---
  registerChannel('shares:list', () => listNetworkShares());
  registerChannel('shares:save', (input: NetworkShareInput) => saveNetworkShare(input));
  registerChannel('shares:delete', (id: number) => deleteNetworkShare(id));
  registerChannel('shares:mount', (id: number) => mountNetworkShare(id));
  registerChannel('shares:unmount', (id: number) => unmountNetworkShare(id));
  registerChannel('shares:autoDetect', (mountPoint: string) => autoDetectShareFolders(mountPoint));
  registerChannel(
    'shares:discover',
    (params: { protocol: 'nfs' | 'smb'; host: string; username?: string; password?: string }) =>
      discoverNetworkSharesOnHost(params)
  );
  registerChannel('upload:searchMetadata', (mediaType: UploadMediaType, query: string) =>
    searchUploadMetadata(mediaType, query)
  );
  registerChannel('upload:previewPlan', (params: any) => buildUploadPreviewPlan(params));
  registerChannel('upload:execute', (params: any) => executeUploadAndArrImport(params));
  registerChannel('store:home', (genreFilter?: string) => getStorefrontHome(genreFilter));
  registerChannel(
    'store:search',
    (category: 'album' | 'movie' | 'series' | 'audiobook' | 'book', query: string) =>
      searchStoreCatalog(category, query)
  );
  registerChannel('store:request', (item: StoreCatalogItem) => requestStoreItem(item));
  registerChannel(
    'store:charts',
    (source: 'deezer' | 'lastfm' | 'theaudiodb' | 'library_relative' = 'deezer') =>
      getMultiSourceTopCharts(source)
  );
  registerChannel('arr:queue', () => getArrLiveQueue());

  // --- Extended Media Sections & Resume Sync ---
  registerChannel(
    'videos:updateProgress',
    (videoId: number, viewOffsetMs: number, watched: boolean) => {
      const caller = getCallerContext();
      if (caller.userId !== null) {
        getVideoDb()
          .prepare(
            `INSERT INTO user_video_progress (user_id, video_id, view_offset_ms, watched, updated_at)
             VALUES (?, ?, ?, ?, datetime('now'))
             ON CONFLICT(user_id, video_id) DO UPDATE SET
               view_offset_ms = excluded.view_offset_ms,
               watched = excluded.watched,
               updated_at = datetime('now')`
          )
          .run(caller.userId, videoId, viewOffsetMs, watched ? 1 : 0);
      }
      return updateVideoPlaybackProgress(videoId, viewOffsetMs, watched);
    }
  );
  registerChannel(
    'audiobooks:updateProgress',
    (audiobookId: number, currentTimeSec: number, isFinished: boolean) => {
      const caller = getCallerContext();
      if (caller.userId !== null) {
        getVideoDb()
          .prepare(
            `INSERT INTO user_audiobook_progress (user_id, audiobook_id, current_time_sec, is_finished, updated_at)
             VALUES (?, ?, ?, ?, datetime('now'))
             ON CONFLICT(user_id, audiobook_id) DO UPDATE SET
               current_time_sec = excluded.current_time_sec,
               is_finished = excluded.is_finished,
               updated_at = datetime('now')`
          )
          .run(caller.userId, audiobookId, currentTimeSec, isFinished ? 1 : 0);
      }
      return updateAudiobookPlaybackProgress(audiobookId, currentTimeSec, isFinished);
    }
  );
  registerChannel('media:syncPlexAndAbs', () => syncPlexAndAudiobookshelfProgress());
  registerChannel('books:list', () =>
    getVideoDb().prepare('SELECT * FROM books ORDER BY author ASC, title ASC').all()
  );
  registerChannel('audiobooks:list', () =>
    getVideoDb().prepare('SELECT * FROM audiobooks ORDER BY author ASC, title ASC').all()
  );
  registerChannel('photos:list', () =>
    getVideoDb().prepare('SELECT * FROM photos ORDER BY album_name ASC, title ASC').all()
  );
  registerChannel('musicVideos:list', () =>
    getVideoDb()
      .prepare("SELECT * FROM videos WHERE type = 'music_video' ORDER BY artist ASC, title ASC")
      .all()
  );
  registerChannel('indexer:scanExtended', () => scanExtendedMediaSections());
  registerChannel('sync:delta', (sinceRev = 0, limit = 2000) =>
    getDeltaSyncBatch(Number(sinceRev) || 0, Number(limit) || 2000)
  );
  registerChannel('sync:playback', (updates: PlaybackDeltaUpdate[], remoteServerUrl?: string) => {
    if (remoteServerUrl) {
      return remoteServerProvider.pushPlaybackToRemoteServer(
        remoteServerUrl,
        Array.isArray(updates) ? updates : []
      );
    }
    return applyPlaybackDeltaSync(Array.isArray(updates) ? updates : [], getCallerContext());
  });
  registerChannel('sync:remoteDelta', (serverUrl?: string, authToken?: string, forceFull?: boolean) => {
    const url = resolveEffectiveRemoteServerUrl(serverUrl);
    if (!url) return { ok: false, skipped: true };
    return remoteServerProvider.syncDeltaFromRemoteServer(url, authToken, {
      forceFull: Boolean(forceFull),
    });
  });

  // --- Standalone/Server auth default (overridden by electron/main.ts in GUI) ---
  const serverAuth = () => ({
    authenticated: false,
    mode: 'standalone' as const,
    user: null,
    accessToken: null,
    expiresAt: null,
    supported: false,
  });
  registerChannel('auth:getState', serverAuth);
  registerChannel('auth:login', async (arg?: any) => {
    if (arg && typeof arg === 'object' && typeof arg.kind === 'string') {
      return handleRemoteAuthRpcAction(arg);
    }
    return serverAuth();
  });
  registerChannel('auth:logout', async (arg?: any) => {
    if (arg && typeof arg === 'object' && typeof arg.kind === 'string') {
      return handleRemoteAuthRpcAction(arg);
    }
    return serverAuth();
  });
  registerChannel('auth:setRemoteToken', (token: string | null, serverUrl?: string) => {
    const cleanedToken = (token || '').trim();
    const cleanedUrl = normalizeConfiguredServerUrl(serverUrl);
    const saved = saveSettings({
      remoteServerToken: cleanedToken,
      ...(cleanedUrl ? { dockerServerUrl: cleanedUrl, clientSource: 'remote' } : {}),
    });
    if (cleanedToken) {
      triggerBackgroundRemoteSync(saved);
    }
    return { ok: true };
  });
  registerChannel('auth:probeRemoteServer', async (serverUrl: string) => {
    const base = normalizeConfiguredServerUrl(serverUrl);
    if (!base) return { ok: false, error: 'Missing server URL.' };
    try {
      const res = await fetch(`${base}/api/auth/info`, {
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        return { ok: false, error: `HTTP ${res.status}` };
      }
      const info = await res.json();
      return { ok: true, info, serverUrl: base };
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
  });
  registerChannel('auth:pinLogin', async (pin: string, serverUrl?: string) => {
    const base = normalizeConfiguredServerUrl(serverUrl);
    if (base) {
      try {
        const res = await fetch(`${base}/api/auth/pin-login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pin }),
          signal: AbortSignal.timeout(8000),
        });
        const json = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          token?: string;
          error?: string;
        };
        if (res.ok && json.ok && json.token) {
          const saved = saveSettings({
            remoteServerToken: String(json.token).trim(),
            dockerServerUrl: base,
            clientSource: 'remote',
          });
          triggerBackgroundRemoteSync(saved);
        }
        return res.ok ? json : { ok: false, error: json.error || `HTTP ${res.status}` };
      } catch (err: any) {
        return { ok: false, error: err?.message || String(err) };
      }
    }
    const storedHash = getStoredLocalPinHash();
    const ok = Boolean(storedHash && verifyLocalPin(String(pin || ''), storedHash));
    return ok ? { ok: true } : { ok: false, error: 'Invalid PIN.' };
  });

  // --- Multi-User Accounts, Scaled RBAC & Approval Queue ---
  registerChannel('uac:getMe', () => {
    const caller = getCallerContext();
    const user = caller.userId !== null ? getUserById(caller.userId) : null;
    const effective =
      caller.userId !== null
        ? computeEffectivePermissions(caller.userId)
        : { permissions: caller.permissions, isSuperAdmin: caller.isSuperAdmin };
    const personalLb = resolvePersonalListenBrainzCredentials(caller);
    return {
      user,
      username: caller.username,
      displayName: caller.displayName,
      roles: caller.roles,
      isGuest: caller.isGuest,
      isSuperAdmin: effective.isSuperAdmin,
      authSource: caller.authSource,
      serverAuthMode: getSettings().authMode,
      permissions: effective.permissions,
      personalListenbrainzUsername: personalLb.username,
      hasPersonalListenbrainzToken: Boolean(personalLb.token),
    };
  });

  registerChannel(
    'uac:updateMyProfile',
    async (patch: {
      displayName?: string;
      email?: string;
      phone?: string;
      listenbrainzToken?: string;
      listenbrainzUsername?: string;
    }) => {
      const caller = getCallerContext();
      if (caller.userId === null) {
        if (caller.authSource === 'local-owner') {
          saveSettings({
            ...(patch.listenbrainzToken !== undefined
              ? { personalListenbrainzToken: patch.listenbrainzToken.trim() }
              : {}),
            ...(patch.listenbrainzUsername !== undefined
              ? { personalListenbrainzUsername: patch.listenbrainzUsername.trim() }
              : {}),
          });
        }
        return { ok: true, user: null };
      }
      const user = await updateUser(caller.userId, patch);
      return { ok: true, user };
    }
  );

  registerChannel('uac:testMyListenBrainzToken', async (tokenInput?: string) => {
    const start = Date.now();
    const caller = getCallerContext();
    const token =
      typeof tokenInput === 'string' && tokenInput.trim().length > 0
        ? tokenInput.trim()
        : resolvePersonalListenBrainzCredentials(caller).token;

    if (!token) {
      return {
        ok: false,
        valid: false,
        username: '',
        message: 'Personal ListenBrainz token is empty.',
        latencyMs: Date.now() - start,
      };
    }

    try {
      const res = await fetch('https://api.listenbrainz.org/1/validate-token', {
        headers: {
          Authorization: `Token ${token}`,
          Accept: 'application/json',
        },
      });
      const data = (await res.json().catch(() => ({}))) as {
        valid?: boolean;
        user_name?: string;
        message?: string;
      };
      if (res.ok && data.valid) {
        return {
          ok: true,
          valid: true,
          username: data.user_name || '',
          message: `Authenticated as ListenBrainz user "${data.user_name || ''}"`,
          latencyMs: Date.now() - start,
        };
      }
      return {
        ok: false,
        valid: false,
        username: '',
        message: data.message || `Token invalid (HTTP ${res.status})`,
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      return {
        ok: false,
        valid: false,
        username: '',
        message: `ListenBrainz token validation failed: ${err instanceof Error ? err.message : String(err)}`,
        latencyMs: Date.now() - start,
      };
    }
  });

  registerChannel('uac:getScrobbleQueueStats', () => {
    return getScrobbleQueueStats(getCallerContext());
  });

  registerChannel('uac:syncPendingScrobbles', async () => {
    return flushPendingScrobbles(getCallerContext());
  });

  registerChannel(
    'uac:changeMyPassword',
    (currentPassword: string, newPassword: string) => {
      const caller = getCallerContext();
      if (caller.userId === null) {
        throw new ForbiddenError('Password change is only supported for local server accounts.');
      }
      return changeUserPassword(caller.userId, currentPassword, newPassword);
    }
  );

  registerChannel('uac:listUsers', () => listUsers());
  registerChannel('uac:createUser', async (input: any) => {
    const res = await createUser(input);
    emitRendererEvent('uac:permissions-updated', { userId: res.id });
    return res;
  });
  registerChannel('uac:updateUser', async (userId: number, patch: any) => {
    const res = await updateUser(userId, patch);
    emitRendererEvent('uac:permissions-updated', { userId });
    return res;
  });
  registerChannel('uac:deleteUser', (userId: number) => {
    const res = deleteUser(userId);
    emitRendererEvent('uac:permissions-updated', { userId });
    return res;
  });
  registerChannel('uac:generateResetCode', (userId: number) => generateResetCode(userId));
  registerChannel('uac:listRoles', () => listRoles());
  registerChannel('uac:createRole', (input: any) => {
    const res = createRole(input);
    emitRendererEvent('uac:permissions-updated', { roleId: res.id });
    return res;
  });
  registerChannel('uac:updateRole', (roleId: number, patch: any) => {
    const res = updateRole(roleId, patch);
    emitRendererEvent('uac:permissions-updated', { roleId });
    return res;
  });
  registerChannel('uac:deleteRole', (roleId: number) => {
    const res = deleteRole(roleId);
    emitRendererEvent('uac:permissions-updated', { roleId });
    return res;
  });
  registerChannel('uac:setUserRoles', (userId: number, roleIds: number[]) => {
    const res = setUserRoles(userId, roleIds);
    emitRendererEvent('uac:permissions-updated', { userId });
    return res;
  });
  registerChannel('uac:setUserOverrides', (userId: number, overrides: Partial<RolePermissions> | null) => {
    const res = setUserOverrides(userId, overrides);
    emitRendererEvent('uac:permissions-updated', { userId });
    return res;
  });

  registerChannel('uac:listPendingApprovals', () => {
    const caller = getCallerContext();
    const storeDb = getStoreDb();
    const canUploads = caller.isSuperAdmin || caller.permissions.approveUploads >= 1 || caller.permissions.manageUac >= 1;
    const canStore = caller.isSuperAdmin || caller.permissions.approveStore >= 1 || caller.permissions.manageUac >= 1;
    const uploads = canUploads
      ? storeDb
          .prepare("SELECT * FROM upload_history WHERE approval_status = 'pending' ORDER BY id DESC")
          .all()
      : [];
    const storeRequests = canStore
      ? storeDb
          .prepare("SELECT * FROM store_requests WHERE approval_status = 'pending' ORDER BY id DESC")
          .all()
      : [];
    return { uploads, storeRequests };
  });

  registerChannel('uac:approvePendingItem', (kind: 'upload' | 'store', id: number) => {
    const caller = getCallerContext();
    if (kind === 'upload') {
      if (!caller.isSuperAdmin && caller.permissions.approveUploads < 1) {
        throw new ForbiddenError('Permission denied: requires approveUploads permission.');
      }
      return approvePendingUpload(id, { userId: caller.userId, username: caller.username });
    }
    if (!caller.isSuperAdmin && caller.permissions.approveStore < 1) {
      throw new ForbiddenError('Permission denied: requires approveStore permission.');
    }
    return approvePendingStoreRequest(id, { userId: caller.userId, username: caller.username });
  });

  registerChannel('uac:rejectPendingItem', (kind: 'upload' | 'store', id: number, reason?: string) => {
    const caller = getCallerContext();
    if (kind === 'upload') {
      if (!caller.isSuperAdmin && caller.permissions.approveUploads < 1) {
        throw new ForbiddenError('Permission denied: requires approveUploads permission.');
      }
      return rejectPendingUpload(id, { userId: caller.userId, username: caller.username }, reason);
    }
    if (!caller.isSuperAdmin && caller.permissions.approveStore < 1) {
      throw new ForbiddenError('Permission denied: requires approveStore permission.');
    }
    return rejectPendingStoreRequest(id, { userId: caller.userId, username: caller.username }, reason);
  });

  registerChannel('uac:revokeUserSessions', (userId: number) => {
    const caller = getCallerContext();
    if (!caller.isSuperAdmin && caller.permissions.manageUac < 1) {
      throw new ForbiddenError('Permission denied: requires manageUac permission.');
    }
    return revokeAllUserSessionsAndKeys(Number(userId));
  });

  registerChannel('metadata:getProviders', () => getMetadataProviders());
  registerChannel('metadata:saveProviders', (providers: Array<Partial<MetadataProviderConfig> & { id: string }>) => {
    const caller = getCallerContext();
    if (!caller.isSuperAdmin && caller.permissions.manageServerSettings < 1) {
      throw new ForbiddenError('Permission denied: requires manageServerSettings permission.');
    }
    return saveMetadataProviders(Array.isArray(providers) ? providers : []);
  });

  const assertStoreConfiguratorAdmin = () => {
    const caller = getCallerContext();
    if (
      !caller.isSuperAdmin &&
      caller.permissions.manageStoreConfig < 1 &&
      caller.permissions.manageApiKeys < 1 &&
      caller.permissions.manageServerSettings < 1
    ) {
      throw new ForbiddenError(
        'Permission denied: Store Configurator requires manageStoreConfig, manageApiKeys, or manageServerSettings.'
      );
    }
    return caller;
  };

  registerChannel('store:getConfig', () => {
    assertStoreConfiguratorAdmin();
    const s = getSettings();
    return {
      config: getStoreConfiguratorState(),
      roles: listRoles().map((r) => ({
        id: r.id,
        name: r.name,
        key: r.name.toLowerCase(),
        isSuperAdmin: r.isSuperAdmin,
        permissions: r.permissions,
      })),
      connections: {
        lidarrUrl: s.lidarrUrl || '',
        hasLidarrKey: Boolean(s.lidarrApiKey),
        hasLastfmKey: Boolean(s.lastfmApiKey),
        hasTheAudioDbKey: Boolean(s.theAudioDbApiKey),
        radarrUrl: s.radarrUrl || '',
        hasRadarrKey: Boolean(s.radarrApiKey),
        hasTmdbKey: Boolean(s.tmdbApiKey),
        sonarrUrl: s.sonarrUrl || '',
        hasSonarrKey: Boolean(s.sonarrApiKey),
        hasTvdbKey: Boolean(s.tvdbApiKey),
        audiobookshelfUrl: s.audiobookshelfUrl || '',
        hasAudiobookshelfToken: Boolean(s.audiobookshelfToken),
        chaptarrUrl: s.chaptarrUrl || '',
        hasChaptarrKey: Boolean(s.chaptarrApiKey),
      },
      cached: {
        lidarr: getCachedServiceMetadata('lidarr'),
        radarr: getCachedServiceMetadata('radarr'),
        sonarr: getCachedServiceMetadata('sonarr'),
      },
    };
  });

  /**
   * Lists subdirectories on the host/server filesystem for the Aqua Folder Picker modal.
   * @param dirPath Optional directory path (defaults to `RTUNES_MEDIA_DIR` or home/root).
   * @returns `{ currentPath, parentPath, directories }`.
   * @calledBy `DirectoryPickerModal.tsx`, `PreferencesModal.tsx`, `StoreConfiguratorView.tsx`
   */
  registerChannel('fs:browseDirectory', async (dirPath?: string) => {
    const caller = getCallerContext();
    if (
      !caller.isSuperAdmin &&
      caller.permissions.manageServerSettings < 1 &&
      caller.permissions.manageStoreConfig < 1
    ) {
      throw new ForbiddenError('Permission denied: requires manageServerSettings or manageStoreConfig.');
    }

    let target = (dirPath || '').trim();
    if (!target) {
      const envMedia = (process.env.RTUNES_MEDIA_DIR || '').trim();
      target = envMedia && fs.existsSync(envMedia) ? envMedia : os.homedir() || '/';
    }
    const resolved = path.resolve(target);
    const parentCandidate = path.dirname(resolved);
    const parentPath = parentCandidate !== resolved ? parentCandidate : null;

    const dirents = await fs.promises.readdir(resolved, { withFileTypes: true });
    const directories = dirents
      .filter((d) => d.isDirectory())
      .map((d) => ({ name: d.name, path: path.join(resolved, d.name) }))
      .sort((a, b) => a.name.localeCompare(b.name));

    return {
      currentPath: resolved,
      parentPath,
      directories,
    };
  });

  registerChannel('store:saveConfig', (patch: Partial<StoreConfiguratorState>) => {
    assertStoreConfiguratorAdmin();
    return saveStoreConfiguratorState(patch || {});
  });

  registerChannel('store:pullProfiles', async (service: ServarrServiceId) => {
    assertStoreConfiguratorAdmin();
    return await pullServiceMetadata(service);
  });

  registerChannel(
    'store:dryRun',
    (input: { service: ServarrServiceId; roleKey: StoreRoleKey; foreignId: string }) => {
      const caller = assertStoreConfiguratorAdmin();
      return buildOutboundPayload(
        input.service,
        input.roleKey,
        String(input.foreignId || 'sample-id-123'),
        caller.userId
      );
    }
  );

  registerChannel('store:listMyRequests', () => {
    const caller = getCallerContext();
    if (!caller.isSuperAdmin && caller.permissions.storeRequest < 1) {
      throw new ForbiddenError('Permission denied: storeRequest < 1.');
    }
    const storeDb = getStoreDb();
    const showReasons = getStoreConfiguratorState().visibility.showRejectionReasons;
    const rows = (
      caller.userId !== null
        ? storeDb
            .prepare(
              `SELECT id, media_type, title, subtitle, foreign_id, service, status, approval_status,
                      rejection_reason, reviewed_at, created_at, COALESCE(dismissed_by_requester, 0) as dismissed_by_requester
               FROM store_requests
               WHERE requested_by_user_id = ? AND COALESCE(dismissed_by_requester, 0) = 0
               ORDER BY id DESC LIMIT 100`
            )
            .all(caller.userId)
        : storeDb
            .prepare(
              `SELECT id, media_type, title, subtitle, foreign_id, service, status, approval_status,
                      rejection_reason, reviewed_at, created_at, COALESCE(dismissed_by_requester, 0) as dismissed_by_requester
               FROM store_requests
               WHERE COALESCE(dismissed_by_requester, 0) = 0
               ORDER BY id DESC LIMIT 100`
            )
            .all()
    ) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      ...r,
      rejection_reason: showReasons ? r.rejection_reason : null,
    }));
  });

  registerChannel('store:dismissRejection', (requestId: number) => {
    const caller = getCallerContext();
    if (!caller.isSuperAdmin && caller.permissions.storeRequest < 1) {
      throw new ForbiddenError('Permission denied: storeRequest < 1.');
    }
    const storeDb = getStoreDb();
    if (caller.userId !== null && !caller.isSuperAdmin) {
      storeDb
        .prepare(
          'UPDATE store_requests SET dismissed_by_requester = 1 WHERE id = ? AND requested_by_user_id = ?'
        )
        .run(Number(requestId), caller.userId);
    } else {
      storeDb
        .prepare('UPDATE store_requests SET dismissed_by_requester = 1 WHERE id = ?')
        .run(Number(requestId));
    }
    return { ok: true };
  });

  registerChannel('apikeys:listMine', () => {
    const caller = getCallerContext();
    if (caller.isGuest) {
      throw new UnauthorizedError('Sign in to a server user account to manage API keys.');
    }
    if (caller.userId === null) {
      return [];
    }
    return listUserApiKeys(caller.userId);
  });

  registerChannel(
    'apikeys:createMine',
    (input: { label: string; scopes?: string[] }) => {
      const caller = getCallerContext();
      if (caller.isGuest || caller.userId === null) {
        throw new UnauthorizedError('Sign in to a server user account to mint an API key.');
      }
      const scopes = sanitizeRequestedScopes(input?.scopes, caller);
      return mintUserApiKey({
        userId: caller.userId,
        label: input?.label || 'App Client',
        scopes,
      });
    }
  );

  registerChannel('apikeys:revokeMine', (keyId: string) => {
    const caller = getCallerContext();
    return revokeUserApiKey(keyId, caller);
  });
}
