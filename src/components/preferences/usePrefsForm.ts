import React, { useEffect, useMemo, useState } from 'react';
import {
  AppProfile,
  AppSettings,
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
} from '../../types';
import {
  getConfiguredRemoteServerUrl,
  invokeRemoteRpc,
  invokeRpc,
  normalizeServerUrl,
  probeRemoteServerAuth,
  resetSharedEventSource,
  setConfiguredRemoteServerUrl,
  subscribeEvent,
} from '../../bridge';
import {
  DevicesSubTabId,
  getVisiblePreferencesTabs,
  LibraryCacheSubTabId,
  PreferencesTabId,
  resolvePreferencesMode,
  ServerSystemSubTabId,
} from '../../config/preferencesRegistry';

export interface PreferencesModalProps {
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

const ALL_API_KEY_SETTINGS_KEYS: (keyof AppSettings)[] = [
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
];

const API_SETTINGS_KEYS: (keyof AppSettings)[] = [
  'listenbrainzToken',
  'listenbrainzUsername',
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
  'metadataFreshnessDays',
  'metadataFreshnessUnit',
  'metadataFreshnessScanMinutes',
  'lyricImportMode',
  'lrclibAuthMode',
  'lrclibRateLimitPreset',
  'lrclibRequestsPerMin',
  'lrclibUserAgent',
  'lrclibAppId',
  'lrclibApiKey',
  'transcoderUpdateSchedule',
  'lastTranscoderUpdateCheckAt',
  'authGateEnabled',
  'authMode',
  'allowGuestRoadie',
  'allowWanGuestRoadie',
  'guestRoleId',
  'guestRoleName',
  'openSubsonicEnabled',
  'trustedProxyHeader',
];


export function usePrefsForm({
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
}: PreferencesModalProps) {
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
  const formDirtyRef = React.useRef(false);
  const [settingsSaveSeq, setSettingsSaveSeq] = useState(0);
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
    name: '',
    protocol: 'smb',
    host: '',
    base_path: '',
    username: '',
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
  const remoteServerLoadingRef = React.useRef(false);
  const remoteFetchAttemptedKeyRef = React.useRef<string | null>(null);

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
  const [feedbackRules, setFeedbackRules] = useState<{
    autoStarOnLove: number | null;
    autoStarOnDislike: number | null;
    autoLoveOnStarMin: number | null;
    autoDislikeOnStarMax: number | null;
    overwriteExistingRating: boolean;
  }>({
    autoStarOnLove: settings.autoStarOnLove ?? null,
    autoStarOnDislike: settings.autoStarOnDislike ?? null,
    autoLoveOnStarMin: settings.autoLoveOnStarMin ?? null,
    autoDislikeOnStarMax: settings.autoDislikeOnStarMax ?? null,
    overwriteExistingRating: false,
  });
  const [feedbackRulesDirty, setFeedbackRulesDirty] = useState(false);

  useEffect(() => {
    if (initialRuntimeInfo) {
      setRuntimeInfo(initialRuntimeInfo);
    }
  }, [initialRuntimeInfo]);

  const hasElectronBridge = Boolean(window.rtunesElectron?.invoke);
  const isRuntimePendingInWebUi = !runtimeInfo && !hasElectronBridge;
  // In Headless/Docker Web UI, never fall back to `'client'` when `runtimeInfo` is still
  // loading or unlocked; otherwise `Server & System` (and its Metadata subtab) disappears.
  const effectiveAppMode: AppProfile = runtimeInfo?.isModeLocked
    ? runtimeInfo.appMode
    : !hasElectronBridge &&
      isServerContext &&
      form.appMode !== 'desktop-server' &&
      form.appMode !== 'headless-server'
    ? runtimeInfo?.isServerRole
      ? runtimeInfo.appMode
      : 'headless-server'
    : form.appMode || 'client';
  const prefsMode = resolvePreferencesMode(effectiveAppMode, form.clientSource || 'local');
  const isServerRole = prefsMode === 'desktop-server' || prefsMode === 'headless-server';
  const isHeadlessServer = prefsMode === 'headless-server';
  const isClientRole = !isServerRole;
  const isRemoteClient = prefsMode === 'remote-client';
  const isDockerMode = Boolean(runtimeInfo?.isDocker);
  const isProfileLocked = runtimeInfo ? runtimeInfo.isModeLocked : isRuntimePendingInWebUi;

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
    invokeForAccountScope<{
      autoStarOnLove: number | null;
      autoStarOnDislike: number | null;
      autoLoveOnStarMin: number | null;
      autoDislikeOnStarMax: number | null;
      overwriteExistingRating: boolean;
    }>('uac:getMyFeedbackRules')
      .then((rules) => {
        if (rules && typeof rules === 'object') {
          setFeedbackRules({
            autoStarOnLove: rules.autoStarOnLove ?? null,
            autoStarOnDislike: rules.autoStarOnDislike ?? null,
            autoLoveOnStarMin: rules.autoLoveOnStarMin ?? null,
            autoDislikeOnStarMax: rules.autoDislikeOnStarMax ?? null,
            overwriteExistingRating: Boolean(rules.overwriteExistingRating),
          });
        }
      })
      .catch(() => {});
    invokeRpc<RuntimeModeInfo>('system:runtimeInfo')
      .then((rt) => setRuntimeInfo(rt))
      .catch(() => {});
    // In Web UI (no Electron bridge), refresh live server settings on modal open so
    // server-side fields (including metadata freshness) never lag behind startup state.
    if (!window.rtunesElectron?.invoke) {
      invokeRpc<AppSettings>('settings:get')
        .then((freshCfg) => {
          if (freshCfg && typeof freshCfg === 'object' && !formDirtyRef.current) {
            setForm({ ...freshCfg, localPinPlaintext: '' });
          }
        })
        .catch(() => {});
    }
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

  const activeRemoteUrl = useMemo(
    () => normalizeServerUrl(getConfiguredRemoteServerUrl() || form.dockerServerUrl || ''),
    [form.dockerServerUrl]
  );

  const loadRemoteServerSettings = React.useCallback(async () => {
    if (!isRemoteDesktopApiMode && !isRemoteDesktopServerMode) return;
    if (remoteServerLoadingRef.current) return;
    remoteServerLoadingRef.current = true;
    remoteFetchAttemptedKeyRef.current = activeRemoteUrl || '__connected__';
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
      remoteServerLoadingRef.current = false;
      setRemoteServerLoading(false);
    }
  }, [isRemoteDesktopApiMode, isRemoteDesktopServerMode, activeRemoteUrl]);

