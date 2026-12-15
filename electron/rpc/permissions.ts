import { getDb } from '../db';
import { getSettings } from '../settings';
import {
  CallerContext,
  ForbiddenError,
  getCallerContext,
  RolePermissions,
} from '../auth/callerContext';

export type RpcHandlerFn = (...args: any[]) => Promise<any> | any;
export type RpcRegisterFn = (channel: string, fn: RpcHandlerFn) => void;

const CHANNEL_MIN_PERMISSION: Record<string, { key: keyof RolePermissions; min: number }> = {
  'db:rebuild': { key: 'rebuildDb', min: 1 },
  'indexer:scan': { key: 'rescanLibrary', min: 1 },
  'indexer:cancel': { key: 'rescanLibrary', min: 1 },
  'indexer:syncPopularity': { key: 'rescanLibrary', min: 1 },
  'indexer:recalculateMedians': { key: 'rescanLibrary', min: 1 },
  'indexer:cleanAllTitles': { key: 'manageServerSettings', min: 1 },
  'indexer:pruneOutOfScope': { key: 'rescanLibrary', min: 1 },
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
  'cache:toggleVideo': { key: 'localCacheTier', min: 1 },
  'cache:toggleShow': { key: 'localCacheTier', min: 1 },
  'tracks:hydrate': { key: 'libMusic', min: 2 },
  'tracks:hydrateAlbum': { key: 'libMusic', min: 2 },
  'books:list': { key: 'libBooks', min: 1 },
  'audiobooks:list': { key: 'libAudiobooks', min: 1 },
  'audiobooks:updateProgress': { key: 'libAudiobooks', min: 1 },
  'photos:list': { key: 'libPhotos', min: 1 },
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

export function assertPlaylistWriteAccess(playlistId: number): void {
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

export const UNSUPPORTED_SERVER_CHANNEL = () => ({ supported: false, mode: 'server' as const });
