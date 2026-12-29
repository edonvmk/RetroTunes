import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Usb,
  Sparkles,
  Plus,
  ShieldCheck,
  X,
} from 'lucide-react';
import { parseGenres } from './utils/genreParser';
import {
  AppSettings,
  ArrQueueItem,
  AudiobookRow,
  AuthState,
  BookRow,
  CacheStats,
  CallerMeResponse,
  DEFAULT_LOCAL_OWNER_PERMISSIONS,
  DeviceCatalog,
  DeviceInfo,
  EGeniusProfileRecord,
  IndexProgress,
  PendingApprovalsPayload,
  PhotoRow,
  PlaylistRow,
  RemoteAuthInfo,
  RolePermissions,
  RoleRecord,
  RuntimeModeInfo,
  SyncProgress,
  TrackExplanation,
  TrackRow,
  UserRecord,
  VideoRow,
} from './types';
import {
  appendAuthTokenParam,
  formatBytes,
  formatDuration,
  getConfiguredRemoteServerUrl,
  getMediaBaseUrl,
  getStoredAuthToken,
  invokeRpc,
  normalizeServerUrl,
  postPlaybackSync,
  probeAuthMe,
  probeRemoteServerAuth,
  resetSharedEventSource,
  setConfiguredRemoteServerUrl,
  setStoredAuthToken,
  subscribeEvent,
} from './bridge';
import { ServerSetupModal, ServerSignInGate } from './components/OnboardingAuthModals';
import { UacExternalModalTrigger } from './components/UacWorkspaceView';
import { LcdPlaybackHeader } from './components/LcdPlaybackHeader';
import { Sidebar, type NavSelection } from './components/shell/Sidebar';
import { MainStage } from './components/shell/MainStage';
import { ContextMenus } from './components/shell/ContextMenus';
import { ModalHost } from './components/shell/ModalHost';
import { ExplainTrackPopover } from './components/ExplainTrackPopover';
import { usePlaybackQueue } from './hooks/usePlaybackQueue';
import {
  DEFAULT_EGENIUS_COLUMNS,
  DEFAULT_LIBRARY_COLUMNS,
  DEFAULT_PLAYLIST_COLUMNS,
  mergeTableColumnsProfile,
  TableColumnConfig,
  VirtualizedTrackTableHandle,
} from './components/VirtualizedMediaViews';

export type { TableColumnConfig };

/**
 * Root RetroTunes Aqua application shell managing 4-phase boot, virtualized media
 * views, playback queue (shuffle/repeat), OS Media Session integration, and RBAC UI.
 *
 * @calledBy src/main.tsx
 * @calls LcdPlaybackHeader, createOsMediaSessionController, invokeRpc, subscribeEvent
 */
