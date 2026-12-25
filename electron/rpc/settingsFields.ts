import {
  getSettings,
  saveSettings,
  redactSettingsForCaller,
  normalizeConfiguredServerUrl,
  resolveEffectiveRemoteServerUrl,
  resolveEffectiveRemoteServerToken,
  isServerProfile,
  testIntegrationConnection,
  AppSettings,
} from '../settings';
import { getActiveLibraryNamespace, switchActiveLibraryNamespace } from '../db';
import { ForbiddenError, getCallerContext, RolePermissions } from '../auth/callerContext';
import { stopBackgroundSonicAnalysis, updateSonicWorkerCount } from '../sonicAnalyzer';
import { reconcileBackgroundWatchers } from '../indexer';
import { remoteServerProvider } from '../providers/remoteServer';
import { emitRendererEvent } from '../runtimeBus';
import { logger } from '../logger';
import { RpcRegisterFn } from './permissions';

/**
 * Extracts a verified numeric remote user ID from an auth payload without ever
 * falling back to `'local-owner'`. Returns `null` when missing or non-numeric.
 * @param user - Raw `user` object from a remote `/api/auth/*` response.
 * @returns Non-negative integer user ID, or `null` if unavailable or invalid.
 * @calledBy activateRemoteSession, handleRemoteAuthRpcAction, electron/rpc/uac.ts, electron/main.ts
 * @calls (none)
 */
export function parseVerifiedRemoteUserId(user: unknown): number | null {
  if (!user || typeof user !== 'object') return null;
  const raw = (user as { id?: unknown }).id;
  if (typeof raw === 'number' && Number.isFinite(raw) && Number.isInteger(raw) && raw >= 0) {
    return raw;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed >= 0) {
        return parsed;
      }
    }
  }
  return null;
}

/**
 * Cached in-memory verified remote caller identity for Desktop Remote Client mode (`BUG-013`).
 * NEVER stores `remoteServerToken` or any raw credential.
 */
export interface CachedRemoteCallerContext {
  userId: number | null;
  username: string;
  displayName: string;
  roles: string[];
  permissions: RolePermissions;
  isSuperAdmin: boolean;
  isGuest?: boolean;
  authSource: 'remote';
  serverUrl: string;
  verifying: boolean;
  verifiedAt?: number;
}

let cachedRemoteCallerContext: CachedRemoteCallerContext | null = null;

function createZeroPermissions(): RolePermissions {
  return {
    libMusic: 0,
    libMovies: 0,
    libTvShows: 0,
    libMusicVideos: 0,
    libBooks: 0,
    libAudiobooks: 0,
    libPhotos: 0,
    featEgenius: 0,
    featGenreMap: 0,
    featDevicesSync: 0,
    localCacheTier: 0,
    localCacheLimitMb: 0,
    mediaUpload: 0,
    storeRequest: 0,
    playlists: 0,
    approveUploads: 0,
    approveStore: 0,
    rescanLibrary: 0,
    rebuildDb: 0,
    manageApiKeys: 0,
    manageServerSettings: 0,
    manageStoreConfig: 0,
    viewServerLogs: 0,
    viewRemoteRbac: 0,
    manageUac: 0,
  };
}

function normalizeRemotePermissions(raw: unknown): RolePermissions {
  const base = createZeroPermissions();
  if (!raw || typeof raw !== 'object') return base;
  const src = raw as Record<string, unknown>;
  const out: Record<string, number> = { ...(base as unknown as Record<string, number>) };
  for (const key of Object.keys(out)) {
    const val = src[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      out[key] = val;
    } else if (typeof val === 'boolean') {
      out[key] = val ? 1 : 0;
    }
  }
  return out as unknown as RolePermissions;
}

/**
 * Stores a defensive, token-free clone of the verified remote user's caller context in memory.
 * @param ctx - Verified (or in-flight `verifying: true`) remote caller metadata.
 * @returns Cloned `CachedRemoteCallerContext` snapshot.
 * @calledBy activateRemoteSession, electron/main.ts, electron/rpc/uac.ts
 * @calls normalizeConfiguredServerUrl, normalizeRemotePermissions
 */
