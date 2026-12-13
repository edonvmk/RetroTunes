import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Grid,
  HardDrive,
  Info,
  KeyRound,
  RefreshCw,
  Server,
  Sliders,
  Terminal,
  Usb,
  User,
  X,
} from 'lucide-react';
import {
  AppProfile,
  AppSettings,
  AuthMode,
  AuthState,
  CallerMeResponse,
  ConnectionTestResult,
  DEFAULT_LOCAL_OWNER_PERMISSIONS,
  NetworkShareRow,
  RemoteAuthInfo,
  RolePermissions,
  RuntimeModeInfo,
  ScrobbleQueueStats,
  ServerSidebarVisibility,
  SmartFieldSchema,
  SmartPlaylistSchemaResponse,
  SonicAnalysisStats,
  SonicProgressEvent,
  UserApiKeyRecord,
  UserSmartPlaylistFieldPrefs,
} from '../types';
import {
  getConfiguredRemoteServerUrl,
  getStoredAuthToken,
  invokeRemoteRpc,
  invokeRpc,
  loginWithPin,
  logoutServerSession,
  normalizeServerUrl,
  probeRemoteServerAuth,
  resetSharedEventSource,
  setConfiguredRemoteServerUrl,
  subscribeEvent,
} from '../bridge';
import {
  DevicesSubTabId,
  getVisiblePreferencesTabs,
  LibraryCacheSubTabId,
  PreferencesTabId,
  resolvePreferencesMode,
  ServerSystemSubTabId,
} from '../config/preferencesRegistry';
import { GenreMapTab } from './GenreMapTab';
import { DirectoryPickerModal } from './DirectoryPickerModal';
import {
  DEFAULT_EGENIUS_COLUMNS,
  DEFAULT_LIBRARY_COLUMNS,
  DEFAULT_PLAYLIST_COLUMNS,
  mergeTableColumnsProfile,
  TableColumnConfig,
} from './VirtualizedMediaViews';

interface PreferencesModalProps {
  settings: AppSettings;
  runtimeInfo?: RuntimeModeInfo | null;
  authState: AuthState;
  callerMe?: CallerMeResponse | null;
  effectivePermissions?: RolePermissions;
  isServerContext?: boolean;
  onClose: () => void;
  onSaved: (updated: AppSettings) => void;
  onAuthChanged: (auth: AuthState) => void;
  onOpenDiagnostics?: () => void;
  onOpenAbout?: () => void;
  onRescanLibrary?: () => void;
  onDevicesChanged?: () => void;
  onOpenUac?: () => void;
  onOpenStoreConfigurator?: () => void;
  onProfileUpdated?: () => void;
  onSignedOut?: () => void;
  onRequestSignIn?: (serverUrl?: string, authInfo?: RemoteAuthInfo | null) => void;
  onRequestServerSetup?: (serverUrl?: string) => void;
  initialTab?: PreferencesTabId;
}

const API_SETTINGS_KEYS: (keyof AppSettings)[] = [
  'listenbrainzToken',
  'listenbrainzUsername',
  'plexUrl',
  'plexToken',
  'immichUrl',
  'immichApiKey',
];

const SERVER_HOST_SETTINGS_KEYS: (keyof AppSettings)[] = [
  'appMode',
  'lanServerPort',
  'apiPort',
  'restrictUiToLan',
  'transcoderEnabled',
  'sonicEnabled',
  'desktopServerWebUiEnabled',
  'desktopServerAutoOpenWebUi',
  'headlessAutoOpenBrowser',
  'backgroundWatchers',
  'serverSidebarVisibility',
  'nfsSharePath',
  'musicRootPath',
  'videoRootPath',
  'tvRootPath',
  'musicVideosRootPath',
  'booksRootPath',
  'audiobooksRootPath',
  'photosRootPath',
  'serverTranscodeTempPath',
  'serverTranscodeMaxGb',
  'sonicWorkerCount',
  'ffmpegBinaryPath',
  'ffprobeBinaryPath',
  'handbrakeBinaryPath',
  'hardwareAccelMode',
  'metadataHydrationMode',
  'transcoderUpdateSchedule',
  'lastTranscoderUpdateCheckAt',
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
];

function renderTabIcon(id: PreferencesTabId): React.ReactNode {
  switch (id) {
    case 'general':
      return <Sliders size={18} />;
    case 'account':
      return <User size={18} />;
    case 'devices':
      return <Usb size={18} />;
    case 'libraryCache':
      return <HardDrive size={18} />;
    case 'genreMap':
      return <Grid size={18} />;
    case 'storeApis':
      return <KeyRound size={18} />;
    case 'serverSystem':
      return <Server size={18} />;
  }
}

/**
 * Registry-driven Snow Leopard Aqua Preferences modal including per-user Smart Playlist
 * filter/sort field visibility checkboxes under the General tab.
 * @calledBy src/App.tsx
 * @calls invokeRpc, invokeRemoteRpc, getVisiblePreferencesTabs
 */
