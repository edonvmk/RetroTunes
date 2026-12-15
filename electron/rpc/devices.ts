import { RpcRegisterFn, UNSUPPORTED_SERVER_CHANNEL } from './permissions';

/**
 * Registers headless stubs for desktop-only hardware device channels (overridden by electron/main.ts in GUI).
 * @calledBy electron/rpc/index.ts
 * @calls UNSUPPORTED_SERVER_CHANNEL
 */
export function registerDevicesRpcHandlers(registerChannel: RpcRegisterFn): void {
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
}