export function setCachedRemoteCallerContext(
  ctx: Omit<CachedRemoteCallerContext, 'authSource'> & { authSource?: 'remote' }
): CachedRemoteCallerContext {
  const normalizedUrl = normalizeConfiguredServerUrl(ctx.serverUrl);
  const stored: CachedRemoteCallerContext = {
    userId:
      typeof ctx.userId === 'number' && Number.isInteger(ctx.userId) && ctx.userId >= 0
        ? ctx.userId
        : null,
    username: typeof ctx.username === 'string' ? ctx.username : '',
    displayName: typeof ctx.displayName === 'string' ? ctx.displayName : '',
    roles: Array.isArray(ctx.roles) ? ctx.roles.filter((r): r is string => typeof r === 'string') : [],
    permissions: normalizeRemotePermissions(ctx.permissions),
    isSuperAdmin: Boolean(ctx.isSuperAdmin),
    isGuest: Boolean(ctx.isGuest),
    authSource: 'remote',
    serverUrl: normalizedUrl,
    verifying: Boolean(ctx.verifying),
    verifiedAt: ctx.verifying ? ctx.verifiedAt : (ctx.verifiedAt ?? Date.now()),
  };
  cachedRemoteCallerContext = stored;
  return {
    ...stored,
    roles: [...stored.roles],
    permissions: { ...stored.permissions },
  };
}

/**
 * Returns a defensive clone of the currently cached remote caller context, or `null` if none.
 * @returns Cached remote caller context or `null`.
 * @calledBy electron/rpc/uac.ts, electron/main.ts, activateRemoteSession
 * @calls (none)
 */
export function getCachedRemoteCallerContext(): CachedRemoteCallerContext | null {
  if (!cachedRemoteCallerContext) return null;
  return {
    ...cachedRemoteCallerContext,
    roles: [...cachedRemoteCallerContext.roles],
    permissions: { ...cachedRemoteCallerContext.permissions },
  };
}

/**
 * Clears the in-memory cached remote caller context (called on logout, 401 expiry, or switch to standalone).
 * @returns void
 * @calledBy clearRemoteSessionToStandalone, electron/main.ts
 * @calls (none)
 */
export function clearCachedRemoteCallerContext(): void {
  cachedRemoteCallerContext = null;
}

/**
 * Builds a token-free `CachedRemoteCallerContext` from a remote `/api/auth/me`, `/api/auth/login`,
 * `/api/auth/setup`, or `/api/auth/pin-login` JSON payload.
 * @param serverUrl - Normalized or raw remote server origin URL.
 * @param payload - Raw JSON response body from the remote auth endpoint.
 * @returns Normalized `CachedRemoteCallerContext` or `null` if payload has no usable `user` object.
 * @calledBy handleRemoteAuthRpcAction, electron/rpc/uac.ts, electron/main.ts
 * @calls normalizeConfiguredServerUrl, parseVerifiedRemoteUserId, normalizeRemotePermissions
 */
export function buildRemoteCallerFromPayload(
  serverUrl: string,
  payload: unknown
): CachedRemoteCallerContext | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;
  const userObj = (obj.user && typeof obj.user === 'object' ? obj.user : null) as
    | Record<string, unknown>
    | null;
  if (!userObj) return null;
  const userId = parseVerifiedRemoteUserId(userObj);
  const username = typeof userObj.username === 'string' ? userObj.username : '';
  const displayName =
    typeof userObj.displayName === 'string' && userObj.displayName.trim()
      ? userObj.displayName
      : username;
  const rawRoles = Array.isArray(obj.roles)
    ? obj.roles
    : Array.isArray(userObj.roles)
    ? userObj.roles
    : [];
  const roles = rawRoles
    .map((r) => (typeof r === 'string' ? r : r && typeof r === 'object' && typeof (r as { name?: unknown }).name === 'string' ? (r as { name: string }).name : ''))
    .filter((r) => r.length > 0);
  const rawPermissions = obj.permissions ?? userObj.permissions;
  const isSuperAdmin = Boolean(obj.isSuperAdmin ?? userObj.isSuperAdmin);
  const isGuest = Boolean(obj.isGuest ?? userObj.isGuest ?? username === 'guest');
  return {
    userId,
    username,
    displayName,
    roles,
    permissions: normalizeRemotePermissions(rawPermissions),
    isSuperAdmin,
    isGuest,
    authSource: 'remote',
    serverUrl: normalizeConfiguredServerUrl(serverUrl),
    verifying: false,
    verifiedAt: Date.now(),
  };
}

export interface ActivateRemoteSessionParams {
  serverUrl: string;
  token: string;
  userId: number | null;
  source?: string;
  triggerSync?: boolean;
  caller?: Omit<CachedRemoteCallerContext, 'authSource' | 'serverUrl'> | null;
}

