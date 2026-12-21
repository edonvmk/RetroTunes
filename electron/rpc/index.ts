import { RpcRegisterFn } from './permissions';
import { registerSystemRpcHandlers } from './system';
import { registerSettingsRpcHandlers } from './settingsFields';
import { registerLibraryRpcHandlers } from './library';
import { registerPlaybackRpcHandlers } from './playback';
import { registerEgeniusRpcHandlers } from './egenius';
import { registerTranscoderRpcHandlers } from './transcoder';
import { registerDevicesRpcHandlers } from './devices';
import { registerStoreRpcHandlers } from './store';
import { registerUacRpcHandlers } from './uac';

export {
  type RpcHandlerFn,
  type RpcRegisterFn,
  assertChannelPermission,
} from './permissions';
export {
  isRemoteClientSettings,
  triggerBackgroundRemoteSync,
  parseVerifiedRemoteUserId,
  activateRemoteSession,
  clearRemoteSessionToStandalone,
  type CachedRemoteCallerContext,
  setCachedRemoteCallerContext,
  getCachedRemoteCallerContext,
  clearCachedRemoteCallerContext,
  buildRemoteCallerFromPayload,
  type RemoteAuthRpcAction,
  handleRemoteAuthRpcAction,
} from './settingsFields';

/**
 * Registers all shared Electron-free RPC channels (settings, library, playlists,
 * Smart Playlist schema/preferences, eGenius, UAC, store, shares, transcoder, AI).
 * @calledBy electron/main.ts, electron/server.ts
 * @calls registerSystemRpcHandlers, registerSettingsRpcHandlers, registerLibraryRpcHandlers, registerPlaybackRpcHandlers, registerEgeniusRpcHandlers, registerTranscoderRpcHandlers, registerDevicesRpcHandlers, registerStoreRpcHandlers, registerUacRpcHandlers
 */
export function registerCoreRpcHandlers(
  registerChannel: RpcRegisterFn,
  options: { isDev?: boolean; mediaPortGetter?: () => number } = {}
): void {
  registerSystemRpcHandlers(registerChannel, options);
  registerSettingsRpcHandlers(registerChannel);
  registerLibraryRpcHandlers(registerChannel);
  registerPlaybackRpcHandlers(registerChannel);
  registerEgeniusRpcHandlers(registerChannel);
  registerTranscoderRpcHandlers(registerChannel);
  registerDevicesRpcHandlers(registerChannel);
  registerStoreRpcHandlers(registerChannel);
  registerUacRpcHandlers(registerChannel);
}
