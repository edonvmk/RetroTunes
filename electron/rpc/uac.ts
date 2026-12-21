import fs from 'fs';
import os from 'os';
import path from 'path';
import { emitRendererEvent } from '../runtimeBus';
import { getActiveLibraryNamespace, getStoreDb } from '../db';
import {
  getSettings,
  saveSettings,
  normalizeConfiguredServerUrl,
  resolveEffectiveRemoteServerUrl,
  resolveEffectiveRemoteServerToken,
  isServerProfile,
  verifyLocalPin,
  getStoredLocalPinHash,
} from '../settings';
import {
  ForbiddenError,
  getCallerContext,
  RolePermissions,
  UnauthorizedError,
} from '../auth/callerContext';
import {
  listUserApiKeys,
  mintUserApiKey,
  revokeUserApiKey,
  sanitizeRequestedScopes,
} from '../auth/apiKeys';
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
} from '../auth/rbac';
import {
  FeedbackRules,
  getUserFeedbackRules,
  normalizeFeedbackRules,
  saveUserFeedbackRules,
} from '../db/feedbackRules';
import { getScrobbleQueueStats, flushPendingScrobbles } from '../scrobbler';
import {
  approvePendingUpload,
  rejectPendingUpload,
} from '../uploadWizard';
import {
  approvePendingStoreRequest,
  rejectPendingStoreRequest,
} from '../storeArr';
import {
  getMetadataProviders,
  saveMetadataProviders,
  MetadataProviderConfig,
} from '../metadataProviders';
import {
  getStoreConfiguratorState,
  saveStoreConfiguratorState,
  buildOutboundPayload,
  getCachedServiceMetadata,
  pullServiceMetadata,
  ServarrServiceId,
  StoreRoleKey,
  StoreConfiguratorState,
} from '../servarrEngine';
import { logger } from '../logger';
import { RpcRegisterFn } from './permissions';
import {
  activateRemoteSession,
  buildRemoteCallerFromPayload,
  clearRemoteSessionToStandalone,
  getCachedRemoteCallerContext,
  handleRemoteAuthRpcAction,
  isRemoteClientSettings,
  parseVerifiedRemoteUserId,
} from './settingsFields';

/**
 * Item shape returned by `store:listMyRequests` for `DownloadsQueue.tsx`.
 */
export interface StoreMyRequestItem {
  id: number;
  media_type: string;
  title: string;
  subtitle: string | null;
  foreign_id: string | null;
  service: string;
  status: string;
  approval_status: string;
  rejection_reason: string | null;
  reviewed_at: string | null;
  created_at: string;
  dismissed_by_requester: number;
}

/**
 * Registers auth defaults, multi-user UAC, approval queue, store configurator, and API key RPC channels.
 * @calledBy electron/rpc/index.ts
 * @calls rbac, approvalQueue, storeConfig, servarrEngine, apiKeys
 */