export interface ActivateRemoteSessionResult {
  saved: AppSettings;
  namespaceResult: ReturnType<typeof switchActiveLibraryNamespace>;
  serverUrl: string;
  userId: number | null;
}

/**
 * Switches the active library namespace to an isolated per-server/per-user remote mirror
 * BEFORE persisting encrypted remote credentials and triggering background delta sync.
 * Rolls back the namespace switch if persisting settings fails.
 * @param params - Normalized/raw server URL, bearer token, verified numeric `userId` (or `null`), and audit metadata.
 * @returns Saved settings snapshot, namespace switch result, normalized `serverUrl`, and `userId`.
 * @calledBy handleRemoteAuthRpcAction, electron/rpc/uac.ts, electron/main.ts
 * @calls normalizeConfiguredServerUrl, getSettings, isServerProfile, getActiveLibraryNamespace, switchActiveLibraryNamespace, saveSettings, logger.info, triggerBackgroundRemoteSync
 */
export function activateRemoteSession(
  params: ActivateRemoteSessionParams
): ActivateRemoteSessionResult {
  const current = getSettings();
  if (isServerProfile(current.appMode)) {
    throw new ForbiddenError('Remote client session switching is disabled in server mode.');
  }
  const base = normalizeConfiguredServerUrl(params.serverUrl);
  const trimmedToken = typeof params.token === 'string' ? params.token.trim() : '';
  if (!base) {
    throw new Error('Cannot activate remote session without a valid server URL.');
  }
  if (!trimmedToken) {
    throw new Error('Cannot activate remote session without a non-empty token.');
  }

  const verifiedUserId =
    typeof params.userId === 'number' && Number.isInteger(params.userId) && params.userId >= 0
      ? params.userId
      : null;

  const prevNamespace = getActiveLibraryNamespace();
  const namespaceResult = switchActiveLibraryNamespace({
    kind: 'remote',
    serverUrl: base,
    userId: verifiedUserId,
  });

  let saved: AppSettings;
  try {
    saved = saveSettings({
      remoteServerToken: trimmedToken,
      dockerServerUrl: base,
      clientSource: 'remote',
    });
  } catch (err) {
    try {
      switchActiveLibraryNamespace(prevNamespace);
    } catch {
      // best-effort rollback to previous namespace
    }
    throw err;
  }

  if (params.caller) {
    setCachedRemoteCallerContext({
      ...params.caller,
      userId: params.caller.userId ?? verifiedUserId,
      serverUrl: base,
      verifying: Boolean(params.caller.verifying),
    });
  } else if (
    cachedRemoteCallerContext &&
    (cachedRemoteCallerContext.serverUrl !== base ||
      cachedRemoteCallerContext.userId !== verifiedUserId)
  ) {
    clearCachedRemoteCallerContext();
  }

  logger.info(
    'AUTH_OIDC',
    'Activated isolated remote client session and switched library namespace.',
    {
      source: params.source || 'remote_auth',
      serverUrl: base,
      userId: verifiedUserId,
      previousNamespaceKind: prevNamespace.kind,
      switchedNamespace: namespaceResult.switched,
      namespaceKind: namespaceResult.namespace.kind,
      hasToken: true,
    },
    undefined,
    'remote_auth'
  );

  emitRendererEvent('auth:sessionVerified', {
    serverUrl: base,
    caller: getCachedRemoteCallerContext(),
  });
  emitRendererEvent('uac:permissions-updated', {});

  if (params.triggerSync !== false) {
    triggerBackgroundRemoteSync(saved);
  }

  return {
    saved,
    namespaceResult,
    serverUrl: base,
    userId: verifiedUserId,
  };
}

export interface ClearRemoteSessionOptions {
  serverUrl?: string;
  reason?: string;
  source?: string;
  clearClientSource?: boolean;
}

export interface ClearRemoteSessionResult {
  saved: AppSettings;
  namespaceResult: ReturnType<typeof switchActiveLibraryNamespace>;
  preservedServerUrl: string;
}

