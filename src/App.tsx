import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Music,
  Film,
  Tv,
  HardDrive,
  ShoppingBag,
  Download,
  Usb,
  Sparkles,
  Plus,
  Settings,
  FolderSearch,
  RefreshCw,
  Activity,
  Shield,
  ShieldCheck,
  Users,
  Disc,
  X,
  Upload,
  BookOpen,
  Headphones,
  Image,
  Video,
  Layers,
  MoreHorizontal,
} from 'lucide-react';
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
  DeviceCatalogCategory,
  DeviceCatalogItem,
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
  probeRemoteServerAuth,
  resetSharedEventSource,
  setConfiguredRemoteServerUrl,
  setStoredAuthToken,
  subscribeEvent,
} from './bridge';
import { PreferencesModal } from './components/PreferencesModal';
import { AboutCreditsModal } from './components/AboutCreditsModal';
import { SmartPlaylistModal } from './components/SmartPlaylistModal';
import { AddDeviceWizardModal } from './components/AddDeviceWizardModal';
import { DeviceSummaryView } from './components/DeviceSummaryView';
import { DownloadsQueueView, StorefrontView } from './components/StorefrontView';
import { DiagnosticsModal } from './components/DiagnosticsModal';
import { UploadMediaWizardModal } from './components/UploadMediaWizardModal';
import { AiPlaylistModal } from './components/AiPlaylistModal';
import { EGeniusStudioModal } from './components/EGeniusStudioModal';
import { StoreConfiguratorView } from './components/StoreConfiguratorView';
import { StoreApprovalsView } from './components/StoreApprovalsView';
import {
  ClientOnboardingModal,
  ServerSetupModal,
  UnifiedAuthModal,
} from './components/OnboardingAuthModals';
import {
  UacExternalModalTrigger,
  UacViewSelection,
  UacWorkspaceView,
} from './components/UacWorkspaceView';
import { LcdPlaybackHeader, RepeatMode } from './components/LcdPlaybackHeader';
import {
  createOsMediaSessionController,
  OsMediaSessionController,
  OsMediaSessionHandlers,
} from './utils/osMediaSession';
import {
  CoverFlowStage,
  DEFAULT_EGENIUS_COLUMNS,
  DEFAULT_LIBRARY_COLUMNS,
  DEFAULT_PLAYLIST_COLUMNS,
  mergeTableColumnsProfile,
  TableColumnConfig,
  VirtualizedAlbumGrid,
  VirtualizedColumnPane,
  VirtualizedTrackTable,
  VirtualizedTrackTableHandle,
} from './components/VirtualizedMediaViews';

export type { TableColumnConfig };

const TRACK_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