export function registerUacRpcHandlers(registerChannel: RpcRegisterFn): void {
  // --- Standalone/Server auth default (overridden by electron/main.ts in GUI; never exposes raw tokens) ---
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
  registerChannel('auth:setRemoteToken', async (token: string | null, serverUrl?: string) => {
    if (isServerProfile(getSettings().appMode)) {
      throw new ForbiddenError('Remote client token management is disabled in server mode.');
    }
    const cleanedToken = (token || '').trim();
    const cleanedUrl = normalizeConfiguredServerUrl(serverUrl);
    if (!cleanedToken) {
      clearRemoteSessionToStandalone({
        serverUrl: cleanedUrl || undefined,
        reason: 'token_cleared',
        source: 'auth:setRemoteToken',
      });
      return { ok: true };
    }

    const targetUrl = cleanedUrl || resolveEffectiveRemoteServerUrl();
    if (!targetUrl) {
      return { ok: false, error: 'Missing remote server URL.' };
    }

    // Avoid redundant /api/auth/me round-trips and duplicate syncs when bridge.ts mirrors
    // the exact session token immediately after auth:login / auth:pinLogin.
    const existingToken = resolveEffectiveRemoteServerToken();
    const activeNs = getActiveLibraryNamespace();
    if (
      existingToken === cleanedToken &&
      activeNs.kind === 'remote' &&
      normalizeConfiguredServerUrl(activeNs.serverUrl) === targetUrl
    ) {
      return { ok: true, skipped: true };
    }

    try {
      const res = await fetch(`${targetUrl}/api/auth/me`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${cleanedToken}` },
        signal: AbortSignal.timeout(8000),
      });
      if (res.status === 401 || res.status === 403) {
        clearRemoteSessionToStandalone({
          serverUrl: targetUrl,
          reason: `auth_me_http_${res.status}`,
          source: 'auth:setRemoteToken',
        });
        return { ok: false, error: `Remote token rejected (HTTP ${res.status}).` };
      }
      if (!res.ok) {
        logger.warn(
          'AUTH_OIDC',
          'Failed to verify remote token via /api/auth/me; leaving active namespace unchanged.',
          { serverUrl: targetUrl, status: res.status },
          undefined,
          'remote_auth'
        );
        return { ok: false, error: `Failed to verify remote token (HTTP ${res.status}).` };
      }
      const meJson = (await res.json().catch(() => ({}))) as {
        user?: unknown;
        permissions?: unknown;
        isSuperAdmin?: boolean;
        roles?: unknown;
      };
      const userId = parseVerifiedRemoteUserId(meJson?.user);
      const remoteCaller = buildRemoteCallerFromPayload(targetUrl, meJson);
      activateRemoteSession({
        serverUrl: targetUrl,
        token: cleanedToken,
        userId,
        source: 'auth:setRemoteToken',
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
      return { ok: true };
    } catch (err: any) {
      logger.warn(
        'AUTH_OIDC',
        'Could not verify remote token due to network error; leaving active namespace unchanged.',
        { serverUrl: targetUrl, error: err?.message || String(err) },
        undefined,
        'remote_auth'
      );
      return { ok: false, error: err?.message || String(err) };
    }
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
      return handleRemoteAuthRpcAction({
        kind: 'pin',
        serverUrl: base,
        pin,
      });
    }
    const storedHash = getStoredLocalPinHash();
    const ok = Boolean(storedHash && verifyLocalPin(String(pin || ''), storedHash));
    return ok ? { ok: true } : { ok: false, error: 'Invalid PIN.' };
  });

  // --- Multi-User Accounts, Scaled RBAC & Approval Queue ---
  registerChannel('uac:getMe', () => {
    const currentSettings = getSettings();
    if (isRemoteClientSettings(currentSettings)) {
      // BUG-013: In remote client mode, NEVER fall back to `local-owner` / `isSuperAdmin: true`.
      const cached = getCachedRemoteCallerContext();
      if (cached && !cached.verifying) {
        return {
          user: {
            id: cached.userId,
            username: cached.username,
            displayName: cached.displayName,
            roles: cached.roles,
            isSuperAdmin: cached.isSuperAdmin,
            isActive: 1,
            authSource: 'remote',
          },
          username: cached.username,
          displayName: cached.displayName,
          roles: cached.roles,
          isGuest: Boolean(cached.isGuest),
          isSuperAdmin: cached.isSuperAdmin,
          authSource: 'remote' as const,
          serverUrl: cached.serverUrl,
          verifying: false,
          serverAuthMode: currentSettings.authMode,
          permissions: cached.permissions,
          personalListenbrainzUsername: '',
          hasPersonalListenbrainzToken: false,
          feedbackRules: getUserFeedbackRules(null),
        };
      }
      return {
        user: null,
        username: '',
        displayName: cached?.verifying ? 'Verifying remote session…' : 'Remote (Not Signed In)',
        roles: [] as string[],
        isGuest: true,
        isSuperAdmin: false,
        authSource: 'remote' as const,
        serverUrl: cached?.serverUrl || resolveEffectiveRemoteServerUrl(currentSettings.dockerServerUrl),
        verifying: Boolean(cached?.verifying),
        serverAuthMode: currentSettings.authMode,
        permissions: {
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
        } as RolePermissions,
        personalListenbrainzUsername: '',
        hasPersonalListenbrainzToken: false,
        feedbackRules: getUserFeedbackRules(null),
      };
    }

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
      serverAuthMode: currentSettings.authMode,
      permissions: effective.permissions,
      personalListenbrainzUsername: personalLb.username,
      hasPersonalListenbrainzToken: Boolean(personalLb.token),
      feedbackRules: getUserFeedbackRules(caller.userId),
    };
  });

  registerChannel('uac:getMyFeedbackRules', () => {
    const caller = getCallerContext();
    return getUserFeedbackRules(caller.userId);
  });

  registerChannel(
    'uac:updateMyFeedbackRules',
    (patch: Partial<FeedbackRules>) => {
      const caller = getCallerContext();
      if (caller.isGuest || caller.authSource === 'guest') {
        throw new ForbiddenError('Guest sessions cannot modify account feedback rules.');
      }
      if (caller.userId !== null && caller.userId > 0) {
        const feedbackRules = saveUserFeedbackRules(caller.userId, patch || {});
        return { ok: true, feedbackRules };
      }
      if (caller.authSource === 'local-owner') {
        const next = normalizeFeedbackRules({
          ...getUserFeedbackRules(null),
          ...(patch || {}),
        });
        saveSettings({
          autoStarOnLove: next.autoStarOnLove,
          autoStarOnDislike: next.autoStarOnDislike,
          autoLoveOnStarMin: next.autoLoveOnStarMin,
          autoDislikeOnStarMax: next.autoDislikeOnStarMax,
        });
        return { ok: true, feedbackRules: next };
      }
      throw new UnauthorizedError('Authentication required to save per-user feedback rules.');
    }
  );

  registerChannel(
    'uac:updateMyProfile',
    async (patch: {
      displayName?: string;
      email?: string;
      phone?: string;
      listenbrainzToken?: string;
      listenbrainzUsername?: string;
      feedbackRules?: Partial<FeedbackRules>;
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
            ...(patch.feedbackRules
              ? {
                  autoStarOnLove: patch.feedbackRules.autoStarOnLove ?? null,
                  autoStarOnDislike: patch.feedbackRules.autoStarOnDislike ?? null,
                  autoLoveOnStarMin: patch.feedbackRules.autoLoveOnStarMin ?? null,
                  autoDislikeOnStarMax: patch.feedbackRules.autoDislikeOnStarMax ?? null,
                }
              : {}),
          });
        }
        return { ok: true, user: null };
      }
      const user = await updateUser(caller.userId, patch);
      if (patch.feedbackRules) {
        saveUserFeedbackRules(caller.userId, patch.feedbackRules);
      }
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
      rejection_reason: showReasons ? (r.rejection_reason ?? null) : null,
    })) as unknown as StoreMyRequestItem[];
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