/**
 * Transitions a client profile back into the clean Standalone namespace first, then
 * purges `remoteServerToken` while preserving only the normalized `dockerServerUrl` origin
 * (scheme + host + port) and switching `clientSource` to `'local'` by default.
 * Safe no-op for authoritative server profiles (`desktop-server` / `headless-server`).
 * @param options - Optional fallback `serverUrl`, audit `reason`/`source`, and `clearClientSource` flag.
 * @returns Saved settings snapshot, namespace switch result, and preserved origin URL.
 * @calledBy handleRemoteAuthRpcAction, electron/rpc/uac.ts, registerSettingsRpcHandlers, electron/main.ts
 * @calls getSettings, isServerProfile, normalizeConfiguredServerUrl, getActiveLibraryNamespace, switchActiveLibraryNamespace, saveSettings, logger.info
 */
export function clearRemoteSessionToStandalone(
  options: ClearRemoteSessionOptions = {}
): ClearRemoteSessionResult {
  const current = getSettings();
  const preservedServerUrl =
    normalizeConfiguredServerUrl(current.dockerServerUrl) ||
    normalizeConfiguredServerUrl(options.serverUrl);

  if (isServerProfile(current.appMode)) {
    const activeNs = getActiveLibraryNamespace();
    logger.warn(
      'AUTH_OIDC',
      'Skipped remote-to-standalone namespace reset on server profile.',
      {
        source: options.source || 'remote_auth',
        reason: options.reason || 'remote_logout',
        appMode: current.appMode,
        activeNamespaceKind: activeNs.kind,
      },
      undefined,
      'remote_auth'
    );
    return {
      saved: current,
      namespaceResult: {
        switched: false,
        namespace: activeNs,
        corePath: '',
        videoPath: '',
      },
      preservedServerUrl,
    };
  }

  const prevNamespace = getActiveLibraryNamespace();
  clearCachedRemoteCallerContext();
  const namespaceResult = switchActiveLibraryNamespace({ kind: 'standalone' });
  const saved = saveSettings({
    remoteServerToken: '',
    dockerServerUrl: preservedServerUrl,
    ...(options.clearClientSource === false ? {} : { clientSource: 'local' }),
  });

  logger.info(
    'AUTH_OIDC',
    'Cleared remote client session and returned to Standalone namespace.',
    {
      source: options.source || 'remote_auth',
      reason: options.reason || 'remote_logout',
      serverUrl: preservedServerUrl || null,
      previousNamespaceKind: prevNamespace.kind,
      switchedNamespace: namespaceResult.switched,
      namespaceKind: namespaceResult.namespace.kind,
      clientSource: saved.clientSource,
      tokenCleared: true,
    },
    undefined,
    'remote_auth'
  );

  return {
    saved,
    namespaceResult,
    preservedServerUrl,
  };
}

/**
 * Checks whether the provided settings represent a client profile targeting a remote server.
 * @param cfg - Application settings snapshot.
 * @returns `true` for `client` / `headless-client` profiles with `clientSource === 'remote'`.
 * @calledBy triggerBackgroundRemoteSync, electron/rpc/index.ts
 * @calls (none)
 */
export function isRemoteClientSettings(cfg: AppSettings): boolean {
  return (
    (cfg.appMode === 'client' || cfg.appMode === 'headless-client') &&
    cfg.clientSource === 'remote'
  );
}

/**
 * Triggers a non-blocking remote delta sync when client settings target a remote server AND
 * the active library namespace already matches that normalized remote server origin.
 * @param saved - Current persisted application settings.
 * @returns void
 * @calledBy activateRemoteSession, registerSettingsRpcHandlers, electron/main.ts
 * @calls isRemoteClientSettings, resolveEffectiveRemoteServerUrl, getActiveLibraryNamespace, normalizeConfiguredServerUrl, resolveEffectiveRemoteServerToken, remoteServerProvider.syncDeltaFromRemoteServer
 */
export function triggerBackgroundRemoteSync(saved: AppSettings): void {
  if (!isRemoteClientSettings(saved)) return;
  const url = resolveEffectiveRemoteServerUrl(saved.dockerServerUrl);
  if (!url) return;
  const activeNs = getActiveLibraryNamespace();
  if (
    activeNs.kind !== 'remote' ||
    normalizeConfiguredServerUrl(activeNs.serverUrl) !== url
  ) {
    logger.warn(
      'AUTH_OIDC',
      'Skipped background remote delta sync because active library namespace does not match remote server.',
      {
        serverUrl: url,
        activeNamespaceKind: activeNs.kind,
        hasToken: Boolean(resolveEffectiveRemoteServerToken()),
      },
      undefined,
      'remote_auth'
    );
    return;
  }
  void remoteServerProvider.syncDeltaFromRemoteServer(url).catch((err) => {
    logger.warn('SYSTEM', 'Background remote delta sync error', { error: String(err) }, undefined, 'sync');
  });
}