const EGeniusAtomIcon: React.FC<{ selected?: boolean; size?: number }> = ({
  selected = false,
  size = 14,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    style={{ flexShrink: 0 }}
  >
    <circle cx="12" cy="12" r="2.4" fill={selected ? '#ffffff' : '#2563eb'} />
    <ellipse
      cx="12"
      cy="12"
      rx="9.5"
      ry="3.8"
      transform="rotate(30 12 12)"
      stroke={selected ? '#dbeafe' : '#3b82f6'}
      strokeWidth="1.6"
    />
    <ellipse
      cx="12"
      cy="12"
      rx="9.5"
      ry="3.8"
      transform="rotate(-30 12 12)"
      stroke={selected ? '#dbeafe' : '#0284c7'}
      strokeWidth="1.6"
    />
    <ellipse
      cx="12"
      cy="12"
      rx="9.5"
      ry="3.8"
      transform="rotate(90 12 12)"
      stroke={selected ? '#ffffff' : '#1d4ed8'}
      strokeWidth="1.4"
      strokeOpacity="0.85"
    />
  </svg>
);

type NavSelection =
  | { kind: 'music' }
  | { kind: 'movies' }
  | { kind: 'tv' }
  | { kind: 'music_videos' }
  | { kind: 'audiobooks' }
  | { kind: 'books' }
  | { kind: 'photos' }
  | { kind: 'cache' }
  | { kind: 'store' }
  | { kind: 'store_approvals' }
  | { kind: 'store_config' }
  | { kind: 'downloads' }
  | { kind: 'device'; uuid: string; category?: DeviceCatalogCategory }
  | { kind: 'playlist'; id: number }
  | { kind: 'uac_role'; roleId: number }
  | { kind: 'uac_all_users' }
  | { kind: 'uac_approvals' };

/**
 * Root RetroTunes Aqua application shell managing 4-phase boot, virtualized media
 * views, playback queue (shuffle/repeat), OS Media Session integration, and RBAC UI.
 *
 * @calledBy src/main.tsx
 * @calls LcdPlaybackHeader, createOsMediaSessionController, invokeRpc, subscribeEvent
 */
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
  const preloadAudioRef = useRef<HTMLAudioElement | null>(null);
  const preloadedTrackKeyRef = useRef<string | null>(null);
  const preloadedSrcUrlRef = useRef<string | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const [currentTrack, setCurrentTrack] = useState<TrackRow | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [shuffleEnabled, setShuffleEnabled] = useState<boolean>(false);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>('off');
  const [volume, setVolume] = useState(0.85);
  const [isMuted, setIsMuted] = useState(false);
  const isPlayingRef = useRef<boolean>(isPlaying);
  isPlayingRef.current = isPlaying;
  const shuffleEnabledRef = useRef<boolean>(shuffleEnabled);
  shuffleEnabledRef.current = shuffleEnabled;
  const repeatModeRef = useRef<RepeatMode>(repeatMode);
  repeatModeRef.current = repeatMode;
  const volumeRef = useRef<number>(volume);
  volumeRef.current = volume;
  const isMutedRef = useRef<boolean>(isMuted);
  isMutedRef.current = isMuted;
  const mediaPortRef = useRef<number>(mediaPort);
  mediaPortRef.current = mediaPort;
  const shuffleDeckRef = useRef<{ scopeKey: string; order: number[]; cursor: number }>({
    scopeKey: '',
    order: [],
    cursor: -1,
  });
  const osMediaSessionRef = useRef<OsMediaSessionController | null>(null);
  const mediaSessionHandlersRef = useRef<OsMediaSessionHandlers>({
    onPlay: () => {},
    onPause: () => {},
    onPreviousTrack: () => {},
    onNextTrack: () => {},
  });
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
  const [syncingPopularity, setSyncingPopularity] = useState(false);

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
  const [dragOverView, setDragOverView] = useState<'tv' | 'movies' | null>(null);
  const [expandedDevices, setExpandedDevices] = useState<Record<string, boolean>>({});
  const [deviceCatalogs, setDeviceCatalogs] = useState<Record<string, DeviceCatalog>>({});
  const [selectedTrackIds, setSelectedTrackIds] = useState<number[]>([]);
  const selectedTrackIdSet = useMemo(() => new Set(selectedTrackIds), [selectedTrackIds]);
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
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1.0);
  const hasRecordedPlayRef = useRef<number | null>(null);

  // Configurable Columns (Library / Standard Playlist / eGenius Playlist) + TV Show Selection
  const [libraryColumns, setLibraryColumns] = useState<TableColumnConfig[]>(DEFAULT_LIBRARY_COLUMNS);
  const [playlistColumns, setPlaylistColumns] = useState<TableColumnConfig[]>(DEFAULT_PLAYLIST_COLUMNS);
  const [egeniusColumns, setEgeniusColumns] = useState<TableColumnConfig[]>(DEFAULT_EGENIUS_COLUMNS);
  const [showColumnPopover, setShowColumnPopover] = useState<boolean>(false);
  const [selectedTvShow, setSelectedTvShow] = useState<string | null>(null);
  const [selectedTvSeason, setSelectedTvSeason] = useState<number | 'All'>('All');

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
            setShowServerSetupModal(true);
            return;
          }
        } catch {
          // continue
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
            needsInteractiveSetupOrGate = true;
            setShowPinUnlockModal(true);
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
    const unsubAuth = subscribeEvent<AuthState>('auth:state', (a) => {
      setAuthState(a);
      void refreshUacState();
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

    const handleAuthRequired = () => {
      void openServerAuthModal();
    };
    window.addEventListener('rtunes:auth-required', handleAuthRequired);

    return () => {
      window.removeEventListener('rtunes:auth-required', handleAuthRequired);
      unsubOpenAbout();
      unsubOpenPrefs();
      unsubMediaCmd();
      unsubBinaryProgress();
      unsubLibraryUpdated();
      unsubUacPerms();
      unsubUacApprovals();
      unsubIdx();
      unsubBatch();
      unsubCache();
      unsubSync();
      unsubAuth();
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

  const handleDropOnLibraryView = (target: 'tv' | 'movies', e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverView(null);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      showToast(
        `Dropped ${e.dataTransfer.files.length} file(s) onto ${target === 'tv' ? 'TV Shows' : 'Movies'}. Opening Upload Wizard...`
      );
      setShowUploadWizard(true);
    }
  };

  // Active track list based on navigation & column browser filters
  const baseTrackList = nav.kind === 'playlist' ? playlistTracks : tracks;

  const genres = useMemo(() => {
    const s = new Set<string>();
    for (const t of baseTrackList) {
      if (t.genre) s.add(t.genre);
    }
    return ['All', ...Array.from(s).sort()];
  }, [baseTrackList]);

  const artists = useMemo(() => {
    const s = new Set<string>();
    for (const t of baseTrackList) {
      if (selectedGenre !== 'All' && t.genre !== selectedGenre) continue;
      if (t.artist) s.add(t.artist);
    }
    return ['All', ...Array.from(s).sort()];
  }, [baseTrackList, selectedGenre]);

  const albums = useMemo(() => {
    const s = new Set<string>();
    for (const t of baseTrackList) {
      if (selectedGenre !== 'All' && t.genre !== selectedGenre) continue;
      if (selectedArtist !== 'All' && t.artist !== selectedArtist) continue;
      if (t.album) s.add(t.album);
    }
    return ['All', ...Array.from(s).sort()];
  }, [baseTrackList, selectedGenre, selectedArtist]);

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
      if (selectedGenre !== 'All' || selectedArtist !== 'All' || selectedAlbum !== 'All') {
        list = list.filter(
          (t) =>
            (selectedGenre === 'All' || t.genre === selectedGenre) &&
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
  }, [baseTrackList, nav.kind, viewMode, selectedGenre, selectedArtist, selectedAlbum, sortCol, sortAsc, playlistPositionMap]);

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

  // Dual-buffer next-track preloader helpers
  const buildTrackStreamUrl = (track: TrackRow, base: string) => {
    const activePort = mediaPortRef.current;
    if (window.rtunesElectron && activePort && track.local_cache_path) {
      return `http://127.0.0.1:${activePort}/track?id=${track.id}`;
    }
    return appendAuthTokenParam(
      `${base}/track?id=${track.id}${track.track_uid ? `&uid=${encodeURIComponent(track.track_uid)}` : ''}`
    );
  };

  const resetPreloader = useCallback(() => {
    preloadedTrackKeyRef.current = null;
    preloadedSrcUrlRef.current = null;
    if (preloadAudioRef.current) {
      preloadAudioRef.current.removeAttribute('src');
      preloadAudioRef.current.load();
    }
  }, []);

  useEffect(() => {
    resetPreloader();
  }, [filteredTracks, mediaPort, shuffleEnabled, repeatMode, resetPreloader]);

  const computeTrackListScopeKey = (list: TrackRow[]): string => {
    if (list.length === 0) return 'empty';
    const mid = list[Math.floor(list.length / 2)]?.id ?? 0;
    return `${list.length}:${list[0].id}:${mid}:${list[list.length - 1].id}`;
  };

  const buildShuffledOrder = (
    list: TrackRow[],
    anchorTrackId?: number | null,
    avoidFirstTrackId?: number | null
  ): number[] => {
    const ids = list.map((t) => t.id);
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = ids[i];
      ids[i] = ids[j];
      ids[j] = tmp;
    }
    if (anchorTrackId != null) {
      const anchorIdx = ids.indexOf(anchorTrackId);
      if (anchorIdx > 0) {
        ids.splice(anchorIdx, 1);
        ids.unshift(anchorTrackId);
      }
    } else if (avoidFirstTrackId != null && ids.length > 1 && ids[0] === avoidFirstTrackId) {
      const swapIdx = 1 + Math.floor(Math.random() * (ids.length - 1));
      const tmp = ids[0];
      ids[0] = ids[swapIdx];
      ids[swapIdx] = tmp;
    }
    return ids;
  };

  const ensureShuffleDeck = (list: TrackRow[], currentId?: number | null) => {
    const scopeKey = computeTrackListScopeKey(list);
    const deck = shuffleDeckRef.current;
    if (deck.scopeKey !== scopeKey || deck.order.length !== list.length) {
      const order = buildShuffledOrder(list, currentId);
      const foundIdx = currentId != null ? order.indexOf(currentId) : -1;
      shuffleDeckRef.current = { scopeKey, order, cursor: foundIdx >= 0 ? foundIdx : -1 };
      return shuffleDeckRef.current;
    }
    if (currentId != null && deck.order[deck.cursor] !== currentId) {
      const foundIdx = deck.order.indexOf(currentId);
      deck.cursor = foundIdx >= 0 ? foundIdx : -1;
    }
    return deck;
  };

  const peekNextTrackForPreload = (activeTrack: TrackRow, list: TrackRow[]): TrackRow | null => {
    if (list.length === 0) return null;
    const mode = repeatModeRef.current;
    if (mode === 'one') return null;

    const indexMap = filteredTrackIndexMapRef.current;
    if (shuffleEnabledRef.current) {
      const deck = ensureShuffleDeck(list, activeTrack.id);
      const nextCursor = deck.cursor + 1;
      if (nextCursor < deck.order.length) {
        const nextIdx = indexMap.get(deck.order[nextCursor]);
        return nextIdx !== undefined ? list[nextIdx] : null;
      }
      return null;
    }

    const idx = indexMap.get(activeTrack.id) ?? -1;
    if (idx >= 0 && idx + 1 < list.length) {
      return list[idx + 1];
    }
    if (mode === 'all' && list.length > 1) {
      return list[0];
    }
    return null;
  };

  const handleToggleShuffle = useCallback(() => {
    const next = !shuffleEnabledRef.current;
    shuffleEnabledRef.current = next;
    setShuffleEnabled(next);
    shuffleDeckRef.current = { scopeKey: '', order: [], cursor: -1 };
    resetPreloader();
    void invokeRpc<AppSettings>('settings:save', {
      shuffleEnabled: next,
    })
      .then((updated) => {
        if (updated) setSettings(updated);
      })
      .catch(() => {});
  }, [resetPreloader]);

  const handleCycleRepeat = useCallback(() => {
    const prev = repeatModeRef.current;
    const next: RepeatMode = prev === 'off' ? 'all' : prev === 'all' ? 'one' : 'off';
    repeatModeRef.current = next;
    setRepeatMode(next);
    resetPreloader();
    void invokeRpc<AppSettings>('settings:save', {
      repeatMode: next,
    })
      .then((updated) => {
        if (updated) setSettings(updated);
      })
      .catch(() => {});
  }, [resetPreloader]);

  toggleShuffleRef.current = handleToggleShuffle;
  cycleRepeatRef.current = handleCycleRepeat;

  const syncMediaSessionPosition = useCallback((force = false) => {
    const audio = audioRef.current;
    const active = currentTrackRef.current;
    if (!audio || !active || !osMediaSessionRef.current) return;
    const rawDur = audio.duration;
    const duration =
      Number.isFinite(rawDur) && rawDur > 0 ? rawDur : Number(active.duration) || 0;
    if (duration <= 0) return;
    osMediaSessionRef.current.updatePositionState(
      {
        duration,
        position: audio.currentTime || 0,
        playbackRate: audio.playbackRate || 1,
      },
      force
    );
  }, []);

  // Playback handlers
  const playTrack = async (track: TrackRow) => {
    setCurrentTrack(track);
    currentTrackRef.current = track;
    if (shuffleEnabledRef.current && filteredTracksRef.current.length > 0) {
      ensureShuffleDeck(filteredTracksRef.current, track.id);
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
    const list = filteredTracksRef.current;
    if (!active) {
      if (list.length === 0) return;
      if (shuffleEnabledRef.current) {
        const deck = ensureShuffleDeck(list, null);
        const firstIdx = filteredTrackIndexMapRef.current.get(deck.order[0]) ?? 0;
        await playTrack(list[firstIdx]);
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
    const list = filteredTracksRef.current;
    const indexMap = filteredTrackIndexMapRef.current;
    const active = currentTrackRef.current;
    const mode = repeatModeRef.current;
    const shuffled = shuffleEnabledRef.current;

    if (list.length === 0) {
      pausePlayback();
      return;
    }
    if (!active) {
      if (shuffled) {
        const deck = ensureShuffleDeck(list, null);
        const firstIdx = indexMap.get(deck.order[0]) ?? 0;
        void playTrack(list[firstIdx]);
      } else {
        void playTrack(list[0]);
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

    if (shuffled) {
      const deck = ensureShuffleDeck(list, active.id);
      const nextCursor = deck.cursor + 1;
      if (nextCursor < deck.order.length) {
        deck.cursor = nextCursor;
        const nextIdx = indexMap.get(deck.order[nextCursor]);
        if (nextIdx !== undefined) {
          void playTrack(list[nextIdx]);
          return;
        }
      }
      if (mode === 'all' || (reason === 'manual' && mode === 'one')) {
        const nextOrder = buildShuffledOrder(list, null, active.id);
        shuffleDeckRef.current = { scopeKey: deck.scopeKey, order: nextOrder, cursor: 0 };
        const nextIdx = indexMap.get(nextOrder[0]) ?? 0;
        void playTrack(list[nextIdx]);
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

    const idx = indexMap.get(active.id);
    if (idx === undefined) {
      void playTrack(list[0]);
      return;
    }
    if (idx + 1 < list.length) {
      void playTrack(list[idx + 1]);
      return;
    }
    if (mode === 'all' || (reason === 'manual' && mode === 'one')) {
      void playTrack(list[0]);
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
    const list = filteredTracksRef.current;
    const indexMap = filteredTrackIndexMapRef.current;
    const active = currentTrackRef.current;
    if (!active || list.length === 0) return;

    if (audioRef.current && audioRef.current.currentTime > 3) {
      audioRef.current.currentTime = 0;
      syncMediaSessionPosition(true);
      return;
    }

    const mode = repeatModeRef.current;
    if (shuffleEnabledRef.current) {
      const deck = ensureShuffleDeck(list, active.id);
      if (deck.cursor > 0) {
        deck.cursor -= 1;
        const prevIdx = indexMap.get(deck.order[deck.cursor]);
        if (prevIdx !== undefined) {
          void playTrack(list[prevIdx]);
          return;
        }
      }
      if (mode === 'all' && deck.order.length > 0) {
        deck.cursor = deck.order.length - 1;
        const prevIdx = indexMap.get(deck.order[deck.cursor]);
        if (prevIdx !== undefined) {
          void playTrack(list[prevIdx]);
          return;
        }
      }
      if (audioRef.current) {
        audioRef.current.currentTime = 0;
      }
      syncMediaSessionPosition(true);
      return;
    }

    const idx = indexMap.get(active.id) ?? 0;
    if (idx > 0) {
      void playTrack(list[idx - 1]);
    } else if (mode === 'all') {
      void playTrack(list[list.length - 1]);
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

  useEffect(() => {
    const controller = createOsMediaSessionController(mediaSessionHandlersRef);
    osMediaSessionRef.current = controller;
    const detach = controller.attach();
    return () => {
      detach();
      osMediaSessionRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!osMediaSessionRef.current) return;
    if (!currentTrack) {
      osMediaSessionRef.current.setTrackMetadata(null);
      return;
    }
    const artworkUrl = getArtworkUrl(currentTrack.cover_art_path);
    osMediaSessionRef.current.setTrackMetadata({
      id: currentTrack.id,
      title: currentTrack.title,
      artist: currentTrack.artist,
      album: currentTrack.album,
      artworkUrl,
      duration: currentTrack.duration,
    });
    syncMediaSessionPosition(true);
  }, [
    currentTrack?.id,
    currentTrack?.title,
    currentTrack?.artist,
    currentTrack?.album,
    currentTrack?.cover_art_path,
    currentTrack?.duration,
    getArtworkUrl,
    syncMediaSessionPosition,
  ]);

  useEffect(() => {
    if (!osMediaSessionRef.current) return;
    osMediaSessionRef.current.setPlaybackState(
      !currentTrack ? 'none' : isPlaying ? 'playing' : 'paused'
    );
    syncMediaSessionPosition(true);
  }, [currentTrack?.id, isPlaying, syncMediaSessionPosition]);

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

  const checkLocalCacheQuotaBeforePin = (nextKeep: boolean): boolean => {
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
  };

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

  const handleToggleTrackCache = useCallback(async (track: TrackRow) => {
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
  }, [effectivePerms.localCacheTier, effectivePerms.localCacheLimitMb, cacheStats?.usedBytes]);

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

  const saveColumnConfig = async (nextCols: TableColumnConfig[]) => {
    const serialized = JSON.stringify(nextCols);
    if (activeColumnProfileKind === 'egenius') {
      setEgeniusColumns(nextCols);
      const updated = await invokeRpc<AppSettings>('settings:save', {
        egeniusPlaylistColumnsJson: serialized,
      });
      setSettings(updated);
      return;
    }
    if (activeColumnProfileKind === 'playlist') {
      setPlaylistColumns(nextCols);
      const updated = await invokeRpc<AppSettings>('settings:save', {
        playlistColumnsJson: serialized,
      });
      setSettings(updated);
      return;
    }
    setLibraryColumns(nextCols);
    const updated = await invokeRpc<AppSettings>('settings:save', {
      tableColumnsJson: serialized,
    });
    setSettings(updated);
  };

  const handleScanDirectoryQuick = async () => {
    const folder = await invokeRpc<string | null>(
      'dialog:selectDirectory',
      'Select Music or Video Library Folder to Index into SQLite'
    );
    if (folder) {
      await invokeRpc('indexer:scan', [folder]);
    }
  };

  const handleSyncListenBrainzPopularity = async () => {
    setSyncingPopularity(true);
    try {
      await invokeRpc('indexer:syncPopularity');
      await refreshAllData();
    } finally {
      setSyncingPopularity(false);
    }
  };

  const handleSortHeader = useCallback((col: keyof TrackRow) => {
    setSortCol((prevCol) => {
      if (prevCol === col) {
        setSortAsc((prevAsc) => !prevAsc);
        return prevCol;
      }
      setSortAsc(true);
      return col;
    });
  }, []);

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
          const list = filteredTracksRef.current;
          if (
            activeTrack &&
            list.length > 1 &&
            dur > 0 &&
            (ct >= dur * 0.75 || dur - ct <= 15) &&
            preloadAudioRef.current
          ) {
            const nextTrack = peekNextTrackForPreload(activeTrack, list);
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
        <aside className="source-sidebar">
          <div className="source-scroll">
            {(() => {
              const isServerMode =
                settings?.appMode === 'desktop-server' || settings?.appMode === 'headless-server';
              const vis = isServerMode ? settings?.serverSidebarVisibility : undefined;
              const showMusic = (!vis || vis.music !== false) && effectivePerms.libMusic > 0;
              const showMovies = (!vis || vis.movies !== false) && effectivePerms.libMovies > 0;
              const showTvShows = (!vis || vis.tvShows !== false) && effectivePerms.libTvShows > 0;
              const showMusicVideos =
                (!vis || vis.musicVideos !== false) && effectivePerms.libMusicVideos > 0;
              const showAudiobooks =
                (!vis || vis.audiobooks !== false) && effectivePerms.libAudiobooks > 0;
              const showBooks = (!vis || vis.books !== false) && effectivePerms.libBooks > 0;
              const showPhotos = (!vis || vis.photos !== false) && effectivePerms.libPhotos > 0;
              const showLocalCache = effectivePerms.localCacheTier > 0;
              const showStoreBrowse =
                (!vis || vis.store !== false) && effectivePerms.storeRequest > 0;
              const showUploadMenuItem = effectivePerms.mediaUpload > 0;
              const showStoreSection = showStoreBrowse || showUploadMenuItem;
              const showDevices =
                (!vis || vis.devices !== false) && effectivePerms.featDevicesSync > 0;

              const isDevConnected = (dev: DeviceInfo) =>
                dev.transport_mode === 'mtp' || dev.mount_path.startsWith('mtp://')
                  ? Boolean(dev.mtp_connected)
                  : Boolean(dev.storage?.mounted);

              const visibleDevices = devices.filter(
                (dev) => isDevConnected(dev) || Boolean(settings?.showOfflineDevices)
              );

              return (
                <>
                  {/* LIBRARY */}
                  <div className="source-section-header">LIBRARY</div>
                  {showMusic && (
                    <div
                      className={`source-item ${nav.kind === 'music' && libraryAvailabilityFilter === 'all' ? 'selected' : ''}`}
                      onClick={() => {
                        setLibraryAvailabilityFilter('all');
                        setNav({ kind: 'music' });
                      }}
                    >
                      <div className="source-item-left">
                        <Music size={14} color={nav.kind === 'music' && libraryAvailabilityFilter === 'all' ? '#fff' : '#2563eb'} />
                        <span className="source-item-label">Music</span>
                      </div>
                      <span className="source-badge">{tracks.length}</span>
                    </div>
                  )}

                  {showMovies && (
                    <div
                      className={`source-item ${nav.kind === 'movies' && libraryAvailabilityFilter === 'all' ? 'selected' : ''}`}
                      onClick={() => {
                        setLibraryAvailabilityFilter('all');
                        setNav({ kind: 'movies' });
                      }}
                    >
                      <div className="source-item-left">
                        <Film size={14} color={nav.kind === 'movies' && libraryAvailabilityFilter === 'all' ? '#fff' : '#7c3aed'} />
                        <span className="source-item-label">Movies</span>
                      </div>
                      <span className="source-badge">{movieCount}</span>
                    </div>
                  )}

                  {showTvShows && (
                    <div
                      className={`source-item ${nav.kind === 'tv' ? 'selected' : ''}`}
                      onClick={() => setNav({ kind: 'tv' })}
                    >
                      <div className="source-item-left">
                        <Tv size={14} color={nav.kind === 'tv' ? '#fff' : '#0d9488'} />
                        <span className="source-item-label">TV Shows</span>
                      </div>
                      <span className="source-badge">{groupedTvShows.length}</span>
                    </div>
                  )}

                  {showMusicVideos && (
                    <div
                      className={`source-item ${nav.kind === 'music_videos' ? 'selected' : ''}`}
                      onClick={() => setNav({ kind: 'music_videos' })}
                    >
                      <div className="source-item-left">
                        <Video size={14} color={nav.kind === 'music_videos' ? '#fff' : '#db2777'} />
                        <span className="source-item-label">Music Videos</span>
                      </div>
                      <span className="source-badge">{musicVideoCount}</span>
                    </div>
                  )}

                  {showAudiobooks && (
                    <div
                      className={`source-item ${nav.kind === 'audiobooks' ? 'selected' : ''}`}
                      onClick={() => setNav({ kind: 'audiobooks' })}
                    >
                      <div className="source-item-left">
                        <Headphones size={14} color={nav.kind === 'audiobooks' ? '#fff' : '#ea580c'} />
                        <span className="source-item-label">Audiobooks</span>
                      </div>
                      <span className="source-badge">{audiobooks.length}</span>
                    </div>
                  )}

                  {showBooks && (
                    <div
                      className={`source-item ${nav.kind === 'books' ? 'selected' : ''}`}
                      onClick={() => setNav({ kind: 'books' })}
                    >
                      <div className="source-item-left">
                        <BookOpen size={14} color={nav.kind === 'books' ? '#fff' : '#854d0e'} />
                        <span className="source-item-label">Books</span>
                      </div>
                      <span className="source-badge">{books.length}</span>
                    </div>
                  )}

                  {showPhotos && (
                    <div
                      className={`source-item ${nav.kind === 'photos' ? 'selected' : ''}`}
                      onClick={() => setNav({ kind: 'photos' })}
                    >
                      <div className="source-item-left">
                        <Image size={14} color={nav.kind === 'photos' ? '#fff' : '#0284c7'} />
                        <span className="source-item-label">Photos</span>
                      </div>
                      <span className="source-badge">{photos.length}</span>
                    </div>
                  )}

                  {showLocalCache && (
                    <>
                      <div
                        className={`source-item ${nav.kind === 'cache' ? 'selected' : ''}`}
                        onClick={() => setNav({ kind: 'cache' })}
                      >
                        <div className="source-item-left">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setExpandedLocalCache((prev) => !prev);
                            }}
                            style={{
                              background: 'transparent',
                              border: 'none',
                              padding: '0 2px',
                              marginRight: 2,
                              cursor: 'pointer',
                              color: 'inherit',
                              fontSize: 10,
                              lineHeight: 1,
                            }}
                            title={expandedLocalCache ? 'Collapse Local Cache' : 'Expand Local Cache'}
                          >
                            {expandedLocalCache ? '▼' : '▶'}
                          </button>
                          <HardDrive size={14} color={nav.kind === 'cache' ? '#fff' : '#d97706'} />
                          <span className="source-item-label">Local Cache</span>
                        </div>
                        <span className="source-badge">
                          {cacheStats ? `${cacheStats.audioCount + cacheStats.videoCount}` : 0}
                        </span>
                      </div>
                      {expandedLocalCache && (
                        <div style={{ paddingLeft: 16 }}>
                          {[
                            {
                              kind: 'music' as const,
                              label: 'Music',
                              count: tracks.filter((t) => Boolean(t.local_cache_path && t.local_cache_path.trim())).length,
                              show: showMusic,
                            },
                            {
                              kind: 'movies' as const,
                              label: 'Movies',
                              count: videos.filter((v) => v.type === 'movie' && Boolean(v.is_transcoded)).length,
                              show: showMovies,
                            },
                            {
                              kind: 'tv' as const,
                              label: 'TV Shows',
                              count: videos.filter((v) => v.type === 'tv' && Boolean(v.is_transcoded)).length,
                              show: showTvShows,
                            },
                            {
                              kind: 'music_videos' as const,
                              label: 'Music Videos',
                              count: videos.filter((v) => v.type === 'music_video' && Boolean(v.is_transcoded)).length,
                              show: showMusicVideos,
                            },
                            {
                              kind: 'audiobooks' as const,
                              label: 'Audiobooks',
                              count: 0,
                              show: showAudiobooks,
                            },
                            {
                              kind: 'books' as const,
                              label: 'Books',
                              count: 0,
                              show: showBooks,
                            },
                            {
                              kind: 'photos' as const,
                              label: 'Photos',
                              count: 0,
                              show: showPhotos,
                            },
                          ]
                            .filter((sub) => sub.show)
                            .map((sub) => (
                              <div
                                key={sub.kind}
                                className={`source-item ${nav.kind === sub.kind && libraryAvailabilityFilter === 'cached' ? 'selected' : ''}`}
                                onClick={() => {
                                  setLibraryAvailabilityFilter('cached');
                                  setNav({ kind: sub.kind });
                                }}
                              >
                                <div className="source-item-left">
                                  <span className="source-item-label" style={{ fontSize: 11.5 }}>{sub.label}</span>
                                </div>
                                <span className="source-badge">{sub.count}</span>
                              </div>
                            ))}
                        </div>
                      )}
                    </>
                  )}

                  {/* STORE */}
                  {showStoreSection && (
                    <>
                      <div className="source-section-header">STORE</div>
                      {showStoreBrowse && (
                        <div
                          className={`source-item ${nav.kind === 'store' ? 'selected' : ''}`}
                          onClick={() => setNav({ kind: 'store' })}
                        >
                          <div className="source-item-left">
                            <ShoppingBag size={14} color={nav.kind === 'store' ? '#fff' : '#16a34a'} />
                            <span className="source-item-label">rTunes Store</span>
                          </div>
                        </div>
                      )}

                      {showUploadMenuItem && (
                        <div
                          className="source-item"
                          onClick={() => setShowUploadWizard(true)}
                        >
                          <div className="source-item-left">
                            <Upload size={14} color="#2563eb" />
                            <span className="source-item-label">Upload Media...</span>
                          </div>
                        </div>
                      )}

                      {showStoreBrowse && (
                        <div
                          className={`source-item ${nav.kind === 'downloads' ? 'selected' : ''}`}
                          onClick={() => setNav({ kind: 'downloads' })}
                        >
                          <div className="source-item-left">
                            <Download size={14} color={nav.kind === 'downloads' ? '#fff' : '#2563eb'} />
                            <span className="source-item-label">Downloads &amp; Requests</span>
                          </div>
                          {arrQueue.length > 0 && <span className="source-badge">{arrQueue.length}</span>}
                        </div>
                      )}
                      {!(settings?.appMode === 'client' && settings?.clientSource !== 'remote') &&
                        (effectivePerms.approveStore >= 1 || callerMe.isSuperAdmin) && (
                        <div
                          className={`source-item ${nav.kind === 'store_approvals' ? 'selected' : ''}`}
                          onClick={() => setNav({ kind: 'store_approvals' })}
                        >
                          <div className="source-item-left">
                            <ShieldCheck size={14} color={nav.kind === 'store_approvals' ? '#fff' : '#d97706'} />
                            <span className="source-item-label">Approvals Queue</span>
                          </div>
                          {pendingApprovalCount > 0 && (
                            <span className="source-badge">{pendingApprovalCount}</span>
                          )}
                        </div>
                      )}
                      {((settings?.appMode === 'client' && settings?.clientSource !== 'remote') ||
                        effectivePerms.manageStoreConfig >= 1 ||
                        callerMe.isSuperAdmin) && (
                        <div
                          className={`source-item ${nav.kind === 'store_config' ? 'selected' : ''}`}
                          onClick={() => setNav({ kind: 'store_config' })}
                        >
                          <div className="source-item-left">
                            <Settings size={14} color={nav.kind === 'store_config' ? '#fff' : '#475569'} />
                            <span className="source-item-label">Store Configurator</span>
                          </div>
                        </div>
                      )}
                    </>
                  )}

                  {/* DEVICES (ePod / Innioasis Y2) */}
                  {showDevices && (
                    <>
                      <div className="source-section-header">
                        <span>DEVICES</span>
                        <button
                          style={{
                            background: 'none',
                            border: 'none',
                            cursor: 'pointer',
                            color: '#2563eb',
                            fontWeight: 700,
                            fontSize: 10,
                          }}
                          onClick={() => setShowAddDeviceWizard(true)}
                          title="Provision a new ePod or portable device"
                        >
                          + Add ePod
                        </button>
                      </div>
                      {visibleDevices.length === 0 ? (
                        <div
                          style={{ padding: '4px 18px', fontSize: 11, color: '#64748b', cursor: 'pointer' }}
                          onClick={() => setShowAddDeviceWizard(true)}
                        >
                          No ePod connected (Click to Add)
                        </div>
                      ) : (
                        visibleDevices.map((dev) => {
                          const isSelected = nav.kind === 'device' && nav.uuid === dev.uuid && !nav.category;
                          const connected = isDevConnected(dev);
                          const isDragOver = dragOverDeviceUuid === dev.uuid;
                          const isExpanded = Boolean(expandedDevices[dev.uuid]);
                          const catalog = deviceCatalogs[dev.uuid];
                          const subCategories: {
                            key: DeviceCatalogCategory;
                            label: string;
                            count: number;
                          }[] = catalog
                            ? (
                                [
                                  { key: 'music', label: 'Music', count: catalog.items.filter((i) => i.mediaType === 'music').length },
                                  { key: 'movies', label: 'Movies', count: catalog.items.filter((i) => i.mediaType === 'movies').length },
                                  { key: 'tv', label: 'TV Shows', count: catalog.items.filter((i) => i.mediaType === 'tv').length },
                                  { key: 'music_videos', label: 'Music Videos', count: catalog.items.filter((i) => i.mediaType === 'music_videos').length },
                                  { key: 'audiobooks', label: 'Audiobooks', count: catalog.items.filter((i) => i.mediaType === 'audiobooks').length },
                                  { key: 'books', label: 'Books', count: catalog.items.filter((i) => i.mediaType === 'books').length },
                                  { key: 'photos', label: 'Photos', count: catalog.items.filter((i) => i.mediaType === 'photos').length },
                                  { key: 'playlists', label: 'Playlists', count: catalog.playlists.length },
                                ] as { key: DeviceCatalogCategory; label: string; count: number }[]
                              ).filter((c) => c.count > 0)
                            : [];

                          return (
                            <React.Fragment key={dev.uuid}>
                              <div
                                className={`source-item ${isSelected ? 'selected' : ''}`}
                                style={{
                                  ...(!connected ? { opacity: 0.72 } : {}),
                                  ...(isDragOver
                                    ? {
                                        outline: '2px solid #2563eb',
                                        background: isSelected ? undefined : '#dbeafe',
                                      }
                                    : {}),
                                }}
                                onClick={() => setNav({ kind: 'device', uuid: dev.uuid })}
                                onDragEnter={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  e.dataTransfer.dropEffect = 'copy';
                                  setDragOverDeviceUuid(dev.uuid);
                                }}
                                onDragOver={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  e.dataTransfer.dropEffect = 'copy';
                                  if (dragOverDeviceUuid !== dev.uuid) {
                                    setDragOverDeviceUuid(dev.uuid);
                                  }
                                }}
                                onDragLeave={(e) => {
                                  if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                                    setDragOverDeviceUuid(null);
                                  }
                                }}
                                onDrop={(e) => void handleDropOnDevice(dev, e)}
                              >
                                <div
                                  className="source-item-left"
                                  style={{
                                    minWidth: 0,
                                    flex: 1,
                                    pointerEvents: isDragOver ? 'none' : undefined,
                                  }}
                                >
                                  <button
                                    type="button"
                                    title={isExpanded ? 'Collapse device contents' : 'Expand device contents'}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      const nextExpanded = !isExpanded;
                                      setExpandedDevices((prev) => ({ ...prev, [dev.uuid]: nextExpanded }));
                                      if (nextExpanded) {
                                        void invokeRpc<DeviceCatalog>('devices:getCatalog', dev.uuid)
                                          .then((cat) =>
                                            setDeviceCatalogs((prev) => ({ ...prev, [dev.uuid]: cat }))
                                          )
                                          .catch(() => {});
                                      }
                                    }}
                                    style={{
                                      border: 'none',
                                      background: 'transparent',
                                      padding: '0 2px',
                                      cursor: 'pointer',
                                      color: isSelected ? '#fff' : '#64748b',
                                      fontSize: 11,
                                      lineHeight: 1,
                                      flexShrink: 0,
                                    }}
                                  >
                                    {isExpanded ? '▾' : '▸'}
                                  </button>
                                  <Usb
                                    size={14}
                                    color={isSelected ? '#fff' : connected ? '#0284c7' : '#94a3b8'}
                                  />
                                  <span className="source-item-label">{dev.name}</span>
                                  {!connected && (
                                    <span
                                      style={{
                                        fontSize: 9,
                                        fontWeight: 600,
                                        padding: '1px 5px',
                                        borderRadius: 4,
                                        background: isSelected ? 'rgba(255,255,255,0.2)' : '#e2e8f0',
                                        color: isSelected ? '#fff' : '#475569',
                                        whiteSpace: 'nowrap',
                                        flexShrink: 0,
                                      }}
                                    >
                                      Not Connected
                                    </span>
                                  )}
                                </div>
                                {connected && (
                                  <button
                                    className="eject-mini-btn"
                                    title="Safely Eject Device"
                                    onClick={async (e) => {
                                      e.stopPropagation();
                                      await invokeRpc('devices:eject', dev.uuid);
                                      await refreshAllData();
                                    }}
                                  >
                                    ⏏
                                  </button>
                                )}
                              </div>
                              {isExpanded &&
                                subCategories.map((cat) => {
                                  const isCatSelected =
                                    nav.kind === 'device' &&
                                    nav.uuid === dev.uuid &&
                                    nav.category === cat.key;
                                  return (
                                    <div
                                      key={`${dev.uuid}:${cat.key}`}
                                      className={`source-item ${isCatSelected ? 'selected' : ''}`}
                                      style={{ paddingLeft: 28, fontSize: 11.5 }}
                                      onClick={() =>
                                        setNav({ kind: 'device', uuid: dev.uuid, category: cat.key })
                                      }
                                    >
                                      <div className="source-item-left" style={{ minWidth: 0, flex: 1 }}>
                                        <span className="source-item-label">{cat.label}</span>
                                      </div>
                                      <span
                                        style={{
                                          fontSize: 10,
                                          fontWeight: 700,
                                          padding: '0 6px',
                                          borderRadius: 9,
                                          background: isCatSelected ? 'rgba(255,255,255,0.25)' : '#d5dde9',
                                          color: isCatSelected ? '#fff' : '#334155',
                                        }}
                                      >
                                        {cat.count}
                                      </span>
                                    </div>
                                  );
                                })}
                            </React.Fragment>
                          );
                        })
                      )}
                    </>
                  )}
                </>
              );
            })()}

            {/* PLAYLISTS */}
            <div className="source-section-header">
              <span>PLAYLISTS</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {effectivePerms.featEgenius > 0 && (
                  <button
                    style={{
                      background: 'none',
                      border: 'none',
                      cursor: 'pointer',
                      color: '#6d28d9',
                      fontWeight: 700,
                      fontSize: 10,
                    }}
                    onClick={() => setShowAiPlaylistModal(true)}
                    title="Open AI Playlist Generator (Pre-Alpha)"
                  >
                    ✦ AI
                  </button>
                )}
                {effectivePerms.playlists > 0 && (
                  <button
                    style={{
                      background: 'none',
                      border: 'none',
                      cursor: 'pointer',
                      color: '#2563eb',
                      fontWeight: 700,
                      fontSize: 10,
                    }}
                    onClick={() => {
                      setNewPlaylistName('New Playlist');
                      setNewPlaylistMediaType('mixed');
                      setShowNewPlaylistModal(true);
                    }}
                    title="Create a new Music, Video, or Mixed Playlist"
                  >
                    + New
                  </button>
                )}
              </div>
            </div>
            {playlists.map((pl) => {
              const isSelected = nav.kind === 'playlist' && nav.id === pl.id;
              const isDragTarget = dragOverPlaylistId === pl.id;
              const totalCount = (pl.trackCount ?? 0) + (pl.videoCount ?? 0);
              return (
                <div
                  key={pl.id}
                  className={`source-item ${isSelected ? 'selected' : ''}`}
                  style={
                    isDragTarget
                      ? {
                          outline: '2px dashed #2563eb',
                          background: isSelected ? undefined : 'rgba(59,130,246,0.18)',
                        }
                      : undefined
                  }
                  onClick={() => setNav({ kind: 'playlist', id: pl.id })}
                  onDoubleClick={() => {
                    if (pl.is_smart) {
                      setEditingPlaylist(pl);
                      setShowSmartModal(true);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setNav({ kind: 'playlist', id: pl.id });
                    setContextMenu({
                      x: e.clientX,
                      y: e.clientY,
                      kind: 'playlist',
                      playlist: pl,
                    });
                  }}
                  onDragOver={(e) => {
                    if (!pl.is_smart) {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'copy';
                      if (dragOverPlaylistId !== pl.id) setDragOverPlaylistId(pl.id);
                    }
                  }}
                  onDragLeave={() => {
                    if (dragOverPlaylistId === pl.id) setDragOverPlaylistId(null);
                  }}
                  onDrop={(e) => void handleDropOnPlaylist(pl, e)}
                  title={
                    pl.is_smart
                      ? 'Smart Playlist (Double-click to edit rules)'
                      : `Drag & drop songs, movies, or TV shows here (${pl.media_type || 'music'} playlist)`
                  }
                >
                  <div className="source-item-left">
                    {pl.egenius_seed_track_id ? (
                      <EGeniusAtomIcon selected={isSelected} size={14} />
                    ) : pl.is_smart ? (
                      <Sparkles size={14} color={isSelected ? '#fff' : '#7c3aed'} />
                    ) : pl.media_type === 'video' ? (
                      <Film size={14} color={isSelected ? '#fff' : '#0d9488'} />
                    ) : pl.media_type === 'mixed' ? (
                      <Layers size={14} color={isSelected ? '#fff' : '#2563eb'} />
                    ) : (
                      <Music size={14} color={isSelected ? '#fff' : '#475569'} />
                    )}
                    <span className="source-item-label">{pl.name}</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    {Boolean(pl.is_smart) && (
                      <button
                        type="button"
                        title="Edit Smart Playlist Rules"
                        onClick={(e) => {
                          e.stopPropagation();
                          setNav({ kind: 'playlist', id: pl.id });
                          setEditingPlaylist(pl);
                          setShowSmartModal(true);
                        }}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          padding: '1px 3px',
                          cursor: 'pointer',
                          color: isSelected ? '#fff' : '#64748b',
                          display: 'inline-flex',
                          alignItems: 'center',
                        }}
                      >
                        <Settings size={11} />
                      </button>
                    )}
                    <span className="source-badge">{totalCount}</span>
                  </div>
                </div>
              );
            })}

            {/* ACCESS CONTROL */}
            {isServerContext &&
              !isStandaloneAuthMode &&
              (canViewRbac ||
                effectivePerms.approveUploads > 0 ||
                effectivePerms.approveStore > 0) && (
                <>
                  <div
                    className="source-section-header"
                    onContextMenu={(e) => {
                      if (canEditRbac) {
                        e.preventDefault();
                        setContextMenu({
                          x: e.clientX,
                          y: e.clientY,
                          kind: 'uac_header',
                        });
                      }
                    }}
                  >
                    <span>ACCESS CONTROL</span>
                    {canEditRbac && (
                      <button
                        type="button"
                        style={{
                          background: 'none',
                          border: 'none',
                          cursor: 'pointer',
                          color: '#2563eb',
                          fontWeight: 700,
                          fontSize: 10,
                        }}
                        onClick={() => {
                          if (!nav.kind.startsWith('uac_')) {
                            setNav({ kind: 'uac_all_users' });
                          }
                          setUacModalTrigger({ kind: 'new_role', nonce: Date.now() });
                        }}
                        title="Create Custom RBAC Role"
                      >
                        + Role
                      </button>
                    )}
                  </div>

                  {canViewRbac &&
                    uacRoles.map((role) => {
                      const isSelected = nav.kind === 'uac_role' && nav.roleId === role.id;
                      const isDragTarget = dragOverUacRoleId === role.id;
                      const memberCount = uacUsers.filter((u) =>
                        u.roles.some((ur) => ur.id === role.id)
                      ).length;
                      return (
                        <div
                          key={role.id}
                          className={`source-item ${isSelected ? 'selected' : ''}`}
                          style={
                            isDragTarget
                              ? {
                                  outline: '2px solid #2563eb',
                                  background: isSelected ? undefined : '#dbeafe',
                                }
                              : undefined
                          }
                          onClick={() => setNav({ kind: 'uac_role', roleId: role.id })}
                          onContextMenu={(e) => {
                            if (!canEditRbac) return;
                            e.preventDefault();
                            setContextMenu({
                              x: e.clientX,
                              y: e.clientY,
                              kind: 'uac_role',
                              uacRole: role,
                            });
                          }}
                          onDragEnter={(e) => {
                            if (canEditRbac && e.dataTransfer.types.includes('application/x-rtunes-uac-user')) {
                              e.preventDefault();
                              setDragOverUacRoleId(role.id);
                            }
                          }}
                          onDragOver={(e) => {
                            if (canEditRbac && e.dataTransfer.types.includes('application/x-rtunes-uac-user')) {
                              e.preventDefault();
                              e.dataTransfer.dropEffect = 'copy';
                              if (dragOverUacRoleId !== role.id) setDragOverUacRoleId(role.id);
                            }
                          }}
                          onDragLeave={(e) => {
                            if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                              setDragOverUacRoleId(null);
                            }
                          }}
                          onDrop={(e) => {
                            if (canEditRbac) void handleDropUserOnRole(role, e);
                          }}
                        >
                          <div className="source-item-left">
                            <span
                              style={{
                                width: 9,
                                height: 9,
                                borderRadius: '50%',
                                background: role.color || '#5a8dee',
                                border: '1px solid rgba(0,0,0,0.28)',
                                flexShrink: 0,
                              }}
                            />
                            <Shield
                              size={13}
                              color={isSelected ? '#fff' : role.isSuperAdmin ? '#b45309' : '#2563eb'}
                            />
                            <span className="source-item-label">{role.name}</span>
                          </div>
                          <span className="source-badge">{memberCount}</span>
                        </div>
                      );
                    })}

                  {canViewRbac && (
                    <div
                      className={`source-item ${nav.kind === 'uac_all_users' ? 'selected' : ''}`}
                      onClick={() => setNav({ kind: 'uac_all_users' })}
                    >
                      <div className="source-item-left">
                        <Users size={14} color={nav.kind === 'uac_all_users' ? '#fff' : '#334155'} />
                        <span className="source-item-label">All Users</span>
                      </div>
                      <span className="source-badge">{uacUsers.length + 1}</span>
                    </div>
                  )}
                </>
              )}
          </div>

          {/* Now Playing Artwork Well */}
          <div className="artwork-well">
            <div className="artwork-well-header">
              {currentTrack ? 'Now Playing' : 'Selected Artwork'}
            </div>
            <div className="artwork-well-box">
              {currentTrack && getArtworkUrl(currentTrack.cover_art_path) ? (
                <img
                  src={getArtworkUrl(currentTrack.cover_art_path)!}
                  alt={currentTrack.album}
                />
              ) : (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    color: '#64748b',
                    gap: 6,
                  }}
                >
                  <Disc size={52} strokeWidth={1.3} />
                  <span style={{ fontSize: 10.5 }}>
                    {currentTrack ? currentTrack.album : 'No Track Playing'}
                  </span>
                </div>
              )}
            </div>
          </div>
        </aside>

        {/* ===================================================================
            MAIN CONTENT VIEW
            =================================================================== */}
        <main className="main-pane">
          {/* 1. MUSIC OR PLAYLIST VIEW */}
          {(nav.kind === 'music' || nav.kind === 'playlist') && (() => {
            const activePl =
              nav.kind === 'playlist' ? playlists.find((p) => p.id === nav.id) || null : null;
            const isViewingEgeniusPlaylist = Boolean(activePl?.egenius_seed_track_id);
            const activeEgeniusLimit = activePl?.limit_value ?? 25;
            const EGENIUS_LIMIT_PRESETS = [10, 25, 50, 75, 100];
            const isCustomEgeniusLimit = !EGENIUS_LIMIT_PRESETS.includes(activeEgeniusLimit);
            const showGenreMapShortcut =
              !(
                (settings?.appMode === 'desktop-server' ||
                  settings?.appMode === 'headless-server') &&
                settings?.serverSidebarVisibility?.genreMap === false
              ) && effectivePerms.featGenreMap > 0;
            const resetDefaultsForCurrentProfile =
              activeColumnProfileKind === 'egenius'
                ? DEFAULT_EGENIUS_COLUMNS
                : activeColumnProfileKind === 'playlist'
                ? DEFAULT_PLAYLIST_COLUMNS
                : DEFAULT_LIBRARY_COLUMNS;

            return (
            <>
              {/* Action / Toolbar Strip */}
              <div
                style={{
                  minHeight: 34,
                  background: 'linear-gradient(180deg, #f3f6fa 0%, #dce2ec 100%)',
                  borderBottom: '1px solid #98a2b3',
                  padding: '4px 14px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <strong>
                    {activePl ? activePl.name : 'Music Library'}
                  </strong>
                  {activePl && (
                    <>
                      <span
                        style={{
                          fontSize: 10,
                          fontWeight: 700,
                          padding: '1px 6px',
                          borderRadius: 4,
                          background: isViewingEgeniusPlaylist ? '#dbeafe' : '#e2e8f0',
                          color: isViewingEgeniusPlaylist ? '#1d4ed8' : '#334155',
                          textTransform: 'uppercase',
                        }}
                      >
                        {isViewingEgeniusPlaylist
                          ? 'eGenius'
                          : activePl.is_smart
                          ? 'Smart'
                          : activePl.media_type || 'music'}
                      </span>

                      {isViewingEgeniusPlaylist ? (
                        <>
                          <div className="aqua-segmented" title="Target playlist track count">
                            {EGENIUS_LIMIT_PRESETS.map((n) => (
                              <button
                                key={n}
                                type="button"
                                className={activeEgeniusLimit === n ? 'active' : ''}
                                onClick={async () => {
                                  const res = await invokeRpc<{
                                    playlistId: number;
                                    mix: { tracks: TrackRow[]; distinctArtists: number };
                                  }>('egenius:refreshPlaylist', {
                                    playlistId: activePl.id,
                                    limit: n,
                                    mode: activePl.egenius_mode || 'balanced',
                                  });
                                  setPlaylistTracks(res.mix.tracks);
                                  await refreshAllData();
                                  showToast(
                                    `eGenius updated to ${res.mix.tracks.length} tracks (${res.mix.distinctArtists} artists).`
                                  );
                                }}
                              >
                                {n}
                              </button>
                            ))}
                            <button
                              type="button"
                              className={isCustomEgeniusLimit ? 'active' : ''}
                              title="Set custom playlist track count (5–500) in Engine Studio"
                              onClick={() =>
                                setEgeniusStudioModal({
                                  mode: 'customize',
                                  playlist: activePl,
                                  focusField: 'limit',
                                })
                              }
                            >
                              {isCustomEgeniusLimit ? `Custom (${activeEgeniusLimit})` : 'Custom'}
                            </button>
                          </div>

                          <button
                            type="button"
                            className="aqua-btn primary"
                            style={{ padding: '1px 8px', fontSize: 11 }}
                            onClick={() =>
                              setEgeniusStudioModal({ mode: 'customize', playlist: activePl })
                            }
                          >
                            <Sparkles size={11} /> Customize Engine...
                          </button>

                          <button
                            type="button"
                            className="aqua-btn"
                            style={{ padding: '1px 8px', color: '#1d4ed8' }}
                            onClick={async () => {
                              const res = await invokeRpc<{
                                playlistId: number;
                                mix: { tracks: TrackRow[]; distinctArtists: number };
                              }>('egenius:refreshPlaylist', {
                                playlistId: activePl.id,
                                limit: activeEgeniusLimit,
                                mode: activePl.egenius_mode || 'balanced',
                              });
                              setPlaylistTracks(res.mix.tracks);
                              await refreshAllData();
                              showToast(
                                `Refreshed eGenius mix (${res.mix.tracks.length} tracks, ${res.mix.distinctArtists} artists).`
                              );
                            }}
                          >
                            <RefreshCw size={11} /> Refresh Mix
                          </button>

                          <div style={{ position: 'relative' }}>
                            <button
                              type="button"
                              className="aqua-btn"
                              style={{ padding: '1px 7px' }}
                              title="More playlist actions"
                              onClick={() => setShowEgeniusOverflowMenu((prev) => !prev)}
                            >
                              <MoreHorizontal size={13} />
                            </button>
                            {showEgeniusOverflowMenu && (
                              <div
                                style={{
                                  position: 'absolute',
                                  top: 26,
                                  left: 0,
                                  zIndex: 999,
                                  minWidth: 195,
                                  background: '#f8fafc',
                                  border: '1px solid #94a3b8',
                                  borderRadius: 6,
                                  boxShadow: '0 10px 24px rgba(0,0,0,0.22)',
                                  padding: '4px 0',
                                  fontSize: 11.5,
                                }}
                              >
                                <button
                                  type="button"
                                  style={{
                                    display: 'block',
                                    width: '100%',
                                    textAlign: 'left',
                                    padding: '6px 12px',
                                    border: 'none',
                                    background: 'transparent',
                                    cursor: 'pointer',
                                    color: '#0f172a',
                                  }}
                                  onClick={async () => {
                                    setShowEgeniusOverflowMenu(false);
                                    await invokeRpc('egenius:convertToStandard', activePl.id);
                                    await refreshAllData();
                                    showToast(`Saved "${activePl.name}" as a Standard Playlist.`);
                                  }}
                                >
                                  Save as Standard Playlist
                                </button>
                                {showGenreMapShortcut && (
                                  <button
                                    type="button"
                                    style={{
                                      display: 'block',
                                      width: '100%',
                                      textAlign: 'left',
                                      padding: '6px 12px',
                                      border: 'none',
                                      background: 'transparent',
                                      cursor: 'pointer',
                                      color: '#0f172a',
                                    }}
                                    onClick={() => {
                                      setShowEgeniusOverflowMenu(false);
                                      setPrefsInitialTab('genreMap');
                                      setShowPreferences(true);
                                    }}
                                  >
                                    Genre Map
                                  </button>
                                )}
                                <button
                                  type="button"
                                  style={{
                                    display: 'block',
                                    width: '100%',
                                    textAlign: 'left',
                                    padding: '6px 12px',
                                    border: 'none',
                                    background: 'transparent',
                                    cursor: 'pointer',
                                    color: '#0f172a',
                                  }}
                                  onClick={async () => {
                                    setShowEgeniusOverflowMenu(false);
                                    const visibleIds = new Set(filteredTracks.map((t) => t.id));
                                    const nextOrder = [
                                      ...filteredTracks,
                                      ...playlistTracks.filter((t) => !visibleIds.has(t.id)),
                                    ];
                                    setPlaylistTracks(nextOrder);
                                    setSortCol('track_num');
                                    setSortAsc(true);
                                    await invokeRpc(
                                      'playlists:reorderTracks',
                                      activePl.id,
                                      nextOrder.map((t) => t.id)
                                    );
                                    showToast(`Saved current order for "${activePl.name}".`);
                                  }}
                                >
                                  Reset Order from Sort
                                </button>
                                <button
                                  type="button"
                                  style={{
                                    display: 'block',
                                    width: '100%',
                                    textAlign: 'left',
                                    padding: '6px 12px',
                                    border: 'none',
                                    background: 'transparent',
                                    cursor: 'pointer',
                                    color: '#0f172a',
                                  }}
                                  onClick={() => {
                                    setShowEgeniusOverflowMenu(false);
                                    setShowColumnPopover(true);
                                  }}
                                >
                                  Columns...
                                </button>
                                <div style={{ height: 1, background: '#cbd5e1', margin: '4px 0' }} />
                                <button
                                  type="button"
                                  style={{
                                    display: 'block',
                                    width: '100%',
                                    textAlign: 'left',
                                    padding: '6px 12px',
                                    border: 'none',
                                    background: 'transparent',
                                    cursor: 'pointer',
                                    color: '#b91c1c',
                                    fontWeight: 600,
                                  }}
                                  onClick={async () => {
                                    setShowEgeniusOverflowMenu(false);
                                    await invokeRpc('playlists:delete', activePl.id);
                                    await refreshAllData();
                                    setNav({ kind: 'music' });
                                  }}
                                >
                                  Delete Playlist
                                </button>
                              </div>
                            )}
                          </div>
                        </>
                      ) : (
                        <>
                          {!activePl.is_smart && (
                            <button
                              className="aqua-btn"
                              style={{ padding: '1px 8px' }}
                              title="Reset saved playlist # order to match your current filter and sort"
                              onClick={async () => {
                                const visibleIds = new Set(filteredTracks.map((t) => t.id));
                                const nextOrder = [
                                  ...filteredTracks,
                                  ...playlistTracks.filter((t) => !visibleIds.has(t.id)),
                                ];
                                setPlaylistTracks(nextOrder);
                                setSortCol('track_num');
                                setSortAsc(true);
                                await invokeRpc(
                                  'playlists:reorderTracks',
                                  activePl.id,
                                  nextOrder.map((t) => t.id)
                                );
                                showToast(`Saved current order for "${activePl.name}".`);
                              }}
                            >
                              Reset Order from Sort
                            </button>
                          )}
                          {Boolean(activePl.is_smart) && (
                            <>
                              <button
                                className="aqua-btn"
                                style={{ padding: '1px 8px' }}
                                onClick={() => {
                                  setEditingPlaylist(activePl);
                                  setShowSmartModal(true);
                                }}
                              >
                                <Sparkles size={11} /> Edit Smart Rules
                              </button>
                              <button
                                className="aqua-btn"
                                style={{ padding: '1px 8px' }}
                                title="Re-evaluate and regenerate tracks for this Smart Playlist"
                                onClick={async () => {
                                  const nextTracks = await invokeRpc<TrackRow[]>('playlists:regenerate', activePl.id);
                                  setPlaylistTracks(nextTracks);
                                  await refreshAllData();
                                  showToast(`Regenerated "${activePl.name}" (${nextTracks.length} tracks).`);
                                }}
                              >
                                <RefreshCw size={11} /> Regenerate
                              </button>
                              <button
                                className="aqua-btn"
                                style={{
                                  padding: '1px 9px',
                                  borderRadius: 10,
                                  fontWeight: 700,
                                  color: smartExclusions.length > 0 ? '#b45309' : '#475569',
                                }}
                                onClick={() => setShowIgnoredModal(true)}
                                title="View and restore ignored/excluded tracks in this Smart Playlist"
                              >
                                Ignored ({smartExclusions.length})
                              </button>
                            </>
                          )}
                          {Boolean(activePl.ai_prompt) && (
                            <button
                              className="aqua-btn"
                              style={{ padding: '1px 8px', color: '#1d4ed8' }}
                              title={`Rerun AI with prompt: "${activePl.ai_prompt}"`}
                              onClick={async () => {
                                const nextTracks = await invokeRpc<TrackRow[]>('playlists:rerunAi', activePl.id);
                                setPlaylistTracks(nextTracks);
                                await refreshAllData();
                                showToast(`AI generated a fresh mix for "${activePl.name}" (${nextTracks.length} tracks).`);
                              }}
                            >
                              <Sparkles size={11} /> Rerun AI
                            </button>
                          )}
                          <button
                            className="aqua-btn"
                            style={{ padding: '1px 8px', color: '#b91c1c' }}
                            onClick={async () => {
                              await invokeRpc('playlists:delete', activePl.id);
                              await refreshAllData();
                              setNav({ kind: 'music' });
                            }}
                          >
                            Delete Playlist
                          </button>
                        </>
                      )}
                    </>
                  )}
                  {toastBanner && (
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        color: '#15803d',
                        background: '#dcfce7',
                        border: '1px solid #86efac',
                        padding: '1px 8px',
                        borderRadius: 4,
                      }}
                    >
                      {toastBanner}
                    </span>
                  )}
                </div>

                <div style={{ display: 'flex', gap: 6, position: 'relative' }}>
                  {!isViewingEgeniusPlaylist && (
                    <button
                      className="aqua-btn"
                      onClick={() => setShowColumnPopover(!showColumnPopover)}
                      title="Configure Table Columns & Order"
                    >
                      <Settings size={12} /> Columns
                    </button>
                  )}
                  {showColumnPopover && (
                    <div
                      style={{
                        position: 'absolute',
                        top: 28,
                        right: 0,
                        zIndex: 999,
                        width: 245,
                        background: '#f8fafc',
                        border: '1px solid #94a3b8',
                        borderRadius: 6,
                        boxShadow: '0 10px 25px rgba(0,0,0,0.28)',
                        padding: 10,
                        color: '#0f172a',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          marginBottom: 8,
                          paddingBottom: 5,
                          borderBottom: '1px solid #cbd5e1',
                          fontSize: 11.5,
                          fontWeight: 700,
                        }}
                      >
                        <span>Configure Columns</span>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button
                            className="aqua-btn"
                            style={{ padding: '0 6px', fontSize: 10 }}
                            onClick={() => void saveColumnConfig(resetDefaultsForCurrentProfile)}
                          >
                            Reset
                          </button>
                          <button
                            className="aqua-btn"
                            style={{ padding: '0 6px', fontSize: 10 }}
                            onClick={() => setShowColumnPopover(false)}
                          >
                            Done
                          </button>
                        </div>
                      </div>
                      <div style={{ maxHeight: 280, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {tableColumns
                          .filter((col) => effectivePerms.localCacheTier > 0 || col.id !== 'cache')
                          .map((col) => {
                            const idx = tableColumns.findIndex((c) => c.id === col.id);
                            return (
                              <div
                                key={col.id}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  padding: '3px 6px',
                                  background: '#ffffff',
                                  border: '1px solid #e2e8f0',
                                  borderRadius: 4,
                                  fontSize: 11,
                                }}
                              >
                                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', flex: 1 }}>
                                  <input
                                    type="checkbox"
                                    checked={col.visible}
                                    onChange={(e) => {
                                      const next = tableColumns.map((c, i) =>
                                        i === idx ? { ...c, visible: e.target.checked } : c
                                      );
                                      void saveColumnConfig(next);
                                    }}
                                  />
                                  <span style={{ fontWeight: 600 }}>{col.label}</span>
                                </label>
                                <div style={{ display: 'flex', gap: 3 }}>
                                  <button
                                    className="aqua-btn"
                                    style={{ padding: '0 5px', fontSize: 10 }}
                                    disabled={idx === 0}
                                    onClick={() => {
                                      const next = [...tableColumns];
                                      [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                                      void saveColumnConfig(next);
                                    }}
                                    title="Move Up"
                                  >
                                    ↑
                                  </button>
                                  <button
                                    className="aqua-btn"
                                    style={{ padding: '0 5px', fontSize: 10 }}
                                    disabled={idx === tableColumns.length - 1}
                                    onClick={() => {
                                      const next = [...tableColumns];
                                      [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
                                      void saveColumnConfig(next);
                                    }}
                                    title="Move Down"
                                  >
                                    ↓
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                      </div>
                    </div>
                  )}

                  {!isViewingEgeniusPlaylist && effectivePerms.mediaUpload > 0 && (
                    <button className="aqua-btn" onClick={handleScanDirectoryQuick}>
                      <FolderSearch size={12} /> Import Music...
                    </button>
                  )}
                  {!isViewingEgeniusPlaylist &&
                    (isDesktopRemoteClient ? effectivePerms.libMusic > 0 : effectivePerms.rescanLibrary > 0) && (
                    <button
                      className="aqua-btn"
                      onClick={() => {
                        if (isDesktopRemoteClient) {
                          void invokeRpc<{
                            ok: boolean;
                            upsertedCount?: number;
                            deletedCount?: number;
                            currentRev?: number;
                          }>('sync:remoteDelta')
                            .then((res) => {
                              showToast(
                                `Server sync complete (${res.upsertedCount ?? 0} updated, ${res.deletedCount ?? 0} removed, rev ${res.currentRev ?? 0}).`
                              );
                            })
                            .catch((err) => {
                              showToast(
                                `Server sync failed: ${err instanceof Error ? err.message : String(err)}`
                              );
                            });
                        } else {
                          void invokeRpc('indexer:scan');
                        }
                      }}
                      disabled={indexProgress.running}
                    >
                      <RefreshCw size={12} />{' '}
                      {isDesktopRemoteClient
                        ? indexProgress.running
                          ? 'Syncing...'
                          : 'Sync Server'
                        : 'Rescan Library'}
                    </button>
                  )}
                  {!isViewingEgeniusPlaylist && effectivePerms.libMusic >= 2 && (
                    <button
                      className="aqua-btn"
                      onClick={handleSyncListenBrainzPopularity}
                      disabled={syncingPopularity}
                      title="Update global listen counts and calculate artist popularity scores"
                    >
                      <Activity size={12} />
                      {syncingPopularity ? 'Updating Popularity...' : 'Update Popularity'}
                    </button>
                  )}
                </div>
              </div>

              {/* Cover Flow 3D Stage (when in Cover Flow mode) */}
              {viewMode === 'coverflow' && (
                <CoverFlowStage
                  distinctAlbums={distinctAlbums}
                  coverFlowIndex={coverFlowIndex}
                  onChangeIndex={setCoverFlowIndex}
                  getArtworkUrl={getArtworkUrl}
                  onPlayTrack={(t) => void playTrack(t)}
                />
              )}

              {/* Column Browser (when in List mode) */}
              {viewMode === 'list' && (
                <div className="column-browser">
                  <VirtualizedColumnPane
                    title={`Genres (${genres.length - 1})`}
                    items={genres}
                    selectedValue={selectedGenre}
                    allLabel={`All (${genres.length - 1} Genres)`}
                    onSelect={(g) => {
                      setSelectedGenre(g);
                      setSelectedArtist('All');
                      setSelectedAlbum('All');
                    }}
                  />
                  <VirtualizedColumnPane
                    title={`Artists (${artists.length - 1})`}
                    items={artists}
                    selectedValue={selectedArtist}
                    allLabel={`All (${artists.length - 1} Artists)`}
                    onSelect={(a) => {
                      setSelectedArtist(a);
                      setSelectedAlbum('All');
                    }}
                  />
                  <VirtualizedColumnPane
                    title={`Albums (${albums.length - 1})`}
                    items={albums}
                    selectedValue={selectedAlbum}
                    allLabel={`All (${albums.length - 1} Albums)`}
                    onSelect={setSelectedAlbum}
                  />
                </div>
              )}

              {/* Virtualized Album Grid View OR Virtualized Striped rTunes Table */}
              {viewMode === 'grid' ? (
                <VirtualizedAlbumGrid
                  albums={distinctAlbums}
                  getArtworkUrl={getArtworkUrl}
                  onClickAlbum={(alb) => {
                    if (
                      !isRemoteClientMode &&
                      alb.tracks.some((t) => !t.metadata_loaded || !t.cover_art_path)
                    ) {
                      void invokeRpc<TrackRow[]>('tracks:hydrateAlbum', alb.artist, alb.album).then(
                        (hydratedRows) => {
                          if (!Array.isArray(hydratedRows) || hydratedRows.length === 0) return;
                          const byId = new Map(hydratedRows.map((r) => [r.id, r]));
                          setTracks((prev) => prev.map((t) => byId.get(t.id) || t));
                        }
                      );
                    }
                  }}
                  onPlayTrack={(t) => void playTrack(t)}
                />
              ) : (
                <VirtualizedTrackTable
                  ref={trackTableRef}
                  tracks={filteredTracks}
                  visibleColumns={visibleTrackColumns}
                  sortCol={sortCol}
                  onSortHeader={handleSortHeader}
                  currentTrackId={currentTrack?.id ?? null}
                  isPlaying={isPlaying}
                  selectedTrackIdSet={selectedTrackIdSet}
                  isPlaylistView={nav.kind === 'playlist'}
                  activePlaylist={
                    nav.kind === 'playlist'
                      ? playlists.find((p) => p.id === nav.id)
                      : undefined
                  }
                  playlistTracksLength={playlistTracks.length}
                  playlistPositionMap={playlistPositionMap}
                  playlistVideos={playlistVideos}
                  onReorderPlaylistTrack={reorderPlaylistTrack}
                  onRemoveTrackFromPlaylist={handleRemoveTrackFromPlaylist}
                  onSelectTracks={setSelectedTrackIds}
                  onOpenTrackContextMenu={openTrackContextMenu}
                  onPlayTrack={(t) => void playTrack(t)}
                  onToggleTrackCache={(t) => void handleToggleTrackCache(t)}
                  onRateTrack={(id, stars, loved) => void handleRateTrack(id, stars, loved)}
                  onExplainTrack={
                    nav.kind === 'playlist' &&
                    playlists.find((p) => p.id === nav.id)?.egenius_seed_track_id
                      ? (t, rect) =>
                          void handleExplainTrack(
                            t,
                            { x: rect.right, y: rect.bottom },
                            playlists.find((p) => p.id === nav.id)
                          )
                      : undefined
                  }
                  onPlayVideo={setActiveVideo}
                  onRemoveVideoFromPlaylist={handleRemoveVideoFromPlaylist}
                />
              )}
            </>
            );
          })()}

          {/* 2A. TV SHOWS ORGANIZED BY SHOW -> SEASON -> EPISODE */}
          {nav.kind === 'tv' && (
            <div
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
                outline: dragOverView === 'tv' ? '2px dashed #2563eb' : undefined,
                outlineOffset: -4,
              }}
              onDragEnter={(e) => {
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = 'copy';
                setDragOverView('tv');
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = 'copy';
                if (dragOverView !== 'tv') setDragOverView('tv');
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                  setDragOverView(null);
                }
              }}
              onDrop={(e) => handleDropOnLibraryView('tv', e)}
            >
              <div
                style={{
                  height: 36,
                  padding: '0 16px',
                  background: 'linear-gradient(180deg, #f3f5f9 0%, #d8dfe9 100%)',
                  borderBottom: '1px solid #9aa4b4',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <strong>TV Shows Library ({groupedTvShows.length} Shows)</strong>
                  <span style={{ fontSize: 11, color: '#475569' }}>
                    {videos.filter((v) => v.type === 'tv').length} Episodes Indexed
                  </span>
                  {toastBanner && (
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        color: '#15803d',
                        background: '#dcfce7',
                        border: '1px solid #86efac',
                        padding: '1px 8px',
                        borderRadius: 4,
                      }}
                    >
                      {toastBanner}
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {effectivePerms.libTvShows >= 2 && (
                    <button
                      className="aqua-btn"
                      onClick={async () => {
                        await invokeRpc('videos:hydrateArtwork');
                        const updated = await invokeRpc<VideoRow[]>('videos:search', searchQuery);
                        setVideos(updated);
                      }}
                      title="Fetch missing TV Show & Movie posters from TVMaze / IMDb"
                    >
                      <RefreshCw size={12} /> Fetch Posters
                    </button>
                  )}
                  {effectivePerms.mediaUpload > 0 && (
                    <button className="aqua-btn" onClick={handleScanDirectoryQuick}>
                      <FolderSearch size={12} /> Import TV Shows...
                    </button>
                  )}
                </div>
              </div>

              {groupedTvShows.length === 0 ? (
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: '#64748b', gap: 8 }}>
                  <Tv size={42} color="#0d9488" />
                  <div style={{ fontWeight: 700, fontSize: 13, color: '#1e293b' }}>No TV Shows Indexed Yet</div>
                  <div style={{ fontSize: 11.5 }}>
                    Click <strong>"Import TV Shows..."</strong> above or configure your TV Shows Library Root in Preferences.
                  </div>
                </div>
              ) : (
                <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
                  {/* Left Pane: TV Shows Directory with Poster Art */}
                  <div
                    style={{
                      width: 290,
                      minWidth: 290,
                      borderRight: '1px solid #9aa4b4',
                      background: '#edf1f7',
                      overflowY: 'auto',
                      padding: 10,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    {groupedTvShows.map((show) => {
                      const activeShowName = selectedTvShow || groupedTvShows[0]?.showName;
                      const isSelected = activeShowName === show.showName;
                      const posterUrl = getArtworkUrl(show.posterPath);
                      const cachedCount = show.allEpisodes.filter(
                        (e) => e.keep_cached || e.is_transcoded
                      ).length;

                      return (
                        <div
                          key={show.showName}
                          draggable
                          onDragStart={(e) => {
                            const payload = JSON.stringify({ kind: 'show', showName: show.showName });
                            e.dataTransfer.effectAllowed = 'copy';
                            e.dataTransfer.setData('application/x-rtunes-media', payload);
                            e.dataTransfer.setData('application/json', payload);
                          }}
                          onClick={() => {
                            setSelectedTvShow(show.showName);
                            setSelectedTvSeason('All');
                          }}
                          style={{
                            display: 'flex',
                            gap: 10,
                            padding: 8,
                            borderRadius: 6,
                            cursor: 'pointer',
                            background: isSelected
                              ? 'linear-gradient(180deg, #3b82f6 0%, #1d4ed8 100%)'
                              : '#ffffff',
                            color: isSelected ? '#ffffff' : '#0f172a',
                            border: isSelected ? '1px solid #1e40af' : '1px solid #cbd5e1',
                            boxShadow: '0 1px 3px rgba(0,0,0,0.06)',
                          }}
                          title="Click to view episodes, or drag & drop onto a Playlist in the sidebar"
                        >
                          <div
                            style={{
                              width: 54,
                              height: 76,
                              borderRadius: 4,
                              overflow: 'hidden',
                              background: '#0f172a',
                              flexShrink: 0,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            {posterUrl ? (
                              <img
                                src={posterUrl}
                                alt={show.showName}
                                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                              />
                            ) : (
                              <Tv size={22} color="#64748b" />
                            )}
                          </div>
                          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                            <div
                              style={{
                                fontWeight: 700,
                                fontSize: 12.5,
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                              }}
                            >
                              {show.showName}
                            </div>
                            <div
                              style={{
                                fontSize: 11,
                                color: isSelected ? '#dbeafe' : '#475569',
                                marginTop: 2,
                              }}
                            >
                              {show.seasons.size} {show.seasons.size === 1 ? 'Season' : 'Seasons'} •{' '}
                              {show.allEpisodes.length} Episodes
                            </div>
                            {cachedCount > 0 && (
                              <div
                                style={{
                                  fontSize: 10,
                                  marginTop: 4,
                                  fontWeight: 700,
                                  color: isSelected ? '#bbf7d0' : '#15803d',
                                }}
                              >
                                ✓ {cachedCount}/{show.allEpisodes.length} Pre-Cached (360p)
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Right Pane: Selected Show Header, Season Selector, and Episode List */}
                  {(() => {
                    const activeShow =
                      groupedTvShows.find((s) => s.showName === selectedTvShow) || groupedTvShows[0];
                    if (!activeShow) return null;

                    const posterUrl = getArtworkUrl(activeShow.posterPath);
                    const seasonsList = Array.from(activeShow.seasons.keys()).sort((a, b) => a - b);
                    const episodesToDisplay = (
                      selectedTvSeason === 'All'
                        ? activeShow.allEpisodes
                        : activeShow.seasons.get(selectedTvSeason) || []
                    )
                      .slice()
                      .sort(
                        (a, b) =>
                          (a.season ?? 1) - (b.season ?? 1) || (a.episode || 1) - (b.episode || 1)
                      );

                    const allShowCached = activeShow.allEpisodes.every(
                      (e) => e.keep_cached || e.is_transcoded
                    );

                    return (
                      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                        {/* Show Banner Header */}
                        <div
                          style={{
                            padding: '14px 18px',
                            background: 'linear-gradient(180deg, #1e293b 0%, #0f172a 100%)',
                            color: '#f8fafc',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 16,
                            borderBottom: '1px solid #334155',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                            <div
                              style={{
                                width: 64,
                                height: 90,
                                borderRadius: 6,
                                overflow: 'hidden',
                                background: '#334155',
                                boxShadow: '0 4px 12px rgba(0,0,0,0.45)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0,
                              }}
                            >
                              {posterUrl ? (
                                <img
                                  src={posterUrl}
                                  alt={activeShow.showName}
                                  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                />
                              ) : (
                                <Tv size={28} color="#94a3b8" />
                              )}
                            </div>
                            <div>
                              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
                                {activeShow.showName}
                              </h2>
                              <div style={{ fontSize: 11.5, color: '#94a3b8', marginTop: 4 }}>
                                {activeShow.seasons.size}{' '}
                                {activeShow.seasons.size === 1 ? 'Season' : 'Seasons'} •{' '}
                                {activeShow.allEpisodes.length} Episodes
                              </div>
                              <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap' }}>
                                <button
                                  className={`aqua-btn ${selectedTvSeason === 'All' ? 'primary' : ''}`}
                                  onClick={() => setSelectedTvSeason('All')}
                                >
                                  All Seasons ({activeShow.allEpisodes.length})
                                </button>
                                {seasonsList.map((sNum) => (
                                  <button
                                    key={sNum}
                                    className={`aqua-btn ${selectedTvSeason === sNum ? 'primary' : ''}`}
                                    onClick={() => setSelectedTvSeason(sNum)}
                                  >
                                    {sNum === 0
                                      ? `Specials / Extras (${activeShow.seasons.get(sNum)?.length || 0})`
                                      : `Season ${sNum} (${activeShow.seasons.get(sNum)?.length || 0})`}
                                  </button>
                                ))}
                              </div>
                            </div>
                          </div>

                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
                            <button
                              className="aqua-btn primary"
                              onClick={async () => {
                                await invokeRpc(
                                  'cache:toggleShow',
                                  activeShow.showName,
                                  !allShowCached
                                );
                                const updated = await invokeRpc<VideoRow[]>('videos:search', searchQuery);
                                setVideos(updated);
                              }}
                            >
                              {allShowCached
                                ? '✓ Entire Show Cached (360p)'
                                : 'Pre-Transcode Entire Show (360p)'}
                            </button>
                            <span style={{ fontSize: 10.5, color: '#94a3b8' }}>
                              Ready for 1-click ePod Video Sync
                            </span>
                          </div>
                        </div>

                        {/* Episodes Table */}
                        <div className="rtunes-table-container">
                          <table className="rtunes-table">
                            <thead>
                              <tr>
                                <th style={{ width: 68 }}>Play</th>
                                <th style={{ width: 95 }}>Season / Ep</th>
                                <th>Episode Title</th>
                                <th style={{ width: 95 }}>360p Cache</th>
                                <th style={{ width: 85 }}>Duration</th>
                                <th style={{ width: 90 }}>Size</th>
                                <th style={{ width: 130 }}>ePod Status</th>
                              </tr>
                            </thead>
                            <tbody>
                              {episodesToDisplay.map((ep) => (
                                <tr
                                  key={ep.id}
                                  draggable
                                  onDragStart={(e) => {
                                    const payload = JSON.stringify({ kind: 'video', id: ep.id, title: ep.title });
                                    e.dataTransfer.effectAllowed = 'copy';
                                    e.dataTransfer.setData('application/x-rtunes-media', payload);
                                    e.dataTransfer.setData('application/json', payload);
                                  }}
                                  onDoubleClick={async () => {
                                    setActiveVideo(ep);
                                    await invokeRpc('videos:markWatched', ep.id, true);
                                  }}
                                >
                                  <td>
                                    <button
                                      className="aqua-btn primary"
                                      style={{ padding: '1px 7px' }}
                                      onClick={async () => {
                                        setActiveVideo(ep);
                                        await invokeRpc('videos:markWatched', ep.id, true);
                                      }}
                                    >
                                      <Play size={11} /> Play
                                    </button>
                                  </td>
                                  <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 700 }}>
                                    {ep.season === 0
                                      ? ep.episode
                                        ? `S00E${String(ep.episode).padStart(2, '0')}`
                                        : 'Special'
                                      : `S${String(ep.season || 1).padStart(2, '0')}E${String(
                                          ep.episode || 1
                                        ).padStart(2, '0')}`}
                                  </td>
                                  <td style={{ fontWeight: 600 }}>{ep.title}</td>
                                  <td>
                                    {effectivePerms.localCacheTier > 0 ? (
                                      <>
                                        <input
                                          type="checkbox"
                                          checked={Boolean(ep.keep_cached || ep.is_transcoded)}
                                          onChange={async (e) => {
                                            const next = e.target.checked;
                                            if (!checkLocalCacheQuotaBeforePin(next)) return;
                                            await invokeRpc('cache:toggleVideo', ep.id, next);
                                            const updated = await invokeRpc<VideoRow[]>(
                                              'videos:search',
                                              searchQuery
                                            );
                                            setVideos(updated);
                                          }}
                                          title="Queue 480x360 30fps H.264 + AAC 128k hardware transcode for instant ePod sync"
                                        />{' '}
                                        <span style={{ fontSize: 10.5 }}>Keep 360p</span>
                                      </>
                                    ) : (
                                      <span style={{ fontSize: 10.5, color: '#64748b' }}>Stream Only</span>
                                    )}
                                  </td>
                                  <td style={{ fontFamily: 'var(--font-mono)' }}>
                                    {formatDuration(ep.duration)}
                                  </td>
                                  <td>{formatBytes(ep.file_size)}</td>
                                  <td>
                                    <span
                                      style={{
                                        fontSize: 10.5,
                                        fontWeight: 700,
                                        color:
                                          ep.transcode_status === 'ready'
                                            ? '#15803d'
                                            : ep.transcode_status === 'transcoding'
                                            ? '#2563eb'
                                            : '#64748b',
                                      }}
                                    >
                                      {ep.transcode_status === 'ready'
                                        ? '✓ 360p Cached'
                                        : ep.transcode_status === 'transcoding'
                                        ? `Transcoding ${ep.transcode_progress}%`
                                        : ep.transcode_status === 'queued'
                                        ? 'Queued'
                                        : 'Master Only'}
                                    </span>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>
          )}

          {/* 2B. MOVIES VIEW WITH POSTER ARTWORK */}
          {nav.kind === 'movies' && (
            <div
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
                outline: dragOverView === 'movies' ? '2px dashed #2563eb' : undefined,
                outlineOffset: -4,
              }}
              onDragEnter={(e) => {
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = 'copy';
                setDragOverView('movies');
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = 'copy';
                if (dragOverView !== 'movies') setDragOverView('movies');
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                  setDragOverView(null);
                }
              }}
              onDrop={(e) => handleDropOnLibraryView('movies', e)}
            >
              <div
                style={{
                  height: 36,
                  padding: '0 16px',
                  background: 'linear-gradient(180deg, #f3f5f9 0%, #d8dfe9 100%)',
                  borderBottom: '1px solid #9aa4b4',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <strong>
                  Movies Library ({videos.filter((v) => v.type === 'movie').length} Movies)
                </strong>
                <div style={{ display: 'flex', gap: 6 }}>
                  {effectivePerms.libMovies >= 2 && (
                    <button
                      className="aqua-btn"
                      onClick={async () => {
                        await invokeRpc('videos:hydrateArtwork');
                        const updated = await invokeRpc<VideoRow[]>('videos:search', searchQuery);
                        setVideos(updated);
                      }}
                    >
                      <RefreshCw size={12} /> Fetch Posters
                    </button>
                  )}
                  {effectivePerms.mediaUpload > 0 && (
                    <button className="aqua-btn" onClick={handleScanDirectoryQuick}>
                      <FolderSearch size={12} /> Import Movies...
                    </button>
                  )}
                </div>
              </div>

              <div className="rtunes-table-container">
                <table className="rtunes-table">
                  <thead>
                    <tr>
                      <th style={{ width: 54 }}>Poster</th>
                      <th style={{ width: 65 }}>Play</th>
                      <th style={{ width: 95 }}>360p Cache</th>
                      <th>Movie Title</th>
                      <th style={{ width: 70 }}>Year</th>
                      <th style={{ width: 90 }}>Duration</th>
                      <th style={{ width: 95 }}>Format</th>
                      <th style={{ width: 85 }}>Size</th>
                      <th style={{ width: 130 }}>ePod Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {videos.filter((v) => v.type === 'movie').length === 0 ? (
                      <tr>
                        <td colSpan={9} style={{ textAlign: 'center', padding: 36, color: '#64748b' }}>
                          No movies indexed in your library yet. Click <strong>"Import Movies..."</strong> above or configure your Movies Root in Preferences.
                        </td>
                      </tr>
                    ) : (
                      videos
                        .filter((v) => v.type === 'movie')
                        .map((v) => {
                          const posterUrl = getArtworkUrl(v.poster_path);
                          return (
                            <tr
                              key={v.id}
                              draggable
                              onDragStart={(e) => {
                                const payload = JSON.stringify({ kind: 'video', id: v.id, title: v.title });
                                e.dataTransfer.effectAllowed = 'copy';
                                e.dataTransfer.setData('application/x-rtunes-media', payload);
                                e.dataTransfer.setData('application/json', payload);
                              }}
                              onDoubleClick={async () => {
                                setActiveVideo(v);
                                await invokeRpc('videos:markWatched', v.id, true);
                              }}
                            >
                              <td>
                                <div
                                  style={{
                                    width: 34,
                                    height: 48,
                                    borderRadius: 3,
                                    overflow: 'hidden',
                                    background: '#0f172a',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                  }}
                                >
                                  {posterUrl ? (
                                    <img
                                      src={posterUrl}
                                      alt={v.title}
                                      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                    />
                                  ) : (
                                    <Film size={14} color="#64748b" />
                                  )}
                                </div>
                              </td>
                              <td>
                                <button
                                  className="aqua-btn primary"
                                  style={{ padding: '1px 7px' }}
                                  onClick={async () => {
                                    setActiveVideo(v);
                                    await invokeRpc('videos:markWatched', v.id, true);
                                  }}
                                >
                                  <Play size={11} /> Play
                                </button>
                              </td>
                              <td>
                                {effectivePerms.localCacheTier > 0 ? (
                                  <>
                                    <input
                                      type="checkbox"
                                      checked={Boolean(v.keep_cached || v.is_transcoded)}
                                      onChange={async (e) => {
                                        const next = e.target.checked;
                                        if (!checkLocalCacheQuotaBeforePin(next)) return;
                                        await invokeRpc('cache:toggleVideo', v.id, next);
                                        const updated = await invokeRpc<VideoRow[]>('videos:search', searchQuery);
                                        setVideos(updated);
                                      }}
                                      title="Queue 480x360 30fps H.264 + AAC 128k hardware transcode for instant ePod sync"
                                    />{' '}
                                    <span style={{ fontSize: 10.5 }}>Keep 360p</span>
                                  </>
                                ) : (
                                  <span style={{ fontSize: 10.5, color: '#64748b' }}>Stream Only</span>
                                )}
                              </td>
                              <td style={{ fontWeight: 600 }}>{v.title}</td>
                              <td>{v.year || '—'}</td>
                              <td style={{ fontFamily: 'var(--font-mono)' }}>{formatDuration(v.duration)}</td>
                              <td>{v.width && v.height ? `${v.width}×${v.height}` : v.format}</td>
                              <td>{formatBytes(v.file_size)}</td>
                              <td>
                                <span
                                  style={{
                                    fontSize: 10.5,
                                    fontWeight: 700,
                                    color:
                                      v.transcode_status === 'ready'
                                        ? '#15803d'
                                        : v.transcode_status === 'transcoding'
                                        ? '#2563eb'
                                        : '#64748b',
                                  }}
                                >
                                  {v.transcode_status === 'ready'
                                    ? '✓ 360p Cached'
                                    : v.transcode_status === 'transcoding'
                                    ? `Transcoding ${v.transcode_progress}%`
                                    : v.transcode_status === 'queued'
                                    ? 'Queued'
                                    : 'Master Only'}
                                </span>
                              </td>
                            </tr>
                          );
                        })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 3. LOCAL SSD PRE-CACHE & 360P TRANSCODE WORKER VIEW (Section 3) */}
          {nav.kind === 'cache' && cacheStats && (
            <div style={{ flex: 1, overflowY: 'auto', padding: 20, background: '#e6ebf2', display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div className="epod-capacity-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <div>
                    <h3 style={{ margin: 0 }}>Local Pre-Cache Storage</h3>
                    <div style={{ fontSize: 11, color: '#475569', marginTop: 2 }}>
                      Location: <code>{cacheStats.cachePath}</code>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      className="aqua-btn primary"
                      onClick={async () => {
                        const st = await invokeRpc<CacheStats>('cache:precacheAllPlaylists');
                        setCacheStats(st);
                      }}
                    >
                      Pre-Cache All Playlists
                    </button>
                    <button
                      className="aqua-btn"
                      onClick={async () => {
                        await invokeRpc('cache:clear');
                        await refreshAllData();
                      }}
                    >
                      Clear Local Cache
                    </button>
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, fontWeight: 600, marginBottom: 6 }}>
                  <span>
                    Used: {formatBytes(cacheStats.usedBytes)} of {formatBytes(cacheStats.quotaBytes)} ({cacheStats.usagePercent}%)
                    {isServerContext && effectivePerms.localCacheTier === 1 && effectivePerms.localCacheLimitMb > 0 && (
                      <span
                        style={{
                          marginLeft: 10,
                          padding: '1px 7px',
                          borderRadius: 9,
                          background: '#fef3c7',
                          border: '1px solid #fcd34d',
                          color: '#92400e',
                          fontSize: 10.5,
                          fontWeight: 700,
                        }}
                      >
                        Role Cache Quota: {((cacheStats.usedBytes || 0) / (1024 * 1024)).toFixed(1)} / {effectivePerms.localCacheLimitMb} MB
                      </span>
                    )}
                  </span>
                  <span>
                    {cacheStats.audioCount} Cached Audio Tracks • {cacheStats.videoCount} 360p Transcoded Videos • {cacheStats.artworkCount} Cached Covers
                  </span>
                </div>
                <div className="epod-segmented-bar">
                  <div className="seg-audio" style={{ width: `${Math.min(100, cacheStats.usagePercent)}%` }} />
                </div>
              </div>

              <div className="epod-capacity-card" style={{ padding: 0, overflow: 'hidden' }}>
                <div style={{ padding: '10px 14px', borderBottom: '1px solid #cbd5e1', fontWeight: 700 }}>
                  Background Audio Copy & Hardware-Accelerated 360p Video Transcoding Queue
                </div>
                <table className="rtunes-table">
                  <thead>
                    <tr>
                      <th style={{ width: 55 }}>ID</th>
                      <th style={{ width: 70 }}>Type</th>
                      <th>Item</th>
                      <th style={{ width: 150 }}>Encoder</th>
                      <th style={{ width: 110 }}>Status</th>
                      <th style={{ width: 140 }}>Progress</th>
                      <th style={{ width: 90 }}>Size</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cacheStats.jobs.length === 0 ? (
                      <tr>
                        <td colSpan={7} style={{ textAlign: 'center', padding: 28, color: '#64748b' }}>
                          No cache or transcode jobs queued yet. Toggle "Cache" on any track or "Keep 360p" on any video.
                        </td>
                      </tr>
                    ) : (
                      cacheStats.jobs.map((job) => (
                        <tr key={job.id}>
                          <td>#{job.id}</td>
                          <td style={{ textTransform: 'uppercase', fontWeight: 700, fontSize: 10.5 }}>
                            {job.item_type}
                          </td>
                          <td style={{ fontWeight: 600 }}>{job.title}</td>
                          <td style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5 }}>
                            {job.encoder_used || 'pending'}
                          </td>
                          <td>
                            <span
                              style={{
                                fontWeight: 700,
                                color:
                                  job.status === 'completed'
                                    ? '#15803d'
                                    : job.status === 'failed'
                                    ? '#b91c1c'
                                    : '#2563eb',
                              }}
                            >
                              {job.status.toUpperCase()}
                            </span>
                          </td>
                          <td>{job.progress}%</td>
                          <td>{formatBytes(job.size_bytes)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 3B. MUSIC VIDEOS SECTION (Priority 7.3) */}
          {nav.kind === 'music_videos' && (
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
              <div
                style={{
                  height: 36,
                  padding: '0 16px',
                  background: 'linear-gradient(180deg, #f3f5f9 0%, #d8dfe9 100%)',
                  borderBottom: '1px solid #9aa4b4',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <strong>
                  Music Videos ({videos.filter((v) => v.type === 'music_video').length} Videos)
                </strong>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    className="aqua-btn primary"
                    onClick={() => {
                      const mvs = videos.filter((v) => v.type === 'music_video');
                      if (mvs.length > 0) {
                        const rand = mvs[Math.floor(Math.random() * mvs.length)];
                        setActiveVideo(rand);
                      }
                    }}
                  >
                    <Play size={12} /> Continuous Music Video Shuffle
                  </button>
                  <button className="aqua-btn" onClick={() => setShowUploadWizard(true)}>
                    <Upload size={12} /> Upload Music Video...
                  </button>
                </div>
              </div>
              <div className="rtunes-table-container">
                <table className="rtunes-table">
                  <thead>
                    <tr>
                      <th style={{ width: 65 }}>Play</th>
                      <th>Title</th>
                      <th>Artist</th>
                      <th style={{ width: 100 }}>Resolution</th>
                      <th style={{ width: 140 }}>ePod Target</th>
                    </tr>
                  </thead>
                  <tbody>
                    {videos.filter((v) => v.type === 'music_video').length === 0 ? (
                      <tr>
                        <td colSpan={5} style={{ textAlign: 'center', padding: 36, color: '#64748b' }}>
                          No Music Videos indexed yet. Configure your Music Videos folder in Preferences → Paths & Backend or click <strong>Upload Music Video...</strong> above.
                        </td>
                      </tr>
                    ) : (
                      videos
                        .filter((v) => v.type === 'music_video')
                        .map((mv) => (
                          <tr key={mv.id} onDoubleClick={() => setActiveVideo(mv)}>
                            <td>
                              <button className="aqua-btn primary" onClick={() => setActiveVideo(mv)}>
                                <Play size={11} /> Play
                              </button>
                            </td>
                            <td style={{ fontWeight: 600 }}>{mv.title}</td>
                            <td>{mv.artist || 'Unknown Artist'}</td>
                            <td>{mv.resolution || '480×360'}</td>
                            <td>
                              <code>Root/Videos/Music Videos/</code>
                            </td>
                          </tr>
                        ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 3C. AUDIOBOOKS SECTION WITH 1.0x-2.5x SPEED & +-30s SKIP (Priority 7.2) */}
          {nav.kind === 'audiobooks' && (
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
              <div
                style={{
                  height: 38,
                  padding: '0 16px',
                  background: 'linear-gradient(180deg, #f3f5f9 0%, #d8dfe9 100%)',
                  borderBottom: '1px solid #9aa4b4',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <strong>
                  Audiobooks ({audiobooks.length}) • Audiobookshelf / Narratarr Ready
                </strong>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 11, fontWeight: 600 }}>Playback Speed:</span>
                  {[1.0, 1.25, 1.5, 2.0, 2.5].map((spd) => (
                    <button
                      key={spd}
                      className={`aqua-btn ${playbackSpeed === spd ? 'primary' : ''}`}
                      style={{ padding: '2px 7px', fontSize: 10.5 }}
                      onClick={() => {
                        setPlaybackSpeed(spd);
                        if (audioRef.current) audioRef.current.playbackRate = spd;
                      }}
                    >
                      {spd}×
                    </button>
                  ))}
                  <button
                    className="aqua-btn"
                    onClick={() => {
                      if (audioRef.current) {
                        audioRef.current.currentTime = Math.max(0, audioRef.current.currentTime - 30);
                      }
                    }}
                  >
                    ↺ -30s
                  </button>
                  <button
                    className="aqua-btn"
                    onClick={() => {
                      if (audioRef.current) {
                        audioRef.current.currentTime = audioRef.current.currentTime + 30;
                      }
                    }}
                  >
                    +30s ↻
                  </button>
                  <button className="aqua-btn" onClick={() => setShowUploadWizard(true)}>
                    <Upload size={12} /> Upload Audiobook...
                  </button>
                </div>
              </div>
              <div className="rtunes-table-container">
                <table className="rtunes-table">
                  <thead>
                    <tr>
                      <th>Audiobook Title</th>
                      <th>Author</th>
                      <th style={{ width: 130 }}>Resume Position</th>
                      <th style={{ width: 160 }}>ePod Target Path</th>
                    </tr>
                  </thead>
                  <tbody>
                    {audiobooks.length === 0 ? (
                      <tr>
                        <td colSpan={4} style={{ textAlign: 'center', padding: 36, color: '#64748b' }}>
                          No Audiobooks indexed yet. Configure your Audiobooks folder or Audiobookshelf server in Preferences, or click <strong>Upload Audiobook...</strong> above.
                        </td>
                      </tr>
                    ) : (
                      audiobooks.map((ab) => (
                        <tr key={ab.id}>
                          <td style={{ fontWeight: 600 }}>{ab.title}</td>
                          <td>{ab.author}</td>
                          <td style={{ fontFamily: 'var(--font-mono)', display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span>{formatDuration(ab.current_time_sec || 0)}</span>
                            <button
                              type="button"
                              className="aqua-btn"
                              style={{ padding: '1px 5px', fontSize: 10 }}
                              onClick={() => {
                                const nextSec = Math.max(0, (ab.current_time_sec || 0) - 30);
                                void invokeRpc('audiobooks:updateProgress', ab.id, nextSec, false).then(() => {
                                  setAudiobooks((prev) =>
                                    prev.map((row) => (row.id === ab.id ? { ...row, current_time_sec: nextSec } : row))
                                  );
                                });
                              }}
                            >
                              -30s
                            </button>
                            <button
                              type="button"
                              className="aqua-btn"
                              style={{ padding: '1px 5px', fontSize: 10 }}
                              onClick={() => {
                                const nextSec = (ab.current_time_sec || 0) + 30;
                                void invokeRpc('audiobooks:updateProgress', ab.id, nextSec, false).then(() => {
                                  setAudiobooks((prev) =>
                                    prev.map((row) => (row.id === ab.id ? { ...row, current_time_sec: nextSec } : row))
                                  );
                                });
                              }}
                            >
                              +30s
                            </button>
                          </td>
                          <td>
                            <code>
                              Root/Audiobooks/{ab.author}/{ab.title}/
                            </code>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 3D. BOOKS (EBOOKS) SECTION (Priority 7.1) */}
          {nav.kind === 'books' && (
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
              <div
                style={{
                  height: 36,
                  padding: '0 16px',
                  background: 'linear-gradient(180deg, #f3f5f9 0%, #d8dfe9 100%)',
                  borderBottom: '1px solid #9aa4b4',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <strong>
                  Books & eBooks ({books.length}) • Chaptarr / Calibre-Web Ready
                </strong>
                <button className="aqua-btn primary" onClick={() => setShowUploadWizard(true)}>
                  <Upload size={12} /> Upload Book (EPUB/PDF/CBZ)...
                </button>
              </div>
              <div className="rtunes-table-container">
                <table className="rtunes-table">
                  <thead>
                    <tr>
                      <th>Book Title</th>
                      <th>Author</th>
                      <th style={{ width: 90 }}>Format</th>
                      <th style={{ width: 90 }}>Size</th>
                      <th style={{ width: 180 }}>ePod Sync Path</th>
                    </tr>
                  </thead>
                  <tbody>
                    {books.length === 0 ? (
                      <tr>
                        <td colSpan={5} style={{ textAlign: 'center', padding: 36, color: '#64748b' }}>
                          No Books indexed yet. Configure your Books folder or Chaptarr URL in Preferences, or click <strong>Upload Book...</strong> above.
                        </td>
                      </tr>
                    ) : (
                      books.map((bk) => (
                        <tr key={bk.id}>
                          <td style={{ fontWeight: 600 }}>{bk.title}</td>
                          <td>{bk.author}</td>
                          <td>{bk.format}</td>
                          <td>{formatBytes(bk.file_size || 0)}</td>
                          <td>
                            <code>Root/Books/{bk.author}/</code>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 3E. PHOTOS & IMMICH ALBUM GRID (Priority 7.4) */}
          {nav.kind === 'photos' && (
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
              <div
                style={{
                  height: 36,
                  padding: '0 16px',
                  background: 'linear-gradient(180deg, #f3f5f9 0%, #d8dfe9 100%)',
                  borderBottom: '1px solid #9aa4b4',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <strong>
                  Photos & Immich Library ({photos.length} Photos • Syncs to ePod <code>Root/Pictures/</code> at 480×360)
                </strong>
                <button className="aqua-btn primary" onClick={() => setShowUploadWizard(true)}>
                  <Upload size={12} /> Upload Photos...
                </button>
              </div>
              <div style={{ flex: 1, overflowY: 'auto', padding: 20 }}>
                {photos.length === 0 ? (
                  <div className="epod-capacity-card" style={{ textAlign: 'center', padding: 36, color: '#64748b' }}>
                    No Photos indexed yet. Configure your Photos folder or Immich Server URL in Preferences, or click <strong>Upload Photos...</strong> above.
                  </div>
                ) : (
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
                      gap: 14,
                    }}
                  >
                    {photos.map((ph) => (
                      <div
                        key={ph.id}
                        style={{
                          background: '#fff',
                          border: '1px solid #cbd5e1',
                          borderRadius: 6,
                          padding: 8,
                          textAlign: 'center',
                        }}
                      >
                        <div
                          style={{
                            height: 110,
                            background: '#0f172a',
                            borderRadius: 4,
                            marginBottom: 6,
                            overflow: 'hidden',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          {mediaPort > 0 && ph.remote_path ? (
                            <img
                              src={appendAuthTokenParam(`${getMediaBaseUrl(mediaPort)}/artwork?path=${encodeURIComponent(ph.remote_path)}`)}
                              alt={ph.title}
                              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                            />
                          ) : (
                            <Image size={28} color="#94a3b8" />
                          )}
                        </div>
                        <div style={{ fontWeight: 700, fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {ph.title}
                        </div>
                        <div style={{ fontSize: 10, color: '#64748b' }}>{ph.album_name}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 4. RTUNES STOREFRONT (*ARR REQUEST GATEWAY) */}
          {(nav.kind === 'uac_role' ||
            nav.kind === 'uac_all_users' ||
            nav.kind === 'uac_approvals') && (
            <UacWorkspaceView
              selection={nav as UacViewSelection}
              roles={uacRoles}
              users={uacUsers}
              approvals={pendingApprovals}
              callerMe={callerMe}
              isRemoteSession={isRemoteSession}
              searchQuery={searchQuery}
              onSelectView={(next) => setNav(next)}
              onRefreshData={() => refreshUacState().then(() => undefined)}
              externalTrigger={uacModalTrigger}
              onOpenContextMenu={(e, kind, user, roleId) => {
                if (!canEditRbac) return;
                e.preventDefault();
                setContextMenu({
                  x: e.clientX,
                  y: e.clientY,
                  kind,
                  uacUser: user,
                  uacRoleId: roleId,
                });
              }}
            />
          )}

          {nav.kind === 'store' && (
            <StorefrontView
              settings={settings}
              isRemoteClient={isDesktopRemoteClient}
              canManageApiKeys={Boolean(
                !isServerContext || callerMe.isSuperAdmin || effectivePerms.manageApiKeys >= 1
              )}
              approvalRequired={effectivePerms.storeRequest === 1}
              onSettingsUpdated={(updated) => setSettings(updated)}
            />
          )}

          {nav.kind === 'store_approvals' && (
            <StoreApprovalsView onCountChanged={(c) => setPendingApprovalCount(c)} />
          )}

          {nav.kind === 'store_config' && (
            <StoreConfiguratorView
              isStandalone={settings?.appMode === 'client' && settings?.clientSource !== 'remote'}
              onStatus={(msg) => showToast(msg)}
            />
          )}

          {/* 5. LIVE DOWNLOADS QUEUE */}
          {nav.kind === 'downloads' && (
            <DownloadsQueueView
              queue={arrQueue}
              onRefresh={async () => {
                const q = await invokeRpc<ArrQueueItem[]>('arr:queue');
                setArrQueue(q);
              }}
            />
          )}

          {/* 6. EPOD DEVICE SUMMARY OR DEVICE-SCOPED CATALOG TAB */}
          {nav.kind === 'device' &&
            (() => {
              const dev = devices.find((d) => d.uuid === nav.uuid);
              if (!dev) return null;
              if (nav.category) {
                const catalog = deviceCatalogs[dev.uuid];
                const isPlaylists = nav.category === 'playlists';
                const scopedItems: DeviceCatalogItem[] = catalog
                  ? catalog.items.filter((it) => it.mediaType === nav.category)
                  : [];
                const scopedPlaylists = catalog && isPlaylists ? catalog.playlists : [];
                const categoryTitleMap: Record<DeviceCatalogCategory, string> = {
                  music: 'Music',
                  movies: 'Movies',
                  tv: 'TV Shows',
                  music_videos: 'Music Videos',
                  audiobooks: 'Audiobooks',
                  books: 'Books',
                  photos: 'Photos',
                  playlists: 'Playlists',
                };
                return (
                  <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <div
                      style={{
                        height: 36,
                        padding: '0 16px',
                        background: 'linear-gradient(180deg, #f3f6fa 0%, #dce2ec 100%)',
                        borderBottom: '1px solid #98a2b3',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <strong>
                          {dev.name} — {categoryTitleMap[nav.category]} (
                          {isPlaylists ? scopedPlaylists.length : scopedItems.length})
                        </strong>
                        <span style={{ fontSize: 11, color: '#475569' }}>
                          Right-click any row to remove it from this device only
                        </span>
                      </div>
                      <button
                        className="aqua-btn"
                        onClick={() => setNav({ kind: 'device', uuid: dev.uuid })}
                      >
                        Back to Device Summary
                      </button>
                    </div>
                    <div className="rtunes-table-container">
                      <table className="rtunes-table">
                        <thead>
                          <tr>
                            <th>Name</th>
                            <th>{isPlaylists ? 'Tracks' : 'Artist / Show'}</th>
                            <th>{isPlaylists ? 'Device Path' : 'Album / Details'}</th>
                            {!isPlaylists && <th style={{ width: 70 }}>Time</th>}
                            {!isPlaylists && <th style={{ width: 85 }}>Size</th>}
                            <th>Device Path</th>
                          </tr>
                        </thead>
                        <tbody>
                          {isPlaylists ? (
                            scopedPlaylists.map((pl) => (
                              <tr
                                key={pl.devicePath}
                                onContextMenu={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setContextMenu({
                                    x: e.clientX,
                                    y: e.clientY,
                                    kind: 'device_item',
                                    deviceUuid: dev.uuid,
                                    devicePath: pl.devicePath,
                                    storageId: pl.storageId,
                                    title: pl.name,
                                  });
                                }}
                              >
                                <td style={{ fontWeight: 600 }}>{pl.name}</td>
                                <td>{pl.trackCount} tracks</td>
                                <td>{pl.devicePath}</td>
                                <td style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                                  {pl.storageId || 'UMS'}
                                </td>
                              </tr>
                            ))
                          ) : (
                            scopedItems.map((item) => (
                              <tr
                                key={item.devicePath}
                                onContextMenu={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setContextMenu({
                                    x: e.clientX,
                                    y: e.clientY,
                                    kind: 'device_item',
                                    deviceUuid: dev.uuid,
                                    devicePath: item.devicePath,
                                    storageId: item.storageId,
                                    title: item.title,
                                  });
                                }}
                              >
                                <td style={{ fontWeight: 600 }}>{item.title}</td>
                                <td>{item.artist || item.showName || '—'}</td>
                                <td>{item.album || item.storageId || '—'}</td>
                                <td style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                                  {item.duration ? formatDuration(item.duration) : '—'}
                                </td>
                                <td style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                                  {formatBytes(item.size)}
                                </td>
                                <td style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, color: '#475569' }}>
                                  {item.devicePath}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              }
              return (
                <DeviceSummaryView
                  device={dev}
                  playlists={playlists}
                  videos={videos}
                  syncProgress={syncProgress}
                  onDeviceUpdated={setDevices}
                  onEjected={() => {
                    void refreshAllData();
                    setNav({ kind: 'music' });
                  }}
                />
              );
            })()}
        </main>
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
              background: indexProgress.running ? '#dbeafe' : 'rgba(255,255,255,0.45)',
              border: '1px solid #94a3b8',
              cursor: 'pointer',
              fontSize: 10.5,
              color: indexProgress.running ? '#1d4ed8' : '#334155',
            }}
            title="Click to flip Top LCD Display to Database Sync view"
          >
            <span className={`status-dot ${indexProgress.running ? 'green' : 'gray'}`} />
            {indexProgress.running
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
              background: syncProgress.running ? '#dcfce7' : 'rgba(255,255,255,0.45)',
              border: '1px solid #94a3b8',
              cursor: 'pointer',
              fontSize: 10.5,
              color: syncProgress.running ? '#15803d' : '#334155',
            }}
            title="Click to flip Top LCD Display to ePod Sync view"
          >
            <span
              className={`status-dot ${
                syncProgress.running ? 'green' : devices.length > 0 ? 'green' : 'gray'
              }`}
            />
            {syncProgress.running
              ? `ePod Sync: ${syncProgress.stage} (${syncProgress.processed}/${syncProgress.total})`
              : devices.length > 0
              ? `ePod (${devices[0].name}): ${syncProgress.stage || 'Idle'}`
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
              Profile: {settings?.appMode || 'client'}
              {settings?.appMode === 'client' && settings?.clientSource === 'remote' ? ' (Remote)' : ''}
              {' • '}
              {authState.authenticated && authState.user
                ? `SSO: @${authState.user.username}`
                : settings?.authGateEnabled
                ? `Gate: ${settings.authMode}`
                : 'Auth: Open'}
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
              src={appendAuthTokenParam(`${getMediaBaseUrl(mediaPort)}/video?id=${activeVideo.id}`)}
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

      {/* =====================================================================
          MODALS: PREFERENCES, SMART PLAYLIST, ADD DEVICE WIZARD, DIAGNOSTICS
          ===================================================================== */}
      {showAbout && <AboutCreditsModal onClose={() => setShowAbout(false)} />}

      {showPreferences && settings && (
        <PreferencesModal
          settings={settings}
          runtimeInfo={runtimeInfo}
          authState={authState}
          callerMe={callerMe}
          effectivePermissions={effectivePerms}
          isServerContext={isServerContext}
          initialTab={prefsInitialTab}
          onClose={() => {
            setShowPreferences(false);
            setPrefsInitialTab('general');
          }}
          onSaved={(updated) => {
            setSettings(updated);
            applyLoadedTableColumns(updated);
            void refreshAllData();
          }}
          onAuthChanged={setAuthState}
          onOpenUac={() => {
            setShowPreferences(false);
            setPrefsInitialTab('general');
            setNav({ kind: 'uac_all_users' });
          }}
          onOpenStoreConfigurator={() => {
            setShowPreferences(false);
            setPrefsInitialTab('general');
            setNav({ kind: 'store_config' });
          }}
          onProfileUpdated={() => {
            void refreshUacState();
          }}
          onSignedOut={() => {
            void openServerAuthModal();
            void refreshUacState();
          }}
          onRequestSignIn={(url, info) => {
            setShowPreferences(false);
            setPrefsInitialTab('general');
            void openServerAuthModal(url, info);
          }}
          onRequestServerSetup={(url) => {
            setShowPreferences(false);
            setPrefsInitialTab('general');
            const clean =
              normalizeServerUrl(url) ||
              normalizeServerUrl(settings?.dockerServerUrl) ||
              getConfiguredRemoteServerUrl() ||
              undefined;
            if (clean) setOnboardingServerUrl(clean);
            setShowServerSetupModal(true);
          }}
          onOpenDiagnostics={() => {
            setShowPreferences(false);
            setShowDiagnostics(true);
          }}
          onOpenAbout={() => {
            setShowPreferences(false);
            setShowAbout(true);
          }}
          onRescanLibrary={() => {
            if (isDesktopRemoteClient) {
              void invokeRpc('sync:remoteDelta').catch(() => {});
              showToast('Syncing library delta from remote server...');
            } else {
              void invokeRpc('indexer:scan');
              showToast('Library scan started in background.');
            }
          }}
          onDevicesChanged={() => {
            void invokeRpc<DeviceInfo[]>('devices:list').then(setDevices);
          }}
        />
      )}

      {showSmartModal && (
        <SmartPlaylistModal
          existing={editingPlaylist}
          onClose={() => setShowSmartModal(false)}
          onSaved={async (savedId) => {
            setShowSmartModal(false);
            await refreshAllData();
            setNav({ kind: 'playlist', id: savedId });
          }}
        />
      )}

      {showAddDeviceWizard && (
        <AddDeviceWizardModal
          onClose={() => setShowAddDeviceWizard(false)}
          onProvisioned={async (dev) => {
            setShowAddDeviceWizard(false);
            await refreshAllData();
            setNav({ kind: 'device', uuid: dev.uuid });
          }}
        />
      )}

      {showUploadWizard && (
        <UploadMediaWizardModal
          approvalRequired={effectivePerms.mediaUpload === 1}
          onClose={() => setShowUploadWizard(false)}
          onUploaded={() => {
            void refreshAllData();
          }}
        />
      )}

      {showDiagnostics && (
        <DiagnosticsModal
          onClose={() => setShowDiagnostics(false)}
        />
      )}

      {showAiPlaylistModal && (
        <AiPlaylistModal
          onClose={() => setShowAiPlaylistModal(false)}
          onSaved={async (savedId) => {
            setShowAiPlaylistModal(false);
            await refreshAllData();
            setNav({ kind: 'playlist', id: savedId });
          }}
        />
      )}

      {/* =====================================================================
          SMART PLAYLIST IGNORED / EXCLUDED TRACKS MODAL
          ===================================================================== */}
      {showIgnoredModal && nav.kind === 'playlist' && (
        <div className="aqua-modal-backdrop" onClick={() => setShowIgnoredModal(false)}>
          <div
            className="aqua-window"
            style={{ width: 620, maxWidth: '94vw' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="aqua-window-titlebar">
              <span>Ignored &amp; Excluded Tracks ({smartExclusions.length})</span>
              <button
                className="aqua-btn"
                onClick={() => setShowIgnoredModal(false)}
                style={{ padding: '1px 6px' }}
              >
                <X size={13} />
              </button>
            </div>
            <div style={{ padding: 14, maxHeight: '60vh', overflowY: 'auto' }}>
              {smartExclusions.length === 0 ? (
                <div style={{ padding: 24, textAlign: 'center', color: '#64748b', fontSize: 12 }}>
                  No tracks are currently ignored or excluded from this Smart Playlist.
                </div>
              ) : (
                <table className="rtunes-table">
                  <thead>
                    <tr>
                      <th>Track</th>
                      <th>Artist</th>
                      <th>Scope</th>
                      <th style={{ width: 90 }}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {smartExclusions.map((ex) => (
                      <tr key={`${ex.scope}:${ex.track.id}`}>
                        <td style={{ fontWeight: 600 }}>{ex.track.title}</td>
                        <td>{ex.track.artist}</td>
                        <td>
                          <span
                            style={{
                              fontSize: 10,
                              fontWeight: 700,
                              padding: '1px 6px',
                              borderRadius: 4,
                              background: ex.scope === 'global' ? '#fee2e2' : '#fef3c7',
                              color: ex.scope === 'global' ? '#b91c1c' : '#92400e',
                            }}
                          >
                            {ex.scope === 'global' ? 'All Smart Playlists' : 'This Playlist'}
                          </span>
                        </td>
                        <td>
                          <button
                            className="aqua-btn primary"
                            style={{ padding: '1px 8px', fontSize: 11 }}
                            onClick={async () => {
                              await invokeRpc(
                                'playlists:restoreExclusion',
                                nav.id,
                                ex.track.id,
                                ex.scope
                              );
                              const [nextEx, trks] = await Promise.all([
                                invokeRpc<{ track: TrackRow; scope: 'playlist' | 'global' }[]>(
                                  'playlists:getExclusions',
                                  nav.id
                                ),
                                invokeRpc<TrackRow[]>('playlists:getTracks', nav.id),
                              ]);
                              setSmartExclusions(nextEx);
                              setPlaylistTracks(trks);
                              showToast(`Restored "${ex.track.title}".`);
                            }}
                          >
                            Restore
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          AQUA RIGHT-CLICK CONTEXT MENU
          ===================================================================== */}
      {contextMenu && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            top: Math.min(contextMenu.y, window.innerHeight - 310),
            left: Math.min(contextMenu.x, window.innerWidth - 260),
            zIndex: 9999,
            minWidth: 230,
            background: 'rgba(248, 250, 252, 0.98)',
            border: '1px solid #94a3b8',
            borderRadius: 6,
            boxShadow: '0 8px 24px rgba(15, 23, 42, 0.25)',
            padding: '4px 0',
            fontSize: 12,
          }}
        >
          {contextMenu.track && (
            <>
              <button
                type="button"
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '6px 14px',
                  border: 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                  color: '#0f172a',
                  fontWeight: 600,
                }}
                onClick={() => {
                  const t = contextMenu.track!;
                  setContextMenu(null);
                  void playTrack(t);
                }}
              >
                Play
              </button>
              {effectivePerms.featEgenius > 0 && (
                <button
                  type="button"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    width: '100%',
                    textAlign: 'left',
                    padding: '6px 14px',
                    border: 'none',
                    background: 'transparent',
                    cursor: 'pointer',
                    color: '#1d4ed8',
                    fontWeight: 600,
                  }}
                  onClick={async () => {
                    const t = contextMenu.track!;
                    setContextMenu(null);
                    try {
                      const res = await invokeRpc<{
                        playlistId: number;
                        mix: { tracks: TrackRow[]; distinctArtists: number; elapsedMs: number };
                      }>('egenius:createPlaylist', { trackId: t.id, mode: 'balanced' });
                      await refreshAllData();
                      setNav({ kind: 'playlist', id: res.playlistId });
                      setPlaylistTracks(res.mix.tracks);
                      showToast(
                        `eGenius built ${res.mix.tracks.length} tracks (${res.mix.distinctArtists} artists) in ${res.mix.elapsedMs}ms.`
                      );
                    } catch (err) {
                      showToast(`eGenius error: ${err instanceof Error ? err.message : String(err)}`);
                    }
                  }}
                >
                  <EGeniusAtomIcon size={13} /> Make eGenius Playlist
                </button>
              )}
              {effectivePerms.featEgenius > 0 && (
                <button
                  type="button"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    width: '100%',
                    textAlign: 'left',
                    padding: '6px 14px',
                    border: 'none',
                    background: 'transparent',
                    cursor: 'pointer',
                    color: '#1e40af',
                    fontWeight: 600,
                  }}
                  onClick={() => {
                    const t = contextMenu.track!;
                    setContextMenu(null);
                    setEgeniusStudioModal({ mode: 'create', seedTrack: t });
                  }}
                >
                  <Sparkles size={13} /> Customize eGenius Engine...
                </button>
              )}
              {nav.kind === 'playlist' &&
                playlists.find((p) => p.id === nav.id)?.egenius_seed_track_id && (
                  <button
                    type="button"
                    style={{
                      display: 'block',
                      width: '100%',
                      textAlign: 'left',
                      padding: '6px 14px',
                      border: 'none',
                      background: 'transparent',
                      cursor: 'pointer',
                      color: '#2563eb',
                      fontWeight: 600,
                    }}
                    onClick={() => {
                      const t = contextMenu.track!;
                      const coords = { x: contextMenu.x, y: contextMenu.y };
                      const activePl = playlists.find((p) => p.id === nav.id);
                      setContextMenu(null);
                      void handleExplainTrack(t, coords, activePl);
                    }}
                  >
                    Why was this track picked?
                  </button>
                )}
              <button
                type="button"
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '6px 14px',
                  border: 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                  color: contextMenu.track.is_loved === 1 ? '#be123c' : '#0f172a',
                }}
                onClick={async () => {
                  const t = contextMenu.track!;
                  const nextLoved: -1 | 0 | 1 = t.is_loved === 1 ? 0 : 1;
                  setContextMenu(null);
                  await handleRateTrack(t.id, null, nextLoved);
                  showToast(nextLoved === 1 ? `Loved "${t.title}".` : `Cleared Love for "${t.title}".`);
                }}
              >
                {contextMenu.track.is_loved === 1 ? '♥ Clear Love' : '♡ Love Track'}
              </button>
              <button
                type="button"
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '6px 14px',
                  border: 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                  color: contextMenu.track.is_loved === -1 ? '#15803d' : '#b91c1c',
                }}
                onClick={async () => {
                  const t = contextMenu.track!;
                  const nextLoved: -1 | 0 | 1 = t.is_loved === -1 ? 0 : -1;
                  setContextMenu(null);
                  await handleRateTrack(t.id, null, nextLoved);
                  showToast(
                    nextLoved === -1
                      ? `Disliked "${t.title}" — excluded from eGenius Radio.`
                      : `Cleared Dislike for "${t.title}".`
                  );
                }}
              >
                {contextMenu.track.is_loved === -1
                  ? '⊘ Clear Dislike (Allow in Radio)'
                  : '⊘ Dislike / Exclude from Radio'}
              </button>
              <button
                type="button"
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '6px 14px',
                  border: 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                  color: '#0f172a',
                }}
                onClick={() => {
                  const t = contextMenu.track!;
                  setContextMenu(null);
                  setDetailItem({ kind: 'track', track: t });
                }}
              >
                See Details...
              </button>
              <button
                type="button"
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '6px 14px',
                  border: 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                  color: '#0f172a',
                }}
                onClick={async () => {
                  const t = contextMenu.track!;
                  setContextMenu(null);
                  const res = await invokeRpc<{ ok: boolean; error?: string }>(
                    'shell:showItemInFolder',
                    t.local_cache_path || t.remote_nfs_path
                  );
                  if (!res?.ok) {
                    showToast(res?.error || 'Could not locate file on host.');
                  }
                }}
              >
                Open File Location
              </button>
              {contextMenu.kind === 'playlist_track' && (() => {
                const curIdx = playlistTracks.findIndex((pt) => pt.id === contextMenu.track?.id);
                if (curIdx < 0) return null;
                return (
                  <>
                    <button
                      type="button"
                      disabled={curIdx === 0}
                      style={{
                        display: 'block',
                        width: '100%',
                        textAlign: 'left',
                        padding: '6px 14px',
                        border: 'none',
                        background: 'transparent',
                        cursor: curIdx === 0 ? 'default' : 'pointer',
                        color: curIdx === 0 ? '#94a3b8' : '#0f172a',
                      }}
                      onClick={() => {
                        setContextMenu(null);
                        void reorderPlaylistTrack(curIdx, curIdx - 1);
                      }}
                    >
                      Move Up in Playlist
                    </button>
                    <button
                      type="button"
                      disabled={curIdx >= playlistTracks.length - 1}
                      style={{
                        display: 'block',
                        width: '100%',
                        textAlign: 'left',
                        padding: '6px 14px',
                        border: 'none',
                        background: 'transparent',
                        cursor: curIdx >= playlistTracks.length - 1 ? 'default' : 'pointer',
                        color: curIdx >= playlistTracks.length - 1 ? '#94a3b8' : '#0f172a',
                      }}
                      onClick={() => {
                        setContextMenu(null);
                        void reorderPlaylistTrack(curIdx, curIdx + 1);
                      }}
                    >
                      Move Down in Playlist
                    </button>
                  </>
                );
              })()}
              {effectivePerms.localCacheTier > 0 && (
                <button
                  type="button"
                  style={{
                    display: 'block',
                    width: '100%',
                    textAlign: 'left',
                    padding: '6px 14px',
                    border: 'none',
                    background: 'transparent',
                    cursor: 'pointer',
                    color: '#0f172a',
                  }}
                  onClick={async () => {
                    const t = contextMenu.track!;
                    const nextKeep = !t.keep_cached;
                    setContextMenu(null);
                    if (!checkLocalCacheQuotaBeforePin(nextKeep)) return;
                    await invokeRpc('cache:toggleTrack', t.id, nextKeep);
                    await refreshAllData();
                    showToast(nextKeep ? `Caching "${t.title}" locally.` : `Removed "${t.title}" from local cache.`);
                  }}
                >
                  {contextMenu.track.keep_cached ? 'Remove from Local Cache' : 'Keep in Local Cache'}
                </button>
              )}
              {effectivePerms.libMusic >= 2 && (
                <button
                  type="button"
                  style={{
                    display: 'block',
                    width: '100%',
                    textAlign: 'left',
                    padding: '6px 14px',
                    border: 'none',
                    background: 'transparent',
                    cursor: 'pointer',
                    color: '#0f172a',
                  }}
                  onClick={async () => {
                    const t = contextMenu.track!;
                    setContextMenu(null);
                    await invokeRpc('tracks:hydrate', t.id);
                    await refreshAllData();
                    showToast(`Updated metadata for "${t.title}".`);
                  }}
                >
                  Fetch Metadata &amp; Popularity
                </button>
              )}
              {effectivePerms.playlists > 0 &&
                playlists.some((p) => !p.is_smart && p.id !== contextMenu.playlistId) && (
                <div style={{ borderTop: '1px solid #e2e8f0', margin: '4px 0', paddingTop: 4 }}>
                  <div style={{ padding: '2px 14px', fontSize: 10.5, color: '#64748b', fontWeight: 700 }}>
                    Add to Playlist
                  </div>
                  <div style={{ maxHeight: 110, overflowY: 'auto' }}>
                    {playlists
                      .filter((p) => !p.is_smart && p.id !== contextMenu.playlistId)
                      .map((pl) => (
                        <button
                          key={pl.id}
                          type="button"
                          style={{
                            display: 'block',
                            width: '100%',
                            textAlign: 'left',
                            padding: '4px 14px 4px 22px',
                            border: 'none',
                            background: 'transparent',
                            cursor: 'pointer',
                            color: '#1e293b',
                            fontSize: 11.5,
                          }}
                          onClick={async () => {
                            const t = contextMenu.track!;
                            setContextMenu(null);
                            const addRes = await invokeRpc<{
                              ok: boolean;
                              duplicate?: boolean;
                              count?: number;
                            }>('playlists:addTrack', pl.id, t.id);
                            const updatedPls = await invokeRpc<PlaylistRow[]>('playlists:list');
                            setPlaylists(updatedPls);
                            if (nav.kind === 'playlist' && nav.id === pl.id) {
                              const nextTracks = await invokeRpc<TrackRow[]>('playlists:getTracks', pl.id);
                              setPlaylistTracks(nextTracks);
                            }
                            if (addRes?.duplicate) {
                              showToast(
                                `Note: "${t.title}" was already in "${pl.name}" — added again (${addRes.count ?? 2}×).`
                              );
                            } else {
                              showToast(`Added "${t.title}" to "${pl.name}".`);
                            }
                          }}
                        >
                          {pl.name}
                        </button>
                      ))}
                  </div>
                </div>
              )}
              {(contextMenu.kind === 'playlist_track' || contextMenu.kind === 'smart_track') && (
                <div style={{ borderTop: '1px solid #e2e8f0', margin: '4px 0' }} />
              )}
            </>
          )}

          {effectivePerms.playlists > 0 &&
            contextMenu.kind === 'playlist_track' &&
            contextMenu.track &&
            contextMenu.playlistId && (
            <button
              type="button"
              style={{
                display: 'block',
                width: '100%',
                textAlign: 'left',
                padding: '6px 14px',
                border: 'none',
                background: 'transparent',
                cursor: 'pointer',
                color: '#b91c1c',
                fontWeight: 600,
              }}
              onClick={async () => {
                const { playlistId, track } = contextMenu;
                setContextMenu(null);
                await invokeRpc('playlists:removeTrack', playlistId, track!.id);
                const trks = await invokeRpc<TrackRow[]>('playlists:getTracks', playlistId!);
                setPlaylistTracks(trks);
                const updatedPls = await invokeRpc<PlaylistRow[]>('playlists:list');
                setPlaylists(updatedPls);
                showToast(`Removed "${track!.title}" from playlist.`);
              }}
            >
              Remove from Playlist
            </button>
          )}

          {effectivePerms.playlists > 0 &&
            contextMenu.kind === 'smart_track' &&
            contextMenu.track &&
            contextMenu.playlistId && (
            <>
              <button
                type="button"
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '6px 14px',
                  border: 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                  color: '#1e293b',
                  fontWeight: 600,
                }}
                onClick={async () => {
                  const { playlistId, track } = contextMenu;
                  setContextMenu(null);
                  await invokeRpc('playlists:ignoreTrack', playlistId, track!.id);
                  const [nextEx, trks] = await Promise.all([
                    invokeRpc<{ track: TrackRow; scope: 'playlist' | 'global' }[]>(
                      'playlists:getExclusions',
                      playlistId!
                    ),
                    invokeRpc<TrackRow[]>('playlists:getTracks', playlistId!),
                  ]);
                  setSmartExclusions(nextEx);
                  setPlaylistTracks(trks);
                  showToast(`Ignored "${track!.title}" in this Smart Playlist.`);
                }}
              >
                Ignore Track in This Playlist
              </button>
              <button
                type="button"
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '6px 14px',
                  border: 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                  color: '#b91c1c',
                  fontWeight: 600,
                }}
                onClick={async () => {
                  const { playlistId, track } = contextMenu;
                  setContextMenu(null);
                  await invokeRpc('playlists:excludeTrackGlobally', track!.id);
                  const [nextEx, trks] = await Promise.all([
                    invokeRpc<{ track: TrackRow; scope: 'playlist' | 'global' }[]>(
                      'playlists:getExclusions',
                      playlistId!
                    ),
                    invokeRpc<TrackRow[]>('playlists:getTracks', playlistId!),
                  ]);
                  setSmartExclusions(nextEx);
                  setPlaylistTracks(trks);
                  showToast(`Excluded "${track!.title}" from all Smart Playlists.`);
                }}
              >
                Exclude Track from All Smart Playlists
              </button>
            </>
          )}

          {effectivePerms.playlists > 0 && contextMenu.kind === 'playlist' && contextMenu.playlist && (
            <>
              {effectivePerms.featEgenius > 0 && Boolean(contextMenu.playlist.egenius_seed_track_id) && (
                <button
                  type="button"
                  style={{
                    display: 'block',
                    width: '100%',
                    textAlign: 'left',
                    padding: '6px 14px',
                    border: 'none',
                    background: 'transparent',
                    cursor: 'pointer',
                    color: '#1d4ed8',
                    fontWeight: 600,
                  }}
                  onClick={async () => {
                    const pl = contextMenu.playlist!;
                    setContextMenu(null);
                    const res = await invokeRpc<{ playlistId: number; mix: { tracks: TrackRow[]; distinctArtists: number } }>(
                      'egenius:refreshPlaylist',
                      {
                        playlistId: pl.id,
                        limit: pl.limit_value === 50 ? 50 : 25,
                        mode: pl.egenius_mode || 'balanced',
                      }
                    );
                    setPlaylistTracks(res.mix.tracks);
                    await refreshAllData();
                    showToast(`Refreshed eGenius mix (${res.mix.distinctArtists} artists).`);
                  }}
                >
                  Refresh eGenius Mix
                </button>
              )}
              {effectivePerms.featEgenius > 0 && Boolean(contextMenu.playlist.ai_prompt) && (
                <button
                  type="button"
                  style={{
                    display: 'block',
                    width: '100%',
                    textAlign: 'left',
                    padding: '6px 14px',
                    border: 'none',
                    background: 'transparent',
                    cursor: 'pointer',
                    color: '#1d4ed8',
                    fontWeight: 600,
                  }}
                  onClick={async () => {
                    const pl = contextMenu.playlist!;
                    setContextMenu(null);
                    const nextTracks = await invokeRpc<TrackRow[]>('playlists:rerunAi', pl.id);
                    setPlaylistTracks(nextTracks);
                    await refreshAllData();
                    showToast(`AI generated a fresh mix for "${pl.name}" (${nextTracks.length} tracks).`);
                  }}
                >
                  Rerun AI (Generate New Mix)
                </button>
              )}
              {Boolean(contextMenu.playlist.is_smart) && (
                <>
                  <button
                    type="button"
                    style={{
                      display: 'block',
                      width: '100%',
                      textAlign: 'left',
                      padding: '6px 14px',
                      border: 'none',
                      background: 'transparent',
                      cursor: 'pointer',
                      color: '#0f172a',
                      fontWeight: 600,
                    }}
                    onClick={async () => {
                      const pl = contextMenu.playlist!;
                      setContextMenu(null);
                      const nextTracks = await invokeRpc<TrackRow[]>('playlists:regenerate', pl.id);
                      setPlaylistTracks(nextTracks);
                      await refreshAllData();
                      showToast(`Regenerated "${pl.name}" (${nextTracks.length} tracks).`);
                    }}
                  >
                    Regenerate Now
                  </button>
                  <button
                    type="button"
                    style={{
                      display: 'block',
                      width: '100%',
                      textAlign: 'left',
                      padding: '6px 14px',
                      border: 'none',
                      background: 'transparent',
                      cursor: 'pointer',
                      color: '#0f172a',
                    }}
                    onClick={() => {
                      const pl = contextMenu.playlist!;
                      setContextMenu(null);
                      setEditingPlaylist(pl);
                      setShowSmartModal(true);
                    }}
                  >
                    Edit Smart Rules...
                  </button>
                </>
              )}
              <button
                type="button"
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '6px 14px',
                  border: 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                  color: '#b91c1c',
                  fontWeight: 600,
                }}
                onClick={async () => {
                  const pl = contextMenu.playlist!;
                  setContextMenu(null);
                  await invokeRpc('playlists:delete', pl.id);
                  await refreshAllData();
                  setNav({ kind: 'music' });
                  showToast(`Deleted playlist "${pl.name}".`);
                }}
              >
                Delete Playlist
              </button>
            </>
          )}

          {contextMenu.kind === 'device_item' && contextMenu.deviceUuid && contextMenu.devicePath && (
            <button
              type="button"
              style={{
                display: 'block',
                width: '100%',
                textAlign: 'left',
                padding: '6px 14px',
                border: 'none',
                background: 'transparent',
                cursor: 'pointer',
                color: '#b91c1c',
                fontWeight: 600,
              }}
              onClick={async () => {
                const { deviceUuid, devicePath, storageId, title } = contextMenu;
                setContextMenu(null);
                const updatedCatalog = await invokeRpc<DeviceCatalog>(
                  'devices:removeItem',
                  deviceUuid,
                  devicePath,
                  storageId
                );
                setDeviceCatalogs((prev) => ({ ...prev, [deviceUuid!]: updatedCatalog }));
                showToast(`Removed "${title || devicePath}" from device (master library untouched).`);
              }}
            >
              Remove from Device
            </button>
          )}

          {contextMenu.kind === 'uac_header' && (
            <>
              <button
                type="button"
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '6px 14px',
                  border: 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                  color: '#0f172a',
                  fontWeight: 600,
                }}
                onClick={() => {
                  setContextMenu(null);
                  if (!nav.kind.startsWith('uac_')) setNav({ kind: 'uac_all_users' });
                  setUacModalTrigger({ kind: 'new_role', nonce: Date.now() });
                }}
              >
                Create New Role...
              </button>
              <button
                type="button"
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '6px 14px',
                  border: 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                  color: '#0f172a',
                  fontWeight: 600,
                }}
                onClick={() => {
                  setContextMenu(null);
                  if (!nav.kind.startsWith('uac_')) setNav({ kind: 'uac_all_users' });
                  setUacModalTrigger({ kind: 'new_user', nonce: Date.now() });
                }}
              >
                Create New User...
              </button>
              <button
                type="button"
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '6px 14px',
                  border: 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                  color: '#1d4ed8',
                  fontWeight: 600,
                }}
                onClick={() => {
                  setContextMenu(null);
                  setNav({ kind: 'uac_approvals' });
                }}
              >
                Open Pending Approvals Queue
              </button>
            </>
          )}

          {contextMenu.kind === 'uac_role' && contextMenu.uacRole && (
            <>
              <button
                type="button"
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '6px 14px',
                  border: 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                  color: '#0f172a',
                  fontWeight: 600,
                }}
                onClick={() => {
                  const role = contextMenu.uacRole!;
                  setContextMenu(null);
                  setNav({ kind: 'uac_role', roleId: role.id });
                }}
              >
                Open Role Policy
              </button>
              <button
                type="button"
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '6px 14px',
                  border: 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                  color: '#0f172a',
                }}
                onClick={() => {
                  setContextMenu(null);
                  if (!nav.kind.startsWith('uac_')) setNav({ kind: 'uac_all_users' });
                  setUacModalTrigger({ kind: 'new_role', nonce: Date.now() });
                }}
              >
                Create New Role...
              </button>
              {!contextMenu.uacRole.isSystem && (
                <button
                  type="button"
                  style={{
                    display: 'block',
                    width: '100%',
                    textAlign: 'left',
                    padding: '6px 14px',
                    border: 'none',
                    background: 'transparent',
                    cursor: 'pointer',
                    color: '#b91c1c',
                    fontWeight: 600,
                  }}
                  onClick={async () => {
                    const role = contextMenu.uacRole!;
                    setContextMenu(null);
                    await invokeRpc('uac:deleteRole', role.id);
                    await refreshUacState();
                    if (nav.kind === 'uac_role' && nav.roleId === role.id) {
                      setNav({ kind: 'uac_all_users' });
                    }
                    showToast(`Deleted role "${role.name}".`);
                  }}
                >
                  Delete Role
                </button>
              )}
            </>
          )}

          {contextMenu.kind === 'uac_user' && contextMenu.uacUser && (
            <>
              <button
                type="button"
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '6px 14px',
                  border: 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                  color: '#0f172a',
                  fontWeight: 600,
                }}
                onClick={() => {
                  const u = contextMenu.uacUser!;
                  setContextMenu(null);
                  setNav({ kind: 'uac_all_users' });
                  setUacModalTrigger({ kind: 'inspect_user', userId: u.id, nonce: Date.now() });
                }}
              >
                Inspect Effective Access
              </button>
              <button
                type="button"
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '6px 14px',
                  border: 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                  color: '#0f172a',
                }}
                onClick={async () => {
                  const u = contextMenu.uacUser!;
                  const nextStatus = u.status === 'active' ? 'suspended' : 'active';
                  setContextMenu(null);
                  try {
                    await invokeRpc('uac:updateUser', u.id, { status: nextStatus });
                    await refreshUacState();
                    showToast(`@${u.username} is now ${nextStatus}.`);
                  } catch (err) {
                    showToast(err instanceof Error ? err.message : String(err));
                  }
                }}
              >
                {contextMenu.uacUser.status === 'active' ? 'Suspend User' : 'Activate User'}
              </button>
              <button
                type="button"
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '6px 14px',
                  border: 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                  color: '#1d4ed8',
                }}
                onClick={() => {
                  const u = contextMenu.uacUser!;
                  setContextMenu(null);
                  if (!nav.kind.startsWith('uac_')) setNav({ kind: 'uac_all_users' });
                  setUacModalTrigger({ kind: 'reset_code', userId: u.id, nonce: Date.now() });
                }}
              >
                Generate Password Reset Code...
              </button>
              {contextMenu.uacUser.id !== callerMe.user?.id && (
                <button
                  type="button"
                  style={{
                    display: 'block',
                    width: '100%',
                    textAlign: 'left',
                    padding: '6px 14px',
                    border: 'none',
                    background: 'transparent',
                    cursor: 'pointer',
                    color: '#b91c1c',
                    fontWeight: 600,
                  }}
                  onClick={async () => {
                    const u = contextMenu.uacUser!;
                    setContextMenu(null);
                    try {
                      await invokeRpc('uac:deleteUser', u.id);
                      await refreshUacState();
                      showToast(`Deleted user "@${u.username}".`);
                    } catch (err) {
                      showToast(err instanceof Error ? err.message : String(err));
                    }
                  }}
                >
                  Delete User
                </button>
              )}
            </>
          )}

          {contextMenu.kind === 'uac_role_member' &&
            contextMenu.uacUser &&
            contextMenu.uacRoleId && (
              <>
                <button
                  type="button"
                  style={{
                    display: 'block',
                    width: '100%',
                    textAlign: 'left',
                    padding: '6px 14px',
                    border: 'none',
                    background: 'transparent',
                    cursor: 'pointer',
                    color: '#0f172a',
                    fontWeight: 600,
                  }}
                  onClick={() => {
                    const u = contextMenu.uacUser!;
                    setContextMenu(null);
                    setNav({ kind: 'uac_all_users' });
                    setUacModalTrigger({ kind: 'inspect_user', userId: u.id, nonce: Date.now() });
                  }}
                >
                  Inspect User
                </button>
                <button
                  type="button"
                  style={{
                    display: 'block',
                    width: '100%',
                    textAlign: 'left',
                    padding: '6px 14px',
                    border: 'none',
                    background: 'transparent',
                    cursor: 'pointer',
                    color: '#b91c1c',
                    fontWeight: 600,
                  }}
                  onClick={async () => {
                    const { uacUser, uacRoleId } = contextMenu;
                    setContextMenu(null);
                    try {
                      const nextIds = uacUser!.roles
                        .filter((r) => r.id !== uacRoleId)
                        .map((r) => r.id);
                      await invokeRpc('uac:setUserRoles', uacUser!.id, nextIds);
                      await refreshUacState();
                      showToast(`Removed @${uacUser!.username} from role.`);
                    } catch (err) {
                      showToast(err instanceof Error ? err.message : String(err));
                    }
                  }}
                >
                  Remove from Role
                </button>
              </>
            )}
        </div>
      )}

      {/* =====================================================================
          MEDIA DETAILS ("GET INFO") MODAL
          ===================================================================== */}
      {detailItem && detailItem.kind === 'track' && (
        <div className="aqua-modal-backdrop" onClick={() => setDetailItem(null)}>
          <div
            className="aqua-window"
            style={{ width: 520, maxWidth: '92vw' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="aqua-window-titlebar">
              <span>Track Details — {detailItem.track.title}</span>
              <button className="aqua-btn" onClick={() => setDetailItem(null)} style={{ padding: '1px 6px' }}>
                <X size={13} />
              </button>
            </div>
            <div style={{ padding: 16, display: 'grid', gridTemplateColumns: '130px 1fr', gap: '8px 12px', fontSize: 12 }}>
              <strong>Title:</strong>
              <span>{detailItem.track.title}</span>
              <strong>Artist:</strong>
              <span>{detailItem.track.artist}</span>
              <strong>Album:</strong>
              <span>{detailItem.track.album || '—'}</span>
              <strong>Genre / Year:</strong>
              <span>
                {detailItem.track.genre || '—'} {detailItem.track.year ? `(${detailItem.track.year})` : ''}
              </span>
              <strong>Track / Disc:</strong>
              <span>
                Track {detailItem.track.track_num || '—'} • Disc {detailItem.track.disc_num || 1}
              </span>
              <strong>Duration / Size:</strong>
              <span>
                {formatDuration(detailItem.track.duration)} • {formatBytes(detailItem.track.file_size)}
              </span>
              <strong>Audio Format:</strong>
              <span>
                {detailItem.track.format || '—'} • {detailItem.track.bitrate ? `${detailItem.track.bitrate} kbps` : '—'}
              </span>
              <strong>Plays / Rating:</strong>
              <span>
                {detailItem.track.play_count} user plays • Global{' '}
                {(
                  detailItem.track.combined_global_plays ??
                  detailItem.track.global_listen_count
                ).toLocaleString()}{' '}
                (LB {detailItem.track.global_listen_count} / LFM {detailItem.track.lastfm_plays || 0} / ADB{' '}
                {detailItem.track.audiodb_plays || 0}) • Rel {detailItem.track.artist_relative_popularity_score.toFixed(1)} •{' '}
                {(detailItem.track.artist_rarity_multiplier ?? 1.0).toFixed(2)}× • Final{' '}
                {(detailItem.track.discovery_score ?? 0).toFixed(1)} • {detailItem.track.local_star_rating}★{' '}
                {detailItem.track.is_loved === 1 ? '♥' : detailItem.track.is_loved === -1 ? '⊘ Disliked' : ''}
              </span>
              <strong>Cache Status:</strong>
              <span>
                {detailItem.track.local_cache_path
                  ? `Cached (${detailItem.track.local_cache_path})`
                  : detailItem.track.keep_cached
                    ? 'Queued for Local Cache'
                    : 'Streamed from Library Root'}
              </span>
              <strong>File Path:</strong>
              <span style={{ wordBreak: 'break-all', fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                {detailItem.track.remote_nfs_path}
              </span>
              {(() => {
                try {
                  const alts = JSON.parse(detailItem.track.alternate_paths || '[]');
                  if (!Array.isArray(alts) || alts.length === 0) return null;
                  return (
                    <>
                      <strong>Alternate Paths:</strong>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 3, fontFamily: 'var(--font-mono)', fontSize: 10.5, color: '#475569' }}>
                        {alts.map((alt: any, idx: number) => {
                          const p = typeof alt === 'string' ? alt : alt?.path;
                          const fmt = typeof alt === 'object' && alt?.format ? ` (${alt.format}${alt.bitrate ? ` · ${alt.bitrate}k` : ''})` : '';
                          return (
                            <span key={idx} style={{ wordBreak: 'break-all' }}>
                              {p}{fmt}
                            </span>
                          );
                        })}
                      </div>
                    </>
                  );
                } catch {
                  return null;
                }
              })()}
            </div>
            <div
              style={{
                padding: '10px 16px',
                borderTop: '1px solid #9da6b4',
                background: '#dfe4ec',
                display: 'flex',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <button
                className="aqua-btn"
                onClick={async () => {
                  const res = await invokeRpc<{ ok: boolean; error?: string }>(
                    'shell:showItemInFolder',
                    detailItem.track.local_cache_path || detailItem.track.remote_nfs_path
                  );
                  if (!res?.ok) {
                    showToast(res?.error || 'Could not locate file on host.');
                  }
                }}
              >
                Open File Location
              </button>
              <button className="aqua-btn primary" onClick={() => setDetailItem(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          EGENIUS "WHY THIS TRACK?" SCORE EXPLAINABILITY POPOVER
          ===================================================================== */}
      {explainPopover && (
        <div
          className="aqua-window"
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            top: Math.max(16, Math.min(explainPopover.y, window.innerHeight - 360)),
            left: Math.max(16, Math.min(explainPopover.x, window.innerWidth - 380)),
            width: 360,
            maxWidth: '94vw',
            zIndex: 9995,
          }}
        >
          <div className="aqua-window-titlebar">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <EGeniusAtomIcon size={13} /> Why This Track?
            </span>
            <button
              type="button"
              className="aqua-btn"
              style={{ padding: '1px 6px' }}
              onClick={() => setExplainPopover(null)}
            >
              <X size={12} />
            </button>
          </div>
          <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 11.5 }}>
            <div>
              <div style={{ fontWeight: 700, color: '#0f172a' }}>{explainPopover.track.title}</div>
              <div style={{ fontSize: 11, color: '#475569' }}>
                {explainPopover.track.artist} • {explainPopover.track.album}
              </div>
            </div>

            {explainPopover.loading ? (
              <div style={{ padding: 14, textAlign: 'center', color: '#475569' }}>
                Computing eGenius signal breakdown...
              </div>
            ) : explainPopover.explanation ? (
              <>
                <div style={{ fontSize: 10.5, color: '#334155', background: '#f8fafc', padding: '5px 8px', borderRadius: 4, border: '1px solid #cbd5e1' }}>
                  <strong>Seed:</strong> {explainPopover.explanation.seedTrack.title} (
                  {explainPopover.explanation.seedTrack.artist})
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span
                    style={{
                      fontSize: 10.5,
                      fontWeight: 700,
                      padding: '1px 7px',
                      borderRadius: 9,
                      background: '#dbeafe',
                      color: '#1e40af',
                    }}
                  >
                    Score {explainPopover.explanation.breakdown.compositeScore.toFixed(2)}
                  </span>
                  <span
                    style={{
                      fontSize: 10.5,
                      fontWeight: 700,
                      padding: '1px 7px',
                      borderRadius: 9,
                      background: '#dcfce7',
                      color: '#166534',
                    }}
                  >
                    {explainPopover.explanation.seedTrack.id === explainPopover.explanation.candidateTrack.id
                      ? 'Seed'
                      : explainPopover.explanation.breakdown.hopLevel === 1
                      ? 'Hop 1 Direct'
                      : explainPopover.explanation.breakdown.hopLevel === 2
                      ? 'Hop 2 Bridge'
                      : 'Local Match'}
                  </span>
                  <span
                    style={{
                      fontSize: 10.5,
                      fontWeight: 600,
                      padding: '1px 7px',
                      borderRadius: 9,
                      background: '#e2e8f0',
                      color: '#334155',
                    }}
                  >
                    {explainPopover.explanation.breakdown.variantType}
                  </span>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {(
                    [
                      ['Sonic', explainPopover.explanation.breakdown.contributions.sonic, '#2563eb'],
                      ['Genre', explainPopover.explanation.breakdown.contributions.genre, '#7c3aed'],
                      ['Scene', explainPopover.explanation.breakdown.contributions.scene, '#0284c7'],
                      ['Popularity/Rarity', explainPopover.explanation.breakdown.contributions.popularity, '#d97706'],
                      ['Era', explainPopover.explanation.breakdown.contributions.era, '#0d9488'],
                      ['User Taste', explainPopover.explanation.breakdown.contributions.taste, '#e11d48'],
                    ] as const
                  ).map(([lbl, rawVal, barColor]) => {
                    const pct = Math.max(0, Math.min(100, Math.round((rawVal || 0) * 100)));
                    return (
                      <div key={lbl}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, marginBottom: 2 }}>
                          <span style={{ fontWeight: 600, color: '#334155' }}>{lbl}</span>
                          <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, color: '#0f172a' }}>
                            {pct}%
                          </span>
                        </div>
                        <div
                          style={{
                            height: 6,
                            borderRadius: 4,
                            background: '#dce3ee',
                            border: '1px solid #b8c2d1',
                            overflow: 'hidden',
                          }}
                        >
                          <div
                            style={{
                              width: `${pct}%`,
                              height: '100%',
                              background: barColor,
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>

                {explainPopover.explanation.breakdown.reasons.length > 0 && (
                  <ul style={{ margin: '2px 0 0', paddingLeft: 16, fontSize: 10.5, color: '#334155', display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {explainPopover.explanation.breakdown.reasons.map((r, idx) => (
                      <li key={idx}>{r}</li>
                    ))}
                  </ul>
                )}
              </>
            ) : (
              <div style={{ padding: 10, color: '#b91c1c', fontSize: 11 }}>
                {explainPopover.error || 'No score breakdown available for this track.'}
              </div>
            )}
          </div>
        </div>
      )}

      {/* =====================================================================
          EGENIUS 4-TIER ENGINE STUDIO MODAL
          ===================================================================== */}
      {egeniusStudioModal && (
        <EGeniusStudioModal
          mode={egeniusStudioModal.mode}
          seedTrack={egeniusStudioModal.mode === 'create' ? egeniusStudioModal.seedTrack : undefined}
          playlist={egeniusStudioModal.mode === 'customize' ? egeniusStudioModal.playlist : undefined}
          libraryTracks={tracks}
          focusField={egeniusStudioModal.mode === 'customize' ? egeniusStudioModal.focusField : undefined}
          profiles={egeniusProfiles}
          onProfilesChanged={refreshEGeniusProfiles}
          onApply={async ({ profileId, profile, limit, mixMode }) => {
            if (egeniusStudioModal.mode === 'create') {
              const res = await invokeRpc<{
                playlistId: number;
                mix: { tracks: TrackRow[]; distinctArtists: number; elapsedMs: number };
              }>('egenius:createPlaylist', {
                trackId: egeniusStudioModal.seedTrack.id,
                limit,
                mode: mixMode,
                profileId,
                profile,
              });
              await refreshAllData();
              setNav({ kind: 'playlist', id: res.playlistId });
              setPlaylistTracks(res.mix.tracks);
              showToast(
                `eGenius built ${res.mix.tracks.length} tracks (${res.mix.distinctArtists} artists) in ${res.mix.elapsedMs}ms.`
              );
            } else {
              const pl = egeniusStudioModal.playlist;
              const res = await invokeRpc<{
                playlistId: number;
                mix: { tracks: TrackRow[]; distinctArtists: number };
              }>('egenius:refreshPlaylist', {
                playlistId: pl.id,
                limit,
                mode: mixMode,
                profileId,
                profile,
              });
              setPlaylistTracks(res.mix.tracks);
              await refreshAllData();
              showToast(
                `Updated "${pl.name}" engine (${res.mix.tracks.length} tracks, ${res.mix.distinctArtists} artists).`
              );
            }
          }}
          onClose={() => setEgeniusStudioModal(null)}
        />
      )}

      {showServerSetupModal && (
        <ServerSetupModal
          serverUrl={onboardingServerUrl}
          onClose={onboardingServerUrl ? () => setShowServerSetupModal(false) : undefined}
          onCompleted={() => {
            const remoteUrl =
              onboardingServerUrl ||
              normalizeServerUrl(settings?.dockerServerUrl) ||
              getConfiguredRemoteServerUrl();
            setShowServerSetupModal(false);
            setOnboardingServerUrl(undefined);
            resetSharedEventSource();
            if (remoteUrl && window.rtunesElectron) {
              void invokeRpc('sync:remoteDelta', remoteUrl).catch(() => {});
            }
            void refreshAllData();
          }}
        />
      )}

      {showPinUnlockModal && (
        <UnifiedAuthModal
          serverUrl={onboardingServerUrl}
          authInfo={activeAuthInfo}
          onAuthInfoChanged={(info, url) => {
            setActiveAuthInfo(info);
            if (url) setOnboardingServerUrl(url);
          }}
          onSwitchToSetup={(url) => {
            setShowPinUnlockModal(false);
            if (url) setOnboardingServerUrl(url);
            setShowServerSetupModal(true);
          }}
          onClose={() => setShowPinUnlockModal(false)}
          onUnlocked={() => {
            const remoteUrl =
              onboardingServerUrl ||
              normalizeServerUrl(settings?.dockerServerUrl) ||
              getConfiguredRemoteServerUrl();
            setShowPinUnlockModal(false);
            setOnboardingServerUrl(undefined);
            resetSharedEventSource();
            if (remoteUrl && window.rtunesElectron) {
              void invokeRpc('sync:remoteDelta', remoteUrl).catch(() => {});
            }
            void refreshAllData();
          }}
        />
      )}

      {showClientOnboardingModal && (
        <ClientOnboardingModal
          onDismiss={async () => {
            setShowClientOnboardingModal(false);
            await invokeRpc('settings:save', { hasCompletedOnboarding: true }).catch(() => {});
          }}
          onSelectLocal={async () => {
            const saved = await invokeRpc<AppSettings>('settings:save', {
              appMode: 'client',
              clientSource: 'local',
              hasCompletedOnboarding: true,
            });
            setSettings(saved);
            setShowClientOnboardingModal(false);
            setShowPreferences(true);
          }}
          onSelectRemote={async (url, info) => {
            const saved = await invokeRpc<AppSettings>('settings:save', {
              appMode: 'client',
              clientSource: 'remote',
              dockerServerUrl: url,
              hasCompletedOnboarding: true,
              authMode: info.authMode || 'standalone',
              authentikIssuerUrl: info.authentikIssuerUrl || settings?.authentikIssuerUrl || '',
              authentikClientId: info.authentikClientId || settings?.authentikClientId || 'retrotunes-desktop',
            });
            setSettings(saved);
            setActiveAuthInfo(info);
            setOnboardingServerUrl(url);
            setShowClientOnboardingModal(false);
            if (info.needsSetup) {
              setShowServerSetupModal(true);
              return;
            }
            if (info.authGateEnabled && info.authMode !== 'standalone' && !info.allowGuestRoadie) {
              setShowPinUnlockModal(true);
              return;
            }
            await invokeRpc('sync:remoteDelta', url).catch(() => {});
            await refreshAllData();
          }}
        />
      )}

      {/* =====================================================================
          INITIAL LIBRARY LOADING OVERLAY (STATIC DUAL-ARROW CIRCLE)
          ===================================================================== */}
      {initialLoading && (
        <div
          aria-busy="true"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9998,
            background: 'rgba(15, 23, 42, 0.30)',
            backdropFilter: 'blur(1px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            pointerEvents: 'all',
          }}
        >
          <div
            style={{
              width: 112,
              height: 112,
              borderRadius: '50%',
              background:
                'radial-gradient(circle at 50% 25%, rgba(255, 255, 255, 0.24) 0%, rgba(72, 78, 88, 0.56) 48%, rgba(28, 32, 38, 0.72) 100%)',
              border: '1.5px solid rgba(255, 255, 255, 0.38)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow:
                '0 14px 36px rgba(0, 0, 0, 0.42), inset 0 1.5px 1px rgba(255, 255, 255, 0.45), inset 0 -2px 6px rgba(0, 0, 0, 0.35)',
              position: 'relative',
              overflow: 'hidden',
            }}
          >
            {/* Classic Aqua top-half glass sheen */}
            <div
              style={{
                position: 'absolute',
                top: 3,
                left: 10,
                right: 10,
                height: '44%',
                borderRadius: '50% 50% 42% 42%',
                background:
                  'linear-gradient(180deg, rgba(255, 255, 255, 0.36) 0%, rgba(255, 255, 255, 0.04) 100%)',
                pointerEvents: 'none',
              }}
            />
            <svg
              width="66"
              height="66"
              viewBox="0 0 64 64"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              style={{
                filter: 'drop-shadow(0 2px 3px rgba(0, 0, 0, 0.55))',
                opacity: 0.88,
              }}
            >
              <defs>
                <linearGradient id="rtunesAquaArrowGrad" x1="0" y1="0" x2="0" y2="64" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#ffffff" stopOpacity="0.96" />
                  <stop offset="48%" stopColor="#e2e8f0" stopOpacity="0.88" />
                  <stop offset="100%" stopColor="#94a3b8" stopOpacity="0.82" />
                </linearGradient>
              </defs>
              {/* Top-left to top-right curved arrow */}
              <path
                d="M14.5 27.5C16.6 18.6 24.6 12 34.1 12C41.5 12 48 16 51.5 22L56.5 19.2L53.8 31.8L41.6 27.7L46.4 24.9C43.9 20.6 39.3 17.8 34.1 17.8C27.2 17.8 21.4 22.7 19.9 29.3L14.5 27.5Z"
                fill="url(#rtunesAquaArrowGrad)"
                stroke="rgba(255,255,255,0.55)"
                strokeWidth="0.9"
                strokeLinejoin="round"
              />
              {/* Bottom-right to bottom-left curved arrow */}
              <path
                d="M49.5 36.5C47.4 45.4 39.4 52 29.9 52C22.5 52 16 48 12.5 42L7.5 44.8L10.2 32.2L22.4 36.3L17.6 39.1C20.1 43.4 24.7 46.2 29.9 46.2C36.8 46.2 42.6 41.3 44.1 34.7L49.5 36.5Z"
                fill="url(#rtunesAquaArrowGrad)"
                stroke="rgba(255,255,255,0.55)"
                strokeWidth="0.9"
                strokeLinejoin="round"
              />
            </svg>
          </div>
        </div>
      )}
    </div>
  );
};