  useEffect(() => {
    const attemptKey = activeRemoteUrl || '__connected__';
    if (
      (tab === 'storeApis' && isRemoteDesktopApiMode) ||
      (tab === 'serverSystem' && isRemoteDesktopServerMode)
    ) {
      if (remoteFetchAttemptedKeyRef.current !== attemptKey && !remoteServerLoadingRef.current) {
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
    activeRemoteUrl,
    isRemoteClient,
    isRemoteDesktopApiMode,
    isRemoteDesktopServerMode,
    loadRemoteServerSettings,
    loadShares,
  ]);

  const updateField = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    formDirtyRef.current = true;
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
    formDirtyRef.current = true;
    setForm((prev) => ({
      ...prev,
      serverSidebarVisibility: {
        ...prev.serverSidebarVisibility,
        [key]: value,
      },
    }));
  };

  const invokeForServerScope = React.useCallback(
    <T = any>(useRemote: boolean, channel: string, ...args: any[]): Promise<T> => {
      return useRemote ? invokeRemoteRpc<T>(channel, ...args) : invokeRpc<T>(channel, ...args);
    },
    []
  );

  const sanitizeFormForSave = (raw: AppSettings): Partial<AppSettings> => {
    const payload: Partial<AppSettings> = {
      ...raw,
      dockerServerUrl: normalizeServerUrl(raw.dockerServerUrl),
    };
    delete payload.remoteServerToken;
    delete payload.smartPlaylistVisibleFields;
    // Avoid sending fields the caller lacks RBAC permission to mutate in server Web UI.
    if (isServerContext && !canManageApiKeys) {
      for (const key of ALL_API_KEY_SETTINGS_KEYS) {
        delete payload[key];
      }
    }
    if (isServerContext && !canManageServerSettings) {
      for (const key of SERVER_HOST_SETTINGS_KEYS) {
        delete payload[key];
      }
    }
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
      | 'tvdb',
    forceRemoteServer = false
  ) => {
    setTestingTarget(target);
    try {
      const isApiTarget = target !== 'paths' && target !== 'binaries';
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
      formDirtyRef.current = false;
      setForm({ ...updated, localPinPlaintext: '' });
      setSettingsSaveSeq((seq) => seq + 1);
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

      if (feedbackRulesDirty && !callerMe?.isGuest) {
        try {
          const res = await invokeForAccountScope<{
            ok: boolean;
            feedbackRules?: typeof feedbackRules;
          }>('uac:updateMyFeedbackRules', feedbackRules);
          if (res?.feedbackRules) {
            setFeedbackRules(res.feedbackRules);
          }
          setFeedbackRulesDirty(false);
        } catch (fbErr) {
          setStatusBanner(
            `Local preferences saved, but per-user feedback rules save failed: ${
              fbErr instanceof Error ? fbErr.message : String(fbErr)
            }`
          );
          return;
        }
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
          setSettingsSaveSeq((seq) => seq + 1);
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


  return {
    isServerContext,
    onClose,
    onSaved,
    tab,
    setTab,
    devicesSubTab,
    setDevicesSubTab,
    librarySubTab,
    setLibrarySubTab,
    serverSubTab,
    setServerSubTab,
    dirPicker,
    setDirPicker,
    registeredDevices,
    setRegisteredDevices,
    binaryStatus,
    setBinaryStatus,
    checkingBinaries,
    setCheckingBinaries,
    form,
    setForm,
    settingsSaveSeq,
    saving,
    setSaving,
    testingTarget,
    setTestingTarget,
    testResults,
    setTestResults,
    statusBanner,
    setStatusBanner,
    shares,
    setShares,
    shareDraft,
    setShareDraft,
    runtimeInfo,
    setRuntimeInfo,
    autoOpenOnMtp,
    setAutoOpenOnMtp,
    credentialStoreLabel,
    setCredentialStoreLabel,
    sonicStats,
    setSonicStats,
    runningSonic,
    setRunningSonic,
    remoteSyncBusy,
    setRemoteSyncBusy,
    remoteProbe,
    setRemoteProbe,
    remotePinInput,
    setRemotePinInput,
    remotePinStatus,
    setRemotePinStatus,
    remoteServerForm,
    setRemoteServerForm,
    remoteServerLoading,
    setRemoteServerLoading,
    remoteServerError,
    setRemoteServerError,
    remoteApiDirty,
    setRemoteApiDirty,
    remoteHostDirty,
    setRemoteHostDirty,
    profileDisplayName,
    setProfileDisplayName,
    profileEmail,
    setProfileEmail,
    profilePhone,
    setProfilePhone,
    myListenbrainzToken,
    setMyListenbrainzToken,
    myListenbrainzUsername,
    setMyListenbrainzUsername,
    hasSavedPersonalLbToken,
    setHasSavedPersonalLbToken,
    testingPersonalLb,
    setTestingPersonalLb,
    personalLbTestResult,
    setPersonalLbTestResult,
    scrobbleQueueStats,
    setScrobbleQueueStats,
    syncingScrobbles,
    setSyncingScrobbles,
    curPassword,
    setCurPassword,
    newPassword,
    setNewPassword,
    confirmPassword,
    setConfirmPassword,
    profileBusy,
    setProfileBusy,
    apiKeys,
    setApiKeys,
    apiKeyLabel,
    setApiKeyLabel,
    apiKeyScopes,
    setApiKeyScopes,
    mintedApiKeyToken,
    setMintedApiKeyToken,
    apiKeyBusy,
    setApiKeyBusy,
    columnEditorProfile,
    setColumnEditorProfile,
    smartSchemaFields,
    setSmartSchemaFields,
    smartVisibleFields,
    setSmartVisibleFields,
    smartFieldsScope,
    setSmartFieldsScope,
    smartFieldsDirty,
    setSmartFieldsDirty,
    smartFieldsSaving,
    setSmartFieldsSaving,
    smartFieldFilter,
    setSmartFieldFilter,
    effectiveAppMode,
    prefsMode,
    isServerRole,
    isHeadlessServer,
    isClientRole,
    isRemoteClient,
    isDockerMode,
    isRuntimePendingInWebUi,
    isProfileLocked,
    hasElectronBridge,
    perms,
    canManageUac,
    canManageApiKeys,
    canManageServerSettings,
    isRemoteDesktopApiMode,
    isRemoteDesktopServerMode,
    visibleTabs,
    loadShares,
    loadScrobbleQueueStats,
    invokeForAccountScope,
    loadMyApiKeys,
    loadRemoteServerSettings,
    updateField,
    feedbackRules,
    updateFeedbackRule: <
      K extends
        | 'autoStarOnLove'
        | 'autoStarOnDislike'
        | 'autoLoveOnStarMin'
        | 'autoDislikeOnStarMax'
        | 'overwriteExistingRating',
    >(
      key: K,
      value: K extends 'overwriteExistingRating' ? boolean : number | null
    ) => {
      setFeedbackRules((prev) => ({ ...prev, [key]: value }));
      setFeedbackRulesDirty(true);
      if (key !== 'overwriteExistingRating') {
        updateField(key as keyof AppSettings, value as never);
      }
    },
    apiForm,
    updateApiField,
    serverHostForm,
    updateServerHostField,
    toggleServerSidebarVisibility,
    invokeForServerScope,
    sanitizeFormForSave,
    persistSmartPlaylistFieldPrefs,
    handleProbeRemoteServer,
    handleTriggerRemoteSync,
    browseDirectory,
    browseFile,
    runTest,
    handleSave,
  };
}

export type PrefsFormContext = ReturnType<typeof usePrefsForm>;