export interface RemoteAuthRpcAction {
  kind: 'password' | 'setup' | 'reset' | 'pin' | 'remote-logout';
  serverUrl?: string;
  username?: string;
  password?: string;
  pin?: string;
  displayName?: string;
  email?: string;
  accessMode?: 'local-accounts' | 'guest-lan';
  allowGuestRoadie?: boolean;
  code?: string;
  newPassword?: string;
  token?: string;
}

/**
 * Handles remote server authentication RPC actions (`password`, `setup`, `pin`, `reset`, `remote-logout`)
 * while strictly isolating per-server/per-user SQLite namespaces and redacting secrets from logs.
 * @param action - Remote auth action payload from Desktop IPC/RPC callers.
 * @returns Server auth result object (or `{ ok: false, error }` on failure).
 * @calledBy electron/main.ts, electron/rpc/uac.ts
 * @calls getSettings, isServerProfile, normalizeConfiguredServerUrl, resolveEffectiveRemoteServerUrl, resolveEffectiveRemoteServerToken, parseVerifiedRemoteUserId, activateRemoteSession, clearRemoteSessionToStandalone
 */
export async function handleRemoteAuthRpcAction(action: RemoteAuthRpcAction): Promise<any> {
  if (isServerProfile(getSettings().appMode)) {
    logger.warn(
      'AUTH_OIDC',
      'Blocked remote client auth RPC action while running in server mode.',
      { kind: action?.kind || 'unknown', appMode: getSettings().appMode },
      undefined,
      'remote_auth'
    );
    return { ok: false, error: 'Remote client authentication is disabled in server mode.' };
  }

  const base = normalizeConfiguredServerUrl(action?.serverUrl) || resolveEffectiveRemoteServerUrl();
  if (action?.kind === 'remote-logout') {
    if (base) {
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
          // ignore network errors on logout; local cleanup still proceeds
        }
      }
    }
    clearRemoteSessionToStandalone({
      serverUrl: base || undefined,
      reason: 'explicit_logout',
      source: 'auth:remote-logout',
    });
    return { ok: true };
  }

  if (!base) {
    return { ok: false, error: 'Missing remote server URL.' };
  }

  try {
    if (action.kind === 'password' || action.kind === 'setup' || action.kind === 'pin') {
      const endpoint =
        action.kind === 'password'
          ? '/api/auth/login'
          : action.kind === 'setup'
          ? '/api/auth/setup'
          : '/api/auth/pin-login';
      const body =
        action.kind === 'password'
          ? {
              username: action.username || '',
              password: action.password || '',
            }
          : action.kind === 'setup'
          ? {
              username: action.username || '',
              displayName: action.displayName,
              email: action.email,
              password: action.password || '',
              accessMode: action.accessMode,
              allowGuestRoadie: action.allowGuestRoadie,
            }
          : {
              pin: action.pin || '',
            };

      const res = await fetch(`${base}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(action.kind === 'pin' ? 8000 : 10000),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        token?: string;
        user?: unknown;
        permissions?: unknown;
        error?: string;
        [key: string]: unknown;
      };
      if (!res.ok) {
        logger.warn(
          'AUTH_OIDC',
          `Remote auth ${action.kind} rejected by server.`,
          {
            kind: action.kind,
            serverUrl: base,
            status: res.status,
          },
          undefined,
          'remote_auth'
        );
        return { ok: false, error: json.error || `HTTP ${res.status}` };
      }
      if (!json.ok || !json.token) {
        const { token: _omitted, ...safePayload } = json;
        logger.warn(
          'AUTH_OIDC',
          `Remote auth ${action.kind} returned without a usable session token.`,
          {
            kind: action.kind,
            serverUrl: base,
            hasToken: false,
            ok: Boolean(json.ok),
          },
          undefined,
          'remote_auth'
        );
        return {
          ...safePayload,
          ok: false,
          error: json.error || 'Remote server did not return a session token.',
        };
      }

      const userId = parseVerifiedRemoteUserId(json.user);
      const remoteCaller = buildRemoteCallerFromPayload(base, json);
      activateRemoteSession({
        serverUrl: base,
        token: String(json.token).trim(),
        userId,
        source: `auth:${action.kind}`,
        triggerSync: true,
        caller: remoteCaller
          ? {
              userId: remoteCaller.userId,
              username: remoteCaller.username,
              displayName: remoteCaller.displayName,
              roles: remoteCaller.roles,
              permissions: remoteCaller.permissions,
              isSuperAdmin: remoteCaller.isSuperAdmin,
              isGuest: remoteCaller.isGuest,
              verifying: false,
              verifiedAt: remoteCaller.verifiedAt,
            }
          : null,
      });

      // NOTE (SPEC-004): `json.token` is temporarily retained in this immediate login/pin RPC
      // response because `src/bridge.ts` (`setStoredAuthToken` -> `invokeRemoteRpc`, `/track`,
      // `/video`, `/artwork`, `/events` SSE) and `AccountTab.tsx` (`!res.token` check) depend on it.
      // It is never logged and never returned by `settings:get` or `auth:getState`.
      return json;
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
      if (!res.ok) {
        logger.warn(
          'AUTH_OIDC',
          'Remote password reset rejected by server.',
          { serverUrl: base, status: res.status },
          undefined,
          'remote_auth'
        );
        return { ok: false, error: json.error || `HTTP ${res.status}` };
      }
      logger.info(
        'AUTH_OIDC',
        'Remote password reset completed.',
        { serverUrl: base },
        undefined,
        'remote_auth'
      );
      return json;
    }

    return { ok: false, error: `Unsupported remote auth action: ${String((action as any)?.kind)}` };
  } catch (err: any) {
    logger.warn(
      'AUTH_OIDC',
      `Remote auth ${String(action?.kind || 'unknown')} request failed.`,
      {
        kind: action?.kind || 'unknown',
        serverUrl: base,
        error: err?.message || String(err),
      },
      undefined,
      'remote_auth'
    );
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
  'metadataFreshnessDays',
  'metadataFreshnessUnit',
  'metadataFreshnessScanMinutes',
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

const REMOTE_CLIENT_BLOCKED_LOCAL_AUTH_KEYS = new Set<string>([
  'allowGuestRoadie',
  'allowWanGuestRoadie',
  'authGateEnabled',
  'authMode',
  'guestRoleId',
  'guestRoleName',
  'openSubsonicEnabled',
  'trustedProxyHeader',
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

    const prevSettings = getSettings();
    const prevClientSource = prevSettings.clientSource;
    const nextAppMode =
      typeof sanitizedPartial.appMode === 'string'
        ? sanitizedPartial.appMode
        : prevSettings.appMode;

    // BUG-013: Prevent server-only auth-gate flags (e.g. `allowGuestRoadie` from UsersTable)
    // from mutating local Desktop client SQLite while connected in remote client mode.
    if (isRemoteClientSettings(prevSettings) && !isServerProfile(nextAppMode)) {
      const blockedKeys: string[] = [];
      for (const key of Object.keys(sanitizedPartial)) {
        if (REMOTE_CLIENT_BLOCKED_LOCAL_AUTH_KEYS.has(key) && sanitizedPartial[key as keyof AppSettings] !== undefined) {
          blockedKeys.push(key);
          delete sanitizedPartial[key as keyof AppSettings];
        }
      }
      if (blockedKeys.length > 0) {
        logger.warn(
          'AUTH_OIDC',
          'Ignored local settings:save write for server-only auth keys while in remote client mode.',
          { blockedKeys, appMode: prevSettings.appMode, clientSource: prevSettings.clientSource },
          undefined,
          'remote_auth'
        );
      }
    }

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

    if (
      !isServerProfile(nextAppMode) &&
      prevClientSource === 'remote' &&
      sanitizedPartial.clientSource === 'local'
    ) {
      clearRemoteSessionToStandalone({
        serverUrl:
          typeof sanitizedPartial.dockerServerUrl === 'string'
            ? sanitizedPartial.dockerServerUrl
            : prevSettings.dockerServerUrl,
        reason: 'settings_switch_to_local',
        source: 'settings:save',
      });
    }
    const finalSaved = saveSettings(sanitizedPartial);
    if (sanitizedPartial.sonicEnabled === false) {
      stopBackgroundSonicAnalysis();
    } else if (sanitizedPartial.sonicWorkerCount !== undefined) {
      updateSonicWorkerCount(finalSaved.sonicWorkerCount ?? 2);
    }
    reconcileBackgroundWatchers(finalSaved.appMode);
    triggerBackgroundRemoteSync(finalSaved);
    return redactSettingsForCaller(finalSaved, caller);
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