const TRACK_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export const App: React.FC = () => {
  // Core backend state
  const [mediaPort, setMediaPort] = useState<number>(0);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [runtimeInfo, setRuntimeInfo] = useState<RuntimeModeInfo | null>(null);
  const [authState, setAuthState] = useState<AuthState>({
    authenticated: false,
    mode: 'standalone',
    user: null,
    accessToken: null,
    expiresAt: null,
  });

  // Library & navigation
  const [nav, setNav] = useState<NavSelection>({ kind: 'music' });
  const [viewMode, setViewMode] = useState<'coverflow' | 'list' | 'grid'>('coverflow');
  const [searchQuery, setSearchQuery] = useState('');
  const [libraryAvailabilityFilter, setLibraryAvailabilityFilter] = useState<'all' | 'cached'>('all');
  const [expandedLocalCache, setExpandedLocalCache] = useState<boolean>(false);
  const searchQueryRef = useRef('');
  searchQueryRef.current = searchQuery;
  const [tracks, setTracks] = useState<TrackRow[]>([]);
  const [videos, setVideos] = useState<VideoRow[]>([]);
  const [books, setBooks] = useState<BookRow[]>([]);
  const [audiobooks, setAudiobooks] = useState<AudiobookRow[]>([]);
  const [photos, setPhotos] = useState<PhotoRow[]>([]);
  const [playlists, setPlaylists] = useState<PlaylistRow[]>([]);
  const [playlistTracks, setPlaylistTracks] = useState<TrackRow[]>([]);
  const playlistPositionMap = useMemo(() => {
    const map = new Map<number, number>();
    playlistTracks.forEach((t, i) => map.set(t.id, i + 1));
    return map;
  }, [playlistTracks]);

  const [playlistVideos, setPlaylistVideos] = useState<VideoRow[]>([]);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [arrQueue, setArrQueue] = useState<ArrQueueItem[]>([]);

  // Column browser filters
  const [selectedGenre, setSelectedGenre] = useState<string>('All');
  const [selectedArtist, setSelectedArtist] = useState<string>('All');
  const [selectedAlbum, setSelectedAlbum] = useState<string>('All');
  const [coverFlowIndex, setCoverFlowIndex] = useState<number>(0);

  // Sorting
  const [sortCol, setSortCol] = useState<keyof TrackRow>('artist');
  const [sortAsc, setSortAsc] = useState<boolean>(true);

  // Audio / Video Playback Engine
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const [currentTrack, setCurrentTrack] = useState<TrackRow | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [volume, setVolume] = useState(0.85);
  const [isMuted, setIsMuted] = useState(false);
  const isPlayingRef = useRef<boolean>(isPlaying);
  isPlayingRef.current = isPlaying;
  const volumeRef = useRef<number>(volume);
  volumeRef.current = volume;
  const isMutedRef = useRef<boolean>(isMuted);
  isMutedRef.current = isMuted;
  const mediaPortRef = useRef<number>(mediaPort);
  mediaPortRef.current = mediaPort;
  const toggleShuffleRef = useRef<() => void>(() => {});
  const cycleRepeatRef = useRef<() => void>(() => {});
  const [lcdMode, setLcdMode] = useState<'info' | 'spectrum' | 'db_sync' | 'epod_sync'>('info');
  const [activeLyrics, setActiveLyrics] = useState<string | null>(null);
  const [showLyricsModal, setShowLyricsModal] = useState(false);
  const [activeVideo, setActiveVideo] = useState<VideoRow | null>(null);
  const videoProgressSavedAtRef = useRef(0);

  // Background workers & progress
  const [indexProgress, setIndexProgress] = useState<IndexProgress>({
    running: false,
    phase: 'done',
    processed: 0,
    total: 0,
    currentFile: '',
    audioAdded: 0,
    videoAdded: 0,
  });
  const [syncProgress, setSyncProgress] = useState<SyncProgress>({
    running: false,
    deviceUuid: '',
    stage: 'Idle',
    processed: 0,
    total: 0,
    currentFile: '',
    lovedImported: 0,
    listenbrainzPushed: 0,
    lrcFetched: 0,
    tracksSynced: 0,
    videosSynced: 0,
    dotfilesCleaned: 0,
  });

  // Modals & Drag-and-Drop Playlist state
  const [showPreferences, setShowPreferences] = useState(false);
  const [prefsInitialTab, setPrefsInitialTab] = useState<'general' | 'genreMap'>('general');
  const [showAbout, setShowAbout] = useState(false);
  const [showSmartModal, setShowSmartModal] = useState(false);
  const [showAiPlaylistModal, setShowAiPlaylistModal] = useState(false);
  const [egeniusProfiles, setEgeniusProfiles] = useState<EGeniusProfileRecord[]>([]);
  const [egeniusStudioModal, setEgeniusStudioModal] = useState<
    | { mode: 'create'; seedTrack: TrackRow }
    | { mode: 'customize'; playlist: PlaylistRow; focusField?: 'limit' }
    | null
  >(null);
  const [showEgeniusOverflowMenu, setShowEgeniusOverflowMenu] = useState(false);
  const [explainPopover, setExplainPopover] = useState<{
    loading: boolean;
    track: TrackRow;
    explanation: TrackExplanation | null;
    error?: string;
    x: number;
    y: number;
  } | null>(null);
  const [editingPlaylist, setEditingPlaylist] = useState<PlaylistRow | null>(null);
  const [showNewPlaylistModal, setShowNewPlaylistModal] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState('New Playlist');
  const [newPlaylistMediaType, setNewPlaylistMediaType] = useState<'music' | 'video' | 'mixed'>('mixed');
  const [dragOverPlaylistId, setDragOverPlaylistId] = useState<number | null>(null);
  const [dragOverDeviceUuid, setDragOverDeviceUuid] = useState<string | null>(null);
  const [expandedDevices, setExpandedDevices] = useState<Record<string, boolean>>({});
  const [deviceCatalogs, setDeviceCatalogs] = useState<Record<string, DeviceCatalog>>({});
  const [selectedTrackIds, setSelectedTrackIds] = useState<number[]>([]);
  const trackTableRef = useRef<VirtualizedTrackTableHandle | null>(null);
  const refreshInFlightRef = useRef<Promise<void> | null>(null);
  const refreshQueuedQueryRef = useRef<string | null>(null);
  const isInitialSearchMountRef = useRef(true);
  const hasStartedBootRef = useRef(false);
  const [smartExclusions, setSmartExclusions] = useState<
    { track: TrackRow; scope: 'playlist' | 'global' }[]
  >([]);
  const [showIgnoredModal, setShowIgnoredModal] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    kind:
      | 'track'
      | 'playlist_track'
      | 'smart_track'
      | 'video'
      | 'device_item'
      | 'playlist'
      | 'uac_header'
      | 'uac_role'
      | 'uac_user'
      | 'uac_role_member';
    track?: TrackRow;
    video?: VideoRow;
    playlist?: PlaylistRow;
    playlistId?: number;
    deviceUuid?: string;
    devicePath?: string;
    storageId?: string;
    title?: string;
    uacRole?: RoleRecord;
    uacUser?: UserRecord;
    uacRoleId?: number;
  } | null>(null);
  const [initialLoading, setInitialLoading] = useState<boolean>(false);
  const [bootStatus, setBootStatus] = useState<string | null>('Initializing UI...');
  const [detailItem, setDetailItem] = useState<
    { kind: 'track'; track: TrackRow } | { kind: 'video'; video: VideoRow } | null
  >(null);
  const [toastBanner, setToastBanner] = useState<string | null>(null);
  const [showAddDeviceWizard, setShowAddDeviceWizard] = useState(false);
  const [showUploadWizard, setShowUploadWizard] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [showPinUnlockModal, setShowPinUnlockModal] = useState(false);
  const [showServerSetupModal, setShowServerSetupModal] = useState(false);
  const [showClientOnboardingModal, setShowClientOnboardingModal] = useState(false);
  const [activeAuthInfo, setActiveAuthInfo] = useState<RemoteAuthInfo | null>(null);
  const [onboardingServerUrl, setOnboardingServerUrl] = useState<string | undefined>(undefined);
  const [callerMe, setCallerMe] = useState<CallerMeResponse>(() => ({
    user: null,
    username: 'local-owner',
    displayName: 'Local Owner',
    roles: ['Label'],
    isGuest: false,
    isSuperAdmin: true,
    authSource: 'local-owner',
    permissions: DEFAULT_LOCAL_OWNER_PERMISSIONS,
  }));
  const [uacRoles, setUacRoles] = useState<RoleRecord[]>([]);
  const [uacUsers, setUacUsers] = useState<UserRecord[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<PendingApprovalsPayload>({
    uploads: [],
    storeRequests: [],
  });
  const [pendingApprovalCount, setPendingApprovalCount] = useState<number>(0);
  const [dragOverUacRoleId, setDragOverUacRoleId] = useState<number | null>(null);
  const [uacModalTrigger, setUacModalTrigger] = useState<UacExternalModalTrigger | null>(null);
  const hasRecordedPlayRef = useRef<number | null>(null);

  // Configurable Columns (Library / Standard Playlist / eGenius Playlist) + TV Show Selection
  const [libraryColumns, setLibraryColumns] = useState<TableColumnConfig[]>(DEFAULT_LIBRARY_COLUMNS);
  const [playlistColumns, setPlaylistColumns] = useState<TableColumnConfig[]>(DEFAULT_PLAYLIST_COLUMNS);
  const [egeniusColumns, setEgeniusColumns] = useState<TableColumnConfig[]>(DEFAULT_EGENIUS_COLUMNS);
  const [showColumnPopover, setShowColumnPopover] = useState<boolean>(false);
  const [selectedTvShow, setSelectedTvShow] = useState<string | null>(null);
  const [selectedTvSeason, setSelectedTvSeason] = useState<number | 'All'>('All');
  const [dragOverView, setDragOverView] = useState<'tv' | 'movies' | null>(null);
  const [syncingPopularity, setSyncingPopularity] = useState<boolean>(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1.0);
  const [webAuthGate, setWebAuthGate] = useState<'none' | 'checking' | 'setup' | 'signin'>(
    () => (typeof window !== 'undefined' && !window.rtunesElectron ? 'checking' : 'none')
  );
  const selectedTrackIdSet = useMemo(() => new Set(selectedTrackIds), [selectedTrackIds]);

  const activeColumnProfileKind: 'library' | 'playlist' | 'egenius' = useMemo(() => {
    if (nav.kind === 'playlist') {
      const activePl = playlists.find((p) => p.id === nav.id);
      if (activePl?.egenius_seed_track_id) return 'egenius';
      return 'playlist';
    }
    return 'library';
  }, [nav, playlists]);

  const tableColumns = useMemo(
    () =>
      activeColumnProfileKind === 'egenius'
        ? egeniusColumns
        : activeColumnProfileKind === 'playlist'
        ? playlistColumns
        : libraryColumns,
    [activeColumnProfileKind, egeniusColumns, playlistColumns, libraryColumns]
  );

  useEffect(() => {
    setShowEgeniusOverflowMenu(false);
    setShowColumnPopover(false);
  }, [nav]);

  const isRemoteClientMode =
    settings?.appMode === 'client' && settings?.clientSource === 'remote';

  const isDesktopRemoteClient = useMemo(
    () =>
      Boolean(
        window.rtunesElectron &&
          (settings?.appMode === 'client' || settings?.appMode === 'headless-client') &&
          settings?.clientSource === 'remote'
      ),
    [settings?.appMode, settings?.clientSource]
  );

  const isServerContext = useMemo(() => {
    if (!window.rtunesElectron) return true;
    const mode = settings?.appMode || 'client';
    return (
      mode === 'desktop-server' ||
      mode === 'headless-server' ||
      (mode === 'client' && settings?.clientSource === 'remote')
    );
  }, [settings?.appMode, settings?.clientSource]);

  const effectivePerms: RolePermissions = useMemo(() => {
    if (!isServerContext) return DEFAULT_LOCAL_OWNER_PERMISSIONS;
    if (callerMe.isSuperAdmin) return DEFAULT_LOCAL_OWNER_PERMISSIONS;
    return callerMe.permissions || DEFAULT_LOCAL_OWNER_PERMISSIONS;
  }, [isServerContext, callerMe]);

  const isRemoteSession = useMemo(
    () => Boolean(!window.rtunesElectron || isDesktopRemoteClient),
    [isDesktopRemoteClient]
  );

  const isStandaloneAuthMode = useMemo(() => {
    if (callerMe.serverAuthMode) return callerMe.serverAuthMode === 'standalone';
    if (!isDesktopRemoteClient && settings?.authMode) return settings.authMode === 'standalone';
    return false;
  }, [callerMe.serverAuthMode, isDesktopRemoteClient, settings?.authMode]);

  const canViewRbac = useMemo(() => {
    if (!isServerContext || isStandaloneAuthMode) return false;
    if (callerMe.isSuperAdmin) return true;
    return isRemoteSession
      ? effectivePerms.viewRemoteRbac >= 1
      : effectivePerms.manageUac >= 1 || effectivePerms.viewRemoteRbac >= 1;
  }, [isServerContext, isStandaloneAuthMode, callerMe.isSuperAdmin, isRemoteSession, effectivePerms]);

  const canEditRbac = useMemo(
    () => canViewRbac && (callerMe.isSuperAdmin || effectivePerms.manageUac >= 1),
    [canViewRbac, callerMe.isSuperAdmin, effectivePerms.manageUac]
  );

  const visibleTrackColumns = useMemo(
    () =>
      tableColumns.filter(
        (c) => c.visible && (effectivePerms.localCacheTier > 0 || c.id !== 'cache')
      ),
    [tableColumns, effectivePerms.localCacheTier]
  );

  const refreshEGeniusProfiles = async () => {
    try {
      const list = await invokeRpc<EGeniusProfileRecord[]>('egenius:listProfiles');
      if (Array.isArray(list)) {
        setEgeniusProfiles(list);
      }
    } catch {
      // ignore if feature disabled or unauthenticated
    }
  };

  const refreshUacState = async (
    cfgOverride?: AppSettings | null
  ): Promise<CallerMeResponse | null> => {
    const cfg = cfgOverride ?? settings;
    const inServerCtx =
      !window.rtunesElectron ||
      cfg?.appMode === 'desktop-server' ||
      cfg?.appMode === 'headless-server' ||
      (cfg?.appMode === 'client' && cfg?.clientSource === 'remote');
    if (!inServerCtx) {
      const localOwnerMe: CallerMeResponse = {
        user: null,
        username: 'local-owner',
        displayName: 'Local Owner',
        roles: ['Label'],
        isGuest: false,
        isSuperAdmin: true,
        authSource: 'local-owner',
        permissions: DEFAULT_LOCAL_OWNER_PERMISSIONS,
      };
      setCallerMe(localOwnerMe);
      setUacRoles([]);
      setUacUsers([]);
      setPendingApprovals({ uploads: [], storeRequests: [] });
      setPendingApprovalCount(0);
      void refreshEGeniusProfiles();
      return localOwnerMe;
    }
    const inRemoteSession = Boolean(
      !window.rtunesElectron ||
        ((cfg?.appMode === 'client' || cfg?.appMode === 'headless-client') &&
          cfg?.clientSource === 'remote')
    );
    try {
      const me = await invokeRpc<CallerMeResponse>('uac:getMe');
      setCallerMe(me);
      const inStandaloneAuth =
        (me.serverAuthMode || (!inRemoteSession ? cfg?.authMode : undefined)) === 'standalone';
      const canView =
        !inStandaloneAuth &&
        (me.isSuperAdmin ||
          (inRemoteSession
            ? me.permissions.viewRemoteRbac >= 1
            : me.permissions.manageUac >= 1 || me.permissions.viewRemoteRbac >= 1));
      const canManage = canView && (me.isSuperAdmin || me.permissions.manageUac >= 1);
      const canModerate =
        !inStandaloneAuth &&
        (canManage || me.permissions.approveUploads >= 1 || me.permissions.approveStore >= 1);
      if (canView) {
        const [rolesList, usersList] = await Promise.all([
          invokeRpc<RoleRecord[]>('uac:listRoles').catch(() => [] as RoleRecord[]),
          invokeRpc<UserRecord[]>('uac:listUsers').catch(() => [] as UserRecord[]),
        ]);
        setUacRoles(Array.isArray(rolesList) ? rolesList : []);
        setUacUsers(Array.isArray(usersList) ? usersList : []);
      } else {
        setUacRoles([]);
        setUacUsers([]);
      }
      if (canModerate) {
        const pending = await invokeRpc<PendingApprovalsPayload>('uac:listPendingApprovals').catch(
          () => ({ uploads: [], storeRequests: [] })
        );
        setPendingApprovals(pending);
        setPendingApprovalCount(pending.uploads.length + pending.storeRequests.length);
      } else {
        setPendingApprovals({ uploads: [], storeRequests: [] });
        setPendingApprovalCount(0);
      }
      if (me.isSuperAdmin || me.permissions.featEgenius > 0) {
        void refreshEGeniusProfiles();
      }
      return me;
    } catch {
      // Unauthenticated before setup/login completes
      return null;
    }
  };

  const applyLoadedTableColumns = (cfg: AppSettings) => {
    setLibraryColumns(mergeTableColumnsProfile(cfg.tableColumnsJson, DEFAULT_LIBRARY_COLUMNS));
    setPlaylistColumns(mergeTableColumnsProfile(cfg.playlistColumnsJson, DEFAULT_PLAYLIST_COLUMNS));
    setEgeniusColumns(mergeTableColumnsProfile(cfg.egeniusPlaylistColumnsJson, DEFAULT_EGENIUS_COLUMNS));
    if (typeof cfg.shuffleEnabled === 'boolean') {
      setShuffleEnabled(cfg.shuffleEnabled);
    }
    if (
      cfg.repeatMode === 'off' ||
      cfg.repeatMode === 'all' ||
      cfg.repeatMode === 'one'
    ) {
      setRepeatMode(cfg.repeatMode);
    }
  };

  // Ordered 4-phase boot: 1. UI/UX First -> 2. Server Connection -> 3. Database -> 4. Everything Else
  const runOrderedStartup = async () => {
    try {
      // Phase 1 / Step A: Lightweight config & profile hydration while Aqua UI is already mounted
      setBootStatus('Loading profile & configuration...');
      if (!window.rtunesElectron) {
        try {
          const info = await probeRemoteServerAuth();
          setActiveAuthInfo(info);
          if (info.needsSetup) {
            setWebAuthGate('setup');
            setBootStatus(null);
            return;
          }
          const meCheck = await probeAuthMe();
          if (!meCheck.ok) {
            setWebAuthGate('signin');
            setBootStatus(null);
            return;
          }
          setWebAuthGate('none');
        } catch {
          setWebAuthGate('signin');
          setBootStatus(null);
          return;
        }
      }

      const [port, cfg, rt, auth] = await Promise.all([
        invokeRpc<number>('media:port'),
        invokeRpc<AppSettings>('settings:get'),
        invokeRpc<RuntimeModeInfo>('system:runtimeInfo').catch(() => null),
        invokeRpc<AuthState>('auth:getState'),
      ]);
      setMediaPort(port);
      setSettings(cfg);
      if (rt) setRuntimeInfo(rt);
      setAuthState(auth);
      applyLoadedTableColumns(cfg);
      if (window.rtunesElectron && cfg.hasCompletedOnboarding === false && cfg.appMode === 'client') {
        setShowClientOnboardingModal(true);
      }

      // Phase 2: If connected to server, attempt connection & auth/UAC check first
      const normalizedRemoteUrl = normalizeServerUrl(cfg.dockerServerUrl);
      const isRemoteMode =
        (cfg.appMode === 'client' || cfg.appMode === 'headless-client') &&
        cfg.clientSource === 'remote' &&
        Boolean(normalizedRemoteUrl);

      if (isRemoteMode) {
        const prevUrl = getConfiguredRemoteServerUrl();
        const prevToken = getStoredAuthToken();
        if (prevUrl !== normalizedRemoteUrl) {
          setConfiguredRemoteServerUrl(normalizedRemoteUrl);
        }
        if (auth.remoteServerToken && !prevToken) {
          await setStoredAuthToken(auth.remoteServerToken, normalizedRemoteUrl);
        }
        if (prevUrl !== normalizedRemoteUrl || (auth.remoteServerToken && !prevToken)) {
          resetSharedEventSource();
        }
      }

      let serverReachable = false;
      let needsInteractiveSetupOrGate = false;
      if (isRemoteMode) {
        setBootStatus(`Connecting to server (${normalizedRemoteUrl})...`);
        try {
          const [info, me] = await Promise.all([
            probeRemoteServerAuth(normalizedRemoteUrl),
            refreshUacState(cfg),
          ]);
          serverReachable = true;
          setActiveAuthInfo(info);
          setOnboardingServerUrl(normalizedRemoteUrl);
          if (info.needsSetup) {
            needsInteractiveSetupOrGate = true;
            setShowServerSetupModal(true);
          } else if (
            info.authGateEnabled &&
            info.authMode !== 'standalone' &&
            !info.allowGuestRoadie &&
            (!me || me.isGuest)
          ) {
            const awaitingMainBootVerify =
              Boolean(window.rtunesElectron) &&
              Boolean((auth as any)?.hasRemoteServerToken) &&
              !(auth as any)?.authenticated;
            if (!awaitingMainBootVerify) {
              needsInteractiveSetupOrGate = true;
              setShowPinUnlockModal(true);
            }
          }
        } catch {
          serverReachable = false;
          void refreshUacState(cfg);
          showToast('Remote server unreachable — using offline local library.');
        }
      } else {
        void refreshUacState(cfg);
      }

      // Phase 3: Load primary music database & playlists
      setBootStatus('Loading library database...');
      const [pls, trks] = await Promise.all([
        invokeRpc<PlaylistRow[]>('playlists:list').catch(() => [] as PlaylistRow[]),
        invokeRpc<TrackRow[]>('tracks:search', '', 200000).catch(() => [] as TrackRow[]),
      ]);
      setPlaylists(Array.isArray(pls) ? pls : []);
      setTracks(Array.isArray(trks) ? trks : []);
      setBootStatus(null);

      // Phase 4: Yield to paint, then load secondary media, devices, cache, and background delta sync
      await new Promise<void>((resolve) => setTimeout(resolve, 40));
      const [vids, bks, abs, phs, devs, cStats, latePort] = await Promise.all([
        invokeRpc<VideoRow[]>('videos:search', '').catch(() => [] as VideoRow[]),
        invokeRpc<BookRow[]>('books:list').catch(() => [] as BookRow[]),
        invokeRpc<AudiobookRow[]>('audiobooks:list').catch(() => [] as AudiobookRow[]),
        invokeRpc<PhotoRow[]>('photos:list').catch(() => [] as PhotoRow[]),
        invokeRpc<DeviceInfo[]>('devices:list').catch(() => [] as DeviceInfo[]),
        invokeRpc<CacheStats | null>('cache:stats').catch(() => null),
        port > 0 ? Promise.resolve(port) : invokeRpc<number>('media:port').catch(() => 0),
      ]);
      if (latePort > 0 && latePort !== port) setMediaPort(latePort);
      setVideos(Array.isArray(vids) ? vids : []);
      setBooks(Array.isArray(bks) ? bks : []);
      setAudiobooks(Array.isArray(abs) ? abs : []);
      setPhotos(Array.isArray(phs) ? phs : []);
      setDevices(Array.isArray(devs) ? devs : []);
      if (cStats) setCacheStats(cStats);

      if (window.rtunesElectron && isRemoteMode && serverReachable && !needsInteractiveSetupOrGate) {
        void invokeRpc('sync:remoteDelta', normalizedRemoteUrl).catch(() => {});
      }
    } finally {
      setBootStatus(null);
      setInitialLoading(false);
    }
  };

  // Initial load & IPC event subscriptions (coalesced single-flight)
  const runRefreshAllData = async (q: string) => {
    try {
      const [port, cfg, rt, auth, pls, devs, cStats] = await Promise.all([
        invokeRpc<number>('media:port'),
        invokeRpc<AppSettings>('settings:get'),
        invokeRpc<RuntimeModeInfo>('system:runtimeInfo').catch(() => null),
        invokeRpc<AuthState>('auth:getState'),
        invokeRpc<PlaylistRow[]>('playlists:list'),
        invokeRpc<DeviceInfo[]>('devices:list'),
        invokeRpc<CacheStats>('cache:stats'),
      ]);
      setMediaPort(port);
      setSettings(cfg);
      if (rt) setRuntimeInfo(rt);
      const normalizedRemoteUrl = normalizeServerUrl(cfg.dockerServerUrl);
      const isRemoteMode =
        (cfg.appMode === 'client' || cfg.appMode === 'headless-client') &&
        cfg.clientSource === 'remote' &&
        Boolean(normalizedRemoteUrl);
      if (isRemoteMode) {
        const prevUrl = getConfiguredRemoteServerUrl();
        const prevToken = getStoredAuthToken();
        if (prevUrl !== normalizedRemoteUrl) {
          setConfiguredRemoteServerUrl(normalizedRemoteUrl);
        }
        if (auth.remoteServerToken && !prevToken) {
          await setStoredAuthToken(auth.remoteServerToken, normalizedRemoteUrl);
        }
        if (prevUrl !== normalizedRemoteUrl || (auth.remoteServerToken && !prevToken)) {
          resetSharedEventSource();
        }
      }
      void refreshUacState(cfg);
      if (isRemoteMode) {
        void probeRemoteServerAuth(normalizedRemoteUrl)
          .then((info) => {
            setActiveAuthInfo(info);
            setOnboardingServerUrl(normalizedRemoteUrl);
          })
          .catch(() => {});
      }
      if (window.rtunesElectron && cfg.hasCompletedOnboarding === false && cfg.appMode === 'client') {
        setShowClientOnboardingModal(true);
      }
      applyLoadedTableColumns(cfg);
      setAuthState(auth);
      setPlaylists(Array.isArray(pls) ? pls : []);
      setDevices(Array.isArray(devs) ? devs : []);
      setCacheStats(cStats);

      const activeQ = q ?? searchQueryRef.current;
      const [trks, vids, bks, abs, phs] = await Promise.all([
        invokeRpc<TrackRow[]>('tracks:search', activeQ, 200000),
        invokeRpc<VideoRow[]>('videos:search', activeQ),
        invokeRpc<BookRow[]>('books:list').catch(() => [] as BookRow[]),
        invokeRpc<AudiobookRow[]>('audiobooks:list').catch(() => [] as AudiobookRow[]),
        invokeRpc<PhotoRow[]>('photos:list').catch(() => [] as PhotoRow[]),
      ]);
      if (searchQueryRef.current === activeQ) {
        setTracks(trks);
        setVideos(vids);
      } else {
        const latestQ = searchQueryRef.current;
        const [latestTrks, latestVids] = await Promise.all([
          invokeRpc<TrackRow[]>('tracks:search', latestQ, 200000),
          invokeRpc<VideoRow[]>('videos:search', latestQ),
        ]);
        if (searchQueryRef.current === latestQ) {
          setTracks(latestTrks);
          setVideos(latestVids);
        }
      }
      setBooks(bks);
      setAudiobooks(abs);
      setPhotos(phs);
    } finally {
      setInitialLoading(false);
    }
  };

  const refreshAllData = (q?: string): Promise<void> => {
    const resolvedQ = q !== undefined ? q : searchQueryRef.current;
    if (refreshInFlightRef.current) {
      refreshQueuedQueryRef.current = resolvedQ;
      return refreshInFlightRef.current;
    }
    const p = (async () => {
      try {
        await runRefreshAllData(resolvedQ);
        while (refreshQueuedQueryRef.current !== null) {
          const nextQ = refreshQueuedQueryRef.current;
          refreshQueuedQueryRef.current = null;
          await runRefreshAllData(nextQ);
        }
      } finally {
        refreshInFlightRef.current = null;
        refreshQueuedQueryRef.current = null;
      }
    })();
    refreshInFlightRef.current = p;
    return p;
  };

  const handleRemoteSessionEnded = (reason: 'expired' | 'signed-out', serverUrl?: string) => {
    const preservedUrl =
      normalizeServerUrl(serverUrl) ||
      normalizeServerUrl(settings?.dockerServerUrl) ||
      getConfiguredRemoteServerUrl() ||
      '';
    setStoredAuthToken(null);
    if (!window.rtunesElectron) {
      if (preservedUrl) {
        setConfiguredRemoteServerUrl(preservedUrl);
        setOnboardingServerUrl(preservedUrl);
      }
      resetSharedEventSource();
    } else {
      setConfiguredRemoteServerUrl(null);
      if (preservedUrl) {
        setOnboardingServerUrl(preservedUrl);
      }
      resetSharedEventSource();
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
    }
    setCurrentTrack(null);
    setIsPlaying(false);
    setActiveLyrics(null);
    setTracks([]);
    setVideos([]);
    setPlaylists([]);
    setPlaylistTracks([]);
    setBooks([]);
    setAudiobooks([]);
    setPhotos([]);
    setDetailItem(null);
    setShowPreferences(false);
    if (!window.rtunesElectron) {
      setWebAuthGate('signin');
      return;
    }
    setSettings((prev) =>
      prev
        ? {
            ...prev,
            clientSource: 'local',
            remoteServerToken: '',
            ...(preservedUrl ? { dockerServerUrl: preservedUrl } : {}),
          }
        : prev
    );
    setNav({ kind: 'music' });
    setCallerMe({
      user: null,
      username: 'local-owner',
      displayName: 'Local Owner',
      roles: ['Label'],
      isGuest: false,
      isSuperAdmin: true,
      authSource: 'local-owner',
      permissions: DEFAULT_LOCAL_OWNER_PERMISSIONS,
    });
    showToast(
      reason === 'expired'
        ? 'Remote session expired — switched to Standalone Local Library (server address saved).'
        : 'Signed out — switched to Standalone Local Library (server address saved).'
    );
    void refreshAllData('');
    void refreshUacState();
  };
  const handleRemoteSessionEndedRef = useRef(handleRemoteSessionEnded);
  handleRemoteSessionEndedRef.current = handleRemoteSessionEnded;

  const openServerAuthModal = async (
    explicitUrl?: string,
    explicitInfo?: RemoteAuthInfo | null
  ) => {
    const targetUrl =
      normalizeServerUrl(explicitUrl) ||
      normalizeServerUrl(settings?.dockerServerUrl) ||
      getConfiguredRemoteServerUrl() ||
      undefined;
    if (targetUrl) {
      setOnboardingServerUrl(targetUrl);
    }
    if (explicitInfo !== undefined) {
      setActiveAuthInfo(explicitInfo);
    }
    try {
      const info = await probeRemoteServerAuth(targetUrl);
      setActiveAuthInfo(info);
      if (info.needsSetup) {
        setShowServerSetupModal(true);
      } else {
        setShowPinUnlockModal(true);
      }
    } catch {
      if (explicitInfo === undefined) {
        setActiveAuthInfo(null);
      }
      setShowPinUnlockModal(true);
    }
  };

  useEffect(() => {
    if (!isServerContext || callerMe.isSuperAdmin) return;
    const p = effectivePerms;
    const vis =
      settings?.appMode === 'desktop-server' || settings?.appMode === 'headless-server'
        ? settings?.serverSidebarVisibility
        : undefined;
    const allowed: Record<string, boolean> = {
      music: (!vis || vis.music !== false) && p.libMusic > 0,
      movies: (!vis || vis.movies !== false) && p.libMovies > 0,
      tv: (!vis || vis.tvShows !== false) && p.libTvShows > 0,
      music_videos: (!vis || vis.musicVideos !== false) && p.libMusicVideos > 0,
      audiobooks: (!vis || vis.audiobooks !== false) && p.libAudiobooks > 0,
      books: (!vis || vis.books !== false) && p.libBooks > 0,
      photos: (!vis || vis.photos !== false) && p.libPhotos > 0,
      cache: p.localCacheTier > 0,
      store: (!vis || vis.store !== false) && p.storeRequest > 0,
      downloads: (!vis || vis.store !== false) && p.storeRequest > 0,
      device: (!vis || vis.devices !== false) && p.featDevicesSync > 0,
      playlist: true,
      uac_role: canViewRbac,
      uac_all_users: canViewRbac,
      uac_approvals: !isStandaloneAuthMode && (canEditRbac || p.approveUploads > 0 || p.approveStore > 0),
    };
    if (allowed[nav.kind] === false) {
      const order: NavSelection[] = [
        { kind: 'music' },
        { kind: 'movies' },
        { kind: 'tv' },
        { kind: 'music_videos' },
        { kind: 'audiobooks' },
        { kind: 'books' },
        { kind: 'photos' },
        { kind: 'cache' },
      ];
      const nextNav = order.find((candidate) => allowed[candidate.kind]);
      if (nextNav) setNav(nextNav);
    }
  }, [
    isServerContext,
    callerMe.isSuperAdmin,
    effectivePerms,
    canViewRbac,
    canEditRbac,
    settings?.appMode,
    settings?.serverSidebarVisibility,
    nav.kind,
  ]);

  useEffect(() => {
    if (nav.kind !== 'device' || settings?.showOfflineDevices) return;
    const activeDev = devices.find((d) => d.uuid === nav.uuid);
    if (!activeDev) return;
    const connected =
      activeDev.transport_mode === 'mtp' || activeDev.mount_path.startsWith('mtp://')
        ? Boolean(activeDev.mtp_connected)
        : Boolean(activeDev.storage?.mounted);
    if (!connected) {
      setNav({ kind: 'music' });
    }
  }, [devices, nav, settings?.showOfflineDevices]);

  useEffect(() => {
    if (!hasStartedBootRef.current) {
      hasStartedBootRef.current = true;
      void runOrderedStartup();
    }

    let lastBatchRefreshAt = 0;
    let batchRefreshInFlight = false;
    const unsubIdx = subscribeEvent<IndexProgress>('indexer:progress', (prog) => {
      if (!prog) return;
      setIndexProgress(prog);
      if (!prog.running && prog.phase === 'done') {
        void refreshAllData();
      }
    });
    const unsubBatch = subscribeEvent<IndexProgress>('indexer:batchCommitted', () => {
      const now = Date.now();
      if (batchRefreshInFlight || now - lastBatchRefreshAt < 8000) return;
      lastBatchRefreshAt = now;
      batchRefreshInFlight = true;
      const activeQ = searchQueryRef.current;
      void Promise.all([
        invokeRpc<TrackRow[]>('tracks:search', activeQ, 200000).then((trks) => {
          if (searchQueryRef.current === activeQ) setTracks(trks);
        }),
        invokeRpc<VideoRow[]>('videos:search', activeQ).then((vids) => {
          if (searchQueryRef.current === activeQ) setVideos(vids);
        }),
      ]).finally(() => {
        batchRefreshInFlight = false;
      });
    });
    const unsubCache = subscribeEvent<CacheStats>('cache:status', (st) => {
      setCacheStats(st);
    });
    const unsubSync = subscribeEvent<SyncProgress>('device:syncProgress', (sp) => {
      setSyncProgress(sp);
    });
    const unsubDevChanged = subscribeEvent('devices:changed', () => {
      void invokeRpc<DeviceInfo[]>('devices:list').then((devs) =>
        setDevices(Array.isArray(devs) ? devs : [])
      );
    });
    const unsubCatalogUpdated = subscribeEvent<{ uuid: string; catalog: DeviceCatalog }>(
      'devices:catalogUpdated',
      ({ uuid, catalog }) => {
        setDeviceCatalogs((prev) => ({ ...prev, [uuid]: catalog }));
      }
    );
    const unsubMtpLock = subscribeEvent<string | null>('devices:mtpLockWarning', (msg) => {
      if (msg) {
        setToastBanner(msg);
      }
    });

    const unsubOpenAbout = subscribeEvent<void>('ui:openAbout', () => {
      setShowAbout(true);
    });
    const unsubOpenPrefs = subscribeEvent<void>('ui:openPreferences', () => {
      setShowPreferences(true);
    });
    const unsubMediaCmd = subscribeEvent<{ action?: string }>('media:command', (payload) => {
      switch (payload?.action) {
        case 'play':
          void mediaSessionHandlersRef.current.onPlay();
          break;
        case 'pause':
          mediaSessionHandlersRef.current.onPause();
          break;
        case 'togglePlayPause':
          if (isPlayingRef.current) {
            mediaSessionHandlersRef.current.onPause();
          } else {
            void mediaSessionHandlersRef.current.onPlay();
          }
          break;
        case 'nexttrack':
          mediaSessionHandlersRef.current.onNextTrack();
          break;
        case 'previoustrack':
          mediaSessionHandlersRef.current.onPreviousTrack();
          break;
        case 'toggleShuffle':
          toggleShuffleRef.current();
          break;
        case 'cycleRepeat':
          cycleRepeatRef.current();
          break;
        default:
          break;
      }
    });
    const unsubBinaryProgress = subscribeEvent<{ running: boolean; stage: string; percent?: number }>(
      'transcoder:binaryProgress',
      (bp) => {
        if (bp.stage) {
          setToastBanner(bp.stage);
        }
      }
    );
    const unsubLibraryUpdated = subscribeEvent<{
      current_rev?: number;
      source?: string;
      _fromRemoteSse?: boolean;
      incremental?: boolean;
      upsertedCount?: number;
      deletedCount?: number;
    }>('library:updated', (payload) => {
      if (payload?.source === 'local-track-state' && !payload?._fromRemoteSse) {
        void invokeRpc<PlaylistRow[]>('playlists:list')
          .then((pls) => {
            if (Array.isArray(pls)) setPlaylists(pls);
          })
          .catch(() => {});
        return;
      }
      if (payload?.source === 'remote-delta-applied') {
        if (payload.incremental) {
          void invokeRpc<PlaylistRow[]>('playlists:list')
            .then((pls) => {
              if (Array.isArray(pls)) setPlaylists(pls);
            })
            .catch(() => {});
          return;
        }
        void refreshAllData();
        return;
      }
      const remoteUrl = getConfiguredRemoteServerUrl();
      if (payload?._fromRemoteSse && remoteUrl && window.rtunesElectron) {
        void invokeRpc('sync:remoteDelta', remoteUrl).catch(() => {});
        return;
      }
      void refreshAllData();
    });
    const unsubUacPerms = subscribeEvent('uac:permissions-updated', () => {
      void refreshUacState();
    });
    const unsubUacApprovals = subscribeEvent<{ pendingCount?: number }>(
      'uac:approvals-updated',
      (payload) => {
        if (typeof payload?.pendingCount === 'number') {
          setPendingApprovalCount(payload.pendingCount);
        }
        void refreshUacState();
      }
    );
    const unsubLyricsUpdated = subscribeEvent<{ trackId?: number; lyrics?: string | null }>(
      'tracks:lyricsUpdated',
      (payload) => {
        if (!payload || typeof payload.trackId !== 'number') return;
        if (currentTrackRef.current?.id === payload.trackId) {
          setActiveLyrics(payload.lyrics ?? null);
        }
      }
    );

    const unsubSessionVerified = subscribeEvent<{
      serverUrl?: string;
      caller?: CallerMeResponse | null;
    }>('auth:sessionVerified', (payload) => {
      if (payload?.caller) {
        setCallerMe(payload.caller);
      }
      setShowPinUnlockModal(false);
      void refreshUacState();
      void refreshAllData('');
    });

    const unsubSessionExpired = subscribeEvent<{ serverUrl?: string }>(
      'auth:sessionExpired',
      (payload) => {
        handleRemoteSessionEndedRef.current('expired', payload?.serverUrl);
      }
    );

    const handleAuthRequired = () => {
      handleRemoteSessionEndedRef.current('expired');
    };
    window.addEventListener('rtunes:auth-required', handleAuthRequired);

    return () => {
      window.removeEventListener('rtunes:auth-required', handleAuthRequired);
      unsubSessionVerified();
      unsubSessionExpired();
      unsubOpenAbout();
      unsubOpenPrefs();
      unsubMediaCmd();
      unsubBinaryProgress();
      unsubLibraryUpdated();
      unsubUacPerms();
      unsubUacApprovals();
      unsubLyricsUpdated();
      unsubIdx();
      unsubBatch();
      unsubCache();
      unsubSync();
      unsubDevChanged();
      unsubCatalogUpdated();
      unsubMtpLock();
    };
  }, []);

  // Load device catalogs for connected devices
  useEffect(() => {
    for (const dev of devices) {
      const connected = Boolean(dev.storage?.mounted || dev.mtp_connected);
      if (connected && !deviceCatalogs[dev.uuid]) {
        void invokeRpc<DeviceCatalog>('devices:getCatalog', dev.uuid)
          .then((cat) => setDeviceCatalogs((prev) => ({ ...prev, [dev.uuid]: cat })))
          .catch(() => {});
      }
    }
  }, [devices]);

  // Load smart playlist exclusions when viewing a smart playlist
  useEffect(() => {
    setSelectedTrackIds([]);
    if (nav.kind === 'playlist') {
      const pl = playlists.find((p) => p.id === nav.id);
      if (pl?.is_smart) {
        void invokeRpc<{ track: TrackRow; scope: 'playlist' | 'global' }[]>(
          'playlists:getExclusions',
          pl.id
        )
          .then(setSmartExclusions)
          .catch(() => setSmartExclusions([]));
        return;
      }
    }
    setSmartExclusions([]);
  }, [nav, playlists]);

  // Dismiss context menu / explain popover on outside click or Escape, and support Delete/Backspace in manual playlists
  useEffect(() => {
    const closeMenu = () => {
      setContextMenu(null);
      setExplainPopover(null);
    };
    const onKeyDown = async (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
        setExplainPopover(null);
        return;
      }
      if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        nav.kind === 'playlist' &&
        selectedTrackIds.length > 0
      ) {
        const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
        const pl = playlists.find((p) => p.id === nav.id);
        if (!pl || pl.is_smart) return;
        e.preventDefault();
        for (const tid of selectedTrackIds) {
          await invokeRpc('playlists:removeTrack', pl.id, tid);
        }
        setSelectedTrackIds([]);
        const trks = await invokeRpc<TrackRow[]>('playlists:getTracks', pl.id);
        setPlaylistTracks(trks);
        const updatedPls = await invokeRpc<PlaylistRow[]>('playlists:list');
        setPlaylists(updatedPls);
        showToast(`Removed ${selectedTrackIds.length} track(s) from "${pl.name}".`);
      }
    };
    window.addEventListener('click', closeMenu);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('click', closeMenu);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [nav, selectedTrackIds, playlists]);

  // Poll *arr live queue periodically (deferred to Phase 4 so startup DB/server steps run first)
  useEffect(() => {
    if (!callerMe.isSuperAdmin && effectivePerms.storeRequest === 0) {
      setArrQueue([]);
      return;
    }
    const fetchQueue = async () => {
      try {
        const q = await invokeRpc<ArrQueueItem[]>('arr:queue');
        setArrQueue(q);
      } catch {
        // ignore
      }
    };
    const startTimer = setTimeout(() => {
      void fetchQueue();
    }, 3000);
    const interval = setInterval(fetchQueue, 8000);
    return () => {
      clearTimeout(startTimer);
      clearInterval(interval);
    };
  }, [callerMe.isSuperAdmin, effectivePerms.storeRequest]);

  // Search debounce via SQLite FTS5
  useEffect(() => {
    if (isInitialSearchMountRef.current) {
      isInitialSearchMountRef.current = false;
      return;
    }
    const targetQ = searchQuery;
    const timer = setTimeout(async () => {
      const [trks, vids] = await Promise.all([
        invokeRpc<TrackRow[]>('tracks:search', targetQ, 200000),
        invokeRpc<VideoRow[]>('videos:search', targetQ),
      ]);
      if (searchQueryRef.current === targetQ) {
        setTracks(trks);
        setVideos(vids);
      }
    }, 120);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    if (!settings || isRemoteClientMode) return;
    if (selectedArtist !== 'All' && selectedAlbum !== 'All') {
      void invokeRpc<TrackRow[]>('tracks:hydrateAlbum', selectedArtist, selectedAlbum).then(
        (hydratedRows) => {
          if (!Array.isArray(hydratedRows) || hydratedRows.length === 0) return;
          const byId = new Map(hydratedRows.map((r) => [r.id, r]));
          setTracks((prev) => prev.map((t) => byId.get(t.id) || t));
        }
      );
    }
  }, [selectedArtist, selectedAlbum, settings, isRemoteClientMode]);

  useEffect(() => {
    if (nav.kind === 'playlist') {
      void invokeRpc<TrackRow[]>('playlists:getTracks', nav.id).then(setPlaylistTracks);
      void invokeRpc<VideoRow[]>('playlists:getVideos', nav.id).then(setPlaylistVideos);
    }
  }, [nav, tracks, videos]);

  const showToast = (msg: string) => {
    setToastBanner(msg);
    setTimeout(() => setToastBanner((prev) => (prev === msg ? null : prev)), 3200);
  };

  const handleDropOnPlaylist = async (pl: PlaylistRow, e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverPlaylistId(null);
    if (pl.is_smart) {
      showToast(`"${pl.name}" is a Smart Playlist (populated automatically by rules).`);
      return;
    }
    const raw =
      e.dataTransfer.getData('application/x-rtunes-media') ||
      e.dataTransfer.getData('application/json');
    if (!raw) return;
    try {
      const payload = JSON.parse(raw) as
        | { kind: 'track'; id: number; title: string }
        | { kind: 'video'; id: number; title: string }
        | { kind: 'show'; showName: string };
      const mediaType = pl.media_type || 'music';

      if (payload.kind === 'track') {
        if (mediaType === 'video') {
          showToast(`"${pl.name}" is a Video-only playlist.`);
          return;
        }
        const addRes = await invokeRpc<{ ok: boolean; duplicate?: boolean; count?: number }>(
          'playlists:addTrack',
          pl.id,
          payload.id
        );
        if (addRes?.duplicate) {
          showToast(
            `Note: "${payload.title}" was already in "${pl.name}" — added again (${addRes.count ?? 2}×).`
          );
        } else {
          showToast(`Added "${payload.title}" to playlist "${pl.name}"`);
        }
      } else if (payload.kind === 'video') {
        if (mediaType === 'music') {
          // Auto-upgrade playlist to mixed or add video directly
          await invokeRpc('playlists:addVideo', pl.id, payload.id);
          showToast(`Added video "${payload.title}" to playlist "${pl.name}"`);
        } else {
          await invokeRpc('playlists:addVideo', pl.id, payload.id);
          showToast(`Added "${payload.title}" to playlist "${pl.name}"`);
        }
      } else if (payload.kind === 'show') {
        const res = await invokeRpc<{ added: number }>('playlists:addShow', pl.id, payload.showName);
        showToast(`Added ${res.added} episodes of "${payload.showName}" to playlist "${pl.name}"`);
      }

      const updatedPls = await invokeRpc<PlaylistRow[]>('playlists:list');
      setPlaylists(updatedPls);
      if (nav.kind === 'playlist' && nav.id === pl.id) {
        const [trks, vids] = await Promise.all([
          invokeRpc<TrackRow[]>('playlists:getTracks', pl.id),
          invokeRpc<VideoRow[]>('playlists:getVideos', pl.id),
        ]);
        setPlaylistTracks(trks);
        setPlaylistVideos(vids);
      }
    } catch {
      // ignore invalid drag data
    }
  };

  const handleDropOnDevice = async (dev: DeviceInfo, e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverDeviceUuid(null);
    const raw =
      e.dataTransfer.getData('application/x-rtunes-media') ||
      e.dataTransfer.getData('application/json');
    if (raw) {
      try {
        const payload = JSON.parse(raw) as
          | { kind: 'track'; id: number; title: string }
          | { kind: 'video'; id: number; title: string }
          | { kind: 'show'; showName: string };

        if (payload.kind === 'video') {
          const nextVideos = Array.from(new Set([...(dev.profile.syncVideoIds || []), payload.id]));
          await invokeRpc('devices:updateProfile', { ...dev.profile, syncVideoIds: nextVideos });
          showToast(`Added "${payload.title}" to ${dev.name} sync queue.`);
        } else if (payload.kind === 'show') {
          const eps = videos
            .filter((v) => v.type === 'tv' && (v.show_name || v.title) === payload.showName)
            .map((v) => v.id);
          const nextVideos = Array.from(new Set([...(dev.profile.syncVideoIds || []), ...eps]));
          await invokeRpc('devices:updateProfile', { ...dev.profile, syncVideoIds: nextVideos });
          showToast(`Added ${eps.length} episode(s) of "${payload.showName}" to ${dev.name} sync queue.`);
        } else if (payload.kind === 'track') {
          const queueName = `ePod Queue (${dev.name})`;
          let queuePl = playlists.find((p) => !p.is_smart && p.name === queueName);
          let queueId = queuePl?.id;
          if (!queueId) {
            queueId = await invokeRpc<number>('playlists:save', {
              name: queueName,
              isSmart: false,
              mediaType: 'music',
            });
          }
          await invokeRpc('playlists:addTrack', queueId, payload.id);
          const nextPls = Array.from(new Set([...(dev.profile.syncPlaylistIds || []), queueId]));
          await invokeRpc('devices:updateProfile', { ...dev.profile, syncPlaylistIds: nextPls });
          showToast(`Added "${payload.title}" to ${dev.name} (${queueName}).`);
        }
        await refreshAllData();
        return;
      } catch {
        // ignore invalid drag payload
      }
    }
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      showToast(
        `Dropped ${e.dataTransfer.files.length} file(s) onto ${dev.name}. Opening Upload Wizard to import & sync...`
      );
      setShowUploadWizard(true);
    }
  };

  // Active track list based on navigation & column browser filters
  const baseTrackList = nav.kind === 'playlist' ? playlistTracks : tracks;

  const genres = useMemo(() => {
    const byKey = new Map<string, string>();
    for (const t of baseTrackList) {
      if (!t.genre) continue;
      for (const g of parseGenres(t.genre)) {
        const key = g.toLowerCase();
        if (!byKey.has(key)) byKey.set(key, g);
      }
    }
    return ['All', ...Array.from(byKey.values()).sort((a, b) => TRACK_COLLATOR.compare(a, b))];
  }, [baseTrackList]);

  // Fast O(1) raw-genre lookup set for the currently selected parsed genre token.
  const selectedGenreRawSet = useMemo(() => {
    if (selectedGenre === 'All') return null;
    const needle = selectedGenre.toLowerCase();
    const matched = new Set<string>();
    const checked = new Set<string>();
    for (const t of baseTrackList) {
      const raw = t.genre;
      if (!raw || checked.has(raw)) continue;
      checked.add(raw);
      if (parseGenres(raw).some((g) => g.toLowerCase() === needle)) {
        matched.add(raw);
      }
    }
    return matched;
  }, [baseTrackList, selectedGenre]);

  const artists = useMemo(() => {
    const s = new Set<string>();
    for (const t of baseTrackList) {
      if (selectedGenreRawSet && (!t.genre || !selectedGenreRawSet.has(t.genre))) continue;
      if (t.artist) s.add(t.artist);
    }
    return ['All', ...Array.from(s).sort()];
  }, [baseTrackList, selectedGenreRawSet]);

  const albums = useMemo(() => {
    const s = new Set<string>();
    for (const t of baseTrackList) {
      if (selectedGenreRawSet && (!t.genre || !selectedGenreRawSet.has(t.genre))) continue;
      if (selectedArtist !== 'All' && t.artist !== selectedArtist) continue;
      if (t.album) s.add(t.album);
    }
    return ['All', ...Array.from(s).sort()];
  }, [baseTrackList, selectedGenreRawSet, selectedArtist]);

  // Distinct albums for Cover Flow & Grid View
  const distinctAlbums = useMemo(() => {
    const map = new Map<
      string,
      {
        album: string;
        artist: string;
        year: number | null;
        coverArtPath: string | null;
        tracks: TrackRow[];
      }
    >();
    for (const t of baseTrackList) {
      const key = `${t.artist}___${t.album}`;
      const existing = map.get(key);
      if (existing) {
        existing.tracks.push(t);
        if (!existing.coverArtPath && t.cover_art_path) {
          existing.coverArtPath = t.cover_art_path;
        }
      } else {
        map.set(key, {
          album: t.album,
          artist: t.artist,
          year: t.year,
          coverArtPath: t.cover_art_path,
          tracks: [t],
        });
      }
    }
    return Array.from(map.values());
  }, [baseTrackList]);

  // On-demand hydration when user focuses an album in Cover Flow (local library only)
  useEffect(() => {
    if (!settings || isRemoteClientMode) return;
    const activeAlbum = distinctAlbums[coverFlowIndex];
    if (activeAlbum && activeAlbum.tracks.some((t) => !t.metadata_loaded)) {
      const timer = setTimeout(async () => {
        const hydratedRows = await invokeRpc<TrackRow[]>(
          'tracks:hydrateAlbum',
          activeAlbum.artist,
          activeAlbum.album
        );
        if (!Array.isArray(hydratedRows) || hydratedRows.length === 0) return;
        const byId = new Map(hydratedRows.map((r) => [r.id, r]));
        setTracks((prev) => prev.map((t) => byId.get(t.id) || t));
      }, 180);
      return () => clearTimeout(timer);
    }
  }, [coverFlowIndex, distinctAlbums.length, settings, isRemoteClientMode]);

  // Grouped TV Shows hierarchy (Show -> Seasons -> Episodes)
  const groupedTvShows = useMemo(() => {
    const map = new Map<
      string,
      {
        showName: string;
        posterPath: string | null;
        year: number | null;
        seasons: Map<number, VideoRow[]>;
        allEpisodes: VideoRow[];
      }
    >();
    for (const v of videos) {
      if (v.type !== 'tv') continue;
      if (libraryAvailabilityFilter === 'cached' && !v.is_transcoded) continue;
      const cleanShow = (v.show_name || 'Unknown Show').replace(/^Star Wars\s*-\s*/i, '').trim();
      let entry = map.get(cleanShow);
      if (!entry) {
        entry = {
          showName: cleanShow,
          posterPath: v.poster_path || null,
          year: v.year || null,
          seasons: new Map(),
          allEpisodes: [],
        };
        map.set(cleanShow, entry);
      }
      if (!entry.posterPath && v.poster_path) entry.posterPath = v.poster_path;
      if (!entry.year && v.year) entry.year = v.year;
      const sNum = v.season !== null && v.season !== undefined ? v.season : 1;
      if (!entry.seasons.has(sNum)) entry.seasons.set(sNum, []);
      entry.seasons.get(sNum)!.push(v);
      entry.allEpisodes.push(v);
    }
    return Array.from(map.values()).sort((a, b) => a.showName.localeCompare(b.showName));
  }, [videos]);

  const filteredTracks = useMemo(() => {
    let list =
      libraryAvailabilityFilter === 'cached'
        ? baseTrackList.filter((t) => Boolean(t.local_cache_path && t.local_cache_path.trim()))
        : baseTrackList;
    if (viewMode === 'list') {
      if (selectedGenreRawSet || selectedArtist !== 'All' || selectedAlbum !== 'All') {
        list = list.filter(
          (t) =>
            (!selectedGenreRawSet || (Boolean(t.genre) && selectedGenreRawSet.has(t.genre!))) &&
            (selectedArtist === 'All' || t.artist === selectedArtist) &&
            (selectedAlbum === 'All' || t.album === selectedAlbum)
        );
      }
    }

    // Preserve playlist added/position order or SQLite default artist/album/disc/track order
    if (sortCol === 'artist' && sortAsc) {
      return list;
    }

    const sorted = [...list];
    if (nav.kind === 'playlist' && sortCol === 'track_num') {
      sorted.sort((a, b) => {
        const pa = playlistPositionMap.get(a.id) ?? 0;
        const pb = playlistPositionMap.get(b.id) ?? 0;
        return sortAsc ? pa - pb : pb - pa;
      });
      return sorted;
    }

    sorted.sort((a, b) => {
      const va = a[sortCol];
      const vb = b[sortCol];
      if (va === vb) return (a.track_num || 0) - (b.track_num || 0);
      if (va === null || va === undefined) return 1;
      if (vb === null || vb === undefined) return -1;
      const cmp =
        typeof va === 'number' && typeof vb === 'number'
          ? va - vb
          : TRACK_COLLATOR.compare(String(va), String(vb));
      return sortAsc ? cmp : -cmp;
    });

    return sorted;
  }, [baseTrackList, nav.kind, viewMode, selectedGenreRawSet, selectedArtist, selectedAlbum, sortCol, sortAsc, playlistPositionMap]);

  const handleSortHeader = useCallback(
    (col: keyof TrackRow) => {
      if (col === sortCol) {
        setSortAsc((prev) => !prev);
      } else {
        setSortCol(col);
        setSortAsc(true);
      }
    },
    [sortCol]
  );

  const filteredTrackIndexMap = useMemo(() => {
    const map = new Map<number, number>();
    filteredTracks.forEach((t, i) => map.set(t.id, i));
    return map;
  }, [filteredTracks]);

  const { totalBytes, totalDurationSec } = useMemo(() => {
    let bytes = 0;
    let secs = 0;
    for (let i = 0; i < filteredTracks.length; i++) {
      bytes += filteredTracks[i].file_size || 0;
      secs += filteredTracks[i].duration || 0;
    }
    return { totalBytes: bytes, totalDurationSec: secs };
  }, [filteredTracks]);

  const { movieCount, musicVideoCount } = useMemo(() => {
    let movies = 0;
    let mvs = 0;
    for (let i = 0; i < videos.length; i++) {
      if (videos[i].type === 'movie') movies++;
      else if (videos[i].type === 'music_video') mvs++;
    }
    return { movieCount: movies, musicVideoCount: mvs };
  }, [videos]);

  const getArtworkUrl = useCallback(
    (coverArtPath?: string | null) => {
      if (!coverArtPath) return null;
      if (window.rtunesElectron && mediaPort && /^[a-zA-Z]:[\\/]/.test(coverArtPath)) {
        return `http://127.0.0.1:${mediaPort}/artwork?path=${encodeURIComponent(coverArtPath)}`;
      }
      const base = getMediaBaseUrl(mediaPort);
      if (!base) return null;
      return appendAuthTokenParam(`${base}/artwork?path=${encodeURIComponent(coverArtPath)}`);
    },
    [mediaPort]
  );

  const openTrackContextMenu = useCallback(
    (e: React.MouseEvent, track: TrackRow, playlist?: PlaylistRow) => {
      e.preventDefault();
      e.stopPropagation();
      setSelectedTrackIds([track.id]);
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        kind: playlist ? (playlist.is_smart ? 'smart_track' : 'playlist_track') : 'track',
        track,
        playlistId: playlist?.id,
      });
    },
    []
  );

  const filteredTracksRef = useRef<TrackRow[]>(filteredTracks);
  filteredTracksRef.current = filteredTracks;
  const filteredTrackIndexMapRef = useRef<Map<number, number>>(filteredTrackIndexMap);
  filteredTrackIndexMapRef.current = filteredTrackIndexMap;
  const currentTrackRef = useRef<TrackRow | null>(currentTrack);
  currentTrackRef.current = currentTrack;

  const jumpToLibraryTrack = useCallback(
    (target: TrackRow) => {
      setNav({ kind: 'music' });
      setSearchQuery('');
      setSelectedGenre('All');
      setSelectedArtist('All');
      setSelectedAlbum('All');
      setSelectedTrackIds([target.id]);
      const albumIdx = distinctAlbums.findIndex(
        (a) =>
          a.album.toLowerCase() === (target.album || '').toLowerCase() &&
          a.artist.toLowerCase() === (target.artist || '').toLowerCase()
      );
      if (albumIdx >= 0) {
        setCoverFlowIndex(albumIdx);
      }
      setTimeout(() => {
        const idx = filteredTrackIndexMapRef.current.get(target.id);
        if (idx !== undefined) {
          trackTableRef.current?.scrollToIndex(idx);
        }
      }, 80);
    },
    [distinctAlbums]
  );

  const handleLcdArtistClick = useCallback(
    (artistName: string) => {
      if (!artistName) return;
      if (settings?.lcdArtistClickBehavior === 'filter') {
        setNav({ kind: 'music' });
        setSearchQuery('');
        setSelectedGenre('All');
        setSelectedAlbum('All');
        setSelectedArtist(artistName);
        if (viewMode === 'coverflow') {
          setViewMode('list');
        }
        return;
      }
      const targetLower = artistName.trim().toLowerCase();
      const firstMatch =
        tracks.find((t) => (t.artist || '').trim().toLowerCase() === targetLower) || currentTrack;
      if (firstMatch) {
        jumpToLibraryTrack(firstMatch);
      }
    },
    [settings?.lcdArtistClickBehavior, viewMode, tracks, currentTrack, jumpToLibraryTrack]
  );

  // Dual-buffer next-track preloader & decoupled playback queue
  const buildTrackStreamUrl = (track: TrackRow, base: string) => {
    const activePort = mediaPortRef.current;
    if (window.rtunesElectron && activePort && track.local_cache_path) {
      return `http://127.0.0.1:${activePort}/track?id=${track.id}`;
    }
    return appendAuthTokenParam(
      `${base}/track?id=${track.id}${track.track_uid ? `&uid=${encodeURIComponent(track.track_uid)}` : ''}`
    );
  };

  const {
    shuffleEnabled,
    setShuffleEnabled,
    shuffleEnabledRef,
    repeatMode,
    setRepeatMode,
    repeatModeRef,
    playbackQueueRef,
    playbackQueueIndexRef,
    snapshotPlaybackQueue,
    shuffleDeckRef,
    preloadAudioRef,
    preloadedTrackKeyRef,
    preloadedSrcUrlRef,
    osMediaSessionRef,
    mediaSessionHandlersRef,
    resetPreloader,
    buildShuffledOrder,
    ensureShuffleDeck,
    peekNextTrackForPreload,
    handleToggleShuffle,
    handleCycleRepeat,
    syncMediaSessionPosition,
  } = usePlaybackQueue({
    mediaPort,
    currentTrack,
    currentTrackRef,
    isPlaying,
    audioRef,
    getArtworkUrl,
    setSettings,
  });

  toggleShuffleRef.current = handleToggleShuffle;
  cycleRepeatRef.current = handleCycleRepeat;

  // Trigger lyric lookup/auto-fetch if Lyrics modal is opened on a track with no loaded lyrics
  useEffect(() => {
    if (!showLyricsModal || !currentTrack || activeLyrics !== null) return;
    const trackId = currentTrack.id;
    let cancelled = false;
    void invokeRpc<string | null>('tracks:getLyrics', trackId)
      .then((lrc) => {
        if (!cancelled && currentTrackRef.current?.id === trackId && lrc !== null) {
          setActiveLyrics(lrc);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [showLyricsModal, currentTrack?.id, activeLyrics]);

  // Playback handlers
  const playTrack = async (
    track: TrackRow,
    options?: { fromQueue?: boolean; queueIndex?: number }
  ) => {
    setCurrentTrack(track);
    currentTrackRef.current = track;
    setActiveLyrics(null);

    if (options?.fromQueue) {
      if (
        options.queueIndex != null &&
        options.queueIndex >= 0 &&
        options.queueIndex < playbackQueueRef.current.length
      ) {
        playbackQueueIndexRef.current = options.queueIndex;
      }
      if (shuffleEnabledRef.current && playbackQueueRef.current.length > 0) {
        ensureShuffleDeck(playbackQueueRef.current, playbackQueueIndexRef.current);
      }
    } else {
      const queueIdx = snapshotPlaybackQueue(filteredTracksRef.current, track);
      if (shuffleEnabledRef.current && playbackQueueRef.current.length > 0) {
        ensureShuffleDeck(playbackQueueRef.current, queueIdx);
      }
    }
    if (distinctAlbums.length > 0) {
      const targetArtist = (track.artist || '').toLowerCase();
      const targetAlbum = (track.album || '').toLowerCase();
      let albumIdx = distinctAlbums.findIndex(
        (a) => a.album.toLowerCase() === targetAlbum && a.artist.toLowerCase() === targetArtist
      );
      if (albumIdx < 0) {
        albumIdx = distinctAlbums.findIndex((a) => a.tracks.some((t) => t.id === track.id));
      }
      if (albumIdx >= 0) {
        setCoverFlowIndex(albumIdx);
      }
    }
    const base = getMediaBaseUrl(mediaPortRef.current);
    if (!audioRef.current || !base) return;

    const targetUrl = buildTrackStreamUrl(track, base);
    const srcUrl = preloadedSrcUrlRef.current === targetUrl ? preloadedSrcUrlRef.current : targetUrl;
    resetPreloader();
    audioRef.current.src = srcUrl;
    audioRef.current.volume = isMutedRef.current ? 0 : volumeRef.current;

    try {
      if (!audioCtxRef.current) {
        const Ctx = window.AudioContext || (window as any).webkitAudioContext;
        const ctx = new Ctx();
        const source = ctx.createMediaElementSource(audioRef.current);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 128;
        source.connect(analyser);
        analyser.connect(ctx.destination);
        audioCtxRef.current = ctx;
        analyserRef.current = analyser;
      } else if (audioCtxRef.current.state === 'suspended') {
        await audioCtxRef.current.resume();
      }
    } catch {
      // ignore WebAudio attachment if already bound
    }

    try {
      await audioRef.current.play();
      setIsPlaying(true);
      hasRecordedPlayRef.current = null;
      syncMediaSessionPosition(true);
      void invokeRpc('tracks:nowPlaying', track.id).catch(() => {});
      if (!isRemoteClientMode) {
        const hydrated = await invokeRpc<TrackRow>('tracks:hydrate', track.id);
        if (hydrated) {
          setTracks((prev) => prev.map((t) => (t.id === hydrated.id ? hydrated : t)));
          setCurrentTrack((prev) => (prev?.id === hydrated.id ? hydrated : prev));
          const qIdx = playbackQueueIndexRef.current;
          if (qIdx >= 0 && playbackQueueRef.current[qIdx]?.id === hydrated.id) {
            playbackQueueRef.current[qIdx] = hydrated;
          }
        }
      }
      const lrc = await invokeRpc<string | null>('tracks:getLyrics', track.id);
      if (currentTrackRef.current?.id === track.id) {
        setActiveLyrics(lrc);
      }
    } catch {
      setIsPlaying(false);
    }
  };

  const resumePlayback = async () => {
    const active = currentTrackRef.current;
    if (!active) {
      const list = filteredTracksRef.current;
      if (list.length === 0) return;
      if (shuffleEnabledRef.current) {
        snapshotPlaybackQueue(list, list[0]);
        const deck = ensureShuffleDeck(playbackQueueRef.current, null);
        const firstIdx = deck.order[0] ?? 0;
        await playTrack(playbackQueueRef.current[firstIdx] ?? list[0], {
          fromQueue: true,
          queueIndex: firstIdx,
        });
      } else {
        await playTrack(list[0]);
      }
      return;
    }
    if (!audioRef.current) return;
    if (audioCtxRef.current?.state === 'suspended') {
      await audioCtxRef.current.resume().catch(() => {});
    }
    try {
      await audioRef.current.play();
      setIsPlaying(true);
      syncMediaSessionPosition(true);
    } catch {
      setIsPlaying(false);
    }
  };

  const pausePlayback = () => {
    if (audioRef.current && !audioRef.current.paused) {
      audioRef.current.pause();
    }
    setIsPlaying(false);
    syncMediaSessionPosition(true);
  };

  const advanceQueue = (reason: 'manual' | 'ended') => {
    let list = playbackQueueRef.current;
    const active = currentTrackRef.current;
    const mode = repeatModeRef.current;
    const shuffled = shuffleEnabledRef.current;

    if (list.length === 0 && !active && filteredTracksRef.current.length > 0) {
      snapshotPlaybackQueue(filteredTracksRef.current, filteredTracksRef.current[0]);
      list = playbackQueueRef.current;
    }
    if (list.length === 0) {
      pausePlayback();
      return;
    }
    if (!active) {
      if (shuffled) {
        const deck = ensureShuffleDeck(list, null);
        const firstIdx = deck.order[0] ?? 0;
        void playTrack(list[firstIdx], { fromQueue: true, queueIndex: firstIdx });
      } else {
        void playTrack(list[0], { fromQueue: true, queueIndex: 0 });
      }
      return;
    }

    if (reason === 'ended' && mode === 'one') {
      if (audioRef.current) {
        audioRef.current.currentTime = 0;
        hasRecordedPlayRef.current = null;
        void audioRef.current
          .play()
          .then(() => {
            setIsPlaying(true);
            syncMediaSessionPosition(true);
            void invokeRpc('tracks:nowPlaying', active.id).catch(() => {});
          })
          .catch(() => setIsPlaying(false));
      }
      return;
    }

    const rawIdx = playbackQueueIndexRef.current;
    const currentIdx =
      rawIdx >= 0 && rawIdx < list.length && list[rawIdx]?.id === active.id
        ? rawIdx
        : list.findIndex((t) => t.id === active.id);

    if (shuffled) {
      const deck = ensureShuffleDeck(list, currentIdx >= 0 ? currentIdx : null);
      const nextCursor = deck.cursor + 1;
      if (nextCursor < deck.order.length) {
        deck.cursor = nextCursor;
        const nextIdx = deck.order[nextCursor];
        if (nextIdx !== undefined && list[nextIdx]) {
          void playTrack(list[nextIdx], { fromQueue: true, queueIndex: nextIdx });
          return;
        }
      }
      if (mode === 'all' || (reason === 'manual' && mode === 'one')) {
        const nextOrder = buildShuffledOrder(list, null, active.id);
        shuffleDeckRef.current = { scopeKey: deck.scopeKey, order: nextOrder, cursor: 0 };
        const nextIdx = nextOrder[0] ?? 0;
        void playTrack(list[nextIdx], { fromQueue: true, queueIndex: nextIdx });
      } else {
        if (audioRef.current) {
          audioRef.current.pause();
          audioRef.current.currentTime = 0;
        }
        setIsPlaying(false);
        syncMediaSessionPosition(true);
      }
      return;
    }

    if (currentIdx < 0) {
      void playTrack(list[0], { fromQueue: true, queueIndex: 0 });
      return;
    }
    if (currentIdx + 1 < list.length) {
      void playTrack(list[currentIdx + 1], { fromQueue: true, queueIndex: currentIdx + 1 });
      return;
    }
    if (mode === 'all' || (reason === 'manual' && mode === 'one')) {
      void playTrack(list[0], { fromQueue: true, queueIndex: 0 });
    } else {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.currentTime = 0;
      }
      setIsPlaying(false);
      syncMediaSessionPosition(true);
    }
  };

  const playNext = () => {
    advanceQueue('manual');
  };

  const handleTrackEnded = () => {
    advanceQueue('ended');
  };

  const playPrev = () => {
    const list = playbackQueueRef.current;
    const active = currentTrackRef.current;
    if (!active || list.length === 0) return;

    if (audioRef.current && audioRef.current.currentTime > 3) {
      audioRef.current.currentTime = 0;
      syncMediaSessionPosition(true);
      return;
    }

    const rawIdx = playbackQueueIndexRef.current;
    const currentIdx =
      rawIdx >= 0 && rawIdx < list.length && list[rawIdx]?.id === active.id
        ? rawIdx
        : list.findIndex((t) => t.id === active.id);

    const mode = repeatModeRef.current;
    if (shuffleEnabledRef.current) {
      const deck = ensureShuffleDeck(list, currentIdx >= 0 ? currentIdx : null);
      if (deck.cursor > 0) {
        deck.cursor -= 1;
        const prevIdx = deck.order[deck.cursor];
        if (prevIdx !== undefined && list[prevIdx]) {
          void playTrack(list[prevIdx], { fromQueue: true, queueIndex: prevIdx });
          return;
        }
      }
      if (mode === 'all' && deck.order.length > 0) {
        deck.cursor = deck.order.length - 1;
        const prevIdx = deck.order[deck.cursor];
        if (prevIdx !== undefined && list[prevIdx]) {
          void playTrack(list[prevIdx], { fromQueue: true, queueIndex: prevIdx });
          return;
        }
      }
      if (audioRef.current) {
        audioRef.current.currentTime = 0;
      }
      syncMediaSessionPosition(true);
      return;
    }

    const idx = currentIdx >= 0 ? currentIdx : 0;
    if (idx > 0) {
      void playTrack(list[idx - 1], { fromQueue: true, queueIndex: idx - 1 });
    } else if (mode === 'all') {
      const lastIdx = list.length - 1;
      void playTrack(list[lastIdx], { fromQueue: true, queueIndex: lastIdx });
    } else {
      if (audioRef.current) {
        audioRef.current.currentTime = 0;
      }
      syncMediaSessionPosition(true);
    }
  };

  const seekToTime = (targetSec: number, fastSeek = false) => {
    const audio = audioRef.current;
    if (!audio) return;
    const dur =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration
        : currentTrackRef.current?.duration || 0;
    const clamped = dur > 0 ? Math.max(0, Math.min(dur, targetSec)) : Math.max(0, targetSec);
    if (fastSeek && typeof audio.fastSeek === 'function') {
      audio.fastSeek(clamped);
    } else {
      audio.currentTime = clamped;
    }
    syncMediaSessionPosition(true);
  };

  // Keep OS Media Session action refs fresh on every render (zero stale closures)
  mediaSessionHandlersRef.current = {
    onPlay: () => resumePlayback(),
    onPause: () => pausePlayback(),
    onPreviousTrack: () => playPrev(),
    onNextTrack: () => playNext(),
    onSeekTo: (seekTime, fastSeek) => seekToTime(seekTime, fastSeek),
    onSeekBackward: (offsetSec) => {
      const cur = audioRef.current?.currentTime || 0;
      seekToTime(cur - offsetSec);
    },
    onSeekForward: (offsetSec) => {
      const cur = audioRef.current?.currentTime || 0;
      seekToTime(cur + offsetSec);
    },
  };

  const handleHeaderPlayPrev = useCallback(() => {
    mediaSessionHandlersRef.current.onPreviousTrack();
  }, []);
  const handleHeaderTogglePlayPause = useCallback(() => {
    if (isPlayingRef.current) {
      mediaSessionHandlersRef.current.onPause();
    } else {
      void mediaSessionHandlersRef.current.onPlay();
    }
  }, []);
  const handleHeaderPlayNext = useCallback(() => {
    mediaSessionHandlersRef.current.onNextTrack();
  }, []);
  const handleHeaderSeekTo = useCallback((nextTimeSec: number) => {
    mediaSessionHandlersRef.current.onSeekTo?.(nextTimeSec, false);
  }, []);

  const handleRateTrack = async (
    trackId: number,
    stars: number | null,
    loved?: -1 | 0 | 1 | boolean | null
  ) => {
    const updated = await invokeRpc<TrackRow>('tracks:rate', trackId, stars, loved);
    if (updated) {
      setTracks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      if (currentTrack?.id === updated.id) setCurrentTrack(updated);
      if (nav.kind === 'playlist') {
        const plTracks = await invokeRpc<TrackRow[]>('playlists:getTracks', nav.id);
        setPlaylistTracks(plTracks);
      }
      if (updated.track_uid && getConfiguredRemoteServerUrl() && window.rtunesElectron) {
        void postPlaybackSync([
          {
            track_uid: updated.track_uid,
            play_count_delta: 0,
            rating: updated.local_star_rating,
            loved: updated.is_loved,
          },
        ]).catch(() => {});
      }
    }
  };

  const handleExplainTrack = useCallback(
    async (track: TrackRow, coords: { x: number; y: number }, activePl?: PlaylistRow) => {
      const pl =
        activePl || (nav.kind === 'playlist' ? playlists.find((p) => p.id === nav.id) : undefined);
      if (!pl?.egenius_seed_track_id) return;
      if (track.egenius_breakdown_json) {
        try {
          const parsed = JSON.parse(track.egenius_breakdown_json) as TrackExplanation['breakdown'];
          if (parsed && typeof parsed.compositeScore === 'number') {
            const seed =
              tracks.find((t) => t.id === pl.egenius_seed_track_id) ||
              playlistTracks.find((t) => t.id === pl.egenius_seed_track_id) ||
              track;
            setExplainPopover({
              loading: false,
              track,
              explanation: {
                seedTrack: seed,
                candidateTrack: track,
                breakdown: parsed,
              },
              x: coords.x,
              y: coords.y,
            });
            return;
          }
        } catch {
          // Fall back to live RPC computation
        }
      }
      setExplainPopover({
        loading: true,
        track,
        explanation: null,
        x: coords.x,
        y: coords.y,
      });
      try {
        const res = await invokeRpc<TrackExplanation | null>('egenius:explainTrack', {
          seedTrackId: pl.egenius_seed_track_id,
          candidateTrackId: track.id,
          mode: pl.egenius_mode || 'balanced',
          profileId: pl.egenius_profile_id ?? undefined,
        });
        setExplainPopover((prev) =>
          prev && prev.track.id === track.id
            ? {
                ...prev,
                loading: false,
                explanation: res,
                error: res ? undefined : 'Candidate excluded by current filter/rules.',
              }
            : prev
        );
      } catch (err) {
        setExplainPopover((prev) =>
          prev && prev.track.id === track.id
            ? {
                ...prev,
                loading: false,
                explanation: null,
                error: err instanceof Error ? err.message : String(err),
              }
            : prev
        );
      }
    },
    [nav, playlists, tracks, playlistTracks]
  );

  const handleDropUserOnRole = async (role: RoleRecord, e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverUacRoleId(null);
    const rawUserId = e.dataTransfer.getData('application/x-rtunes-uac-user');
    const uid = Number(rawUserId);
    if (!Number.isFinite(uid) || uid <= 0) return;
    const targetUser = uacUsers.find((u) => u.id === uid);
    if (!targetUser) return;
    if (targetUser.roles.some((r) => r.id === role.id)) {
      showToast(`${targetUser.username} is already in "${role.name}".`);
      return;
    }
    try {
      const nextRoleIds = Array.from(new Set([...targetUser.roles.map((r) => r.id), role.id]));
      await invokeRpc('uac:setUserRoles', uid, nextRoleIds);
      await refreshUacState();
      showToast(`Assigned @${targetUser.username} to "${role.name}".`);
    } catch (err) {
      showToast(`Role assignment failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleHeaderTrackContextMenu = useCallback(
    (e: React.MouseEvent, track: TrackRow) => {
      const activePl = nav.kind === 'playlist' ? playlists.find((p) => p.id === nav.id) : undefined;
      openTrackContextMenu(e, track, activePl);
    },
    [nav, playlists, openTrackContextMenu]
  );

  const handleVolumeChange = useCallback((nextVol: number) => {
    setVolume(nextVol);
    setIsMuted(false);
    if (audioRef.current) audioRef.current.volume = nextVol;
  }, []);

  const handleToggleMute = useCallback(() => {
    setIsMuted((prevMute) => {
      const nextMute = !prevMute;
      if (audioRef.current) audioRef.current.volume = nextMute ? 0 : volume;
      return nextMute;
    });
  }, [volume]);

  const handleOpenLyricsModal = useCallback(() => setShowLyricsModal(true), []);
  const handleOpenPreferencesModal = useCallback(() => setShowPreferences(true), []);
  const handleConsumeUacTrigger = useCallback(() => setUacModalTrigger(null), []);

  const checkLocalCacheQuotaBeforePin = useCallback(
    (nextKeep: boolean): boolean => {
      if (!nextKeep || effectivePerms.localCacheTier === 2) return true;
      if (effectivePerms.localCacheTier === 0) {
        showToast('Local pre-cache is disabled for your role.');
        return false;
      }
      const limitMb = effectivePerms.localCacheLimitMb || 0;
      const usedMb = (cacheStats?.usedBytes || 0) / (1024 * 1024);
      if (limitMb > 0 && usedMb >= limitMb) {
        showToast(`Local cache quota reached (${usedMb.toFixed(1)} / ${limitMb} MB).`);
        return false;
      }
      return true;
    },
    [effectivePerms.localCacheTier, effectivePerms.localCacheLimitMb, cacheStats?.usedBytes]
  );

  const reorderPlaylistTrack = useCallback(
    async (fromIdx: number, toIdx: number) => {
      if (nav.kind !== 'playlist' || fromIdx === toIdx || fromIdx < 0 || toIdx < 0) return;
      if (fromIdx >= playlistTracks.length || toIdx >= playlistTracks.length) return;
      const next = [...playlistTracks];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      setPlaylistTracks(next);
      await invokeRpc(
        'playlists:reorderTracks',
        nav.id,
        next.map((t) => t.id)
      );
    },
    [nav, playlistTracks]
  );

  const handleToggleTrackCache = useCallback(
    async (track: TrackRow) => {
      const nextKeep = !track.keep_cached;
      if (!checkLocalCacheQuotaBeforePin(nextKeep)) return;
      const nextKeepNum = nextKeep ? 1 : 0;
      setTracks((prev) =>
        prev.map((t) => (t.id === track.id ? { ...t, keep_cached: nextKeepNum } : t))
      );
      setPlaylistTracks((prev) =>
        prev.map((t) => (t.id === track.id ? { ...t, keep_cached: nextKeepNum } : t))
      );
      const stats = await invokeRpc<CacheStats>('cache:toggleTrack', track.id, nextKeep);
      if (stats) {
        setCacheStats(stats);
      }
    },
    [checkLocalCacheQuotaBeforePin]
  );

  const handleRemoveTrackFromPlaylist = useCallback(
    async (playlist: PlaylistRow, track: TrackRow) => {
      await invokeRpc('playlists:removeTrack', playlist.id, track.id);
      const [trks, updatedPls] = await Promise.all([
        invokeRpc<TrackRow[]>('playlists:getTracks', playlist.id),
        invokeRpc<PlaylistRow[]>('playlists:list'),
      ]);
      setPlaylistTracks(trks);
      setPlaylists(updatedPls);
      showToast(`Removed "${track.title}" from "${playlist.name}".`);
    },
    []
  );

  const handleRemoveVideoFromPlaylist = useCallback(
    async (playlistId: number, videoId: number) => {
      await invokeRpc('playlists:removeVideo', playlistId, videoId);
      const [updatedVids, updatedPls] = await Promise.all([
        invokeRpc<VideoRow[]>('playlists:getVideos', playlistId),
        invokeRpc<PlaylistRow[]>('playlists:list'),
      ]);
      setPlaylistVideos(updatedVids);
      setPlaylists(updatedPls);
    },
    []
  );

  const handleDropOnLibraryView = useCallback(
    (target: 'tv' | 'movies', e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setDragOverView(null);
      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        showToast(
          `Dropped ${e.dataTransfer.files.length} file(s) onto ${target === 'tv' ? 'TV Shows' : 'Movies'}. Opening Upload Wizard...`
        );
        setShowUploadWizard(true);
      }
    },
    []
  );

  const handleScanDirectoryQuick = useCallback(async () => {
    const folder = await invokeRpc<string | null>(
      'dialog:selectDirectory',
      'Select Music or Video Library Folder to Index into SQLite'
    );
    if (folder) {
      await invokeRpc('indexer:scan', [folder]);
    }
  }, []);

  const handleSyncListenBrainzPopularity = useCallback(async () => {
    setSyncingPopularity(true);
    try {
      await invokeRpc('indexer:syncPopularity');
      await refreshAllData();
    } finally {
      setSyncingPopularity(false);
    }
  }, []);

  const saveColumnConfig = useCallback(
    async (nextCols: TableColumnConfig[]) => {
      const serialized = JSON.stringify(nextCols);
      if (activeColumnProfileKind === 'egenius') {
        setEgeniusColumns(nextCols);
        await invokeRpc('settings:save', { egeniusPlaylistColumnsJson: serialized });
      } else if (activeColumnProfileKind === 'playlist') {
        setPlaylistColumns(nextCols);
        await invokeRpc('settings:save', { playlistColumnsJson: serialized });
      } else {
        setLibraryColumns(nextCols);
        await invokeRpc('settings:save', { tableColumnsJson: serialized });
      }
    },
    [activeColumnProfileKind]
  );

  const handleRateTrackStable = useCallback(
    async (trackId: number, stars: number | null, loved?: -1 | 0 | 1) => {
      await handleRateTrack(trackId, stars, loved ?? null);
    },
    []
  );

  const handleCreatePlaylistOpen = useCallback(() => setShowNewPlaylistModal(true), []);

  // SPEC-004 / BUG-013: Blocking Web UI gate — NEVER mount library shell or expose counts before auth!
  if (!window.rtunesElectron && webAuthGate !== 'none') {
    if (webAuthGate === 'checking') {
      return (
        <div
          className="rtunes-app"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'linear-gradient(180deg, #dde3eb 0%, #c1cad6 100%)',
            color: '#334155',
            fontSize: 13,
            fontWeight: 600,
          }}
        >
          Connecting to RetroTunes Server...
        </div>
      );
    }
    if (webAuthGate === 'setup') {
      return (
        <ServerSetupModal
          serverUrl={onboardingServerUrl || window.location.origin}
          onCompleted={() => {
            setWebAuthGate('none');
            resetSharedEventSource();
            void runOrderedStartup();
          }}
        />
      );
    }
    return (
      <ServerSignInGate
        serverUrl={onboardingServerUrl || window.location.origin}
        authInfo={activeAuthInfo}
        onAuthInfoChanged={(info, url) => {
          setActiveAuthInfo(info);
          if (url) setOnboardingServerUrl(url);
        }}
        onSwitchToSetup={() => setWebAuthGate('setup')}
        onContinueAsGuest={
          activeAuthInfo?.allowGuestRoadie
            ? () => {
                setWebAuthGate('none');
                void runOrderedStartup();
              }
            : undefined
        }
        onUnlocked={() => {
          setWebAuthGate('none');
          resetSharedEventSource();
          void runOrderedStartup();
        }}
      />
    );
  }

  return (
    <div className="rtunes-app">
      {/* Hidden Native Audio Engine + Dual-Buffer Standby Preloader */}
      <audio
        ref={audioRef}
        crossOrigin="anonymous"
        onPlay={() => {
          setIsPlaying(true);
          osMediaSessionRef.current?.setPlaybackState('playing');
          syncMediaSessionPosition(true);
        }}
        onPause={() => {
          setIsPlaying(false);
          osMediaSessionRef.current?.setPlaybackState(currentTrackRef.current ? 'paused' : 'none');
          syncMediaSessionPosition(true);
        }}
        onLoadedMetadata={() => syncMediaSessionPosition(true)}
        onDurationChange={() => syncMediaSessionPosition(true)}
        onRateChange={() => syncMediaSessionPosition(true)}
        onSeeked={() => syncMediaSessionPosition(true)}
        onTimeUpdate={() => {
          const ct = audioRef.current?.currentTime || 0;
          const activeTrack = currentTrackRef.current;
          const dur = audioRef.current?.duration || activeTrack?.duration || 0;
          syncMediaSessionPosition(false);
          if (
            activeTrack &&
            hasRecordedPlayRef.current !== activeTrack.id &&
            ((dur > 0 && ct >= dur * 0.5) || ct >= 240)
          ) {
            hasRecordedPlayRef.current = activeTrack.id;
            void invokeRpc<TrackRow>('tracks:recordPlay', activeTrack.id).then((updated) => {
              if (updated) {
                setTracks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
                setCurrentTrack((prev) => (prev?.id === updated.id ? updated : prev));
                if (updated.track_uid && getConfiguredRemoteServerUrl() && window.rtunesElectron) {
                  void postPlaybackSync([
                    {
                      track_uid: updated.track_uid,
                      play_count_delta: 1,
                      last_played_at: new Date().toISOString(),
                    },
                  ]).catch(() => {});
                }
              }
            });
          }

          // Preload next queued track into standby buffer at 75% progress or 15s remaining
          const list = playbackQueueRef.current;
          if (
            activeTrack &&
            list.length > 1 &&
            dur > 0 &&
            (ct >= dur * 0.75 || dur - ct <= 15) &&
            preloadAudioRef.current
          ) {
            const nextTrack = peekNextTrackForPreload(
              activeTrack,
              list,
              playbackQueueIndexRef.current
            );
            if (nextTrack && nextTrack.id !== activeTrack.id) {
              const nextKey = String(nextTrack.track_uid || nextTrack.id);
              const base = getMediaBaseUrl(mediaPortRef.current);
              if (base && preloadedTrackKeyRef.current !== nextKey) {
                const nextUrl = buildTrackStreamUrl(nextTrack, base);
                preloadedTrackKeyRef.current = nextKey;
                preloadedSrcUrlRef.current = nextUrl;
                preloadAudioRef.current.preload = 'auto';
                preloadAudioRef.current.src = nextUrl;
                preloadAudioRef.current.load();
              }
            }
          }
        }}
        onEnded={handleTrackEnded}
      />
      <audio
        ref={preloadAudioRef}
        preload="auto"
        crossOrigin="anonymous"
        style={{ display: 'none' }}
      />

      {/* =====================================================================
          TOP BRUSHED METAL BAR & INSET GREEN-YELLOW LCD PANEL (Section 1 & 2)
          ===================================================================== */}
      <LcdPlaybackHeader
        audioRef={audioRef}
        analyserRef={analyserRef}
        currentTrack={currentTrack}
        isPlaying={isPlaying}
        volume={volume}
        isMuted={isMuted}
        lcdMode={lcdMode}
        setLcdMode={setLcdMode}
        indexProgress={indexProgress}
        syncProgress={syncProgress}
        trackCount={tracks.length}
        videoCount={videos.length}
        albumCount={distinctAlbums.length}
        devices={devices}
        activeLyrics={activeLyrics}
        viewMode={viewMode}
        setViewMode={setViewMode}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        lcdArtistClickBehavior={settings?.lcdArtistClickBehavior}
        shuffleEnabled={shuffleEnabled}
        repeatMode={repeatMode}
        onToggleShuffle={handleToggleShuffle}
        onCycleRepeat={handleCycleRepeat}
        onPlayPrev={handleHeaderPlayPrev}
        onTogglePlayPause={handleHeaderTogglePlayPause}
        onPlayNext={handleHeaderPlayNext}
        onSeekTo={handleHeaderSeekTo}
        onVolumeChange={handleVolumeChange}
        onToggleMute={handleToggleMute}
        onOpenTrackContextMenu={handleHeaderTrackContextMenu}
        onJumpToTrack={jumpToLibraryTrack}
        onLcdArtistClick={handleLcdArtistClick}
        onRateTrack={(id, stars, loved) => void handleRateTrack(id, stars, loved)}
        onOpenLyrics={handleOpenLyricsModal}
        onOpenPreferences={handleOpenPreferencesModal}
        bootStatus={bootStatus}
      />

      {/* =====================================================================
          MAIN WORKSPACE: SOURCE LIST SIDEBAR + CONTENT VIEW
          ===================================================================== */}
      <div className="workspace-body">
        {/* Left Source Sidebar */}
        <Sidebar
          settings={settings}
          effectivePerms={effectivePerms}
          devices={devices}
          nav={nav}
          setNav={setNav}
          libraryAvailabilityFilter={libraryAvailabilityFilter}
          setLibraryAvailabilityFilter={setLibraryAvailabilityFilter}
          tracks={tracks}
          movieCount={movieCount}
          groupedTvShows={groupedTvShows}
          musicVideoCount={musicVideoCount}
          audiobooks={audiobooks}
          books={books}
          photos={photos}
          expandedLocalCache={expandedLocalCache}
          setExpandedLocalCache={setExpandedLocalCache}
          cacheStats={cacheStats}
          videos={videos}
          pendingApprovalCount={pendingApprovalCount}
          arrQueue={arrQueue}
          expandedDevices={expandedDevices}
          setExpandedDevices={setExpandedDevices}
          deviceCatalogs={deviceCatalogs}
          setDeviceCatalogs={setDeviceCatalogs}
          refreshAllData={refreshAllData}
          setNewPlaylistName={setNewPlaylistName}
          setNewPlaylistMediaType={setNewPlaylistMediaType}
          setShowNewPlaylistModal={setShowNewPlaylistModal}
          setEditingPlaylist={setEditingPlaylist}
          isServerContext={isServerContext}
          isStandaloneAuthMode={isStandaloneAuthMode}
          currentTrack={currentTrack}
          getArtworkUrl={getArtworkUrl}
          dragOverDeviceUuid={dragOverDeviceUuid}
          setDragOverDeviceUuid={setDragOverDeviceUuid}
          handleDropOnDevice={handleDropOnDevice}
          setContextMenu={setContextMenu}
          setShowAddDeviceWizard={setShowAddDeviceWizard}
          setShowUploadWizard={setShowUploadWizard}
          canViewRbac={canViewRbac}
          canEditRbac={canEditRbac}
          callerMe={callerMe}
          uacRoles={uacRoles}
          uacUsers={uacUsers}
          dragOverUacRoleId={dragOverUacRoleId}
          setDragOverUacRoleId={setDragOverUacRoleId}
          handleDropUserOnRole={handleDropUserOnRole}
          setUacModalTrigger={setUacModalTrigger}
          playlists={playlists}
          dragOverPlaylistId={dragOverPlaylistId}
          setDragOverPlaylistId={setDragOverPlaylistId}
          handleDropOnPlaylist={handleDropOnPlaylist}
          handleCreatePlaylist={handleCreatePlaylistOpen}
          setShowSmartModal={setShowSmartModal}
          setShowAiPlaylistModal={setShowAiPlaylistModal}
          setEgeniusStudioModal={setEgeniusStudioModal}
          isRemoteClientMode={isRemoteClientMode}
          isRemoteSession={isRemoteSession}
          openServerAuthModal={openServerAuthModal}
          setShowPreferences={setShowPreferences}
          setPrefsInitialTab={setPrefsInitialTab}
          setShowDiagnostics={setShowDiagnostics}
        />

        {/* ===================================================================
            MAIN CONTENT VIEW
            =================================================================== */}
        <MainStage
          nav={nav}
          setNav={setNav}
          viewMode={viewMode}
          setViewMode={setViewMode}
          playlists={playlists}
          playlistTracks={playlistTracks}
          playlistVideos={playlistVideos}
          tracks={tracks}
          filteredTracks={filteredTracks}
          distinctAlbums={distinctAlbums}
          coverFlowIndex={coverFlowIndex}
          setCoverFlowIndex={setCoverFlowIndex}
          genres={genres}
          artists={artists}
          albums={albums}
          selectedGenre={selectedGenre}
          setSelectedGenre={setSelectedGenre}
          selectedArtist={selectedArtist}
          setSelectedArtist={setSelectedArtist}
          selectedAlbum={selectedAlbum}
          setSelectedAlbum={setSelectedAlbum}
          sortCol={sortCol}
          setSortCol={setSortCol}
          sortAsc={sortAsc}
          setSortAsc={setSortAsc}
          handleSortHeader={handleSortHeader}
          activeColumnProfileKind={activeColumnProfileKind}
          visibleTrackColumns={visibleTrackColumns}
          tableColumns={tableColumns}
          handleRateTrack={handleRateTrackStable}
          saveColumnConfig={saveColumnConfig}
          showColumnPopover={showColumnPopover}
          setShowColumnPopover={setShowColumnPopover}
          showEgeniusOverflowMenu={showEgeniusOverflowMenu}
          setShowEgeniusOverflowMenu={setShowEgeniusOverflowMenu}
          egeniusProfiles={egeniusProfiles}
          setEgeniusStudioModal={setEgeniusStudioModal}
          openExplainPopoverForTrack={handleExplainTrack}
          currentTrack={currentTrack}
          isPlaying={isPlaying}
          playTrack={playTrack}
          selectedTrackIds={selectedTrackIds}
          setSelectedTrackIds={setSelectedTrackIds}
          openTrackContextMenu={openTrackContextMenu}
          getArtworkUrl={getArtworkUrl}
          effectivePerms={effectivePerms}
          isRemoteClientMode={isRemoteClientMode}
          mediaPort={mediaPort}
          settings={settings}
          videos={videos}
          groupedTvShows={groupedTvShows}
          selectedTvShow={selectedTvShow}
          setSelectedTvShow={setSelectedTvShow}
          selectedTvSeason={selectedTvSeason}
          setSelectedTvSeason={setSelectedTvSeason}
          setActiveVideo={setActiveVideo}
          books={books}
          audiobooks={audiobooks}
          photos={photos}
          libraryAvailabilityFilter={libraryAvailabilityFilter}
          setLibraryAvailabilityFilter={setLibraryAvailabilityFilter}
          cacheStats={cacheStats}
          arrQueue={arrQueue}
          devices={devices}
          deviceCatalogs={deviceCatalogs}
          setDeviceCatalogs={setDeviceCatalogs}
          setContextMenu={setContextMenu}
          setDetailItem={setDetailItem}
          refreshAllData={refreshAllData}
          showToast={showToast}
          callerMe={callerMe}
          uacRoles={uacRoles}
          uacUsers={uacUsers}
          pendingApprovals={pendingApprovals}
          canViewRbac={canViewRbac}
          canEditRbac={canEditRbac}
          refreshUacState={refreshUacState}
          uacModalTrigger={uacModalTrigger}
          setUacModalTrigger={setUacModalTrigger}
          onConsumeUacTrigger={handleConsumeUacTrigger}
          setEditingPlaylist={setEditingPlaylist}
          setShowSmartModal={setShowSmartModal}
          setShowIgnoredModal={setShowIgnoredModal}
          formatDuration={formatDuration}
          formatBytes={formatBytes}
          initialLoading={initialLoading}
          audioRef={audioRef}
          searchQuery={searchQuery}
          dragOverView={dragOverView}
          setDragOverView={setDragOverView}
          setPlaylistTracks={setPlaylistTracks}
          setVideos={setVideos}
          isDesktopRemoteClient={isDesktopRemoteClient}
          setShowUploadWizard={setShowUploadWizard}
          toastBanner={toastBanner}
          handleScanDirectoryQuick={handleScanDirectoryQuick}
          handleDropOnLibraryView={handleDropOnLibraryView}
          smartExclusions={smartExclusions}
          checkLocalCacheQuotaBeforePin={checkLocalCacheQuotaBeforePin}
          syncingPopularity={syncingPopularity}
          indexProgress={indexProgress}
          setAudiobooks={setAudiobooks}
          isServerContext={isServerContext}
          isRemoteSession={isRemoteSession}
          setPlaybackSpeed={setPlaybackSpeed}
          playbackSpeed={playbackSpeed}
          setArrQueue={setArrQueue}
          setDevices={setDevices}
          syncProgress={syncProgress}
          setSettings={setSettings}
          setPendingApprovalCount={setPendingApprovalCount}
          trackTableRef={trackTableRef}
          playlistPositionMap={playlistPositionMap}
          selectedTrackIdSet={selectedTrackIdSet}
          handleSyncListenBrainzPopularity={handleSyncListenBrainzPopularity}
          setTracks={setTracks}
          reorderPlaylistTrack={reorderPlaylistTrack}
          setCacheStats={setCacheStats}
          setShowPreferences={setShowPreferences}
          setPrefsInitialTab={setPrefsInitialTab}
          handleRemoveVideoFromPlaylist={handleRemoveVideoFromPlaylist}
          handleToggleTrackCache={handleToggleTrackCache}
          handleRemoveTrackFromPlaylist={handleRemoveTrackFromPlaylist}
          handleExplainTrack={handleExplainTrack}
        />
      </div>

      {/* =====================================================================
          BOTTOM BRUSHED METAL STATUS BAR
          ===================================================================== */}
      <footer className="bottom-status-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {effectivePerms.playlists > 0 && (
            <>
              <button
                className="aqua-btn"
                onClick={() => {
                  setNewPlaylistName('New Playlist');
                  setNewPlaylistMediaType('mixed');
                  setShowNewPlaylistModal(true);
                }}
                title="Create Regular Music, Video, or Mixed Playlist"
              >
                <Plus size={12} /> Playlist
              </button>
              <button
                className="aqua-btn"
                onClick={() => {
                  setEditingPlaylist(null);
                  setShowSmartModal(true);
                }}
                title="Create Granular Smart Playlist with Artist-Normalized Popularity Rules"
              >
                <Sparkles size={12} color="#6d28d9" /> Smart Playlist...
              </button>
            </>
          )}
          {effectivePerms.featEgenius > 0 && (
            <button
              className="aqua-btn"
              onClick={() => setShowAiPlaylistModal(true)}
              title="Open AI Playlist Generator (Pre-Alpha)"
            >
              <Sparkles size={12} color="#1d4ed8" /> AI Playlist...
            </button>
          )}
          {effectivePerms.featDevicesSync > 0 && (
            <button
              className="aqua-btn"
              onClick={() => setShowAddDeviceWizard(true)}
              title="Open Universal ePod Provisioning Wizard"
            >
              <Usb size={12} /> Add Device...
            </button>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 14, fontWeight: 600 }}>
          <span>
            {filteredTracks.length.toLocaleString()} items • {formatDuration(totalDurationSec)} •{' '}
            {formatBytes(totalBytes)}
          </span>

          {/* Always-Visible Sync Status Pills in Bottom Bar */}
          <span
            onClick={() => setLcdMode(lcdMode === 'db_sync' ? 'info' : 'db_sync')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '1px 8px',
              borderRadius: 10,
              background: indexProgress?.running ? '#dbeafe' : 'rgba(255,255,255,0.45)',
              border: '1px solid #94a3b8',
              cursor: 'pointer',
              fontSize: 10.5,
              color: indexProgress?.running ? '#1d4ed8' : '#334155',
            }}
            title="Click to flip Top LCD Display to Database Sync view"
          >
            <span className={`status-dot ${indexProgress?.running ? 'green' : 'gray'}`} />
            {indexProgress?.running
              ? `DB Sync: ${(indexProgress.processed ?? 0).toLocaleString()}/${(indexProgress.total ?? 0).toLocaleString()}`
              : 'DB Sync: Ready'}
          </span>

          <span
            onClick={() => setLcdMode(lcdMode === 'epod_sync' ? 'info' : 'epod_sync')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '1px 8px',
              borderRadius: 10,
              background: syncProgress?.running ? '#dcfce7' : 'rgba(255,255,255,0.45)',
              border: '1px solid #94a3b8',
              cursor: 'pointer',
              fontSize: 10.5,
              color: syncProgress?.running ? '#15803d' : '#334155',
            }}
            title="Click to flip Top LCD Display to ePod Sync view"
          >
            <span
              className={`status-dot ${
                syncProgress?.running ? 'green' : devices.length > 0 ? 'green' : 'gray'
              }`}
            />
            {syncProgress?.running
              ? `ePod Sync: ${syncProgress.stage} (${syncProgress.processed}/${syncProgress.total})`
              : devices.length > 0
              ? `ePod (${devices[0].name}): ${syncProgress?.stage || 'Idle'}`
              : 'ePod Sync: Disconnected'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              cursor: 'pointer',
              fontWeight: 600,
            }}
            onClick={() => setShowPreferences(true)}
            title="Click to configure Application Profile & Authentication"
          >
            <ShieldCheck size={13} color={authState.authenticated ? '#15803d' : '#475569'} />
            <span>
              {isServerContext ? (
                <>
                  Profile: {settings?.appMode || 'client'}
                  {settings?.appMode === 'client' && settings?.clientSource === 'remote' ? ' (Remote)' : ''}
                  {' • '}
                  {callerMe && !callerMe.isGuest && callerMe.authSource !== 'local-owner'
                    ? `@${callerMe.username}`
                    : settings?.authGateEnabled
                    ? `Gate: ${settings.authMode}`
                    : 'Guest'}
                </>
              ) : (
                'Standalone Local Library'
              )}
            </span>
          </span>
        </div>
      </footer>

      {/* =====================================================================
          CREATE REGULAR / MIXED PLAYLIST MODAL
          ===================================================================== */}
      {showNewPlaylistModal && (
        <div className="aqua-modal-backdrop" onClick={() => setShowNewPlaylistModal(false)}>
          <div
            className="aqua-window"
            style={{ width: 440, maxWidth: '92vw' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="aqua-window-titlebar">
              <span>Create New Playlist</span>
              <button
                className="aqua-btn"
                onClick={() => setShowNewPlaylistModal(false)}
                style={{ padding: '1px 6px' }}
              >
                <X size={13} />
              </button>
            </div>
            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <label style={{ display: 'block', fontWeight: 700, marginBottom: 5 }}>
                  Playlist Name:
                </label>
                <input
                  className="aqua-input"
                  style={{ width: '100%' }}
                  value={newPlaylistName}
                  onChange={(e) => setNewPlaylistName(e.target.value)}
                  autoFocus
                  onKeyDown={async (e) => {
                    if (e.key === 'Enter' && newPlaylistName.trim()) {
                      const newId = await invokeRpc<number>('playlists:save', {
                        name: newPlaylistName.trim(),
                        isSmart: false,
                        mediaType: newPlaylistMediaType,
                      });
                      setShowNewPlaylistModal(false);
                      await refreshAllData();
                      setNav({ kind: 'playlist', id: newId });
                    }
                  }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontWeight: 700, marginBottom: 6 }}>
                  Playlist Media Mode:
                </label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 600 }}>
                    <input
                      type="radio"
                      checked={newPlaylistMediaType === 'mixed'}
                      onChange={() => setNewPlaylistMediaType('mixed')}
                    />
                    Mixed Media Playlist (Songs + Movies + TV Shows)
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 600 }}>
                    <input
                      type="radio"
                      checked={newPlaylistMediaType === 'music'}
                      onChange={() => setNewPlaylistMediaType('music')}
                    />
                    Music Only Playlist (Songs)
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 600 }}>
                    <input
                      type="radio"
                      checked={newPlaylistMediaType === 'video'}
                      onChange={() => setNewPlaylistMediaType('video')}
                    />
                    Video Only Playlist (Movies & TV Episodes)
                  </label>
                </div>
                <p style={{ fontSize: 11, color: '#475569', marginTop: 8, marginBottom: 0 }}>
                  Tip: You can drag and drop any song, movie, TV episode, or entire TV show from the library directly onto this playlist in the left sidebar!
                </p>
              </div>
            </div>
            <div
              style={{
                padding: '10px 16px',
                borderTop: '1px solid #9da6b4',
                background: '#dfe4ec',
                display: 'flex',
                justifyContent: 'flex-end',
                gap: 8,
              }}
            >
              <button className="aqua-btn" onClick={() => setShowNewPlaylistModal(false)}>
                Cancel
              </button>
              <button
                className="aqua-btn primary"
                onClick={async () => {
                  if (!newPlaylistName.trim()) return;
                  const newId = await invokeRpc<number>('playlists:save', {
                    name: newPlaylistName.trim(),
                    isSmart: false,
                    mediaType: newPlaylistMediaType,
                  });
                  setShowNewPlaylistModal(false);
                  await refreshAllData();
                  setNav({ kind: 'playlist', id: newId });
                }}
              >
                Create Playlist
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          RETROTUNES VIDEO OVERLAY WINDOW (Section 1.3)
          ===================================================================== */}
      {activeVideo && mediaPort > 0 && (
        <div className="aqua-modal-backdrop" onClick={() => setActiveVideo(null)}>
          <div
            className="aqua-window"
            style={{ width: 860, maxWidth: '94vw', background: '#000000', borderColor: '#334155' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="aqua-window-titlebar"
              style={{
                background: 'linear-gradient(180deg, #333a45 0%, #171b22 100%)',
                color: '#f8fafc',
                borderBottomColor: '#0f172a',
              }}
            >
              <span>
                rTunes Video Player — {activeVideo.title}{' '}
                {activeVideo.is_transcoded ? '(360p Cached MP4)' : `(${activeVideo.format} Master)`}
              </span>
              <button className="aqua-btn" onClick={() => setActiveVideo(null)} style={{ padding: '1px 6px' }}>
                <X size={13} />
              </button>
            </div>
            <video
              controls
              autoPlay
              style={{ width: '100%', maxHeight: '74vh', background: '#000' }}
              src={
                window.rtunesElectron && mediaPort && activeVideo.local_cache_path
                  ? `http://127.0.0.1:${mediaPort}/video?id=${activeVideo.id}`
                  : appendAuthTokenParam(`${getMediaBaseUrl(mediaPort)}/video?id=${activeVideo.id}`)
              }
              onLoadedMetadata={(e) => {
                if (activeVideo.view_offset_ms && activeVideo.view_offset_ms > 1000) {
                  e.currentTarget.currentTime = activeVideo.view_offset_ms / 1000;
                }
                videoProgressSavedAtRef.current = Date.now();
              }}
              onTimeUpdate={(e) => {
                const now = Date.now();
                if (now - videoProgressSavedAtRef.current < 15000) return;
                videoProgressSavedAtRef.current = now;
                const el = e.currentTarget;
                const offsetMs = Math.round((el.currentTime || 0) * 1000);
                const watched = Boolean(el.duration && el.currentTime / el.duration >= 0.92);
                void invokeRpc('videos:updateProgress', activeVideo.id, offsetMs, watched).catch(() => {});
              }}
              onPause={(e) => {
                const el = e.currentTarget;
                const offsetMs = Math.round((el.currentTime || 0) * 1000);
                const watched = Boolean(el.duration && el.currentTime / el.duration >= 0.92);
                void invokeRpc('videos:updateProgress', activeVideo.id, offsetMs, watched).catch(() => {});
              }}
              onEnded={(e) => {
                const el = e.currentTarget;
                const offsetMs = Math.round((el.duration || el.currentTime || 0) * 1000);
                void invokeRpc('videos:updateProgress', activeVideo.id, offsetMs, true).catch(() => {});
              }}
            />
          </div>
        </div>
      )}

      {/* =====================================================================
          SYNCHRONIZED KARAOKE LYRICS (.LRC) VIEWER MODAL
          ===================================================================== */}
      {showLyricsModal && activeLyrics && (
        <div className="aqua-modal-backdrop" onClick={() => setShowLyricsModal(false)}>
          <div
            className="aqua-window"
            style={{ width: 520, maxWidth: '92vw' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="aqua-window-titlebar">
              <span>Synchronized .LRC Karaoke Lyrics — {currentTrack?.title}</span>
              <button className="aqua-btn" onClick={() => setShowLyricsModal(false)}>
                <X size={13} />
              </button>
            </div>
            <pre
              style={{
                padding: 18,
                margin: 0,
                maxHeight: '60vh',
                overflowY: 'auto',
                background: '#0f172a',
                color: '#e2e8f0',
                fontFamily: 'var(--font-mono)',
                fontSize: 12,
                lineHeight: 1.6,
              }}
            >
              {activeLyrics}
            </pre>
          </div>
        </div>
      )}

      <ModalHost
        showAbout={showAbout}
        setShowAbout={setShowAbout}
        showPreferences={showPreferences}
        setShowPreferences={setShowPreferences}
        prefsInitialTab={prefsInitialTab}
        settings={settings}
        setSettings={setSettings}
        authState={authState}
        setAuthState={setAuthState}
        effectivePerms={effectivePerms}
        isRemoteClientMode={isRemoteClientMode}
        refreshAllData={refreshAllData}
        refreshUacState={refreshUacState}
        showToast={showToast}
        showSmartModal={showSmartModal}
        setShowSmartModal={setShowSmartModal}
        editingPlaylist={editingPlaylist}
        setEditingPlaylist={setEditingPlaylist}
        setNav={setNav}
        showAiPlaylistModal={showAiPlaylistModal}
        setShowAiPlaylistModal={setShowAiPlaylistModal}
        egeniusStudioModal={egeniusStudioModal}
        setEgeniusStudioModal={setEgeniusStudioModal}
        tracks={tracks}
        refreshEGeniusProfiles={refreshEGeniusProfiles}
        showAddDeviceWizard={showAddDeviceWizard}
        setShowAddDeviceWizard={setShowAddDeviceWizard}
        showUploadWizard={showUploadWizard}
        setShowUploadWizard={setShowUploadWizard}
        showDiagnostics={showDiagnostics}
        setShowDiagnostics={setShowDiagnostics}
        showPinUnlockModal={showPinUnlockModal}
        setShowPinUnlockModal={setShowPinUnlockModal}
        showServerSetupModal={showServerSetupModal}
        setShowServerSetupModal={setShowServerSetupModal}
        showClientOnboardingModal={showClientOnboardingModal}
        setShowClientOnboardingModal={setShowClientOnboardingModal}
        activeAuthInfo={activeAuthInfo}
        onboardingServerUrl={onboardingServerUrl}
        setOnboardingServerUrl={setOnboardingServerUrl}
        openServerAuthModal={openServerAuthModal}
        onRemoteSignedOut={() => handleRemoteSessionEnded('signed-out')}
        detailItem={detailItem}
        setDetailItem={setDetailItem}
        showIgnoredModal={showIgnoredModal}
        setShowIgnoredModal={setShowIgnoredModal}
        smartExclusions={smartExclusions}
        setSmartExclusions={setSmartExclusions}
        mediaPort={mediaPort}
        getArtworkUrl={getArtworkUrl}
        formatDuration={formatDuration}
        formatBytes={formatBytes}
        toastBanner={toastBanner}
        runtimeInfo={runtimeInfo}
        callerMe={callerMe}
        isServerContext={isServerContext}
        setPrefsInitialTab={setPrefsInitialTab}
        applyLoadedTableColumns={applyLoadedTableColumns}
        isDesktopRemoteClient={isDesktopRemoteClient}
        setDevices={setDevices}
        nav={nav}
        setPlaylistTracks={setPlaylistTracks}
        egeniusProfiles={egeniusProfiles}
        setActiveAuthInfo={setActiveAuthInfo}
        initialLoading={initialLoading}
      />
      <ContextMenus
        contextMenu={contextMenu}
        setContextMenu={setContextMenu}
        effectivePerms={effectivePerms}
        isRemoteClientMode={isRemoteClientMode}
        playTrack={playTrack}
        setActiveVideo={setActiveVideo}
        openExplainPopoverForTrack={handleExplainTrack}
        setEgeniusStudioModal={setEgeniusStudioModal}
        playlists={playlists}
        setPlaylists={setPlaylists}
        playlistTracks={playlistTracks}
        setPlaylistTracks={setPlaylistTracks}
        setSmartExclusions={setSmartExclusions}
        setDeviceCatalogs={setDeviceCatalogs}
        handleExplainTrack={handleExplainTrack}
        handleRateTrack={handleRateTrackStable}
        reorderPlaylistTrack={reorderPlaylistTrack}
        checkLocalCacheQuotaBeforePin={async (nextKeep: boolean) => checkLocalCacheQuotaBeforePin(nextKeep)}
        devices={devices}
        nav={nav}
        setNav={setNav}
        refreshAllData={refreshAllData}
        refreshUacState={refreshUacState}
        showToast={showToast}
        setDetailItem={setDetailItem}
        setEditingPlaylist={setEditingPlaylist}
        setShowSmartModal={setShowSmartModal}
        callerMe={callerMe}
        canEditRbac={canEditRbac}
        uacRoles={uacRoles}
        setUacModalTrigger={setUacModalTrigger}
      />
      <ExplainTrackPopover
        explainPopover={explainPopover}
        onClose={() => setExplainPopover(null)}
      />
    </div>
  );
};
