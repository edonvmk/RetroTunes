import type { AppProfile, RolePermissions, ServerSidebarVisibility } from '../types';

export type PreferencesTabId =
  | 'general'
  | 'account'
  | 'devices'
  | 'libraryCache'
  | 'genreMap'
  | 'storeApis'
  | 'serverSystem';

export type DevicesSubTabId = 'connectedPlayers' | 'syncVideo';
export type LibraryCacheSubTabId = 'pathsShares' | 'metadata' | 'ssdBinaries';
export type ServerSystemSubTabId =
  | 'hostMedia'
  | 'metadata'
  | 'securityRbac'
  | 'transcoderSonic'
  | 'maintenance';

export type PreferencesScope = 'local_app' | 'user_account' | 'server_admin';
export type PreferencesMode =
  | 'standalone'
  | 'remote-client'
  | 'desktop-server'
  | 'headless-server';

export interface PreferencesSubTabSpec {
  id: string;
  label: string;
  scope: PreferencesScope;
  allowedModes?: PreferencesMode[];
}

export interface PreferencesTabSpec {
  id: PreferencesTabId;
  label: string;
  remoteClientLabel?: string;
  scope: PreferencesScope;
  allowedModes: PreferencesMode[];
  requiredPermission?: keyof RolePermissions;
  minPermissionLevel?: number;
  requiresElectronOnRemoteClient?: boolean;
  sidebarVisibilityKey?: keyof ServerSidebarVisibility;
  subTabs?: PreferencesSubTabSpec[];
}

export const PREFERENCES_REGISTRY: PreferencesTabSpec[] = [
  {
    id: 'general',
    label: 'General',
    scope: 'local_app',
    allowedModes: ['standalone', 'remote-client', 'desktop-server', 'headless-server'],
  },
  {
    id: 'account',
    label: 'Account',
    scope: 'user_account',
    allowedModes: ['standalone', 'remote-client', 'desktop-server', 'headless-server'],
  },
  {
    id: 'devices',
    label: 'Devices',
    scope: 'local_app',
    allowedModes: ['standalone', 'remote-client', 'desktop-server', 'headless-server'],
    requiredPermission: 'featDevicesSync',
    minPermissionLevel: 1,
    sidebarVisibilityKey: 'devices',
    subTabs: [
      { id: 'connectedPlayers', label: 'Connected Players', scope: 'local_app' },
      { id: 'syncVideo', label: 'Sync & ePod Video', scope: 'local_app' },
    ],
  },
  {
    id: 'libraryCache',
    label: 'Library & Cache',
    remoteClientLabel: 'Local Cache',
    scope: 'local_app',
    allowedModes: ['standalone', 'remote-client'],
    requiredPermission: 'localCacheTier',
    minPermissionLevel: 1,
    subTabs: [
      {
        id: 'pathsShares',
        label: 'Paths & Shares',
        scope: 'local_app',
        allowedModes: ['standalone'],
      },
      {
        id: 'metadata',
        label: 'Metadata',
        scope: 'local_app',
        allowedModes: ['standalone'],
      },
      {
        id: 'ssdBinaries',
        label: 'SSD Cache & Binaries',
        scope: 'local_app',
        allowedModes: ['standalone'],
      },
    ],
  },
  {
    id: 'genreMap',
    label: 'Genre Map',
    scope: 'user_account',
    allowedModes: ['standalone', 'remote-client', 'desktop-server', 'headless-server'],
    requiredPermission: 'featGenreMap',
    minPermissionLevel: 1,
    sidebarVisibilityKey: 'genreMap',
  },
  {
    id: 'storeApis',
    label: 'Integrations',
    scope: 'server_admin',
    allowedModes: ['standalone', 'remote-client', 'desktop-server', 'headless-server'],
    requiredPermission: 'manageApiKeys',
    minPermissionLevel: 1,
  },
  {
    id: 'serverSystem',
    label: 'Server & System',
    scope: 'server_admin',
    allowedModes: ['remote-client', 'desktop-server', 'headless-server'],
    requiredPermission: 'manageServerSettings',
    minPermissionLevel: 1,
    requiresElectronOnRemoteClient: true,
    subTabs: [
      { id: 'hostMedia', label: 'Host & Media', scope: 'server_admin' },
      { id: 'metadata', label: 'Metadata', scope: 'server_admin' },
      { id: 'securityRbac', label: 'Security & RBAC', scope: 'server_admin' },
      { id: 'transcoderSonic', label: 'Transcoder & Sonic', scope: 'server_admin' },
      { id: 'maintenance', label: 'Maintenance', scope: 'server_admin' },
    ],
  },
];

export function resolvePreferencesMode(
  appMode: AppProfile,
  clientSource: 'local' | 'remote' = 'local'
): PreferencesMode {
  if (appMode === 'desktop-server') return 'desktop-server';
  if (appMode === 'headless-server') return 'headless-server';
  return clientSource === 'remote' ? 'remote-client' : 'standalone';
}

export interface PreferencesVisibilityContext {
  mode: PreferencesMode;
  isServerContext: boolean;
  isSuperAdmin: boolean;
  hasElectronBridge: boolean;
  permissions: RolePermissions;
  serverSidebarVisibility?: ServerSidebarVisibility;
}

export function getVisiblePreferencesTabs(ctx: PreferencesVisibilityContext): PreferencesTabSpec[] {
  const isServerRole = ctx.mode === 'desktop-server' || ctx.mode === 'headless-server';
  return PREFERENCES_REGISTRY.filter((tab) => {
    if (!tab.allowedModes.includes(ctx.mode)) return false;
    if (ctx.mode === 'remote-client' && tab.requiresElectronOnRemoteClient && !ctx.hasElectronBridge) {
      return false;
    }
    if (tab.sidebarVisibilityKey && ctx.serverSidebarVisibility) {
      const checkSidebar =
        tab.sidebarVisibilityKey === 'genreMap'
          ? isServerRole
          : ctx.mode === 'headless-server';
      if (checkSidebar && ctx.serverSidebarVisibility[tab.sidebarVisibilityKey] === false) {
        return false;
      }
    }
    if (tab.requiredPermission) {
      // In standalone local client sessions (not server context), local features remain open
      // unless it's a permissioned context or superAdmin check.
      if (ctx.isServerContext && !ctx.isSuperAdmin) {
        const minLvl = tab.minPermissionLevel ?? 1;
        const actual = Number(ctx.permissions[tab.requiredPermission] ?? 0);
        if (actual < minLvl) return false;
      }
    }
    return true;
  }).map((tab) => ({
    ...tab,
    label:
      ctx.mode === 'remote-client' && tab.remoteClientLabel
        ? tab.remoteClientLabel
        : tab.label,
    subTabs: tab.subTabs?.filter(
      (sub) => !sub.allowedModes || sub.allowedModes.includes(ctx.mode)
    ),
  }));
}