export const PreferencesModal: React.FC<PreferencesModalProps> = ({
  settings,
  runtimeInfo: initialRuntimeInfo = null,
  authState,
  callerMe,
  effectivePermissions,
  isServerContext = false,
  onClose,
  onSaved,
  onAuthChanged,
  onOpenDiagnostics,
  onOpenAbout,
  onRescanLibrary,
  onDevicesChanged,
  onOpenUac,
  onOpenStoreConfigurator,
  onProfileUpdated,
  onSignedOut,
  onRequestSignIn,
  onRequestServerSetup,
  initialTab,
}) => {
  const [tab, setTab] = useState<PreferencesTabId>(initialTab || 'general');
  const [devicesSubTab, setDevicesSubTab] = useState<DevicesSubTabId>('connectedPlayers');
  const [librarySubTab, setLibrarySubTab] = useState<LibraryCacheSubTabId>('pathsShares');
  const [serverSubTab, setServerSubTab] = useState<ServerSystemSubTabId>('hostMedia');
  const [dirPicker, setDirPicker] = useState<{
    field: keyof AppSettings;
    title: string;
    target: 'local' | 'serverHost';
    initialPath: string;
  } | null>(null);

  const [registeredDevices, setRegisteredDevices] = useState<any[]>([]);
  const [binaryStatus, setBinaryStatus] = useState<any>(null);
  const [checkingBinaries, setCheckingBinaries] = useState(false);
  const [form, setForm] = useState<AppSettings>({ ...settings });
  const [saving, setSaving] = useState(false);
  const [testingTarget, setTestingTarget] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, ConnectionTestResult>>({});
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const [shares, setShares] = useState<(NetworkShareRow & { folder_map?: Record<string, string> })[]>(
    []
  );
  const [shareDraft, setShareDraft] = useState<{
    id?: number;
    name: string;
    protocol: 'nfs' | 'smb';
    host: string;
    base_path: string;
    username: string;
    password: string;
    auto_connect: boolean;
    folder_map: Record<string, string>;
  }>({
    name: 'Homelab Media NAS',
    protocol: 'smb',
    host: '192.168.1.9',
    base_path: '/PVE-Media',
    username: 'shares',
    password: '',
    auto_connect: true,
    folder_map: {
      music: 'Music',
      movies: 'Movies',
      tvShows: 'TV Shows',
      musicVideos: 'Music Videos',
      books: 'Books',
      audiobooks: 'Audiobooks',
      photos: 'Photos',
      transcodeCache: 'cache',
    },
  });

  const [runtimeInfo, setRuntimeInfo] = useState<RuntimeModeInfo | null>(initialRuntimeInfo);
  const [autoOpenOnMtp, setAutoOpenOnMtp] = useState<boolean>(false);
  const [credentialStoreLabel, setCredentialStoreLabel] = useState<string>('Encrypted Keychain');
  const [sonicStats, setSonicStats] = useState<SonicAnalysisStats | null>(null);
  const [runningSonic, setRunningSonic] = useState(false);
  const [remoteSyncBusy, setRemoteSyncBusy] = useState(false);
  const [remoteProbe, setRemoteProbe] = useState<{
    loading: boolean;
    info: RemoteAuthInfo | null;
    error: string | null;
  }>({ loading: false, info: null, error: null });
  const [remotePinInput, setRemotePinInput] = useState('');
  const [remotePinStatus, setRemotePinStatus] = useState<string | null>(null);

  // Unified Remote Server Form (used by Store & APIs + Server & System on remote desktop clients)
  const [remoteServerForm, setRemoteServerForm] = useState<AppSettings | null>(null);
  const [remoteServerLoading, setRemoteServerLoading] = useState(false);
  const [remoteServerError, setRemoteServerError] = useState<string | null>(null);
  const [remoteApiDirty, setRemoteApiDirty] = useState(false);
  const [remoteHostDirty, setRemoteHostDirty] = useState(false);

  // My Account & Personal ListenBrainz state
  const [profileDisplayName, setProfileDisplayName] = useState(callerMe?.user?.displayName || '');
  const [profileEmail, setProfileEmail] = useState(callerMe?.user?.email || '');
  const [profilePhone, setProfilePhone] = useState(callerMe?.user?.phone || '');
  const [myListenbrainzToken, setMyListenbrainzToken] = useState('');
  const [myListenbrainzUsername, setMyListenbrainzUsername] = useState(
    callerMe?.personalListenbrainzUsername ||
      callerMe?.user?.listenbrainzUsername ||
      settings.personalListenbrainzUsername ||
      ''
  );
  const [hasSavedPersonalLbToken, setHasSavedPersonalLbToken] = useState(
    Boolean(
      callerMe?.hasPersonalListenbrainzToken ||
        callerMe?.user?.hasListenbrainzToken ||
        settings.personalListenbrainzToken
    )
  );
  const [testingPersonalLb, setTestingPersonalLb] = useState(false);
  const [personalLbTestResult, setPersonalLbTestResult] = useState<{
    ok: boolean;
    message: string;
    latencyMs: number;
  } | null>(null);
  const [scrobbleQueueStats, setScrobbleQueueStats] = useState<ScrobbleQueueStats>({
    pendingCount: 0,
    oldestPendingAt: null,
    totalLogged: 0,
  });
  const [syncingScrobbles, setSyncingScrobbles] = useState(false);
  const [curPassword, setCurPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [profileBusy, setProfileBusy] = useState(false);
  const [apiKeys, setApiKeys] = useState<UserApiKeyRecord[]>([]);
  const [apiKeyLabel, setApiKeyLabel] = useState('');
  const [apiKeyScopes, setApiKeyScopes] = useState<string[]>([
    'music:read',
    'music:stream',
    'music:scrobble',
    'opensubsonic',
  ]);
  const [mintedApiKeyToken, setMintedApiKeyToken] = useState<string | null>(null);
  const [apiKeyBusy, setApiKeyBusy] = useState(false);
  const [columnEditorProfile, setColumnEditorProfile] = useState<'library' | 'playlist' | 'egenius'>(
    'library'
  );
  const [smartSchemaFields, setSmartSchemaFields] = useState<SmartFieldSchema[]>([]);
  const [smartVisibleFields, setSmartVisibleFields] = useState<string[]>([]);
  const [smartFieldsScope, setSmartFieldsScope] = useState<'user' | 'local' | 'default'>('default');
  const [smartFieldsDirty, setSmartFieldsDirty] = useState(false);
  const [smartFieldsSaving, setSmartFieldsSaving] = useState(false);
  const [smartFieldFilter, setSmartFieldFilter] = useState('');

  useEffect(() => {
    if (initialRuntimeInfo) {
      setRuntimeInfo(initialRuntimeInfo);
    }
  }, [initialRuntimeInfo]);

  const effectiveAppMode: AppProfile = runtimeInfo?.isModeLocked
    ? runtimeInfo.appMode
    : form.appMode || 'client';
  const prefsMode = resolvePreferencesMode(effectiveAppMode, form.clientSource || 'local');
  const isServerRole = prefsMode === 'desktop-server' || prefsMode === 'headless-server';
  const isHeadlessServer = prefsMode === 'headless-server';
  const isClientRole = !isServerRole;
  const isRemoteClient = prefsMode === 'remote-client';
  const isDockerMode = Boolean(runtimeInfo?.isDocker);
  const isRuntimePendingInWebUi = !runtimeInfo && !window.rtunesElectron?.invoke;
  const isProfileLocked = runtimeInfo ? runtimeInfo.isModeLocked : isRuntimePendingInWebUi;
  const hasElectronBridge = Boolean(window.rtunesElectron?.invoke);

  const perms = effectivePermissions || DEFAULT_LOCAL_OWNER_PERMISSIONS;
  const canManageUac = Boolean(callerMe?.isSuperAdmin || perms.manageUac >= 1);
  const canManageApiKeys = Boolean(!isServerContext || callerMe?.isSuperAdmin || perms.manageApiKeys >= 1);
  const canManageServerSettings = Boolean(
    !isServerContext || callerMe?.isSuperAdmin || perms.manageServerSettings >= 1
  );
  const isRemoteDesktopApiMode = Boolean(isRemoteClient && canManageApiKeys && hasElectronBridge);
  const isRemoteDesktopServerMode = Boolean(
    isRemoteClient && canManageServerSettings && hasElectronBridge
  );

  const visibleTabs = useMemo(
    () =>
      getVisiblePreferencesTabs({
        mode: prefsMode,
        isServerContext,
        isSuperAdmin: Boolean(callerMe?.isSuperAdmin),
        hasElectronBridge,
        permissions: perms,
        serverSidebarVisibility: form.serverSidebarVisibility,
      }),
    [
      prefsMode,
      isServerContext,
      callerMe?.isSuperAdmin,
      hasElectronBridge,
      perms,
      form.serverSidebarVisibility,
    ]
  );

  useEffect(() => {
    if (!visibleTabs.some((t) => t.id === tab)) {
      setTab(visibleTabs[0]?.id || 'general');
    }
  }, [visibleTabs, tab]);

  const loadShares = React.useCallback(async (viaRemote = false) => {
    try {
      const call = viaRemote ? invokeRemoteRpc : invokeRpc;
      const list = await call<(NetworkShareRow & { folder_map?: Record<string, string> })[]>(
        'shares:list'
      );
      setShares(Array.isArray(list) ? list : []);
    } catch {
      // Ignore if unauthorized for non-admin roles
    }
  }, []);

  const loadScrobbleQueueStats = async () => {
    try {
      const stats = await invokeRpc<ScrobbleQueueStats>('uac:getScrobbleQueueStats');
      if (stats && typeof stats.pendingCount === 'number') {
        setScrobbleQueueStats(stats);
      }
    } catch {
      // ignore
    }
  };

  const invokeForAccountScope = <T = any>(channel: string, ...args: any[]): Promise<T> =>
    isRemoteClient && hasElectronBridge ? invokeRemoteRpc<T>(channel, ...args) : invokeRpc<T>(channel, ...args);

  const loadMyApiKeys = async () => {
    if (!isServerContext && !isRemoteClient) return;
    try {
      const rows = await invokeForAccountScope<UserApiKeyRecord[]>('apikeys:listMine');
      setApiKeys(Array.isArray(rows) ? rows : []);
    } catch {
      // Ignore for guest/standalone sessions
    }
  };

  useEffect(() => {
    if (callerMe?.user) {
      setProfileDisplayName(callerMe.user.displayName || '');
      setProfileEmail(callerMe.user.email || '');
      setProfilePhone(callerMe.user.phone || '');
    }
    const nextUser =
      callerMe?.personalListenbrainzUsername ||
      callerMe?.user?.listenbrainzUsername ||
      settings.personalListenbrainzUsername ||
      '';
    if (nextUser) setMyListenbrainzUsername(nextUser);
    setHasSavedPersonalLbToken(
      Boolean(
        callerMe?.hasPersonalListenbrainzToken ||
          callerMe?.user?.hasListenbrainzToken ||
          settings.personalListenbrainzToken
      )
    );
  }, [
    callerMe?.user?.id,
    callerMe?.user?.displayName,
    callerMe?.user?.email,
    callerMe?.user?.phone,
    callerMe?.user?.listenbrainzUsername,
    callerMe?.user?.hasListenbrainzToken,
    callerMe?.personalListenbrainzUsername,
    callerMe?.hasPersonalListenbrainzToken,
    settings.personalListenbrainzUsername,
    settings.personalListenbrainzToken,
  ]);

  useEffect(() => {
    void loadScrobbleQueueStats();
    void loadMyApiKeys();
    invokeRpc<CallerMeResponse>('uac:getMe')
      .then((me) => {
        if (!me) return;
        const uname = me.personalListenbrainzUsername || me.user?.listenbrainzUsername || '';
        if (uname) setMyListenbrainzUsername(uname);
        setHasSavedPersonalLbToken(
          Boolean(me.hasPersonalListenbrainzToken || me.user?.hasListenbrainzToken)
        );
      })
      .catch(() => {});
    invokeRpc<RuntimeModeInfo>('system:runtimeInfo')
      .then((rt) => setRuntimeInfo(rt))
      .catch(() => {});
    invokeRpc<boolean>('devices:getAutoOpenOnMtp')
      .then((v) => setAutoOpenOnMtp(Boolean(v)))
      .catch(() => {});
    invokeRpc<string>('system:credentialStoreLabel')
      .then((lbl) => {
        if (lbl) setCredentialStoreLabel(lbl);
      })
      .catch(() => {});
    invokeRpc<any[]>('devices:list')
      .then((list) => setRegisteredDevices(Array.isArray(list) ? list : []))
      .catch(() => {});
    invokeRpc<any>('transcoder:getBinaryStatus')
      .then((st) => setBinaryStatus(st))
      .catch(() => {});
    invokeRpc<SonicAnalysisStats>('indexer:getSonicStats')
      .then((st) => setSonicStats(st))
      .catch(() => {});
    void (async () => {
      try {
        const schema = await invokeRpc<SmartPlaylistSchemaResponse>('smartPlaylists:getSchema');
        const fields = Array.isArray(schema?.fields) ? schema.fields : [];
        const defaults = Array.isArray(schema?.defaultVisibleFields)
          ? schema.defaultVisibleFields
          : fields.map((f) => f.name);
        setSmartSchemaFields(fields);
        let prefs: UserSmartPlaylistFieldPrefs | null = null;
        try {
          prefs = await invokeForAccountScope<UserSmartPlaylistFieldPrefs>(
            'smartPlaylists:getUserFieldPrefs'
          );
        } catch {
          try {
            prefs = await invokeRpc<UserSmartPlaylistFieldPrefs>('smartPlaylists:getUserFieldPrefs');
          } catch {
            prefs = null;
          }
        }
        if (prefs && Array.isArray(prefs.visibleFields) && prefs.visibleFields.length > 0) {
          setSmartVisibleFields(prefs.visibleFields);
          setSmartFieldsScope(prefs.scope);
        } else {
          setSmartVisibleFields(defaults);
          setSmartFieldsScope('default');
        }
      } catch {
        // ignore if schema endpoint unavailable
      }
    })();
  }, []);

  useEffect(() => {
    const unsub = subscribeEvent<SonicProgressEvent>('sonic:progress', (ev) => {
      if (!ev || typeof ev.totalTracks !== 'number') return;
      setSonicStats(ev);
      setRunningSonic(Boolean(ev.running));
    });
    return unsub;
  }, []);

  useEffect(() => {
    if (!sonicStats?.running) return;
    const viaRemote = isRemoteDesktopServerMode && tab === 'serverSystem';
    const timer = setInterval(() => {
      const call = viaRemote ? invokeRemoteRpc : invokeRpc;
      call<SonicAnalysisStats>('indexer:getSonicStats')
        .then((st) => {
          setSonicStats(st);
          setRunningSonic(Boolean(st.running));
        })
        .catch(() => {});
    }, 2000);
    return () => clearInterval(timer);
  }, [sonicStats?.running, isRemoteDesktopServerMode, tab]);

  const loadRemoteServerSettings = React.useCallback(async () => {
    if (!isRemoteDesktopApiMode && !isRemoteDesktopServerMode) return;
    setRemoteServerLoading(true);
    setRemoteServerError(null);
    try {
      const serverCfg = await invokeRemoteRpc<AppSettings>('settings:get');
      setRemoteServerForm(serverCfg);
      setRemoteApiDirty(false);
      setRemoteHostDirty(false);
    } catch (err) {
      setRemoteServerError(
        err instanceof Error ? err.message : 'Unable to load settings from connected server.'
      );
    } finally {
      setRemoteServerLoading(false);
    }
  }, [isRemoteDesktopApiMode, isRemoteDesktopServerMode]);

  useEffect(() => {
    if (
      (tab === 'storeApis' && isRemoteDesktopApiMode) ||
      (tab === 'serverSystem' && isRemoteDesktopServerMode)
    ) {
      if (!remoteServerForm && !remoteServerLoading) {
        void loadRemoteServerSettings();
      }
    }
    if (tab === 'libraryCache' && !isRemoteClient) {
      void loadShares(false);
      invokeRpc<SonicAnalysisStats>('indexer:getSonicStats')
        .then((st) => setSonicStats(st))
        .catch(() => {});
    }
    if (tab === 'serverSystem') {
      const viaRemote = isRemoteDesktopServerMode;
      const call = viaRemote ? invokeRemoteRpc : invokeRpc;
      void loadShares(viaRemote);
      call<SonicAnalysisStats>('indexer:getSonicStats')
        .then((st) => setSonicStats(st))
        .catch(() => {});
      call<any>('transcoder:getBinaryStatus')
        .then((st) => setBinaryStatus(st))
        .catch(() => {});
    }
  }, [
    tab,
    isRemoteClient,
    isRemoteDesktopApiMode,
    isRemoteDesktopServerMode,
    remoteServerForm,
    remoteServerLoading,
    loadRemoteServerSettings,
    loadShares,
  ]);

  const updateField = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const apiForm = isRemoteDesktopApiMode ? remoteServerForm || form : form;
  const updateApiField = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    if (isRemoteDesktopApiMode) {
      setRemoteServerForm((prev) => ({ ...(prev || form), [key]: value }));
      setRemoteApiDirty(true);
    } else {
      updateField(key, value);
    }
  };

  const serverHostForm = isRemoteDesktopServerMode ? remoteServerForm || form : form;
  const updateServerHostField = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    if (isRemoteDesktopServerMode) {
      setRemoteServerForm((prev) => ({ ...(prev || form), [key]: value }));
      setRemoteHostDirty(true);
    } else {
      updateField(key, value);
    }
  };

  const toggleServerSidebarVisibility = (key: keyof ServerSidebarVisibility, value: boolean) => {
    if (isRemoteDesktopServerMode) {
      setRemoteServerForm((prev) => {
        const base = prev || form;
        return {
          ...base,
          serverSidebarVisibility: {
            ...base.serverSidebarVisibility,
            [key]: value,
          },
        };
      });
      setRemoteHostDirty(true);
      return;
    }
    setForm((prev) => ({
      ...prev,
      serverSidebarVisibility: {
        ...prev.serverSidebarVisibility,
        [key]: value,
      },
    }));
  };

  const invokeForServerScope = <T = any>(
    useRemote: boolean,
    channel: string,
    ...args: any[]
  ): Promise<T> => {
    return useRemote ? invokeRemoteRpc<T>(channel, ...args) : invokeRpc<T>(channel, ...args);
  };

  const sanitizeFormForSave = (raw: AppSettings): Partial<AppSettings> => {
    const payload: Partial<AppSettings> = {
      ...raw,
      dockerServerUrl: normalizeServerUrl(raw.dockerServerUrl),
    };
    delete payload.remoteServerToken;
    delete payload.smartPlaylistVisibleFields;
    return payload;
  };

  const persistSmartPlaylistFieldPrefs = async (nextFields: string[] | null): Promise<boolean> => {
    setSmartFieldsSaving(true);
    try {
      const saved = await invokeForAccountScope<UserSmartPlaylistFieldPrefs>(
        'smartPlaylists:saveUserFieldPrefs',
        nextFields
      );
      setSmartVisibleFields(saved.visibleFields);
      setSmartFieldsScope(saved.scope);
      setSmartFieldsDirty(false);
      return true;
    } catch (err) {
      setStatusBanner(
        `Could not save Smart Playlist field preferences: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return false;
    } finally {
      setSmartFieldsSaving(false);
    }
  };

  const handleProbeRemoteServer = async (urlOverride?: string) => {
    const targetUrl = normalizeServerUrl(urlOverride ?? form.dockerServerUrl);
    if (!targetUrl) {
      setRemoteProbe({ loading: false, info: null, error: 'Enter a server URL first.' });
      return;
    }
    setRemoteProbe({ loading: true, info: null, error: null });
    setRemotePinStatus(null);
    try {
      const info = await probeRemoteServerAuth(targetUrl);
      setConfiguredRemoteServerUrl(targetUrl);
      resetSharedEventSource();
      setRemoteProbe({ loading: false, info, error: null });
      setForm((prev) => ({
        ...prev,
        dockerServerUrl: targetUrl,
        authMode: info.authMode || 'standalone',
        authentikIssuerUrl: info.authentikIssuerUrl || prev.authentikIssuerUrl,
        authentikClientId: info.authentikClientId || prev.authentikClientId,
        authentikRedirectUri: info.authentikRedirectUri || prev.authentikRedirectUri,
        trustedProxyHeader: info.trustedProxyHeader || prev.trustedProxyHeader,
      }));
    } catch (err) {
      setRemoteProbe({
        loading: false,
        info: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleTriggerRemoteSync = async (forceFull = false) => {
    const targetUrl = normalizeServerUrl(form.dockerServerUrl) || getConfiguredRemoteServerUrl();
    if (!targetUrl) {
      setStatusBanner('Enter a remote server URL first.');
      return;
    }
    setRemoteSyncBusy(true);
    setStatusBanner(
      forceFull
        ? 'Running full remote mirror reconciliation...'
        : 'Syncing library delta from remote server...'
    );
    try {
      setConfiguredRemoteServerUrl(targetUrl);
      const res = await invokeRpc<{
        ok?: boolean;
        skipped?: boolean;
        previousRev?: number;
        currentRev?: number;
        upsertedCount?: number;
        deletedCount?: number;
      }>('sync:remoteDelta', targetUrl, undefined, forceFull);
      if (res?.skipped) {
        setStatusBanner('Remote sync skipped: no valid server URL configured.');
      } else {
        setStatusBanner(
          `Synced rev ${res?.previousRev ?? 0} -> ${res?.currentRev ?? 0} (${res?.upsertedCount ?? 0} upserted, ${res?.deletedCount ?? 0} deleted).`
        );
      }
    } catch (err) {
      setStatusBanner(`Remote sync failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRemoteSyncBusy(false);
    }
  };

  const browseDirectory = async (
    field: keyof AppSettings,
    title: string,
    target: 'local' | 'serverHost' = 'local'
  ) => {
    const initialPath =
      target === 'serverHost'
        ? String((serverHostForm as any)[field] || '')
        : String((form as any)[field] || '');
    if (!hasElectronBridge || (isRemoteClient && target === 'serverHost')) {
      setDirPicker({ field, title, target, initialPath });
      return;
    }
    const selected = await invokeRpc<string | null>('dialog:selectDirectory', title);
    if (!selected) return;
    if (target === 'serverHost') {
      updateServerHostField(field, selected as any);
    } else {
      updateField(field, selected as any);
    }
  };

  const browseFile = async (
    field: keyof AppSettings,
    title: string,
    target: 'local' | 'serverHost' = 'local'
  ) => {
    const selected = await invokeRpc<string | null>('dialog:selectFile', title);
    if (!selected) return;
    if (target === 'serverHost') {
      updateServerHostField(field, selected as any);
    } else {
      updateField(field, selected as any);
    }
  };

  const runTest = async (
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
      | 'tvdb'
      | 'authentik',
    forceRemoteServer = false
  ) => {
    setTestingTarget(target);
    try {
      const isApiTarget = target !== 'paths' && target !== 'binaries' && target !== 'authentik';
      const useRemote =
        forceRemoteServer ||
        (isRemoteDesktopApiMode && isApiTarget) ||
        (isRemoteDesktopServerMode && !isApiTarget);
      const payload = isApiTarget ? apiForm : serverHostForm;
      const res = useRemote
        ? await invokeRemoteRpc<ConnectionTestResult>('settings:testConnection', target, payload)
        : await invokeRpc<ConnectionTestResult>('settings:testConnection', target, payload);
      setTestResults((prev) => ({ ...prev, [target]: res }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [target]: {
          ok: false,
          target,
          message: err instanceof Error ? err.message : String(err),
          latencyMs: 0,
        },
      }));
    } finally {
      setTestingTarget(null);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const updated = await invokeRpc<AppSettings>('settings:save', sanitizeFormForSave(form));
      setForm({ ...updated, localPinPlaintext: '' });
      const normalizedSavedUrl = normalizeServerUrl(updated.dockerServerUrl);
      if (
        (updated.appMode === 'client' || updated.appMode === 'headless-client') &&
        updated.clientSource === 'remote' &&
        normalizedSavedUrl
      ) {
        setConfiguredRemoteServerUrl(normalizedSavedUrl);
      } else {
        setConfiguredRemoteServerUrl(null);
      }
      resetSharedEventSource();
      onSaved(updated);

      if (smartFieldsDirty && !callerMe?.isGuest) {
        await persistSmartPlaylistFieldPrefs(smartVisibleFields);
      }

      if (
        remoteServerForm &&
        ((isRemoteDesktopApiMode && remoteApiDirty) || (isRemoteDesktopServerMode && remoteHostDirty))
      ) {
        try {
          const remotePayload: Partial<AppSettings> = {};
          if (isRemoteDesktopApiMode && remoteApiDirty) {
            for (const key of API_SETTINGS_KEYS) {
              (remotePayload as Record<string, unknown>)[key] = remoteServerForm[key];
            }
          }
          if (isRemoteDesktopServerMode && remoteHostDirty) {
            for (const key of SERVER_HOST_SETTINGS_KEYS) {
              if (key === 'appMode') continue;
              (remotePayload as Record<string, unknown>)[key] = remoteServerForm[key];
            }
            if (remoteServerForm.localPinPlaintext?.trim()) {
              remotePayload.localPinPlaintext = remoteServerForm.localPinPlaintext.trim();
            }
          }
          const savedRemote = await invokeRemoteRpc<AppSettings>('settings:save', remotePayload);
          setRemoteServerForm({ ...savedRemote, localPinPlaintext: '' });
          setRemoteApiDirty(false);
          setRemoteHostDirty(false);
          setStatusBanner(
            `Local preferences and connected server settings saved (${credentialStoreLabel}).`
          );
        } catch (remoteErr) {
          setStatusBanner(
            `Local saved, but remote server save failed: ${
              remoteErr instanceof Error ? remoteErr.message : String(remoteErr)
            }`
          );
          return;
        }
      } else {
        setStatusBanner(
          `Preferences saved (${credentialStoreLabel}${updated.authGateEnabled ? ` • Auth: ${updated.authMode}` : ''}).`
        );
      }
    } catch (err) {
      setStatusBanner(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const renderTestBadge = (target: string) => {
    const res = testResults[target];
    if (testingTarget === target) {
      return (
        <span style={{ fontSize: 11, color: '#1d4ed8', fontWeight: 600 }}>
          Testing connection...
        </span>
      );
    }
    if (!res) {
      return (
        <span style={{ fontSize: 11, color: '#64748b', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <span className="status-dot gray" /> Untested
        </span>
      );
    }
    return (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          fontSize: 11,
          color: res.ok ? '#15803d' : '#b91c1c',
          marginTop: 4,
        }}
      >
        <span className={`status-dot ${res.ok ? 'green' : 'red'}`} />
        <span>
          {res.message} ({res.latencyMs}ms)
        </span>
      </div>
    );
  };

  const renderMediaRootsSection = (
    cfg: AppSettings,
    onChangeField: <K extends keyof AppSettings>(key: K, val: AppSettings[K]) => void,
    scope: 'local' | 'serverHost',
    useRemoteRpc: boolean
  ) => {
    const hostPlatform = window.electronAPI?.platform || 'win32';
    const isWin = hostPlatform === 'win32';
    const isMac = hostPlatform === 'darwin';
    const shareRootPlaceholder = isWin
      ? '\\\\NAS-SERVER\\MediaShare or Z:\\MediaShare'
      : isMac
      ? '/Volumes/MediaShare'
      : '/mnt/nfs/media';
    const sep = isWin ? '\\' : '/';
    const sub = (folder: string) =>
      isWin ? `Z:\\MediaShare\\${folder}` : isMac ? `/Volumes/MediaShare/${folder}` : `/media/${folder}`;
    const rows = [
      {
        key: 'nfsSharePath' as const,
        label: 'Master Media Share Root (fallback if dedicated roots below are blank):',
        placeholder: shareRootPlaceholder,
      },
      { key: 'musicRootPath' as const, label: 'Music Library Root (FLAC/MP3/M4A):', placeholder: sub('Music') },
      { key: 'videoRootPath' as const, label: 'Movies Library Root:', placeholder: sub('Movies') },
      { key: 'tvRootPath' as const, label: 'TV Shows Library Root:', placeholder: sub(`TV Shows${sep ? '' : ''}`) },
      { key: 'musicVideosRootPath' as const, label: 'Music Videos Library Root:', placeholder: sub('Music Videos') },
      { key: 'booksRootPath' as const, label: 'Books (eBooks) Library Root (EPUB/PDF/CBZ):', placeholder: sub('Books') },
      { key: 'audiobooksRootPath' as const, label: 'Audiobooks Library Root (M4B/MP3):', placeholder: sub('Audiobooks') },
      { key: 'photosRootPath' as const, label: 'Photos / Immich Library Root:', placeholder: sub('Photos') },
    ];
    return (
      <div className="aqua-group-box">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <strong>Master Media Share &amp; Library Roots</strong>
          <button
            type="button"
            className="aqua-btn"
            onClick={() => void runTest('paths', useRemoteRpc)}
          >
            <Activity size={13} /> Test Directory Access
          </button>
        </div>
        {rows.map((row) => (
          <div key={row.key} style={{ marginBottom: 9 }}>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
              {row.label}
            </label>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                className="aqua-input"
                style={{ flex: 1 }}
                value={(cfg[row.key] as string) || ''}
                placeholder={row.placeholder}
                onChange={(e) => onChangeField(row.key, e.target.value as any)}
              />
              <button
                type="button"
                className="aqua-btn"
                onClick={() => void browseDirectory(row.key, `Select ${row.label}`, scope)}
              >
                Browse...
              </button>
            </div>
          </div>
        ))}
        {renderTestBadge('paths')}
      </div>
    );
  };

  const renderSharesSection = (useRemoteRpc: boolean) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="aqua-group-box">
        <strong style={{ display: 'block', marginBottom: 8 }}>
          Direct NFS / SMB Network Share &amp; Folder Mapping
        </strong>
        <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 0.7fr 1.2fr 1.2fr', gap: 8, marginBottom: 10 }}>
          <div>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 600 }}>Connection Name:</label>
            <input
              className="aqua-input"
              style={{ width: '100%' }}
              value={shareDraft.name}
              onChange={(e) => setShareDraft((p) => ({ ...p, name: e.target.value }))}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 600 }}>Protocol:</label>
            <select
              className="aqua-input"
              style={{ width: '100%' }}
              value={shareDraft.protocol}
              onChange={(e) => setShareDraft((p) => ({ ...p, protocol: e.target.value as 'nfs' | 'smb' }))}
            >
              <option value="smb">SMB / CIFS</option>
              <option value="nfs">NFSv3 / NFSv4</option>
            </select>
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 600 }}>Host / IP:</label>
            <input
              className="aqua-input"
              style={{ width: '100%' }}
              placeholder="192.168.1.50 or nas.local"
              value={shareDraft.host}
              onChange={(e) => setShareDraft((p) => ({ ...p, host: e.target.value }))}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 600 }}>Base Share / Export:</label>
            <input
              className="aqua-input"
              style={{ width: '100%' }}
              placeholder="/mnt/pool/media or /Volumes/Media"
              value={shareDraft.base_path}
              onChange={(e) => setShareDraft((p) => ({ ...p, base_path: e.target.value }))}
            />
          </div>
        </div>

        {shareDraft.protocol === 'smb' && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 10 }}>
            <div>
              <label style={{ display: 'block', fontSize: 11, fontWeight: 600 }}>SMB Username:</label>
              <input
                className="aqua-input"
                style={{ width: '100%' }}
                value={shareDraft.username}
                onChange={(e) => setShareDraft((p) => ({ ...p, username: e.target.value }))}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 11, fontWeight: 600 }}>Password:</label>
              <input
                type="password"
                className="aqua-input"
                style={{ width: '100%' }}
                placeholder="Password"
                value={shareDraft.password}
                onChange={(e) => setShareDraft((p) => ({ ...p, password: e.target.value }))}
              />
            </div>
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
          <strong style={{ fontSize: 11.5 }}>Media Folders:</strong>
          <button
            type="button"
            className="aqua-btn"
            style={{ fontSize: 11 }}
            onClick={async () => {
              const disc = await invokeForServerScope<{
                shares: string[];
                existingMount: string | null;
                folderMap: Record<string, string>;
              }>(useRemoteRpc, 'shares:discover', {
                protocol: shareDraft.protocol,
                host: shareDraft.host,
                username: shareDraft.username,
                password: shareDraft.password,
              });
              const nextBase =
                disc.shares.length > 0
                  ? disc.shares[0].startsWith('/')
                    ? disc.shares[0]
                    : `/${disc.shares[0]}`
                  : shareDraft.base_path;
              const detected =
                Object.keys(disc.folderMap || {}).length > 0
                  ? disc.folderMap
                  : await invokeForServerScope<Record<string, string>>(
                      useRemoteRpc,
                      'shares:autoDetect',
                      disc.existingMount || serverHostForm.nfsSharePath || nextBase
                    );
              setShareDraft((p) => ({
                ...p,
                base_path: nextBase,
                folder_map: { ...p.folder_map, ...detected },
              }));
              setStatusBanner(
                disc.shares.length > 0
                  ? `Detected share ${nextBase} on ${shareDraft.host}.`
                  : 'Detected media folders.'
              );
            }}
          >
            Auto-Detect Folders
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, marginBottom: 12 }}>
          {[
            { k: 'music', label: 'Music Subfolder' },
            { k: 'movies', label: 'Movies Subfolder' },
            { k: 'tvShows', label: 'TV Shows Subfolder' },
            { k: 'musicVideos', label: 'Music Videos' },
            { k: 'books', label: 'Books (eBooks)' },
            { k: 'audiobooks', label: 'Audiobooks' },
            { k: 'photos', label: 'Photos / Immich' },
            { k: 'transcodeCache', label: '360p Cache' },
          ].map((f) => (
            <div key={f.k}>
              <label style={{ display: 'block', fontSize: 10.5, fontWeight: 600 }}>{f.label}:</label>
              <input
                className="aqua-input"
                style={{ width: '100%' }}
                value={shareDraft.folder_map[f.k] || ''}
                onChange={(e) =>
                  setShareDraft((p) => ({
                    ...p,
                    folder_map: { ...p.folder_map, [f.k]: e.target.value },
                  }))
                }
              />
            </div>
          ))}
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 600 }}>
            <input
              type="checkbox"
              checked={shareDraft.auto_connect}
              onChange={(e) => setShareDraft((p) => ({ ...p, auto_connect: e.target.checked }))}
            />
            Auto-Connect &amp; Mount Share on Launch
          </label>
          <button
            type="button"
            className="aqua-btn primary"
            onClick={async () => {
              const saved = await invokeForServerScope<NetworkShareRow>(
                useRemoteRpc,
                'shares:save',
                shareDraft
              );
              const mRes = await invokeForServerScope<{ ok: boolean; message: string }>(
                useRemoteRpc,
                'shares:mount',
                saved.id
              );
              setStatusBanner(mRes.message);
              await loadShares(useRemoteRpc);
              const fresh = await invokeForServerScope<AppSettings>(useRemoteRpc, 'settings:get');
              if (useRemoteRpc) setRemoteServerForm(fresh);
              else {
                setForm(fresh);
                onSaved(fresh);
              }
            }}
          >
            Save &amp; Mount Share
          </button>
        </div>
      </div>

      <div className="aqua-group-box">
        <strong style={{ display: 'block', marginBottom: 8 }}>Configured Network Shares</strong>
        {shares.length === 0 ? (
          <div style={{ fontSize: 11.5, color: '#64748b' }}>No network shares configured.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {shares.map((sh) => (
              <div
                key={sh.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '8px 10px',
                  background: '#ffffff',
                  border: '1px solid #cbd5e1',
                  borderRadius: 6,
                }}
              >
                <div>
                  <strong>
                    {sh.name} ({sh.protocol.toUpperCase()})
                  </strong>{' '}
                  <span style={{ fontSize: 11, color: '#475569' }}>
                    {sh.host}:{sh.base_path} → <code>{sh.mount_point}</code>
                  </span>
                  <div style={{ fontSize: 10.5, color: sh.is_mounted ? '#15803d' : '#64748b', fontWeight: 600 }}>
                    {sh.is_mounted ? '● Mounted & Mapped' : '○ Unmounted'}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="aqua-btn"
                    onClick={async () => {
                      const res = await invokeForServerScope<{ ok: boolean; message: string }>(
                        useRemoteRpc,
                        sh.is_mounted ? 'shares:unmount' : 'shares:mount',
                        sh.id
                      );
                      setStatusBanner(res.message);
                      await loadShares(useRemoteRpc);
                    }}
                  >
                    {sh.is_mounted ? 'Unmount' : 'Mount'}
                  </button>
                  <button
                    type="button"
                    className="aqua-btn"
                    onClick={async () => {
                      await invokeForServerScope(useRemoteRpc, 'shares:delete', sh.id);
                      await loadShares(useRemoteRpc);
                    }}
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  const renderBinariesCard = (
    cfg: AppSettings,
    onChangeField: <K extends keyof AppSettings>(key: K, val: AppSettings[K]) => void,
    scope: 'local' | 'serverHost',
    useRemoteRpc: boolean
  ) => {
    const transcoderOn = cfg.transcoderEnabled !== false;
    const showHandbrake = Boolean(binaryStatus?.handbrake?.present);
    const binaryRows = [
      { key: 'ffmpegBinaryPath' as const, label: 'FFmpeg Binary Path:' },
      { key: 'ffprobeBinaryPath' as const, label: 'FFprobe Binary Path:' },
      ...(showHandbrake
        ? [{ key: 'handbrakeBinaryPath' as const, label: 'HandBrakeCLI Binary Path (Optional):' }]
        : []),
    ];

    return (
    <div className="aqua-group-box">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            role="switch"
            aria-checked={transcoderOn}
            aria-label="Toggle Transcoder"
            className={`aqua-pill-switch ${transcoderOn ? 'on' : ''}`}
            onClick={() => {
              const next = !transcoderOn;
              onChangeField('transcoderEnabled', next);
              void invokeForServerScope(useRemoteRpc, 'settings:save', {
                transcoderEnabled: next,
              }).catch(() => {});
            }}
          >
            <span className="aqua-pill-switch-thumb" />
          </button>
          <strong>Transcoder Binaries (FFmpeg &amp; FFprobe{showHandbrake ? ' & HandBrakeCLI' : ''})</strong>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <select
            className="aqua-input"
            value={cfg.transcoderUpdateSchedule || 'weekly'}
            onChange={(e) => onChangeField('transcoderUpdateSchedule', e.target.value as any)}
            title="Startup Transcoder Binary Update Schedule"
          >
            <option value="off">Auto-Check: Off</option>
            <option value="daily">Auto-Check: Daily</option>
            <option value="weekly">Auto-Check: Weekly</option>
          </select>
          <button type="button" className="aqua-btn" onClick={() => void runTest('binaries', useRemoteRpc)}>
            <Activity size={13} /> Test
          </button>
          <button
            type="button"
            className="aqua-btn"
            disabled={checkingBinaries}
            onClick={async () => {
              setCheckingBinaries(true);
              setStatusBanner('Checking transcoder binary updates...');
              try {
                const res = await invokeForServerScope<any>(useRemoteRpc, 'transcoder:checkUpdates');
                setBinaryStatus(res);
                onChangeField('lastTranscoderUpdateCheckAt', Date.now());
                setStatusBanner('Transcoder update check complete.');
              } catch (err) {
                setStatusBanner(`Binary check failed: ${String(err)}`);
              } finally {
                setCheckingBinaries(false);
              }
            }}
          >
            {checkingBinaries ? 'Checking...' : 'Check Now'}
          </button>
          <button
            type="button"
            className="aqua-btn primary"
            disabled={checkingBinaries}
            onClick={async () => {
              setCheckingBinaries(true);
              setStatusBanner('Checking / updating FFmpeg & HandBrakeCLI...');
              try {
                const res = await invokeForServerScope<any>(
                  useRemoteRpc,
                  'transcoder:checkUpdateBinaries',
                  { forceDownload: true, autoDownload: true }
                );
                setBinaryStatus(res);
                onChangeField('lastTranscoderUpdateCheckAt', Date.now());
                setStatusBanner('Transcoder binaries checked & updated.');
              } catch (err) {
                setStatusBanner(`Binary check failed: ${String(err)}`);
              } finally {
                setCheckingBinaries(false);
              }
            }}
          >
            {checkingBinaries ? 'Downloading...' : 'Force Re-Download'}
          </button>
        </div>
      </div>

      {!transcoderOn && (
        <div className="aqua-banner warn" style={{ marginBottom: 10 }}>
          {scope === 'serverHost'
            ? 'Disabling the Transcoder turns off on-the-fly bitrate transcoding, server-side audio transcode caching, and server-side video conversion for devices. Direct lossless/MP3 streaming continues normally.'
            : 'Disabling the Transcoder turns off local audio transcoding for SSD pre-caching and on-the-fly audio/video conversion when syncing to ePod/MP3 devices. Direct local playback and copy-only device sync continue normally.'}
        </div>
      )}

      <div className={transcoderOn ? '' : 'aqua-section-dimmed'}>
        {binaryRows.map((row) => (
          <div key={row.key} style={{ marginBottom: 8 }}>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
              {row.label}
            </label>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                className="aqua-input"
                style={{ flex: 1 }}
                value={cfg[row.key] || ''}
                onChange={(e) => onChangeField(row.key, e.target.value)}
              />
              {!useRemoteRpc && (
                <button
                  type="button"
                  className="aqua-btn"
                  onClick={() => void browseFile(row.key, `Select ${row.label}`, scope)}
                >
                  Browse...
                </button>
              )}
            </div>
          </div>
        ))}

        <div style={{ fontSize: 11, color: '#334155', display: 'flex', flexDirection: 'column', gap: 3, marginTop: 8 }}>
          <div>
            <strong>FFmpeg:</strong>{' '}
            {binaryStatus?.ffmpeg?.present
              ? `${binaryStatus.ffmpeg.version || 'Installed'} (${binaryStatus.ffmpeg.path})`
              : 'Not found — click Check Now to auto-install'}
          </div>
          <div>
            <strong>FFprobe:</strong>{' '}
            {binaryStatus?.ffprobe?.present
              ? `${binaryStatus.ffprobe.version || 'Installed'} (${binaryStatus.ffprobe.path})`
              : 'Not found — click Check Now to auto-install'}
          </div>
          {showHandbrake && (
            <div>
              <strong>HandBrakeCLI:</strong>{' '}
              {binaryStatus?.handbrake?.present
                ? `${binaryStatus.handbrake.version || 'Installed'} (${binaryStatus.handbrake.path})`
                : 'Not found — optional fallback'}
            </div>
          )}
          <div style={{ color: '#64748b' }}>
            <strong>Last Check:</strong>{' '}
            {cfg.lastTranscoderUpdateCheckAt ? new Date(cfg.lastTranscoderUpdateCheckAt).toLocaleString() : 'Never'}
          </div>
        </div>
        {renderTestBadge('binaries')}
      </div>
    </div>
    );
  };

  const renderSonicCard = (useRemoteRpc: boolean) => {
    const activeCfg = useRemoteRpc ? serverHostForm : form;
    const sonicOn = activeCfg.sonicEnabled !== false;
    const totalCpus = sonicStats?.totalCpus || 2;
    const maxWorkers = sonicStats?.maxWorkers || Math.max(1, totalCpus - 1);
    const rawWorkers = activeCfg.sonicWorkerCount ?? sonicStats?.workerLimit ?? Math.min(2, maxWorkers);
    const workerLimit = Math.max(0, Math.min(maxWorkers, Math.round(rawWorkers)));
    const isRunning = Boolean(sonicStats?.running || runningSonic);
    const activeTracks = sonicStats?.activeTracks || [];
    const progressPct =
      sonicStats && sonicStats.totalTracks > 0
        ? Math.min(
            100,
            Math.round(((sonicStats.analyzedTracks + (sonicStats.failedTracks || 0)) / sonicStats.totalTracks) * 100)
          )
        : 0;

    return (
      <div className="aqua-group-box">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              role="switch"
              aria-checked={sonicOn}
              aria-label="Toggle Sonic DNA"
              className={`aqua-pill-switch ${sonicOn ? 'on' : ''}`}
              onClick={() => {
                const next = !sonicOn;
                if (useRemoteRpc) updateServerHostField('sonicEnabled', next);
                else updateField('sonicEnabled', next);
                void invokeForServerScope(useRemoteRpc, 'settings:save', {
                  sonicEnabled: next,
                }).catch(() => {});
                if (next && workerLimit >= 1) {
                  void invokeForServerScope(useRemoteRpc, 'indexer:analyzeSonic', {
                    continuous: true,
                    workerCount: workerLimit,
                  }).catch(() => {});
                }
              }}
            >
              <span className="aqua-pill-switch-thumb" />
            </button>
            <span className={`status-dot ${sonicOn && sonicStats?.binaryAvailable ? 'green' : 'gray'}`} />
            <strong>Background Sonic Analyzer (bliss-rs / Sonic DNA)</strong>
          </div>
          <span style={{ fontSize: 10.5, color: '#64748b' }}>
            {!sonicOn
              ? 'Disabled'
              : workerLimit <= 0
              ? 'Paused (0 workers)'
              : isRunning
              ? 'Running automatically'
              : 'Auto-runs on boot & scan'}
          </span>
        </div>

        {!sonicOn && (
          <div className="aqua-banner warn" style={{ marginBottom: 10 }}>
            {useRemoteRpc || isServerContext
              ? 'Disabling Sonic DNA pauses server-side acoustic vector indexing and disables acoustic similarity matching across eGenius and OpenSubsonic clients.'
              : 'Disabling Sonic DNA pauses local acoustic vector indexing and disables acoustic similarity matching in eGenius.'}
          </div>
        )}

        <div className={sonicOn ? '' : 'aqua-section-dimmed'}>

        {/* Worker Concurrency Slider (0 to CPU Cores - 1) */}
        <div
          style={{
            marginBottom: 10,
            padding: '8px 10px',
            borderRadius: 6,
            background: 'rgba(255,255,255,0.6)',
            border: '1px solid #c3ccd9',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
            <span style={{ fontSize: 11, fontWeight: 700, color: '#1e293b' }}>
              Worker Concurrency (CPU Cores - 1 Max):
            </span>
            <span className="aqua-dev-badge">
              {workerLimit === 0
                ? '0 Workers (Paused / Off)'
                : `${workerLimit} Worker${workerLimit === 1 ? '' : 's'} (max ${maxWorkers} of ${totalCpus} cores)`}
            </span>
          </div>
          <input
            type="range"
            className="aqua-slider"
            min={0}
            max={maxWorkers}
            step={1}
            value={workerLimit}
            onChange={(e) => {
              const nextWorkers = Number(e.target.value);
              if (useRemoteRpc) updateServerHostField('sonicWorkerCount', nextWorkers);
              else updateField('sonicWorkerCount', nextWorkers);
              setSonicStats((prev) => (prev ? { ...prev, workerLimit: nextWorkers } : prev));
              void invokeForServerScope(useRemoteRpc, 'settings:save', {
                sonicWorkerCount: nextWorkers,
              }).catch(() => {});
            }}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, color: '#64748b', marginTop: 3 }}>
            <span>0 (Off)</span>
            {maxWorkers > 2 && <span>{Math.ceil(maxWorkers / 2)} Workers</span>}
            <span>{maxWorkers} (Cores - 1)</span>
          </div>
        </div>

        {sonicStats ? (
          <>
            <div style={{ fontSize: 11, color: '#334155', marginBottom: 6 }}>
              <strong>Binary:</strong>{' '}
              {sonicStats.binaryAvailable ? (
                <code style={{ fontSize: 10.5 }}>{sonicStats.binaryPath || 'rtunes-sonic'}</code>
              ) : (
                <span style={{ color: '#64748b' }}>
                  rtunes-sonic not detected on host (library scans skip gracefully)
                </span>
              )}
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: '#334155', marginBottom: 4, gap: 8, flexWrap: 'wrap' }}>
              <span>
                Analyzed: <strong>{sonicStats.analyzedTracks.toLocaleString()}</strong> /{' '}
                {sonicStats.totalTracks.toLocaleString()} tracks ({sonicStats.pendingTracks.toLocaleString()} pending
                {sonicStats.failedTracks ? `, ${sonicStats.failedTracks.toLocaleString()} skipped` : ''})
              </span>
              <span>
                CSLS Indexed: <strong>{sonicStats.cslsComputedTracks.toLocaleString()}</strong>
              </span>
            </div>
            <div className="aqua-progress-track">
              <div className="aqua-progress-fill" style={{ width: `${progressPct}%` }} />
            </div>

            {/* iTunes 9 Recessed Live Activity Tray */}
            <div className="aqua-activity-tray">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 10.5, fontWeight: 700, color: '#334155' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <span className={`status-dot ${isRunning ? 'green' : 'gray'}`} />
                  {isRunning
                    ? `Currently Analyzing (${activeTracks.length || sonicStats.activeWorkers} active worker${(activeTracks.length || sonicStats.activeWorkers) === 1 ? '' : 's'})`
                    : sonicStats.pendingTracks > 0
                    ? 'Background Analyzer Idle'
                    : 'All Reachable Library Tracks Analyzed'}
                </span>
                {isRunning && typeof sonicStats.tracksPerMin === 'number' && (
                  <span style={{ fontFamily: 'var(--font-mono)', color: '#1d4ed8' }}>
                    {sonicStats.tracksPerMin.toFixed(1)} tracks/min
                  </span>
                )}
              </div>

              {isRunning && activeTracks.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {activeTracks.map((tr) => (
                    <div key={`${tr.workerId}-${tr.trackId}`} className="aqua-activity-row">
                      <span className="aqua-worker-badge">W{tr.workerId}</span>
                      <span
                        style={{
                          fontWeight: 700,
                          color: '#0f172a',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          maxWidth: '48%',
                        }}
                        title={`${tr.title} — ${tr.artist} (${tr.album})`}
                      >
                        {tr.title}
                      </span>
                      <span
                        style={{
                          color: '#475569',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          flex: 1,
                        }}
                      >
                        — {tr.artist}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 10.5, color: '#64748b', fontStyle: 'italic' }}>
                  {isRunning
                    ? 'Preparing next audio tracks for bliss-rs analysis...'
                    : sonicStats.pendingTracks > 0
                    ? workerLimit <= 0
                      ? 'Worker concurrency is 0 (Off) — raise slider above 0 to enable background analysis.'
                      : `Click "Run Sonic Analysis" to stream through remaining pending tracks with ${workerLimit} worker${workerLimit === 1 ? '' : 's'}.`
                    : 'Sonic DNA & CSLS hubness vectors are up to date.'}
                </div>
              )}
            </div>
          </>
        ) : (
          <div style={{ fontSize: 11, color: '#64748b' }}>Loading Sonic analyzer status...</div>
        )}
        </div>
      </div>
    );
  };

  return (
    <div className="aqua-modal-backdrop" onClick={onClose}>
      <div
        className="aqua-window"
        style={{ width: 900, maxWidth: '96vw' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="aqua-window-titlebar">
          <span>RetroTunes Preferences</span>
          <button className="aqua-btn" onClick={onClose} style={{ padding: '1px 6px' }}>
            <X size={13} />
          </button>
        </div>

        {/* Single-Row Snow Leopard Icon Toolbar */}
        <div className="prefs-toolbar">
          {visibleTabs.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`prefs-tab-btn ${tab === item.id ? 'active' : ''}`}
              onClick={() => setTab(item.id)}
            >
              {renderTabIcon(item.id)}
              <span>{item.label}</span>
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="aqua-window-body">
          {/* =================================================================
              TAB 1: GENERAL
             ================================================================= */}
          {tab === 'general' && (
            <>
              {!isDockerMode && !isServerRole && (
                <div className="aqua-group-box">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                    <strong>Application Profile &amp; Source</strong>
                    {isProfileLocked ? (
                      <span className="aqua-dev-badge">
                        Locked by {runtimeInfo?.lockReason === 'docker' ? 'Docker Container' : 'CLI Flag'} ({effectiveAppMode})
                      </span>
                    ) : (
                      <span style={{ fontSize: 11, color: '#475569' }}>Desktop GUI Profile</span>
                    )}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: isClientRole ? '1fr 1fr' : '1fr', gap: 10 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
                        Application Profile:
                      </label>
                      <select
                        className="aqua-input"
                        style={{ width: '100%' }}
                        disabled={isProfileLocked}
                        value={effectiveAppMode}
                        onChange={(e) => updateField('appMode', e.target.value as AppProfile)}
                      >
                        {isProfileLocked ? (
                          <option value={effectiveAppMode}>
                            {effectiveAppMode === 'headless-client'
                              ? 'Headless Client (Local HTTP Client Web UI)'
                              : effectiveAppMode}
                          </option>
                        ) : (
                          <>
                            <option value="client">Client Mode (Standalone Player or Remote Client)</option>
                            <option value="headless-client">Headless Client Mode (Background Daemon + Web UI)</option>
                            <option value="desktop-server">Desktop Server Mode (GUI + LAN Server Host)</option>
                            <option value="headless-server">Headless Server Mode (Authoritative Server + Web UI)</option>
                          </>
                        )}
                      </select>
                    </div>
                    {isClientRole && (
                      <div>
                        <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
                          Library Source:
                        </label>
                        <select
                          className="aqua-input"
                          style={{ width: '100%' }}
                          value={form.clientSource || 'local'}
                          onChange={(e) => updateField('clientSource', e.target.value as 'local' | 'remote')}
                        >
                          <option value="local">Local Library (Direct Disk / Mounted NAS Shares)</option>
                          <option value="remote">Remote rTunes-Server (LAN / HTTPS Companion)</option>
                        </select>
                      </div>
                    )}
                  </div>

                  {effectiveAppMode === 'headless-client' && (
                    <div className="aqua-banner" style={{ marginTop: 10 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 600 }}>Default Browser on Launch:</span>
                        <select
                          className="aqua-input"
                          value={form.headlessAutoOpenBrowser ? 'auto-open' : 'do-not-open'}
                          onChange={(e) =>
                            updateField('headlessAutoOpenBrowser', e.target.value === 'auto-open')
                          }
                        >
                          <option value="do-not-open">Do Not Open Automatically</option>
                          <option value="auto-open">Auto-Open Default Web Browser</option>
                        </select>
                      </div>
                      <button
                        type="button"
                        className="aqua-btn primary"
                        onClick={async () => {
                          await invokeRpc('settings:save', sanitizeFormForSave(form));
                          const res = await invokeRpc<{ ok: boolean; url: string }>('system:openWebUi');
                          setStatusBanner(`Web UI active at ${res.url}`);
                        }}
                      >
                        Launch Web UI Now
                      </button>
                    </div>
                  )}
                </div>
              )}

              <div className="aqua-group-box" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div>
                  <strong style={{ display: 'block', marginBottom: 6 }}>UI &amp; Display Scaling</strong>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
                    Window Zoom / UI Scale (Desktop App):
                  </label>
                  <select
                    className="aqua-input"
                    style={{ width: '100%' }}
                    value={String(form.uiScale ?? 1)}
                    onChange={(e) => updateField('uiScale', Number(e.target.value))}
                  >
                    <option value="0.85">85% (Compact)</option>
                    <option value="1">100% (Default)</option>
                    <option value="1.15">115% (Comfortable)</option>
                    <option value="1.25">125% (Large)</option>
                    <option value="1.5">150% (Extra Large)</option>
                  </select>
                </div>

                <div>
                  <strong style={{ display: 'block', marginBottom: 6 }}>LCD Display Click Behavior</strong>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
                    When clicking the Artist name in the top LCD display:
                  </label>
                  <select
                    className="aqua-input"
                    style={{ width: '100%' }}
                    value={form.lcdArtistClickBehavior || 'jump'}
                    onChange={(e) =>
                      updateField('lcdArtistClickBehavior', e.target.value as 'jump' | 'filter')
                    }
                  >
                    <option value="jump">Jump to Artist&apos;s First Song in Library (Default)</option>
                    <option value="filter">Auto-Filter Library View to Artist</option>
                  </select>
                </div>
              </div>

              <div className="aqua-group-box">
                <strong style={{ display: 'block', marginBottom: 4 }}>Feedback &amp; Rating Rules</strong>
                <p style={{ margin: '0 0 10px', fontSize: 11, color: '#475569' }}>
                  Optional coupling between 3-state feedback (♥ Loved / Neutral / ⊘ Disliked) and star ratings. All rules default to Off.
                </p>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                      When I Love a track, set unrated star rating to:
                    </label>
                    <select
                      className="aqua-input"
                      style={{ width: '100%' }}
                      value={form.autoStarOnLove == null ? '' : String(form.autoStarOnLove)}
                      onChange={(e) =>
                        updateField('autoStarOnLove', e.target.value === '' ? null : Number(e.target.value))
                      }
                    >
                      <option value="">Off</option>
                      <option value="3.5">3.5★</option>
                      <option value="4">4.0★</option>
                      <option value="4.5">4.5★</option>
                      <option value="5">5.0★</option>
                    </select>
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                      When I Dislike a track, set star rating to:
                    </label>
                    <select
                      className="aqua-input"
                      style={{ width: '100%' }}
                      value={form.autoStarOnDislike == null ? '' : String(form.autoStarOnDislike)}
                      onChange={(e) =>
                        updateField('autoStarOnDislike', e.target.value === '' ? null : Number(e.target.value))
                      }
                    >
                      <option value="">Off</option>
                      <option value="1">1.0★</option>
                      <option value="1.5">1.5★</option>
                      <option value="2">2.0★</option>
                    </select>
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                      Auto-Love tracks rated at least:
                    </label>
                    <select
                      className="aqua-input"
                      style={{ width: '100%' }}
                      value={form.autoLoveOnStarMin == null ? '' : String(form.autoLoveOnStarMin)}
                      onChange={(e) =>
                        updateField('autoLoveOnStarMin', e.target.value === '' ? null : Number(e.target.value))
                      }
                    >
                      <option value="">Off</option>
                      <option value="4">4.0★</option>
                      <option value="4.5">4.5★</option>
                      <option value="5">5.0★</option>
                    </select>
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                      Auto-Dislike tracks rated at most:
                    </label>
                    <select
                      className="aqua-input"
                      style={{ width: '100%' }}
                      value={form.autoDislikeOnStarMax == null ? '' : String(form.autoDislikeOnStarMax)}
                      onChange={(e) =>
                        updateField('autoDislikeOnStarMax', e.target.value === '' ? null : Number(e.target.value))
                      }
                    >
                      <option value="">Off</option>
                      <option value="1">1.0★</option>
                      <option value="1.5">1.5★</option>
                      <option value="2">2.0★</option>
                    </select>
                  </div>
                </div>
              </div>

              {(() => {
                const profileKey =
                  columnEditorProfile === 'egenius'
                    ? 'egeniusPlaylistColumnsJson'
                    : columnEditorProfile === 'playlist'
                    ? 'playlistColumnsJson'
                    : 'tableColumnsJson';
                const defaults =
                  columnEditorProfile === 'egenius'
                    ? DEFAULT_EGENIUS_COLUMNS
                    : columnEditorProfile === 'playlist'
                    ? DEFAULT_PLAYLIST_COLUMNS
                    : DEFAULT_LIBRARY_COLUMNS;
                const cols: TableColumnConfig[] = mergeTableColumnsProfile(form[profileKey], defaults);
                const updateProfileCols = (nextCols: TableColumnConfig[]) => {
                  setForm((prev) => ({
                    ...prev,
                    [profileKey]: JSON.stringify(nextCols),
                  }));
                };
                return (
                  <div className="aqua-group-box">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
                      <div>
                        <strong>Default Table Columns</strong>
                        <div style={{ fontSize: 11, color: '#475569' }}>
                          Customize default visible columns independently for Library, Standard/Smart Playlists, and eGenius Playlists.
                        </div>
                      </div>
                      <button
                        type="button"
                        className="aqua-btn"
                        style={{ fontSize: 11, padding: '2px 8px' }}
                        onClick={() => updateProfileCols(defaults.map((c) => ({ ...c })))}
                      >
                        Reset Profile Defaults
                      </button>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                      <div className="segmented-group">
                        <button
                          type="button"
                          className={`segmented-btn ${columnEditorProfile === 'library' ? 'active' : ''}`}
                          onClick={() => setColumnEditorProfile('library')}
                        >
                          Library
                        </button>
                        <button
                          type="button"
                          className={`segmented-btn ${columnEditorProfile === 'playlist' ? 'active' : ''}`}
                          onClick={() => setColumnEditorProfile('playlist')}
                        >
                          Playlists
                        </button>
                        <button
                          type="button"
                          className={`segmented-btn ${columnEditorProfile === 'egenius' ? 'active' : ''}`}
                          onClick={() => setColumnEditorProfile('egenius')}
                        >
                          eGenius Playlists
                        </button>
                      </div>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(145px, 1fr))', gap: 6 }}>
                      {cols.map((col) => (
                        <label
                          key={col.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            fontSize: 11.5,
                            padding: '4px 8px',
                            background: '#ffffff',
                            border: '1px solid #cbd5e1',
                            borderRadius: 5,
                            cursor: 'pointer',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={col.visible}
                            onChange={(e) => {
                              const next = cols.map((c) =>
                                c.id === col.id ? { ...c, visible: e.target.checked } : c
                              );
                              updateProfileCols(next);
                            }}
                          />
                          <span style={{ fontWeight: 600, color: '#1e293b' }}>{col.label}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                );
              })()}

              <div className="aqua-group-box">
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 8,
                    marginBottom: 8,
                  }}
                >
                  <div>
                    <strong>Smart Playlist Filter &amp; Sort Fields</strong>
                    <div style={{ fontSize: 11, color: '#475569' }}>
                      Choose which introspected database fields appear in Smart Playlist Filter and Sort By dropdowns
                      {smartFieldsScope === 'user'
                        ? ' (saved per-user on server).'
                        : smartFieldsScope === 'local'
                        ? ' (saved locally on this host).'
                        : ' (using default field set).'}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <input
                      type="text"
                      className="aqua-input"
                      style={{ width: 150, fontSize: 11 }}
                      placeholder="Filter DB fields..."
                      value={smartFieldFilter}
                      onChange={(e) => setSmartFieldFilter(e.target.value)}
                    />
                    <button
                      type="button"
                      className="aqua-btn"
                      style={{ fontSize: 11, padding: '2px 8px' }}
                      disabled={callerMe?.isGuest || smartSchemaFields.length === 0}
                      onClick={() => {
                        setSmartVisibleFields(smartSchemaFields.map((f) => f.name));
                        setSmartFieldsDirty(true);
                      }}
                    >
                      Select All
                    </button>
                    <button
                      type="button"
                      className="aqua-btn"
                      style={{ fontSize: 11, padding: '2px 8px' }}
                      disabled={callerMe?.isGuest || smartFieldsSaving}
                      onClick={async () => {
                        const ok = await persistSmartPlaylistFieldPrefs(null);
                        if (ok) {
                          setStatusBanner('Reset Smart Playlist fields to defaults.');
                        }
                      }}
                    >
                      Reset Defaults
                    </button>
                    <button
                      type="button"
                      className="aqua-btn primary"
                      style={{ fontSize: 11, padding: '2px 8px' }}
                      disabled={callerMe?.isGuest || smartFieldsSaving || !smartFieldsDirty}
                      onClick={async () => {
                        const ok = await persistSmartPlaylistFieldPrefs(smartVisibleFields);
                        if (ok) {
                          setStatusBanner(
                            `Saved ${smartVisibleFields.length} visible Smart Playlist fields.`
                          );
                        }
                      }}
                    >
                      {smartFieldsSaving ? 'Saving...' : 'Save Fields'}
                    </button>
                  </div>
                </div>

                {callerMe?.isGuest && (
                  <div className="aqua-banner info" style={{ marginBottom: 8 }}>
                    Sign in to customize and persist your personal Smart Playlist field visibility preferences.
                  </div>
                )}

                {smartSchemaFields.length === 0 ? (
                  <div style={{ fontSize: 11, color: '#64748b' }}>
                    Loading track database schema...
                  </div>
                ) : (
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))',
                      gap: 6,
                      maxHeight: 220,
                      overflowY: 'auto',
                      padding: 2,
                    }}
                  >
                    {smartSchemaFields
                      .filter((f) => {
                        const q = smartFieldFilter.trim().toLowerCase();
                        if (!q) return true;
                        return (
                          f.label.toLowerCase().includes(q) ||
                          f.name.toLowerCase().includes(q) ||
                          f.dataType.toLowerCase().includes(q)
                        );
                      })
                      .map((field) => {
                        const checked = smartVisibleFields.includes(field.name);
                        return (
                          <label
                            key={field.name}
                            title={`Column: ${field.name} (${field.sqliteType} → ${field.dataType})`}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 6,
                              fontSize: 11,
                              padding: '4px 8px',
                              background: '#ffffff',
                              border: '1px solid #cbd5e1',
                              borderRadius: 5,
                              cursor: callerMe?.isGuest ? 'not-allowed' : 'pointer',
                              opacity: callerMe?.isGuest ? 0.65 : 1,
                            }}
                          >
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 6,
                                overflow: 'hidden',
                              }}
                            >
                              <input
                                type="checkbox"
                                disabled={Boolean(callerMe?.isGuest)}
                                checked={checked}
                                onChange={(e) => {
                                  const isChecked = e.target.checked;
                                  setSmartVisibleFields((prev) => {
                                    if (isChecked) {
                                      return prev.includes(field.name)
                                        ? prev
                                        : [...prev, field.name];
                                    }
                                    const next = prev.filter((n) => n !== field.name);
                                    return next.length > 0 ? next : prev;
                                  });
                                  setSmartFieldsDirty(true);
                                }}
                              />
                              <span
                                style={{
                                  fontWeight: 600,
                                  color: '#1e293b',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {field.label}
                              </span>
                            </span>
                            <span
                              style={{
                                fontSize: 9.5,
                                color: '#64748b',
                                fontFamily: 'var(--font-mono)',
                                flexShrink: 0,
                              }}
                            >
                              {field.dataType}
                            </span>
                          </label>
                        );
                      })}
                  </div>
                )}
              </div>
            </>
          )}

          {/* =================================================================
              TAB 2: ACCOUNT
             ================================================================= */}
          {tab === 'account' && (
            <>
              {isRemoteClient && (
                <div className="aqua-group-box">
                  <strong style={{ display: 'block', marginBottom: 8 }}>
                    Remote rTunes-Server Connection
                  </strong>
                  <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                    <input
                      className="aqua-input"
                      style={{ flex: 1 }}
                      placeholder="http://192.168.1.20:3000 or https://rtunes.yourdomain.com"
                      value={form.dockerServerUrl || ''}
                      onChange={(e) => updateField('dockerServerUrl', e.target.value)}
                    />
                    <button
                      type="button"
                      className="aqua-btn primary"
                      disabled={remoteProbe.loading}
                      onClick={() => void handleProbeRemoteServer()}
                    >
                      {remoteProbe.loading ? 'Detecting...' : 'Detect Server'}
                    </button>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <button
                      type="button"
                      className="aqua-btn"
                      disabled={remoteSyncBusy}
                      onClick={() => void handleTriggerRemoteSync(false)}
                    >
                      {remoteSyncBusy ? 'Syncing...' : 'Sync Library Now'}
                    </button>
                    <button
                      type="button"
                      className="aqua-btn"
                      disabled={remoteSyncBusy}
                      onClick={() => void handleTriggerRemoteSync(true)}
                    >
                      Force Full Re-Sync
                    </button>
                    {remoteProbe.info?.needsSetup && onRequestServerSetup && (
                      <button
                        type="button"
                        className="aqua-btn primary"
                        onClick={() =>
                          onRequestServerSetup(normalizeServerUrl(form.dockerServerUrl) || undefined)
                        }
                      >
                        Create Master Account...
                      </button>
                    )}
                    {onRequestSignIn && (
                      <button
                        type="button"
                        className="aqua-btn primary"
                        onClick={() =>
                          onRequestSignIn(
                            normalizeServerUrl(form.dockerServerUrl) ||
                              getConfiguredRemoteServerUrl() ||
                              undefined,
                            remoteProbe.info
                          )
                        }
                      >
                        {callerMe && !callerMe.isGuest && callerMe.authSource !== 'local-owner'
                          ? 'Switch Account...'
                          : 'Sign In with Account...'}
                      </button>
                    )}
                  </div>
                  {remoteProbe.error && (
                    <div className="aqua-banner danger" style={{ marginTop: 8 }}>
                      Probe error: {remoteProbe.error}
                    </div>
                  )}
                  {remoteProbe.info && (
                    <div className="aqua-banner info" style={{ marginTop: 8 }}>
                      <span>
                        Detected: <strong>{remoteProbe.info.serverName}</strong> ({remoteProbe.info.appMode}) •{' '}
                        {remoteProbe.info.needsSetup
                          ? 'Needs initial master setup'
                          : !remoteProbe.info.authGateEnabled || remoteProbe.info.authMode === 'standalone'
                          ? 'Open access'
                          : remoteProbe.info.authMode}
                      </span>
                    </div>
                  )}
                  {remoteProbe.info?.authGateEnabled && remoteProbe.info.authMode === 'local-pin' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
                      <input
                        type="password"
                        className="aqua-input"
                        style={{ flex: 1 }}
                        placeholder="Enter server access PIN..."
                        value={remotePinInput}
                        onChange={(e) => setRemotePinInput(e.target.value)}
                      />
                      <button
                        type="button"
                        className="aqua-btn primary"
                        onClick={async () => {
                          setRemotePinStatus(null);
                          const res = await loginWithPin(
                            remotePinInput,
                            normalizeServerUrl(form.dockerServerUrl)
                          );
                          if (!res.ok || !res.token) {
                            setRemotePinStatus(res.error || 'PIN unlock failed.');
                            return;
                          }
                          setRemotePinInput('');
                          setRemotePinStatus('PIN verified — bearer token stored.');
                          onProfileUpdated?.();
                        }}
                      >
                        Unlock
                      </button>
                    </div>
                  )}
                  {remotePinStatus && (
                    <div style={{ fontSize: 11, color: '#15803d', fontWeight: 600, marginTop: 6 }}>
                      {remotePinStatus}
                    </div>
                  )}
                </div>
              )}

              <div className="aqua-group-box">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong>My Account &amp; Profile</strong>
                    {(callerMe?.roles || []).map((r) => (
                      <span key={r} className="aqua-dev-badge">
                        {r}
                      </span>
                    ))}
                  </div>
                  {isServerContext && callerMe?.authSource !== 'local-owner' && (
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      {onRequestSignIn && (
                        <button
                          type="button"
                          className={`aqua-btn ${callerMe?.isGuest ? 'primary' : ''}`}
                          onClick={() => {
                            const url =
                              normalizeServerUrl(form.dockerServerUrl) ||
                              getConfiguredRemoteServerUrl() ||
                              undefined;
                            onRequestSignIn(url, remoteProbe.info);
                          }}
                        >
                          {callerMe?.isGuest ? 'Sign In...' : 'Switch Account...'}
                        </button>
                      )}
                      {(!callerMe?.isGuest || Boolean(getStoredAuthToken())) && (
                        <button
                          type="button"
                          className="aqua-btn"
                          style={{ color: '#991b1b' }}
                          onClick={async () => {
                            await logoutServerSession(
                              normalizeServerUrl(form.dockerServerUrl) || undefined
                            );
                            onSignedOut?.();
                            onClose();
                          }}
                        >
                          Sign Out
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {callerMe?.user ? (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10, marginBottom: 12 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                        Display Name (@{callerMe.username}):
                      </label>
                      <input
                        className="aqua-input"
                        style={{ width: '100%' }}
                        value={profileDisplayName}
                        onChange={(e) => setProfileDisplayName(e.target.value)}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                        Email:
                      </label>
                      <input
                        type="email"
                        className="aqua-input"
                        style={{ width: '100%' }}
                        value={profileEmail}
                        onChange={(e) => setProfileEmail(e.target.value)}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                        Phone:
                      </label>
                      <input
                        className="aqua-input"
                        style={{ width: '100%' }}
                        value={profilePhone}
                        onChange={(e) => setProfilePhone(e.target.value)}
                      />
                    </div>
                  </div>
                ) : (
                  <div style={{ fontSize: 11.5, color: '#475569', marginBottom: 10 }}>
                    Signed in as <strong>{callerMe?.displayName || 'Local Owner'}</strong> ({callerMe?.authSource || 'local-owner'}).
                  </div>
                )}

                {/* Per-User ListenBrainz Credentials */}
                <div style={{ paddingTop: 10, borderTop: '1px solid #d5dce6', marginBottom: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <strong style={{ fontSize: 12 }}>
                      ListenBrainz (Personal Scrobbling &amp; Two-Way Loved Feedback)
                    </strong>
                    <button
                      type="button"
                      className="aqua-btn"
                      disabled={testingPersonalLb}
                      onClick={async () => {
                        setTestingPersonalLb(true);
                        try {
                          const res = await invokeRpc<{
                            ok: boolean;
                            username?: string;
                            message: string;
                            latencyMs: number;
                          }>('uac:testMyListenBrainzToken', myListenbrainzToken);
                          setPersonalLbTestResult({
                            ok: Boolean(res.ok),
                            message: res.message,
                            latencyMs: res.latencyMs || 0,
                          });
                          if (res.ok && res.username) setMyListenbrainzUsername(res.username);
                        } catch (err) {
                          setPersonalLbTestResult({
                            ok: false,
                            message: err instanceof Error ? err.message : String(err),
                            latencyMs: 0,
                          });
                        } finally {
                          setTestingPersonalLb(false);
                        }
                      }}
                    >
                      <Activity size={13} /> {testingPersonalLb ? 'Testing...' : 'Test Token'}
                    </button>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 10 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                        Personal User Token (Saved {callerMe?.user ? 'to your profile' : `in ${credentialStoreLabel}`}):
                      </label>
                      <input
                        type="password"
                        className="aqua-input"
                        style={{ width: '100%' }}
                        placeholder={
                          hasSavedPersonalLbToken
                            ? 'Personal token saved — enter a new UUID to replace'
                            : 'UUID Token from listenbrainz.org/settings'
                        }
                        value={myListenbrainzToken}
                        onChange={(e) => setMyListenbrainzToken(e.target.value)}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                        Username:
                      </label>
                      <input
                        className="aqua-input"
                        style={{ width: '100%' }}
                        value={myListenbrainzUsername}
                        onChange={(e) => setMyListenbrainzUsername(e.target.value)}
                      />
                    </div>
                  </div>
                  {personalLbTestResult ? (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 11,
                        color: personalLbTestResult.ok ? '#15803d' : '#b91c1c',
                        marginTop: 4,
                      }}
                    >
                      <span className={`status-dot ${personalLbTestResult.ok ? 'green' : 'red'}`} />
                      <span>
                        {personalLbTestResult.message} ({personalLbTestResult.latencyMs}ms)
                      </span>
                    </div>
                  ) : (
                    <span style={{ fontSize: 11, color: '#64748b', display: 'inline-flex', alignItems: 'center', gap: 5, marginTop: 4 }}>
                      <span className={`status-dot ${hasSavedPersonalLbToken ? 'green' : 'gray'}`} />{' '}
                      {hasSavedPersonalLbToken ? 'Personal token stored (encrypted at rest)' : 'Untested'}
                    </span>
                  )}

                  <div className="aqua-banner" style={{ marginTop: 10 }}>
                    <div style={{ fontSize: 11 }}>
                      <strong>Local Play History &amp; Scrobble Queue:</strong>{' '}
                      <span style={{ fontWeight: 700, color: scrobbleQueueStats.pendingCount > 0 ? '#1d4ed8' : '#15803d' }}>
                        {scrobbleQueueStats.pendingCount}
                      </span>{' '}
                      pending • <strong>{scrobbleQueueStats.totalLogged}</strong> logged
                    </div>
                    <button
                      type="button"
                      className="aqua-btn"
                      disabled={
                        syncingScrobbles ||
                        scrobbleQueueStats.pendingCount <= 0 ||
                        (!hasSavedPersonalLbToken && !myListenbrainzToken.trim())
                      }
                      onClick={async () => {
                        setSyncingScrobbles(true);
                        try {
                          if (myListenbrainzToken.trim()) {
                            await invokeRpc('uac:updateMyProfile', {
                              listenbrainzToken: myListenbrainzToken.trim(),
                              listenbrainzUsername: myListenbrainzUsername.trim(),
                            });
                            setHasSavedPersonalLbToken(true);
                            setMyListenbrainzToken('');
                          }
                          const res = await invokeRpc<{
                            ok: boolean;
                            submitted: number;
                            remaining: number;
                            errors: string[];
                          }>('uac:syncPendingScrobbles');
                          await loadScrobbleQueueStats();
                          setStatusBanner(
                            res.ok
                              ? `Synced ${res.submitted} queued plays to ListenBrainz (${res.remaining} remaining).`
                              : `Submitted ${res.submitted} plays (${res.remaining} remaining): ${res.errors.join('; ')}`
                          );
                        } catch (err) {
                          setStatusBanner(err instanceof Error ? err.message : String(err));
                        } finally {
                          setSyncingScrobbles(false);
                        }
                      }}
                    >
                      <RefreshCw size={12} /> {syncingScrobbles ? 'Syncing...' : 'Sync Queued Plays'}
                    </button>
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: callerMe?.user ? 10 : 0 }}>
                  <button
                    type="button"
                    className="aqua-btn primary"
                    disabled={profileBusy}
                    onClick={async () => {
                      setProfileBusy(true);
                      try {
                        await invokeRpc('uac:updateMyProfile', {
                          ...(callerMe?.user
                            ? {
                                displayName: profileDisplayName.trim(),
                                email: profileEmail.trim(),
                                phone: profilePhone.trim(),
                              }
                            : {}),
                          listenbrainzUsername: myListenbrainzUsername.trim(),
                          ...(myListenbrainzToken.trim()
                            ? { listenbrainzToken: myListenbrainzToken.trim() }
                            : {}),
                        });
                        if (myListenbrainzToken.trim()) {
                          setHasSavedPersonalLbToken(true);
                          setMyListenbrainzToken('');
                        }
                        await loadScrobbleQueueStats();
                        onProfileUpdated?.();
                        setStatusBanner('Saved your account profile and personal ListenBrainz settings.');
                      } catch (err) {
                        setStatusBanner(err instanceof Error ? err.message : String(err));
                      } finally {
                        setProfileBusy(false);
                      }
                    }}
                  >
                    Save Profile &amp; ListenBrainz
                  </button>
                </div>

                {callerMe?.user && (
                  <div style={{ paddingTop: 10, borderTop: '1px solid #d5dce6' }}>
                    {callerMe.user.authentikSub ? (
                      <div style={{ fontSize: 11.5, color: '#475569' }}>
                        <strong>Password &amp; MFA:</strong> Managed externally via Authentik SSO (@{callerMe.username}).
                      </div>
                    ) : (
                      <div>
                        <strong style={{ display: 'block', fontSize: 12, marginBottom: 8 }}>Change Password</strong>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr auto', gap: 8, alignItems: 'end' }}>
                          <div>
                            <label style={{ display: 'block', fontSize: 10.5, fontWeight: 600, marginBottom: 2 }}>
                              Current Password
                            </label>
                            <input
                              type="password"
                              className="aqua-input"
                              style={{ width: '100%' }}
                              value={curPassword}
                              onChange={(e) => setCurPassword(e.target.value)}
                            />
                          </div>
                          <div>
                            <label style={{ display: 'block', fontSize: 10.5, fontWeight: 600, marginBottom: 2 }}>
                              New Password
                            </label>
                            <input
                              type="password"
                              className="aqua-input"
                              style={{ width: '100%' }}
                              value={newPassword}
                              onChange={(e) => setNewPassword(e.target.value)}
                            />
                          </div>
                          <div>
                            <label style={{ display: 'block', fontSize: 10.5, fontWeight: 600, marginBottom: 2 }}>
                              Confirm New
                            </label>
                            <input
                              type="password"
                              className="aqua-input"
                              style={{ width: '100%' }}
                              value={confirmPassword}
                              onChange={(e) => setConfirmPassword(e.target.value)}
                            />
                          </div>
                          <button
                            type="button"
                            className="aqua-btn"
                            disabled={profileBusy || !curPassword || newPassword.length < 4}
                            onClick={async () => {
                              if (newPassword !== confirmPassword) {
                                setStatusBanner('New passwords do not match.');
                                return;
                              }
                              setProfileBusy(true);
                              try {
                                await invokeRpc('uac:changeMyPassword', curPassword, newPassword);
                                setCurPassword('');
                                setNewPassword('');
                                setConfirmPassword('');
                                setStatusBanner('Password updated successfully.');
                              } catch (err) {
                                setStatusBanner(err instanceof Error ? err.message : String(err));
                              } finally {
                                setProfileBusy(false);
                              }
                            }}
                          >
                            Update Password
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {(isServerContext || isRemoteClient) && !callerMe?.isGuest && (
                <div className="aqua-group-box">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <KeyRound size={13} />
                      <strong>Connected App API Keys (OpenSubsonic / Mobile Clients)</strong>
                    </div>
                    <button
                      type="button"
                      className="aqua-btn"
                      style={{ fontSize: 10.5, padding: '2px 8px' }}
                      onClick={() => void loadMyApiKeys()}
                    >
                      <RefreshCw size={11} /> Refresh
                    </button>
                  </div>
                  <p style={{ fontSize: 11, color: '#475569', margin: '0 0 8px' }}>
                    Mint scoped <code>rtk_live_...</code> keys for Symfonium, Feishin, Tempo, or custom scripts. Keys inherit your live RBAC permissions and are shown only once at creation.
                  </p>

                  {mintedApiKeyToken && (
                    <div className="aqua-banner info" style={{ marginBottom: 10, flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
                      <div style={{ fontSize: 11, fontWeight: 700 }}>
                        Copy your new API key now — it will not be shown again:
                      </div>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <code style={{ flex: 1, fontSize: 11, padding: '4px 8px', background: '#fff', border: '1px solid #94a3b8', borderRadius: 4, userSelect: 'all', overflowX: 'auto' }}>
                          {mintedApiKeyToken}
                        </code>
                        <button
                          type="button"
                          className="aqua-btn primary"
                          onClick={() => {
                            void navigator.clipboard?.writeText(mintedApiKeyToken);
                            setStatusBanner('Copied new App API key to clipboard.');
                          }}
                        >
                          Copy
                        </button>
                        <button
                          type="button"
                          className="aqua-btn"
                          onClick={() => setMintedApiKeyToken(null)}
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  )}

                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap' }}>
                    <input
                      className="aqua-input"
                      style={{ flex: '1 1 180px' }}
                      placeholder="Client name (e.g., Symfonium Phone, Feishin)"
                      value={apiKeyLabel}
                      onChange={(e) => setApiKeyLabel(e.target.value)}
                    />
                    <button
                      type="button"
                      className="aqua-btn primary"
                      disabled={apiKeyBusy || !apiKeyLabel.trim()}
                      onClick={async () => {
                        setApiKeyBusy(true);
                        try {
                          const res = await invokeForAccountScope<{ key: UserApiKeyRecord; plaintextToken: string }>(
                            'apikeys:createMine',
                            { label: apiKeyLabel.trim(), scopes: apiKeyScopes }
                          );
                          setMintedApiKeyToken(res.plaintextToken);
                          setApiKeyLabel('');
                          await loadMyApiKeys();
                          setStatusBanner(`Created API key "${res.key.label}".`);
                        } catch (err) {
                          setStatusBanner(err instanceof Error ? err.message : String(err));
                        } finally {
                          setApiKeyBusy(false);
                        }
                      }}
                    >
                      Mint API Key
                    </button>
                  </div>

                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 10, fontSize: 10.5 }}>
                    {(['music:read', 'music:stream', 'music:scrobble', 'opensubsonic', 'playlists:write'] as const).map((scope) => {
                      const checked = apiKeyScopes.includes(scope);
                      const disabled = scope === 'playlists:write' && perms.playlists < 1;
                      return (
                        <label key={scope} style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.5 : 1 }}>
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={disabled}
                            onChange={(e) => {
                              setApiKeyScopes((prev) =>
                                e.target.checked ? Array.from(new Set([...prev, scope])) : prev.filter((s) => s !== scope)
                              );
                            }}
                          />
                          <code>{scope}</code>
                        </label>
                      );
                    })}
                  </div>

                  {apiKeys.length === 0 ? (
                    <div style={{ fontSize: 11, color: '#64748b', fontStyle: 'italic' }}>
                      No App API keys minted yet.
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {apiKeys.map((k) => (
                        <div
                          key={k.id}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 8,
                            padding: '5px 8px',
                            borderRadius: 4,
                            background: k.revokedAt ? '#f1f5f9' : 'rgba(255,255,255,0.75)',
                            border: '1px solid #cbd5e1',
                            fontSize: 11,
                            opacity: k.revokedAt ? 0.65 : 1,
                          }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <strong>{k.label}</strong>{' '}
                            <code style={{ fontSize: 10, color: '#475569' }}>{k.keyPrefix}…</code>{' '}
                            <span style={{ fontSize: 10, color: '#64748b' }}>
                              [{k.scopes.join(', ')}] •{' '}
                              {k.revokedAt
                                ? 'Revoked'
                                : k.lastUsedAt
                                ? `Last used ${new Date(k.lastUsedAt).toLocaleString()}`
                                : 'Never used'}
                            </span>
                          </div>
                          {!k.revokedAt && (
                            <button
                              type="button"
                              className="aqua-btn"
                              style={{ padding: '2px 8px', fontSize: 10, color: '#b91c1c', borderColor: '#fca5a5' }}
                              onClick={async () => {
                                try {
                                  await invokeForAccountScope('apikeys:revokeMine', k.id);
                                  await loadMyApiKeys();
                                  setStatusBanner(`Revoked API key "${k.label}".`);
                                } catch (err) {
                                  setStatusBanner(err instanceof Error ? err.message : String(err));
                                }
                              }}
                            >
                              Revoke
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {/* =================================================================
              TAB 3: DEVICES (FIRST-CLASS PRIORITY)
             ================================================================= */}
          {tab === 'devices' && (
            <>
              <div className="prefs-subtabs">
                <div className="segmented-group">
                  <button
                    type="button"
                    className={`segmented-btn ${devicesSubTab === 'connectedPlayers' ? 'active' : ''}`}
                    onClick={() => setDevicesSubTab('connectedPlayers')}
                  >
                    Connected Players
                  </button>
                  <button
                    type="button"
                    className={`segmented-btn ${devicesSubTab === 'syncVideo' ? 'active' : ''}`}
                    onClick={() => setDevicesSubTab('syncVideo')}
                  >
                    Sync &amp; ePod Video
                  </button>
                </div>
              </div>

              {devicesSubTab === 'connectedPlayers' && (
                <>
                  <div className="aqua-group-box">
                    <strong style={{ display: 'block', marginBottom: 8 }}>
                      Portable Player Discovery &amp; Sidebar Behavior
                    </strong>
                    <p style={{ margin: '0 0 10px', fontSize: 11.5, color: '#475569', lineHeight: 1.45 }}>
                      RetroTunes detects classic MTP players, UMS/Rockbox flash players, and future{' '}
                      <code>.rtunes-device.json</code> hardware presets (such as Y2 Reborn). Disconnected players stay hidden from the sidebar unless enabled below.
                    </p>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, fontWeight: 600, cursor: 'pointer', marginBottom: 8 }}>
                      <input
                        type="checkbox"
                        checked={Boolean(form.showOfflineDevices)}
                        onChange={(e) => updateField('showOfflineDevices', e.target.checked)}
                      />
                      <span>Keep disconnected portable devices visible in sidebar</span>
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, fontWeight: 600, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={autoOpenOnMtp}
                        onChange={async (e) => {
                          const next = e.target.checked;
                          const res = await invokeRpc<{ ok: boolean; message: string }>(
                            'devices:setAutoOpenOnMtp',
                            next
                          );
                          if (res.ok) setAutoOpenOnMtp(next);
                          setStatusBanner(res.message);
                        }}
                      />
                      <span>Auto-open RetroTunes when an MTP device connects (Windows AutoPlay)</span>
                    </label>
                  </div>

                  <div className="aqua-group-box">
                    <strong style={{ display: 'block', marginBottom: 8 }}>
                      Known &amp; Registered Players ({registeredDevices.length})
                    </strong>
                    <p style={{ margin: '0 0 10px', fontSize: 11.5, color: '#475569' }}>
                      Forgetting a player removes its saved sync rules and scrobble delta state from SQLite (media already copied to the device is untouched).
                    </p>
                    {registeredDevices.length === 0 ? (
                      <div style={{ fontSize: 11.5, color: '#64748b', fontStyle: 'italic' }}>
                        No registered portable players found yet. Plug in an ePod / MTP / UMS device to provision it.
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {registeredDevices.map((dev) => (
                          <div
                            key={dev.uuid}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '8px 10px',
                              borderRadius: 6,
                              border: '1px solid #cbd5e1',
                              background: '#ffffff',
                            }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontWeight: 700, fontSize: 12, color: '#0f172a' }}>
                                {dev.name}{' '}
                                <span style={{ fontWeight: 600, fontSize: 10.5, color: '#64748b' }}>
                                  ({(dev.transport_mode || dev.profile?.transportMode || 'ums').toUpperCase()})
                                </span>
                              </div>
                              <div style={{ fontSize: 10.5, color: '#64748b', fontFamily: 'var(--font-mono)' }}>
                                UUID: {dev.uuid}
                                {dev.mtp_serial || dev.profile?.mtpSerial
                                  ? ` • Serial: ${dev.mtp_serial || dev.profile?.mtpSerial}`
                                  : ''}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="aqua-btn"
                              style={{ color: '#b91c1c', borderColor: '#fca5a5' }}
                              onClick={async () => {
                                if (
                                  !window.confirm(
                                    `Forget "${dev.name}" (${dev.uuid}) from RetroTunes?`
                                  )
                                ) {
                                  return;
                                }
                                const res = await invokeRpc<{ ok: boolean; message: string }>(
                                  'devices:delete',
                                  dev.uuid
                                );
                                if (res.ok) {
                                  const next = await invokeRpc<any[]>('devices:list');
                                  setRegisteredDevices(next);
                                  onDevicesChanged?.();
                                }
                                setStatusBanner(res.message);
                              }}
                            >
                              Delete / Forget
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}

              {devicesSubTab === 'syncVideo' && (
                <div className="aqua-group-box">
                  <strong style={{ display: 'block', marginBottom: 8 }}>
                    ePod Video Sync &amp; Local Client Transcoding
                  </strong>
                  {isClientRole && (
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, fontWeight: 600, cursor: 'pointer', marginBottom: 12 }}>
                      <input
                        type="checkbox"
                        checked={Boolean(form.enableClientLocalTranscoding)}
                        onChange={(e) =>
                          updateField('enableClientLocalTranscoding', e.target.checked)
                        }
                      />
                      <span>
                        Enable Client Local Video Transcoding (Sync 360p ePod MP4 directly on this computer)
                      </span>
                    </label>
                  )}
                  <label style={{ display: 'block', fontSize: 11.5, fontWeight: 600, marginBottom: 4 }}>
                    360p ePod Video Hardware Acceleration Engine:
                  </label>
                  <select
                    className="aqua-input"
                    style={{ width: '100%' }}
                    disabled={isRemoteClient && !form.enableClientLocalTranscoding}
                    value={form.hardwareAccelMode}
                    onChange={(e) => updateField('hardwareAccelMode', e.target.value as any)}
                  >
                    <option value="auto">Auto-Detect (VideoToolbox / NVENC / QSV / VA-API)</option>
                    <option value="vt_h264">macOS ARM64 VideoToolbox (h264_videotoolbox)</option>
                    <option value="nvenc">NVIDIA NVENC (h264_nvenc)</option>
                    <option value="qsv">Intel QuickSync (h264_qsv)</option>
                    <option value="vaapi">Linux VA-API Hardware Encoder (h264_vaapi)</option>
                    <option value="software">Software CPU x264 (libx264)</option>
                  </select>
                  <p style={{ fontSize: 11, color: '#475569', marginTop: 8, marginBottom: 0 }}>
                    Target ePod Video Profile: Max 480×360 (4:3), 30fps cap, H.264 Main Profile, AAC 128kbps Stereo, <code>+faststart</code> MP4 atom.
                  </p>
                </div>
              )}
            </>
          )}

          {/* =================================================================
              TAB 4: LIBRARY & CACHE (STANDALONE) OR LOCAL CACHE (REMOTE CLIENT)
             ================================================================= */}
          {tab === 'libraryCache' && !isRemoteClient && (
            <>
              <div className="prefs-subtabs">
                <div className="segmented-group">
                  <button
                    type="button"
                    className={`segmented-btn ${librarySubTab === 'pathsShares' ? 'active' : ''}`}
                    onClick={() => setLibrarySubTab('pathsShares')}
                  >
                    Paths &amp; Shares
                  </button>
                  <button
                    type="button"
                    className={`segmented-btn ${librarySubTab === 'ssdBinaries' ? 'active' : ''}`}
                    onClick={() => setLibrarySubTab('ssdBinaries')}
                  >
                    SSD Cache &amp; Binaries
                  </button>
                </div>
              </div>

              {librarySubTab === 'pathsShares' && (
                <>
                  {renderMediaRootsSection(form, updateField, 'local', false)}
                  {renderSharesSection(false)}
                  <div className="aqua-group-box">
                    <strong style={{ display: 'block', marginBottom: 8 }}>
                      Library Scanning &amp; Metadata Strategy
                    </strong>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, fontWeight: 600, cursor: 'pointer', marginBottom: 10 }}>
                      <input
                        type="checkbox"
                        checked={form.backgroundWatchers !== false}
                        onChange={(e) => updateField('backgroundWatchers', e.target.checked)}
                      />
                      <span>Enable background filesystem watchers &amp; periodic scans</span>
                    </label>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
                      Metadata Hydration Strategy:
                    </label>
                    <select
                      className="aqua-input"
                      style={{ width: '100%', marginBottom: 10 }}
                      value={form.metadataHydrationMode || 'hybrid'}
                      onChange={(e) => updateField('metadataHydrationMode', e.target.value as any)}
                    >
                      <option value="hybrid">Hybrid (Recommended): Phased Scan + Gentle Background Tagging</option>
                      <option value="on_demand">On-Demand Only: Load Tags/Covers When Viewing or Playing</option>
                    </select>
                    <button
                      type="button"
                      className="aqua-btn primary"
                      onClick={async () => {
                        setStatusBanner('Cleaning library filenames & queuing tag hydration...');
                        const res = await invokeRpc<{
                          tracksCleaned: number;
                          videosCleaned: number;
                          tvReclassified: number;
                        }>('indexer:cleanAllTitles', true);
                        setStatusBanner(
                          `Cleaned ${res.tracksCleaned} song titles, ${res.videosCleaned} video titles (${res.tvReclassified} TV specials reclassified).`
                        );
                      }}
                    >
                      <RefreshCw size={12} /> Clean All Library Titles &amp; Hydrate Metadata Now
                    </button>
                  </div>
                  {renderSonicCard(false)}
                </>
              )}

              {librarySubTab === 'ssdBinaries' && (
                <>
                  <div className="aqua-group-box">
                    <strong style={{ display: 'block', marginBottom: 10 }}>
                      Local SSD Pre-Cache Quota
                    </strong>
                    <div style={{ marginBottom: 10 }}>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                        Local Pre-Cache Directory:
                      </label>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input
                          className="aqua-input"
                          style={{ flex: 1 }}
                          value={form.localCachePath || ''}
                          onChange={(e) => updateField('localCachePath', e.target.value)}
                        />
                        <button
                          type="button"
                          className="aqua-btn"
                          onClick={() => void browseDirectory('localCachePath', 'Select Local Pre-Cache Directory', 'local')}
                        >
                          Browse...
                        </button>
                      </div>
                    </div>
                    <div style={{ marginBottom: 12 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                        <span style={{ fontWeight: 600 }}>Maximum Local Cache Quota:</span>
                        <span style={{ fontWeight: 700, color: '#1d4ed8' }}>{form.cacheMaxSizeGb} GB</span>
                      </div>
                      <input
                        type="range"
                        min={10}
                        max={500}
                        step={5}
                        value={form.cacheMaxSizeGb}
                        onChange={(e) => updateField('cacheMaxSizeGb', Number(e.target.value))}
                        style={{ width: '100%' }}
                      />
                    </div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, cursor: 'pointer', marginBottom: 6 }}>
                      <input
                        type="checkbox"
                        checked={form.autoCachePlayback !== false}
                        onChange={(e) => updateField('autoCachePlayback', e.target.checked)}
                      />
                      Auto-Cache Played Media Locally
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, cursor: 'pointer', marginBottom: 12 }}>
                      <input
                        type="checkbox"
                        checked={form.autoEvictLru}
                        onChange={(e) => updateField('autoEvictLru', e.target.checked)}
                      />
                      Enable Automatic LRU Eviction when cache exceeds quota
                    </label>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="aqua-btn primary"
                        onClick={async () => {
                          await invokeRpc('cache:precacheAllPlaylists');
                          setStatusBanner('Queued all playlist tracks for local SSD caching.');
                        }}
                      >
                        Pre-Cache All Playlists Now
                      </button>
                      <button
                        type="button"
                        className="aqua-btn"
                        onClick={async () => {
                          const res = await invokeRpc<{ deletedFiles: number }>('cache:clear');
                          setStatusBanner(`Cleared ${res.deletedFiles} cached files.`);
                        }}
                      >
                        Clear Local Cache
                      </button>
                    </div>
                  </div>
                  {renderBinariesCard(form, updateField, 'local', false)}
                </>
              )}
            </>
          )}

          {tab === 'libraryCache' && isRemoteClient && (
            <div className="aqua-group-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 8, flexWrap: 'wrap' }}>
                <strong>Local SSD Pre-Cache Quota</strong>
                {isServerContext && perms.localCacheTier === 1 && (
                  <span className="aqua-banner warn" style={{ padding: '2px 8px' }}>
                    Role Cache Quota: Capped at {perms.localCacheLimitMb} MB
                  </span>
                )}
              </div>
              {hasElectronBridge && (
                <div style={{ marginBottom: 10 }}>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                    Local Pre-Cache Directory:
                  </label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="aqua-input"
                      style={{ flex: 1 }}
                      value={form.localCachePath || ''}
                      onChange={(e) => updateField('localCachePath', e.target.value)}
                    />
                    <button
                      type="button"
                      className="aqua-btn"
                      onClick={() => void browseDirectory('localCachePath', 'Select Local Pre-Cache Directory', 'local')}
                    >
                      Browse...
                    </button>
                  </div>
                </div>
              )}
              <div style={{ marginBottom: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                  <span style={{ fontWeight: 600 }}>Maximum Local Cache Quota:</span>
                  <span style={{ fontWeight: 700, color: '#1d4ed8' }}>{form.cacheMaxSizeGb} GB</span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={500}
                  step={5}
                  value={form.cacheMaxSizeGb}
                  onChange={(e) => updateField('cacheMaxSizeGb', Number(e.target.value))}
                  style={{ width: '100%' }}
                />
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, cursor: 'pointer', marginBottom: 6 }}>
                <input
                  type="checkbox"
                  checked={form.autoCachePlayback !== false}
                  onChange={(e) => updateField('autoCachePlayback', e.target.checked)}
                />
                Auto-Cache Played Media Locally (Reduces server streaming)
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, cursor: 'pointer', marginBottom: 12 }}>
                <input
                  type="checkbox"
                  checked={form.autoEvictLru}
                  onChange={(e) => updateField('autoEvictLru', e.target.checked)}
                />
                Enable Automatic LRU Eviction when cache exceeds quota
              </label>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="aqua-btn primary"
                  onClick={async () => {
                    await invokeRpc('cache:precacheAllPlaylists');
                    setStatusBanner('Queued all playlist tracks for local SSD caching.');
                  }}
                >
                  Pre-Cache All Playlists Now
                </button>
                <button
                  type="button"
                  className="aqua-btn"
                  onClick={async () => {
                    const res = await invokeRpc<{ deletedFiles: number }>('cache:clear');
                    setStatusBanner(`Cleared ${res.deletedFiles} cached files.`);
                  }}
                >
                  Clear Local Cache
                </button>
                <button
                  type="button"
                  className="aqua-btn"
                  style={{ color: '#b91c1c' }}
                  onClick={async () => {
                    if (
                      !window.confirm(
                        'Rebuild Local Mirror Cache? This clears your local synced tracks/videos/photos and re-syncs from the server.'
                      )
                    ) {
                      return;
                    }
                    await invokeRpc('db:rebuild');
                    setStatusBanner('Local mirror cleared; full server re-sync started.');
                  }}
                >
                  Rebuild Local Mirror Cache...
                </button>
              </div>
            </div>
          )}

          {/* =================================================================
              TAB 5: GENRE MAP
             ================================================================= */}
          {tab === 'genreMap' && <GenreMapTab />}

          {/* =================================================================
              TAB 6: STORE & APIS
             ================================================================= */}
          {tab === 'storeApis' && canManageApiKeys && (
            <>
              {isRemoteDesktopApiMode && (
                <div className="aqua-banner info">
                  <div>
                    <strong>Configuring Remote Server:</strong>{' '}
                    <code>{getConfiguredRemoteServerUrl() || form.dockerServerUrl || 'connected server'}</code>
                    {remoteServerError && (
                      <div style={{ color: '#b91c1c', marginTop: 4, fontWeight: 600 }}>
                        {remoteServerError}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    className="aqua-btn"
                    disabled={remoteServerLoading}
                    onClick={() => void loadRemoteServerSettings()}
                  >
                    <RefreshCw size={12} /> {remoteServerLoading ? 'Loading...' : 'Reload from Server'}
                  </button>
                </div>
              )}

              <div className="aqua-group-box">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <strong>ListenBrainz &amp; MusicBrainz (Server Catalog Hydration)</strong>
                  <button type="button" className="aqua-btn" onClick={() => void runTest('listenbrainz')}>
                    <Activity size={13} /> Test Connection
                  </button>
                </div>
                <p style={{ margin: '0 0 8px', fontSize: 11, color: '#475569' }}>
                  Server-wide key for global popularity &amp; metadata hydration only. Never used for personal play scrobbling.
                </p>
                <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 10 }}>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                      Server Hydration Token (Encrypted at rest):
                    </label>
                    <input
                      type="password"
                      className="aqua-input"
                      style={{ width: '100%' }}
                      placeholder="ListenBrainz Token for Global Popularity Hydration"
                      value={apiForm.listenbrainzToken}
                      onChange={(e) => updateApiField('listenbrainzToken', e.target.value)}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                      Hydration Account Label (Optional):
                    </label>
                    <input
                      className="aqua-input"
                      style={{ width: '100%' }}
                      placeholder="server-hydration"
                      value={apiForm.listenbrainzUsername}
                      onChange={(e) => updateApiField('listenbrainzUsername', e.target.value)}
                    />
                  </div>
                </div>
                {renderTestBadge('listenbrainz')}
              </div>

              <div className="aqua-group-box">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 8, flexWrap: 'wrap' }}>
                  <strong>rTunes Store Acquisition &amp; Discovery Gateways</strong>
                  {onOpenStoreConfigurator && (
                    <button
                      type="button"
                      className="aqua-btn primary"
                      onClick={() => onOpenStoreConfigurator()}
                    >
                      Open Store Configurator →
                    </button>
                  )}
                </div>
                <p style={{ margin: 0, fontSize: 11, color: '#475569' }}>
                  Lidarr, Radarr, Sonarr, Audiobookshelf, Chaptarr, and discovery chart API keys (TMDB, TVDB, Last.fm, TheAudioDB) are managed alongside role quotas and root folders in <strong>Store Configurator</strong>.
                </p>
              </div>

              <div className="aqua-group-box">
                <strong style={{ display: 'block', marginBottom: 8 }}>
                  Homelab Media Servers (Plex, Immich)
                </strong>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600 }}>Plex Server URL:</label>
                    <input
                      className="aqua-input"
                      style={{ width: '100%' }}
                      placeholder="http://192.168.1.50:32400"
                      value={apiForm.plexUrl || ''}
                      onChange={(e) => updateApiField('plexUrl', e.target.value)}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600 }}>Plex X-Plex-Token:</label>
                    <input
                      type="password"
                      className="aqua-input"
                      style={{ width: '100%' }}
                      value={apiForm.plexToken || ''}
                      onChange={(e) => updateApiField('plexToken', e.target.value)}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600 }}>Immich Server URL:</label>
                    <input
                      className="aqua-input"
                      style={{ width: '100%' }}
                      placeholder="http://192.168.1.50:2283"
                      value={apiForm.immichUrl || ''}
                      onChange={(e) => updateApiField('immichUrl', e.target.value)}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600 }}>Immich API Key:</label>
                    <input
                      type="password"
                      className="aqua-input"
                      style={{ width: '100%' }}
                      value={apiForm.immichApiKey || ''}
                      onChange={(e) => updateApiField('immichApiKey', e.target.value)}
                    />
                  </div>
                </div>
              </div>
            </>
          )}

          {/* =================================================================
              TAB 7: SERVER & SYSTEM
             ================================================================= */}
          {tab === 'serverSystem' && canManageServerSettings && (
            <>
              {isRemoteDesktopServerMode && (
                <div className="aqua-banner info">
                  <div>
                    <strong>Configuring Remote Server:</strong>{' '}
                    <code>{getConfiguredRemoteServerUrl() || form.dockerServerUrl || 'connected server'}</code>
                    {remoteServerError && (
                      <div style={{ color: '#b91c1c', marginTop: 4, fontWeight: 600 }}>
                        {remoteServerError}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    className="aqua-btn"
                    disabled={remoteServerLoading}
                    onClick={() => void loadRemoteServerSettings()}
                  >
                    <RefreshCw size={12} /> {remoteServerLoading ? 'Loading...' : 'Reload from Server'}
                  </button>
                </div>
              )}

              <div className="prefs-subtabs">
                <div className="segmented-group">
                  <button
                    type="button"
                    className={`segmented-btn ${serverSubTab === 'hostMedia' ? 'active' : ''}`}
                    onClick={() => setServerSubTab('hostMedia')}
                  >
                    Host &amp; Media
                  </button>
                  <button
                    type="button"
                    className={`segmented-btn ${serverSubTab === 'securityRbac' ? 'active' : ''}`}
                    onClick={() => setServerSubTab('securityRbac')}
                  >
                    Security &amp; RBAC
                  </button>
                  <button
                    type="button"
                    className={`segmented-btn ${serverSubTab === 'transcoderSonic' ? 'active' : ''}`}
                    onClick={() => setServerSubTab('transcoderSonic')}
                  >
                    Transcoder &amp; Sonic
                  </button>
                  <button
                    type="button"
                    className={`segmented-btn ${serverSubTab === 'maintenance' ? 'active' : ''}`}
                    onClick={() => setServerSubTab('maintenance')}
                  >
                    Maintenance
                  </button>
                </div>
              </div>

              {serverSubTab === 'hostMedia' && (
                <>
                  <div className="aqua-group-box">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                      <strong>Host Profile &amp; HTTP Server</strong>
                      {isDockerMode || isProfileLocked ? (
                        <span className="aqua-dev-badge">Locked ({serverHostForm.appMode})</span>
                      ) : null}
                    </div>

                    {!isDockerMode && !isRemoteDesktopServerMode && (
                      <div style={{ marginBottom: 10 }}>
                        <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
                          Application Profile:
                        </label>
                        <select
                          className="aqua-input"
                          style={{ width: '100%' }}
                          disabled={isProfileLocked}
                          value={effectiveAppMode}
                          onChange={(e) => updateField('appMode', e.target.value as AppProfile)}
                        >
                          <option value="desktop-server">Desktop Server Mode (GUI + LAN Web UI &amp; Media Host)</option>
                          <option value="headless-server">Headless Server Mode (Authoritative HTTP Server &amp; Web UI)</option>
                          <option value="client">Switch back to Client Mode</option>
                          <option value="headless-client">Switch to Headless Client Mode</option>
                        </select>
                      </div>
                    )}

                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, fontWeight: 600, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={serverHostForm.backgroundWatchers !== false}
                          onChange={(e) => updateServerHostField('backgroundWatchers', e.target.checked)}
                        />
                        <span>Enable background filesystem watchers &amp; hourly scan</span>
                      </label>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <label style={{ fontSize: 11, fontWeight: 600 }}>Web UI &amp; Primary Port:</label>
                          <input
                            type="number"
                            min={1024}
                            max={65535}
                            className="aqua-input"
                            style={{ width: 80 }}
                            disabled={isDockerMode}
                            value={serverHostForm.lanServerPort ?? 3000}
                            onChange={(e) =>
                              updateServerHostField('lanServerPort', Number(e.target.value) || 3000)
                            }
                          />
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <label style={{ fontSize: 11, fontWeight: 600 }}>Media &amp; OpenSubsonic API Port:</label>
                          <input
                            type="number"
                            min={1024}
                            max={65535}
                            className="aqua-input"
                            style={{ width: 80 }}
                            disabled={isDockerMode}
                            value={serverHostForm.apiPort ?? serverHostForm.lanServerPort ?? 3000}
                            onChange={(e) =>
                              updateServerHostField('apiPort', Number(e.target.value) || 3000)
                            }
                          />
                        </div>
                      </div>
                      <div style={{ fontSize: 10.5, color: '#475569', marginTop: 4 }}>
                        Set to the same port for single-port mode, or use a separate API port to expose OpenSubsonic/media streaming externally without exposing the Web UI.
                      </div>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, fontWeight: 600, cursor: 'pointer', marginTop: 6 }}>
                        <input
                          type="checkbox"
                          checked={Boolean(serverHostForm.restrictUiToLan)}
                          onChange={(e) => updateServerHostField('restrictUiToLan', e.target.checked)}
                        />
                        <span>Restrict Web UI &amp; Admin RPC to Local / Private Network IPs Only</span>
                      </label>
                    </div>

                    {!isDockerMode && (serverHostForm.appMode === 'desktop-server' || isHeadlessServer) && (
                      <div className="aqua-banner" style={{ marginBottom: 10 }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {serverHostForm.appMode === 'desktop-server' && (
                            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, fontWeight: 600 }}>
                              <input
                                type="checkbox"
                                checked={serverHostForm.desktopServerWebUiEnabled !== false}
                                onChange={(e) =>
                                  updateServerHostField('desktopServerWebUiEnabled', e.target.checked)
                                }
                              />
                              <span>Enable Desktop Server Web UI on port {serverHostForm.lanServerPort ?? 3000}</span>
                            </label>
                          )}
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span style={{ fontSize: 11, fontWeight: 600 }}>Browser on Startup:</span>
                            <select
                              className="aqua-input"
                              value={
                                (serverHostForm.appMode === 'desktop-server'
                                  ? serverHostForm.desktopServerAutoOpenWebUi
                                  : serverHostForm.headlessAutoOpenBrowser)
                                  ? 'auto-open'
                                  : 'do-not-open'
                              }
                              onChange={(e) => {
                                const autoOpen = e.target.value === 'auto-open';
                                if (serverHostForm.appMode === 'desktop-server') {
                                  updateServerHostField('desktopServerAutoOpenWebUi', autoOpen);
                                } else {
                                  updateServerHostField('headlessAutoOpenBrowser', autoOpen);
                                }
                              }}
                            >
                              <option value="do-not-open">Do Not Open Automatically</option>
                              <option value="auto-open">Auto-Open Default Web Browser</option>
                            </select>
                          </div>
                        </div>
                        {!isRemoteDesktopServerMode && (
                          <button
                            type="button"
                            className="aqua-btn primary"
                            onClick={async () => {
                              await invokeRpc('settings:save', sanitizeFormForSave(form));
                              const res = await invokeRpc<{ ok: boolean; url: string }>('system:openWebUi');
                              setStatusBanner(`Web UI active at ${res.url}`);
                            }}
                          >
                            Launch Web UI Now
                          </button>
                        )}
                      </div>
                    )}

                    <div>
                      <strong style={{ display: 'block', fontSize: 11.5, marginBottom: 6 }}>
                        Server UI &amp; Web Client Sidebar Visibility
                      </strong>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 6 }}>
                        {(
                          [
                            ['music', 'Music'],
                            ['movies', 'Movies'],
                            ['tvShows', 'TV Shows'],
                            ['musicVideos', 'Music Videos'],
                            ['audiobooks', 'Audiobooks'],
                            ['books', 'Books'],
                            ['photos', 'Photos'],
                            ['store', 'Store'],
                            ['devices', 'Devices'],
                            ['networkShares', 'Network Shares'],
                            ['genreMap', 'Genre Map'],
                          ] as [keyof ServerSidebarVisibility, string][]
                        ).map(([key, label]) => (
                          <label
                            key={key}
                            style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, cursor: 'pointer' }}
                          >
                            <input
                              type="checkbox"
                              checked={serverHostForm.serverSidebarVisibility?.[key] !== false}
                              onChange={(e) => toggleServerSidebarVisibility(key, e.target.checked)}
                            />
                            <span>{label}</span>
                          </label>
                        ))}
                      </div>
                    </div>

                    <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid #d5dce6' }}>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
                        Server Metadata Hydration Strategy:
                      </label>
                      <select
                        className="aqua-input"
                        style={{ width: '100%' }}
                        value={serverHostForm.metadataHydrationMode || 'hybrid'}
                        onChange={(e) =>
                          updateServerHostField('metadataHydrationMode', e.target.value as any)
                        }
                      >
                        <option value="hybrid">Hybrid (Recommended): Phased Scan + Gentle Background Tagging</option>
                        <option value="on_demand">On-Demand Only: Load Tags/Covers When Viewing or Playing</option>
                      </select>
                    </div>
                  </div>

                  {renderMediaRootsSection(
                    serverHostForm,
                    updateServerHostField,
                    'serverHost',
                    isRemoteDesktopServerMode
                  )}
                  {renderSharesSection(isRemoteDesktopServerMode)}
                </>
              )}

              {serverSubTab === 'securityRbac' && (
                <div className="aqua-group-box">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, gap: 8, flexWrap: 'wrap' }}>
                    <strong>Server Authentication &amp; RBAC Security Gate</strong>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      {canManageUac && onOpenUac && (
                        <button type="button" className="aqua-btn primary" onClick={() => onOpenUac()}>
                          Manage Users &amp; Roles...
                        </button>
                      )}
                      {serverHostForm.authMode === 'authentik' && (
                        <button
                          type="button"
                          className="aqua-btn"
                          onClick={() => void runTest('authentik', isRemoteDesktopServerMode)}
                        >
                          <Activity size={13} /> Test OIDC Discovery
                        </button>
                      )}
                    </div>
                  </div>

                  <div style={{ marginBottom: 12, paddingBottom: 10, borderBottom: '1px solid #d5dce6' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={Boolean(serverHostForm.authGateEnabled)}
                        onChange={(e) => updateServerHostField('authGateEnabled', e.target.checked)}
                      />
                      <span>Enable Authentication Gate on Server HTTP API, SSE &amp; Media Endpoints</span>
                    </label>
                    <div style={{ fontSize: 11, color: '#475569', marginTop: 4, marginLeft: 22 }}>
                      Requires credentials on <code>/rpc</code>, <code>/events</code>, and media routes when active.
                    </div>
                  </div>

                  <div style={{ marginBottom: 12 }}>
                    <label style={{ display: 'block', fontWeight: 600, marginBottom: 4 }}>
                      Authentication Mode:
                    </label>
                    <select
                      className="aqua-input"
                      style={{ width: '100%' }}
                      value={serverHostForm.authMode || 'standalone'}
                      onChange={(e) => updateServerHostField('authMode', e.target.value as AuthMode)}
                    >
                      <option value="standalone">Standalone / Open (No login gate)</option>
                      <option value="local-accounts">Multi-User Local Accounts (Dynamic Roles + @guest)</option>
                      <option value="local-pin">Local Access PIN (Salted scrypt + Bearer Token)</option>
                      <option value="authentik">Authentik SSO + Homelab Gateway (OAuth2 PKCE JWT)</option>
                      <option value="proxy-headers">Reverse Proxy Trusted Header (Traefik / Nginx / Authentik ForwardAuth)</option>
                    </select>
                  </div>

                  <div style={{ marginBottom: 12, padding: '8px 10px', borderRadius: 6, background: 'rgba(255,255,255,0.6)', border: '1px solid #c3ccd9' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, fontWeight: 600, cursor: 'pointer', marginBottom: 6 }}>
                      <input
                        type="checkbox"
                        checked={serverHostForm.openSubsonicEnabled !== false}
                        onChange={(e) => updateServerHostField('openSubsonicEnabled', e.target.checked)}
                      />
                      <span>Enable OpenSubsonic <code>/rest/*</code> API (Symfonium, Feishin, Tempo)</span>
                    </label>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 10.5, color: '#475569' }}>Endpoint URL:</span>
                      <code style={{ fontSize: 10.5, padding: '2px 6px', borderRadius: 4, background: '#e2e8f0', color: '#0f172a' }}>
                        {isRemoteClient
                          ? `${normalizeServerUrl(getConfiguredRemoteServerUrl() || form.dockerServerUrl || '') || 'http://server'}/rest`
                          : !hasElectronBridge && typeof window !== 'undefined'
                          ? `${window.location.origin}/rest`
                          : `http://127.0.0.1:${serverHostForm.lanServerPort || 3000}/rest`}
                      </code>
                      <button
                        type="button"
                        className="aqua-btn"
                        style={{ padding: '2px 8px', fontSize: 10 }}
                        onClick={() => {
                          const endpoint = isRemoteClient
                            ? `${normalizeServerUrl(getConfiguredRemoteServerUrl() || form.dockerServerUrl || '') || 'http://server'}/rest`
                            : !hasElectronBridge && typeof window !== 'undefined'
                            ? `${window.location.origin}/rest`
                            : `http://127.0.0.1:${serverHostForm.lanServerPort || 3000}/rest`;
                          void navigator.clipboard?.writeText(endpoint);
                          setStatusBanner(`Copied OpenSubsonic endpoint: ${endpoint}`);
                        }}
                      >
                        Copy URL
                      </button>
                    </div>
                  </div>

                  {serverHostForm.authMode === 'local-accounts' && (
                    <div className="aqua-banner info">
                      Multi-user local accounts, roles, and the built-in <code>@guest</code> system user are managed in <strong>Access Control</strong>.
                    </div>
                  )}

                  {serverHostForm.authMode === 'local-pin' && (
                    <div className="aqua-banner" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                      <label style={{ fontWeight: 600 }}>
                        {serverHostForm.hasLocalPin ? 'Update Local Access PIN (leave blank to keep existing):' : 'Set Local Access PIN:'}
                      </label>
                      <input
                        type="password"
                        className="aqua-input"
                        value={serverHostForm.localPinPlaintext || ''}
                        onChange={(e) => updateServerHostField('localPinPlaintext', e.target.value)}
                      />
                    </div>
                  )}

                  {serverHostForm.authMode === 'proxy-headers' && (
                    <div className="aqua-banner" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                      <label style={{ fontWeight: 600 }}>Trusted Proxy Username Header:</label>
                      <input
                        className="aqua-input"
                        value={serverHostForm.trustedProxyHeader || 'X-authentik-username'}
                        onChange={(e) => updateServerHostField('trustedProxyHeader', e.target.value)}
                      />
                    </div>
                  )}

                  {serverHostForm.authMode === 'authentik' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <div>
                        <label style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>
                          Authentik OIDC Issuer URL:
                        </label>
                        <input
                          className="aqua-input"
                          style={{ width: '100%' }}
                          placeholder="https://auth.yourdomain.com/application/o/retrotunes/"
                          value={serverHostForm.authentikIssuerUrl}
                          onChange={(e) => updateServerHostField('authentikIssuerUrl', e.target.value)}
                        />
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                        <div>
                          <label style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>OAuth2 Client ID:</label>
                          <input
                            className="aqua-input"
                            style={{ width: '100%' }}
                            value={serverHostForm.authentikClientId}
                            onChange={(e) => updateServerHostField('authentikClientId', e.target.value)}
                          />
                        </div>
                        <div>
                          <label style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>Loopback Redirect URI:</label>
                          <input
                            className="aqua-input"
                            style={{ width: '100%' }}
                            value={serverHostForm.authentikRedirectUri}
                            onChange={(e) => updateServerHostField('authentikRedirectUri', e.target.value)}
                          />
                        </div>
                      </div>
                      <div>
                        <label style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>
                          Companion Homelab Gateway URL:
                        </label>
                        <input
                          className="aqua-input"
                          style={{ width: '100%' }}
                          value={serverHostForm.homelabGatewayUrl}
                          onChange={(e) => updateServerHostField('homelabGatewayUrl', e.target.value)}
                        />
                      </div>
                      {renderTestBadge('authentik')}
                      {!isRemoteDesktopServerMode && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontSize: 11, color: authState.authenticated ? '#15803d' : '#475569' }}>
                            {authState.authenticated && authState.user
                              ? `Signed in via SSO as @${authState.user.username}`
                              : 'Not currently signed in via SSO.'}
                          </span>
                          {authState.authenticated ? (
                            <button
                              type="button"
                              className="aqua-btn"
                              onClick={async () => {
                                const next = await invokeRpc<AuthState>('auth:logout');
                                onAuthChanged(next);
                              }}
                            >
                              Logout SSO
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="aqua-btn primary"
                              onClick={async () => {
                                await invokeRpc('settings:save', sanitizeFormForSave(form));
                                const next = await invokeRpc<AuthState>('auth:login');
                                onAuthChanged(next);
                              }}
                            >
                              Sign In with Authentik (PKCE)
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {serverSubTab === 'transcoderSonic' && (
                <>
                  <div className="aqua-group-box">
                    <strong style={{ display: 'block', marginBottom: 8 }}>
                      Server Transcode Scratch Disk &amp; Hardware Encoder
                    </strong>
                    <p style={{ margin: '0 0 10px', fontSize: 11, color: '#475569' }}>
                      Dedicated fast SSD/RAM scratch storage for server FFmpeg transcodes — decoupled from desktop client pre-cache quotas.
                    </p>
                    <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 10, marginBottom: 10 }}>
                      <div>
                        <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                          Server Transcode Scratch Directory (blank = OS temp dir):
                        </label>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <input
                            className="aqua-input"
                            style={{ flex: 1 }}
                            placeholder="e.g. /mnt/nvme/rtunes-transcode or OS temp"
                            value={serverHostForm.serverTranscodeTempPath || ''}
                            onChange={(e) =>
                              updateServerHostField('serverTranscodeTempPath', e.target.value)
                            }
                          />
                          {!isRemoteDesktopServerMode && (
                            <button
                              type="button"
                              className="aqua-btn"
                              onClick={() =>
                                void browseDirectory(
                                  'serverTranscodeTempPath',
                                  'Select Server Transcode Scratch Directory',
                                  'serverHost'
                                )
                              }
                            >
                              Browse...
                            </button>
                          )}
                        </div>
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                          Max Scratch Size (GB):
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={2000}
                          className="aqua-input"
                          style={{ width: '100%' }}
                          value={serverHostForm.serverTranscodeMaxGb ?? 20}
                          onChange={(e) =>
                            updateServerHostField(
                              'serverTranscodeMaxGb',
                              Math.max(1, Number(e.target.value) || 20)
                            )
                          }
                        />
                      </div>
                    </div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
                      Server Hardware Acceleration Mode:
                    </label>
                    <select
                      className="aqua-input"
                      style={{ width: '100%' }}
                      value={serverHostForm.hardwareAccelMode}
                      onChange={(e) =>
                        updateServerHostField('hardwareAccelMode', e.target.value as any)
                      }
                    >
                      <option value="auto">Auto-Detect (VideoToolbox / NVENC / QSV / VA-API)</option>
                      <option value="vt_h264">macOS ARM64 VideoToolbox (h264_videotoolbox)</option>
                      <option value="nvenc">NVIDIA NVENC (h264_nvenc)</option>
                      <option value="qsv">Intel QuickSync (h264_qsv)</option>
                      <option value="vaapi">Linux VA-API Hardware Encoder (h264_vaapi)</option>
                      <option value="software">Software CPU x264 (libx264)</option>
                    </select>
                  </div>

                  {renderBinariesCard(
                    serverHostForm,
                    updateServerHostField,
                    'serverHost',
                    isRemoteDesktopServerMode
                  )}
                  {renderSonicCard(isRemoteDesktopServerMode)}
                </>
              )}

              {serverSubTab === 'maintenance' && (
                <div className="aqua-group-box">
                  <strong style={{ display: 'block', marginBottom: 8 }}>
                    Server Library &amp; Database Maintenance
                  </strong>
                  <p style={{ margin: '0 0 12px', fontSize: 11.5, color: '#475569' }}>
                    Administrative tasks running on the host database and media scanner.
                  </p>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10 }}>
                    <button
                      type="button"
                      className="aqua-btn primary"
                      onClick={async () => {
                        setStatusBanner('Cleaning library titles & queuing tag hydration...');
                        const res = await invokeForServerScope<{
                          tracksCleaned: number;
                          videosCleaned: number;
                          tvReclassified: number;
                        }>(isRemoteDesktopServerMode, 'indexer:cleanAllTitles', true);
                        setStatusBanner(
                          `Cleaned ${res.tracksCleaned} song titles, ${res.videosCleaned} video titles (${res.tvReclassified} TV specials).`
                        );
                      }}
                    >
                      <RefreshCw size={12} /> Clean All Library Titles &amp; Hydrate
                    </button>
                    <button
                      type="button"
                      className="aqua-btn"
                      onClick={async () => {
                        if (isRemoteDesktopServerMode) {
                          await invokeRemoteRpc('indexer:scan');
                        } else if (onRescanLibrary) {
                          onRescanLibrary();
                        } else {
                          await invokeRpc('indexer:scan');
                        }
                        setStatusBanner('Started background library scan.');
                      }}
                    >
                      Rescan Library Now
                    </button>
                    <button
                      type="button"
                      className="aqua-btn"
                      style={{ color: '#92400e', borderColor: '#fcd34d' }}
                      onClick={async () => {
                        if (
                          !window.confirm(
                            'Prune Out-of-Scope Media? Removes tracks/videos located outside your dedicated library folders while preserving playlists.'
                          )
                        ) {
                          return;
                        }
                        const res = await invokeForServerScope<{
                          tracksRemoved: number;
                          tracksRehomed: number;
                          videosRemoved: number;
                        }>(isRemoteDesktopServerMode, 'indexer:pruneOutOfScope');
                        setStatusBanner(
                          `Pruned ${res.tracksRemoved} tracks, rehomed ${res.tracksRehomed}, removed ${res.videosRemoved} videos.`
                        );
                      }}
                    >
                      Prune Out-of-Scope Media...
                    </button>
                    <button
                      type="button"
                      className="aqua-btn"
                      style={{ color: '#b91c1c' }}
                      onClick={async () => {
                        if (
                          !window.confirm(
                            'Rebuild Media Database? Clears indexed media tables & FTS5 caches and performs a full re-scan from scratch.'
                          )
                        ) {
                          return;
                        }
                        await invokeForServerScope(isRemoteDesktopServerMode, 'db:rebuild');
                        setStatusBanner('Database rebuilt and full background re-scan started.');
                      }}
                    >
                      Rebuild Media Database...
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer w/ Bottom-Left Utility Triggers & Bottom-Right Actions */}
        <div className="aqua-window-footer">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            {!(isServerContext && perms.viewServerLogs === 0) && onOpenDiagnostics && (
              <button
                type="button"
                className="aqua-btn"
                onClick={() => onOpenDiagnostics()}
              >
                <Terminal size={12} /> Live Logs &amp; Diagnostics
              </button>
            )}
            {onOpenAbout && (
              <button
                type="button"
                className="aqua-btn"
                onClick={() => onOpenAbout()}
              >
                <Info size={12} /> About &amp; Credits
              </button>
            )}
          </div>

          <div style={{ flex: 1, fontSize: 11, color: '#15803d', fontWeight: 600, minWidth: 0, textAlign: 'center' }}>
            {statusBanner && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <CheckCircle2 size={13} /> {statusBanner}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
            <button type="button" className="aqua-btn" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="aqua-btn primary" onClick={handleSave} disabled={saving}>
              {saving ? 'Saving...' : 'Save Preferences'}
            </button>
          </div>
        </div>
      </div>
      {dirPicker && (
        <DirectoryPickerModal
          title={dirPicker.title}
          initialPath={dirPicker.initialPath}
          useRemoteRpc={isRemoteClient && dirPicker.target === 'serverHost' && hasElectronBridge}
          onClose={() => setDirPicker(null)}
          onSelect={(selectedPath) => {
            if (dirPicker.target === 'serverHost') {
              updateServerHostField(dirPicker.field, selectedPath as any);
            } else {
              updateField(dirPicker.field, selectedPath as any);
            }
            setDirPicker(null);
          }}
        />
      )}
    </div>
  );
};
