import {
  getSettings,
  saveSettings,
  redactSettingsForCaller,
  normalizeConfiguredServerUrl,
  resolveEffectiveRemoteServerUrl,
  resolveEffectiveRemoteServerToken,
  testIntegrationConnection,
  AppSettings,
} from '../settings';
import { ForbiddenError, getCallerContext } from '../auth/callerContext';
import { stopBackgroundSonicAnalysis, updateSonicWorkerCount } from '../sonicAnalyzer';
import { reconcileBackgroundWatchers } from '../indexer';
import { remoteServerProvider } from '../providers/remoteServer';
import { logger } from '../logger';
import { RpcRegisterFn } from './permissions';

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
  accessMode?: 'local-accounts' | 'guest-lan';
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

export const API_KEY_SETTINGS_FIELDS = new Set<string>([
  'listenbrainzToken',
  'listenbrainzUsername',
  'lastfmApiKey',
  'theAudioDbApiKey',
  'lrclibAppId',
  'lrclibApiKey',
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

export const SERVER_HOST_SETTINGS_FIELDS = new Set<string>([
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
  'lyricImportMode',
  'lrclibAuthMode',
  'lrclibRateLimitPreset',
  'lrclibRequestsPerMin',
  'lrclibUserAgent',
  // Also listed in API_KEY_SETTINGS_FIELDS so `manageApiKeys` strictly gates secret writes.
  'lrclibAppId',
  'lrclibApiKey',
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
  'trustedProxyHeader',
  'localPinHash',
  'localPinPlaintext',
]);

export const CLIENT_LOCAL_SETTINGS_FIELDS = new Set<string>([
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

/**
 * Registers settings and connection tester RPC channels.
 * @calledBy electron/rpc/index.ts
 * @calls getSettings, saveSettings, redactSettingsForCaller, testIntegrationConnection
 */
export function registerSettingsRpcHandlers(registerChannel: RpcRegisterFn): void {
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
}
