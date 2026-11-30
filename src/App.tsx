import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  List,
  Grid,
  Layers,
  Search,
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
  Terminal,
  Heart,
  FolderSearch,
  RefreshCw,
  Activity,
  Shield,
  ShieldCheck,
  Users,
  Clock,
  Disc,
  CheckCircle2,
  X,
  FileText,
  Upload,
  BookOpen,
  Headphones,
  Image,
  Video,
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
  IndexProgress,
  LogEntry,
  PendingApprovalsPayload,
  PhotoRow,
  PlaylistRow,
  RemoteAuthInfo,
  RolePermissions,
  RoleRecord,
  RuntimeModeInfo,
  SyncProgress,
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
  invokeRpc,
  postPlaybackSync,
  probeRemoteServerAuth,
  resetSharedEventSource,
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
  | { kind: 'downloads' }
  | { kind: 'device'; uuid: string; category?: DeviceCatalogCategory }
  | { kind: 'playlist'; id: number }
  | { kind: 'uac_role'; roleId: number }
  | { kind: 'uac_all_users' }
  | { kind: 'uac_approvals' };

export interface TableColumnConfig {
  id:
    | 'track_num'
    | 'cache'
    | 'title'
    | 'duration'
    | 'artist'
    | 'album'
    | 'genre'
    | 'year'
    | 'rating'
    | 'loved'
    | 'lb_plays'
    | 'lastfm_plays'
    | 'audiodb_plays'
    | 'combined_global_plays'
    | 'rel_score'
    | 'rarity_mult'
    | 'final_score'
    | 'play_count'
    | 'format';
  label: string;
  visible: boolean;
  width?: number;
  sortKey?: keyof TrackRow;
}

const DEFAULT_TABLE_COLUMNS: TableColumnConfig[] = [
  { id: 'track_num', label: '#', visible: true, width: 52, sortKey: 'track_num' },
  { id: 'cache', label: 'Cache', visible: true, width: 52 },
  { id: 'title', label: 'Name', visible: true, sortKey: 'title' },
  { id: 'duration', label: 'Time', visible: true, width: 58, sortKey: 'duration' },
  { id: 'artist', label: 'Artist', visible: true, sortKey: 'artist' },
  { id: 'album', label: 'Album', visible: true, sortKey: 'album' },
  { id: 'genre', label: 'Genre', visible: true, width: 95, sortKey: 'genre' },
  { id: 'year', label: 'Year', visible: false, width: 58, sortKey: 'year' },
  { id: 'rating', label: 'Rating', visible: true, width: 85, sortKey: 'local_star_rating' },
  { id: 'loved', label: '♥', visible: true, width: 46, sortKey: 'is_loved' },
  { id: 'lb_plays', label: 'LB Plays', visible: false, width: 82, sortKey: 'global_listen_count' },
  { id: 'lastfm_plays', label: 'LastFM Plays', visible: false, width: 92, sortKey: 'lastfm_plays' },
  { id: 'audiodb_plays', label: 'AudioDB Plays', visible: false, width: 96, sortKey: 'audiodb_plays' },
  { id: 'combined_global_plays', label: 'Global Plays', visible: true, width: 96, sortKey: 'combined_global_plays' },
  { id: 'rel_score', label: 'Rel. Score', visible: true, width: 82, sortKey: 'artist_relative_popularity_score' },
  { id: 'rarity_mult', label: 'Rarity Mult.', visible: true, width: 86, sortKey: 'artist_rarity_multiplier' },
  { id: 'final_score', label: 'Final Score', visible: true, width: 86, sortKey: 'discovery_score' },
  { id: 'play_count', label: 'User Plays', visible: false, width: 80, sortKey: 'play_count' },
  { id: 'format', label: 'Format', visible: true, width: 82, sortKey: 'bitrate' },
];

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
  const [draggedPlaylistIdx, setDraggedPlaylistIdx] = useState<number | null>(null);
  const [dragOverPlaylistIdx, setDragOverPlaylistIdx] = useState<number | null>(null);
  const [editingPlaylistPos, setEditingPlaylistPos] = useState<{ idx: number; value: string } | null>(null);

  const reorderPlaylistTrack = async (fromIdx: number, toIdx: number) => {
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
  };
  const [playlistVideos, setPlaylistVideos] = useState<VideoRow[]>([]);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [arrQueue, setArrQueue] = useState<ArrQueueItem[]>([]);

  // Column browser filters
  const [selectedGenre, setSelectedGenre] = useState<string>('All');
  const [selectedArtist, setSelectedArtist] = useState<string>('All');
  const [selectedAlbum, setSelectedAlbum] = useState<string>('All');
  const [coverFlowIndex, setCoverFlowIndex] = useState<number>(0);
  const [coverFlowRenderPos, setCoverFlowRenderPos] = useState<number>(0);
  const coverFlowRenderPosRef = useRef<number>(0);
  const coverFlowRafRef = useRef<number | null>(null);
  const coverFlowWheelAccumRef = useRef<number>(0);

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
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [showRemainingTime, setShowRemainingTime] = useState(false);
  const [volume, setVolume] = useState(0.85);
  const [isMuted, setIsMuted] = useState(false);
  const [lcdMode, setLcdMode] = useState<'info' | 'spectrum' | 'db_sync' | 'epod_sync'>('info');
  const [spectrumBars, setSpectrumBars] = useState<number[]>(new Array(28).fill(3));
  const [activeLyrics, setActiveLyrics] = useState<string | null>(null);
  const [showLyricsModal, setShowLyricsModal] = useState(false);
  const [activeVideo, setActiveVideo] = useState<VideoRow | null>(null);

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
  const [prefsInitialTab, setPrefsInitialTab] = useState<'paths' | 'genreMap'>('paths');
  const [showAbout, setShowAbout] = useState(false);
  const [showSmartModal, setShowSmartModal] = useState(false);
  const [showAiPlaylistModal, setShowAiPlaylistModal] = useState(false);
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
  const [hoveredTrackId, setHoveredTrackId] = useState<number | null>(null);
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
  const [initialLoading, setInitialLoading] = useState<boolean>(true);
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

  // Pagination & Configurable Columns + TV Show Selection
  const [visibleTrackLimit, setVisibleTrackLimit] = useState<number>(3000);
  const [tableColumns, setTableColumns] = useState<TableColumnConfig[]>(DEFAULT_TABLE_COLUMNS);
  const [showColumnPopover, setShowColumnPopover] = useState<boolean>(false);
  const [selectedTvShow, setSelectedTvShow] = useState<string | null>(null);
  const [selectedTvSeason, setSelectedTvSeason] = useState<number | 'All'>('All');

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

  const visibleTrackColumns = useMemo(
    () =>
      tableColumns.filter(
        (c) => c.visible && (effectivePerms.localCacheTier > 0 || c.id !== 'cache')
      ),
    [tableColumns, effectivePerms.localCacheTier]
  );

  const refreshUacState = async (cfgOverride?: AppSettings | null) => {
    const cfg = cfgOverride ?? settings;
    const inServerCtx =
      !window.rtunesElectron ||
      cfg?.appMode === 'desktop-server' ||
      cfg?.appMode === 'headless-server' ||
      (cfg?.appMode === 'client' && cfg?.clientSource === 'remote');
    if (!inServerCtx) {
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
      setUacRoles([]);
      setUacUsers([]);
      setPendingApprovals({ uploads: [], storeRequests: [] });
      setPendingApprovalCount(0);
      return;
    }
    try {
      const me = await invokeRpc<CallerMeResponse>('uac:getMe');
      setCallerMe(me);
      const canManage = me.isSuperAdmin || me.permissions.manageUac >= 1;
      const canModerate =
        canManage || me.permissions.approveUploads >= 1 || me.permissions.approveStore >= 1;
      if (canManage) {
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
    } catch {
      // Unauthenticated before setup/login completes
    }
  };

  // Initial load & IPC event subscriptions
  const refreshAllData = async (q = searchQuery) => {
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
      void refreshUacState(cfg);
      if (window.rtunesElectron && cfg.hasCompletedOnboarding === false && cfg.appMode === 'client') {
        setShowClientOnboardingModal(true);
      }
      if (cfg.tableColumnsJson) {
        try {
          const parsedCols = JSON.parse(cfg.tableColumnsJson) as TableColumnConfig[];
          if (Array.isArray(parsedCols) && parsedCols.length > 0) {
            const existingIds = new Set(parsedCols.map((c) => c.id));
            const missing = DEFAULT_TABLE_COLUMNS.filter((dc) => !existingIds.has(dc.id));
            setTableColumns([...parsedCols, ...missing]);
          }
        } catch {
          // ignore
        }
      }
      setAuthState(auth);
      setPlaylists(Array.isArray(pls) ? pls : []);
      setDevices(Array.isArray(devs) ? devs : []);
      setCacheStats(cStats);

      const [trks, vids, bks, abs, phs] = await Promise.all([
        invokeRpc<TrackRow[]>('tracks:search', q, 200000),
        invokeRpc<VideoRow[]>('videos:search', q),
        invokeRpc<BookRow[]>('books:list').catch(() => [] as BookRow[]),
        invokeRpc<AudiobookRow[]>('audiobooks:list').catch(() => [] as AudiobookRow[]),
        invokeRpc<PhotoRow[]>('photos:list').catch(() => [] as PhotoRow[]),
      ]);
      setTracks(trks);
      setVideos(vids);
      setBooks(bks);
      setAudiobooks(abs);
      setPhotos(phs);
    } finally {
      setInitialLoading(false);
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
      uac_role: p.manageUac > 0,
      uac_all_users: p.manageUac > 0,
      uac_approvals: p.manageUac > 0 || p.approveUploads > 0 || p.approveStore > 0,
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
    if (!window.rtunesElectron) {
      void probeRemoteServerAuth()
        .then((info) => {
          setActiveAuthInfo(info);
          if (info.needsSetup) {
            setShowServerSetupModal(true);
            setInitialLoading(false);
            return;
          }
          void refreshAllData('');
        })
        .catch(() => {
          void refreshAllData('');
        });
    } else {
      void refreshAllData('');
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
      void Promise.all([
        invokeRpc<TrackRow[]>('tracks:search', searchQuery, 200000).then(setTracks),
        invokeRpc<VideoRow[]>('videos:search', searchQuery).then(setVideos),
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
    const unsubBinaryProgress = subscribeEvent<{ running: boolean; stage: string; percent?: number }>(
      'transcoder:binaryProgress',
      (bp) => {
        if (bp.stage) {
          setToastBanner(bp.stage);
        }
      }
    );
    const unsubLibraryUpdated = subscribeEvent<{ current_rev?: number }>(
      'library:updated',
      () => {
        const remoteUrl = getConfiguredRemoteServerUrl();
        if (remoteUrl && window.rtunesElectron) {
          void invokeRpc('sync:remoteDelta', remoteUrl)
            .catch(() => {})
            .finally(() => {
              void refreshAllData();
            });
        } else {
          void refreshAllData();
        }
      }
    );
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

    const initialRemoteUrl = getConfiguredRemoteServerUrl();
    if (initialRemoteUrl && window.rtunesElectron) {
      void invokeRpc('sync:remoteDelta', initialRemoteUrl)
        .then(() => refreshAllData())
        .catch(() => {});
    }

    const handleAuthRequired = () => {
      if (!window.rtunesElectron) {
        void probeRemoteServerAuth()
          .then((info) => {
            setActiveAuthInfo(info);
            if (info.needsSetup) {
              setShowServerSetupModal(true);
            } else {
              setShowPinUnlockModal(true);
            }
          })
          .catch(() => {
            setShowPinUnlockModal(true);
          });
      }
    };
    window.addEventListener('rtunes:auth-required', handleAuthRequired);

    return () => {
      window.removeEventListener('rtunes:auth-required', handleAuthRequired);
      unsubOpenAbout();
      unsubOpenPrefs();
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

  // Dismiss context menu on outside click or Escape, and support Delete/Backspace in manual playlists
  useEffect(() => {
    const closeMenu = () => setContextMenu(null);
    const onKeyDown = async (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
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

  // Poll *arr live queue periodically
  useEffect(() => {
    const fetchQueue = async () => {
      try {
        const q = await invokeRpc<ArrQueueItem[]>('arr:queue');
        setArrQueue(q);
      } catch {
        // ignore
      }
    };
    void fetchQueue();
    const interval = setInterval(fetchQueue, 8000);
    return () => clearInterval(interval);
  }, []);

  // Search debounce via SQLite FTS5
  useEffect(() => {
    setVisibleTrackLimit(3000);
    const timer = setTimeout(async () => {
      const [trks, vids] = await Promise.all([
        invokeRpc<TrackRow[]>('tracks:search', searchQuery, 200000),
        invokeRpc<VideoRow[]>('videos:search', searchQuery),
      ]);
      setTracks(trks);
      setVideos(vids);
    }, 120);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    setVisibleTrackLimit(3000);
    if (selectedArtist !== 'All' && selectedAlbum !== 'All') {
      void invokeRpc('tracks:hydrateAlbum', selectedArtist, selectedAlbum).then(async () => {
        const refreshed = await invokeRpc<TrackRow[]>('tracks:search', searchQuery, 200000);
        setTracks(refreshed);
      });
    }
  }, [selectedArtist, selectedAlbum]);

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

  // Web Audio API Spectrum Visualizer Loop
  useEffect(() => {
    if (lcdMode !== 'spectrum' || !isPlaying) return;
    let rafId = 0;
    const updateSpectrum = () => {
      if (analyserRef.current) {
        const data = new Uint8Array(analyserRef.current.frequencyBinCount);
        analyserRef.current.getByteFrequencyData(data);
        const bars: number[] = [];
        const step = Math.max(1, Math.floor(data.length / 28));
        for (let i = 0; i < 28; i++) {
          const val = data[i * step] || 0;
          bars.push(Math.max(2, Math.round((val / 255) * 28)));
        }
        setSpectrumBars(bars);
      }
      rafId = requestAnimationFrame(updateSpectrum);
    };
    rafId = requestAnimationFrame(updateSpectrum);
    return () => cancelAnimationFrame(rafId);
  }, [lcdMode, isPlaying]);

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

  // On-demand hydration when user focuses an album in Cover Flow
  useEffect(() => {
    const activeAlbum = distinctAlbums[coverFlowIndex];
    if (activeAlbum && activeAlbum.tracks.some((t) => !t.metadata_loaded)) {
      const timer = setTimeout(async () => {
        await invokeRpc('tracks:hydrateAlbum', activeAlbum.artist, activeAlbum.album);
        const refreshed = await invokeRpc<TrackRow[]>('tracks:search', searchQuery, 200000);
        setTracks(refreshed);
      }, 180);
      return () => clearTimeout(timer);
    }
  }, [coverFlowIndex, distinctAlbums.length]);

  // Smoothly sweep Cover Flow 3D position toward target coverFlowIndex
  useEffect(() => {
    if (coverFlowRafRef.current !== null) {
      cancelAnimationFrame(coverFlowRafRef.current);
      coverFlowRafRef.current = null;
    }

    const current = coverFlowRenderPosRef.current;
    const target = coverFlowIndex;
    const rawDelta = target - current;

    if (Math.abs(rawDelta) < 0.002) {
      coverFlowRenderPosRef.current = target;
      setCoverFlowRenderPos(target);
      return;
    }

    // For large jumps (e.g., selecting a track far away or dragging the slider),
    // fast-forward the start of the sweep so it visibly glides through ~18 covers into the target.
    const startPos =
      Math.abs(rawDelta) > 20 ? target - Math.sign(rawDelta) * 18 : current;
    const travel = target - startPos;
    const durationMs = Math.min(540, Math.max(210, 175 + Math.abs(travel) * 20));
    const startTime = performance.now();

    const step = (now: number) => {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / durationMs);
      // Cubic ease-out for Apple-like decelerating sweep
      const eased = 1 - Math.pow(1 - t, 3);
      const nextPos = startPos + travel * eased;
      coverFlowRenderPosRef.current = nextPos;
      setCoverFlowRenderPos(nextPos);
      if (t < 1) {
        coverFlowRafRef.current = requestAnimationFrame(step);
      } else {
        coverFlowRenderPosRef.current = target;
        setCoverFlowRenderPos(target);
        coverFlowRafRef.current = null;
      }
    };

    coverFlowRafRef.current = requestAnimationFrame(step);
    return () => {
      if (coverFlowRafRef.current !== null) {
        cancelAnimationFrame(coverFlowRafRef.current);
        coverFlowRafRef.current = null;
      }
    };
  }, [coverFlowIndex]);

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
    let list = [...baseTrackList];
    if (viewMode === 'list') {
      if (selectedGenre !== 'All') list = list.filter((t) => t.genre === selectedGenre);
      if (selectedArtist !== 'All') list = list.filter((t) => t.artist === selectedArtist);
      if (selectedAlbum !== 'All') list = list.filter((t) => t.album === selectedAlbum);
    } else if (viewMode === 'coverflow' && distinctAlbums[coverFlowIndex]) {
      // Highlight or filter if desired; in Cover Flow, all tracks are shown or filtered by selected album
    }

    // Preserve playlist added/position order by default when viewing a playlist
    if (nav.kind === 'playlist' && sortCol === 'artist' && sortAsc) {
      return list;
    }

    if (nav.kind === 'playlist' && sortCol === 'track_num') {
      list.sort((a, b) => {
        const pa = playlistPositionMap.get(a.id) ?? 0;
        const pb = playlistPositionMap.get(b.id) ?? 0;
        return sortAsc ? pa - pb : pb - pa;
      });
      return list;
    }

    list.sort((a, b) => {
      const va = a[sortCol];
      const vb = b[sortCol];
      if (va === vb) return (a.track_num || 0) - (b.track_num || 0);
      if (va === null || va === undefined) return 1;
      if (vb === null || vb === undefined) return -1;
      const cmp =
        typeof va === 'number' && typeof vb === 'number'
          ? va - vb
          : String(va).localeCompare(String(vb), undefined, { numeric: true, sensitivity: 'base' });
      return sortAsc ? cmp : -cmp;
    });

    return list;
  }, [baseTrackList, nav.kind, viewMode, selectedGenre, selectedArtist, selectedAlbum, sortCol, sortAsc, playlistPositionMap]);

  const getArtworkUrl = (coverArtPath?: string | null) => {
    const base = getMediaBaseUrl(mediaPort);
    if (!coverArtPath || !base) return null;
    return appendAuthTokenParam(`${base}/artwork?path=${encodeURIComponent(coverArtPath)}`);
  };

  const openTrackContextMenu = (
    e: React.MouseEvent,
    track: TrackRow,
    playlist?: PlaylistRow
  ) => {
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
  };

  const jumpToLibraryTrack = (target: TrackRow) => {
    setNav({ kind: 'music' });
    setSearchQuery('');
    setSelectedGenre('All');
    setSelectedArtist('All');
    setSelectedAlbum('All');
    setSelectedTrackIds([target.id]);
    const idxInAll = tracks.findIndex((t) => t.id === target.id);
    if (idxInAll >= visibleTrackLimit) {
      setVisibleTrackLimit(idxInAll + 100);
    }
    const albumIdx = distinctAlbums.findIndex(
      (a) =>
        a.album.toLowerCase() === (target.album || '').toLowerCase() &&
        a.artist.toLowerCase() === (target.artist || '').toLowerCase()
    );
    if (albumIdx >= 0) {
      setCoverFlowIndex(albumIdx);
    }
    setTimeout(() => {
      const row = document.querySelector(`tr[data-track-id="${target.id}"]`);
      row?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 60);
  };

  const handleLcdArtistClick = (artistName: string) => {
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
  };

  // Dual-buffer next-track preloader helpers
  const buildTrackStreamUrl = (track: TrackRow, base: string) =>
    appendAuthTokenParam(
      `${base}/track?id=${track.id}${track.track_uid ? `&uid=${encodeURIComponent(track.track_uid)}` : ''}`
    );

  const resetPreloader = () => {
    preloadedTrackKeyRef.current = null;
    preloadedSrcUrlRef.current = null;
    if (preloadAudioRef.current) {
      preloadAudioRef.current.removeAttribute('src');
      preloadAudioRef.current.load();
    }
  };

  useEffect(() => {
    resetPreloader();
  }, [filteredTracks, mediaPort]);

  // Playback handlers
  const playTrack = async (track: TrackRow) => {
    setCurrentTrack(track);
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
    const base = getMediaBaseUrl(mediaPort);
    if (!audioRef.current || !base) return;

    const targetUrl = buildTrackStreamUrl(track, base);
    const srcUrl = preloadedSrcUrlRef.current === targetUrl ? preloadedSrcUrlRef.current : targetUrl;
    resetPreloader();
    audioRef.current.src = srcUrl;
    audioRef.current.volume = isMuted ? 0 : volume;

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
      const hydrated = await invokeRpc<TrackRow>('tracks:hydrate', track.id);
      if (hydrated) {
        setTracks((prev) => prev.map((t) => (t.id === hydrated.id ? hydrated : t)));
        setCurrentTrack(hydrated);
      }
      const lrc = await invokeRpc<string | null>('tracks:getLyrics', track.id);
      setActiveLyrics(lrc);
    } catch {
      setIsPlaying(false);
    }
  };

  const togglePlayPause = async () => {
    if (!currentTrack && filteredTracks.length > 0) {
      await playTrack(filteredTracks[0]);
      return;
    }
    if (!audioRef.current) return;
    if (isPlaying) {
      audioRef.current.pause();
      setIsPlaying(false);
    } else {
      await audioRef.current.play();
      setIsPlaying(true);
    }
  };

  const playNext = () => {
    if (!currentTrack || filteredTracks.length === 0) return;
    const idx = filteredTracks.findIndex((t) => t.id === currentTrack.id);
    const nextIdx = (idx + 1) % filteredTracks.length;
    void playTrack(filteredTracks[nextIdx]);
  };

  const playPrev = () => {
    if (!currentTrack || filteredTracks.length === 0) return;
    if (audioRef.current && audioRef.current.currentTime > 3) {
      audioRef.current.currentTime = 0;
      return;
    }
    const idx = filteredTracks.findIndex((t) => t.id === currentTrack.id);
    const prevIdx = (idx - 1 + filteredTracks.length) % filteredTracks.length;
    void playTrack(filteredTracks[prevIdx]);
  };

  const handleRateTrack = async (trackId: number, stars: number, isLoved?: boolean) => {
    const updated = await invokeRpc<TrackRow>('tracks:rate', trackId, stars, isLoved);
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
            loved: Boolean(updated.is_loved),
          },
        ]).catch(() => {});
      }
    }
  };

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

  const handleToggleTrackCache = async (track: TrackRow) => {
    const nextKeep = !track.keep_cached;
    if (!checkLocalCacheQuotaBeforePin(nextKeep)) return;
    await invokeRpc('cache:toggleTrack', track.id, nextKeep);
    const refreshed = await invokeRpc<TrackRow[]>('tracks:search', searchQuery, 200000);
    setTracks(refreshed);
  };

  const saveColumnConfig = async (nextCols: TableColumnConfig[]) => {
    setTableColumns(nextCols);
    const updated = await invokeRpc<AppSettings>('settings:save', {
      tableColumnsJson: JSON.stringify(nextCols),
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

  const handleSortHeader = (col: keyof TrackRow) => {
    if (sortCol === col) {
      setSortAsc(!sortAsc);
    } else {
      setSortCol(col);
      setSortAsc(true);
    }
  };

  // Summary stats for bottom metal bar
  const totalBytes = filteredTracks.reduce((acc, t) => acc + (t.file_size || 0), 0);
  const totalDurationSec = filteredTracks.reduce((acc, t) => acc + (t.duration || 0), 0);

  return (
    <div className="rtunes-app">
      {/* Hidden Native Audio Engine + Dual-Buffer Standby Preloader */}
      <audio
        ref={audioRef}
        crossOrigin="anonymous"
        onTimeUpdate={() => {
          const ct = audioRef.current?.currentTime || 0;
          const dur = audioRef.current?.duration || currentTrack?.duration || 0;
          setCurrentTime(ct);
          if (
            currentTrack &&
            hasRecordedPlayRef.current !== currentTrack.id &&
            ((dur > 0 && ct >= dur * 0.5) || ct >= 240)
          ) {
            hasRecordedPlayRef.current = currentTrack.id;
            void invokeRpc<TrackRow>('tracks:recordPlay', currentTrack.id).then((updated) => {
              if (updated) {
                setTracks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
                setCurrentTrack(updated);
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
          if (
            currentTrack &&
            filteredTracks.length > 1 &&
            dur > 0 &&
            (ct >= dur * 0.75 || dur - ct <= 15) &&
            preloadAudioRef.current
          ) {
            const idx = filteredTracks.findIndex((t) => t.id === currentTrack.id);
            const nextTrack = idx >= 0 ? filteredTracks[(idx + 1) % filteredTracks.length] : null;
            if (nextTrack && nextTrack.id !== currentTrack.id) {
              const nextKey = String(nextTrack.track_uid || nextTrack.id);
              const base = getMediaBaseUrl(mediaPort);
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
        onLoadedMetadata={() => setDuration(audioRef.current?.duration || currentTrack?.duration || 0)}
        onEnded={playNext}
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
      <header className="top-chrome">
        {/* Left: Transport & Volume */}
        <div className="transport-cluster no-drag">
          <div className="transport-buttons">
            <button className="metal-circle-btn" onClick={playPrev} title="Previous Track">
              <SkipBack size={13} fill="#2f353f" />
            </button>
            <button
              className="metal-circle-btn play-main"
              onClick={togglePlayPause}
              title={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? (
                <Pause size={16} fill="#2f353f" />
              ) : (
                <Play size={16} fill="#2f353f" style={{ marginLeft: 2 }} />
              )}
            </button>
            <button className="metal-circle-btn" onClick={playNext} title="Next Track">
              <SkipForward size={13} fill="#2f353f" />
            </button>
          </div>

          <div className="volume-control">
            <button
              style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, color: '#363d48' }}
              onClick={() => {
                const nextMute = !isMuted;
                setIsMuted(nextMute);
                if (audioRef.current) audioRef.current.volume = nextMute ? 0 : volume;
              }}
            >
              {isMuted || volume === 0 ? <VolumeX size={14} /> : <Volume2 size={14} />}
            </button>
            <input
              type="range"
              className="aqua-slider"
              min={0}
              max={1}
              step={0.01}
              value={isMuted ? 0 : volume}
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                setVolume(v);
                setIsMuted(false);
                if (audioRef.current) audioRef.current.volume = v;
              }}
            />
          </div>
        </div>

        {/* Center: Inset Green-Yellow Retro LCD Display */}
        <div
          className="lcd-panel no-drag"
          onContextMenu={(e) => {
            if (!currentTrack) return;
            const activePlaylist =
              nav.kind === 'playlist' ? playlists.find((p) => p.id === nav.id) : undefined;
            openTrackContextMenu(e, currentTrack, activePlaylist);
          }}
        >
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              marginRight: 8,
            }}
          >
            <div style={{ display: 'flex', gap: 2 }}>
              <button
                className="lcd-mode-btn"
                style={{
                  width: 'auto',
                  height: 15,
                  padding: '0 4px',
                  fontSize: 8.5,
                  fontWeight: 700,
                  marginRight: 0,
                  background: lcdMode === 'info' ? 'rgba(30,43,24,0.28)' : 'rgba(30,43,24,0.08)',
                }}
                onClick={() => setLcdMode('info')}
                title="Show Currently Playing"
              >
                PLAY
              </button>
              <button
                className="lcd-mode-btn"
                style={{
                  width: 'auto',
                  height: 15,
                  padding: '0 4px',
                  fontSize: 8.5,
                  fontWeight: 700,
                  marginRight: 0,
                  background: lcdMode === 'spectrum' ? 'rgba(30,43,24,0.28)' : 'rgba(30,43,24,0.08)',
                }}
                onClick={() => setLcdMode('spectrum')}
                title="Show Real-Time Audio Spectrum"
              >
                EQ
              </button>
            </div>
            <div style={{ display: 'flex', gap: 2 }}>
              <button
                className="lcd-mode-btn"
                style={{
                  width: 'auto',
                  height: 15,
                  padding: '0 4px',
                  fontSize: 8.5,
                  fontWeight: 700,
                  marginRight: 0,
                  background: lcdMode === 'db_sync' ? 'rgba(30,43,24,0.28)' : 'rgba(30,43,24,0.08)',
                }}
                onClick={() => setLcdMode('db_sync')}
                title="Show Database Indexing & Hydration Status"
              >
                {indexProgress.running ? 'DB●' : 'DB'}
              </button>
              <button
                className="lcd-mode-btn"
                style={{
                  width: 'auto',
                  height: 15,
                  padding: '0 4px',
                  fontSize: 8.5,
                  fontWeight: 700,
                  marginRight: 0,
                  background: lcdMode === 'epod_sync' ? 'rgba(30,43,24,0.28)' : 'rgba(30,43,24,0.08)',
                }}
                onClick={() => setLcdMode('epod_sync')}
                title="Show ePod Sync Status"
              >
                {syncProgress.running ? 'ePod●' : 'ePod'}
              </button>
            </div>
          </div>

          {lcdMode === 'db_sync' ? (
            <div className="lcd-content">
              <div className="lcd-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>
                  {indexProgress.running
                    ? indexProgress.phase === 'artists'
                      ? 'DB Sync — Step 1/3: Scanning Artists...'
                      : indexProgress.phase === 'albums'
                      ? 'DB Sync — Step 2/3: Building Album Directory...'
                      : 'DB Sync — Step 3/3: Indexing Songs...'
                    : `DB Sync Idle (${tracks.length.toLocaleString()} Songs • ${videos.length.toLocaleString()} Videos)`}
                </span>
                {indexProgress.running ? (
                  <button
                    className="aqua-btn"
                    style={{ padding: '0 6px', fontSize: 9.5, height: 16 }}
                    onClick={() => void invokeRpc('indexer:cancel')}
                  >
                    Stop
                  </button>
                ) : (
                  <button
                    className="aqua-btn"
                    style={{ padding: '0 6px', fontSize: 9.5, height: 16 }}
                    onClick={() => void invokeRpc('indexer:scan')}
                  >
                    Rescan
                  </button>
                )}
              </div>
              <div className="lcd-subtitle">
                {indexProgress.running
                  ? indexProgress.currentFile
                  : indexProgress.currentFile || 'Library SQLite + FTS5 index verified & up to date'}
              </div>
              <div className="lcd-scrubber-track" style={{ width: '90%' }}>
                <div
                  className="lcd-scrubber-fill"
                  style={{
                    width: `${
                      indexProgress.running
                        ? indexProgress.total > 0
                          ? Math.min(100, Math.round((indexProgress.processed / Math.max(1, indexProgress.total)) * 100))
                          : 50
                        : 100
                    }%`,
                  }}
                />
              </div>
            </div>
          ) : lcdMode === 'epod_sync' ? (
            <div className="lcd-content">
              <div className="lcd-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>
                  {syncProgress.running
                    ? `ePod Sync: ${syncProgress.stage} (${syncProgress.processed}/${syncProgress.total})`
                    : devices.length > 0
                    ? `ePod Ready: ${devices[0].name} (${syncProgress.stage || 'Idle'})`
                    : 'No ePod Connected'}
                </span>
                {syncProgress.running ? (
                  <button
                    className="aqua-btn"
                    style={{ padding: '0 6px', fontSize: 9.5, height: 16 }}
                    onClick={() => void invokeRpc('devices:cancelSync')}
                  >
                    Stop
                  </button>
                ) : devices.length > 0 ? (
                  <button
                    className="aqua-btn"
                    style={{ padding: '0 6px', fontSize: 9.5, height: 16 }}
                    onClick={() => void invokeRpc('devices:sync', devices[0].uuid)}
                  >
                    Sync Now
                  </button>
                ) : null}
              </div>
              <div className="lcd-subtitle">
                {syncProgress.running
                  ? syncProgress.currentFile
                  : syncProgress.currentFile ||
                    (devices.length > 0
                      ? `Mounted at ${devices[0].mount_path}`
                      : 'Connect your ePod or USB player to sync')}
              </div>
              <div className="lcd-scrubber-track" style={{ width: '90%' }}>
                <div
                  className="lcd-scrubber-fill"
                  style={{
                    width: `${
                      syncProgress.running && syncProgress.total > 0
                        ? Math.min(100, Math.round((syncProgress.processed / Math.max(1, syncProgress.total)) * 100))
                        : syncProgress.tracksSynced > 0 || syncProgress.videosSynced > 0
                        ? 100
                        : 0
                    }%`,
                  }}
                />
              </div>
            </div>
          ) : lcdMode === 'spectrum' && isPlaying ? (
            <div className="lcd-content">
              <div className="lcd-title" style={{ fontSize: 10 }}>
                {currentTrack ? `${currentTrack.artist} — ${currentTrack.title}` : 'Spectrum Analyzer'}
              </div>
              <div className="lcd-spectrum-bars">
                {spectrumBars.map((h, idx) => (
                  <div key={idx} className="lcd-spec-bar" style={{ height: `${h}px` }} />
                ))}
              </div>
            </div>
          ) : currentTrack ? (
            <div className="lcd-content">
              <div className="lcd-title">
                <span
                  onClick={() => jumpToLibraryTrack(currentTrack)}
                  title="Click to jump to this song in Library"
                  style={{ cursor: 'pointer' }}
                  onMouseEnter={(e) => (e.currentTarget.style.textDecoration = 'underline')}
                  onMouseLeave={(e) => (e.currentTarget.style.textDecoration = 'none')}
                >
                  {currentTrack.title}
                </span>
                <span
                  style={{
                    marginLeft: 8,
                    fontSize: 9,
                    padding: '0 4px',
                    borderRadius: 3,
                    background: currentTrack.local_cache_path ? '#365314' : '#4d5742',
                    color: '#ecfccb',
                  }}
                >
                  {currentTrack.local_cache_path ? 'SSD CACHED' : 'NFS MASTER'}
                </span>
              </div>
              <div className="lcd-subtitle">
                <span
                  onClick={() => handleLcdArtistClick(currentTrack.artist)}
                  title={
                    settings?.lcdArtistClickBehavior === 'filter'
                      ? `Filter library to ${currentTrack.artist}`
                      : `Jump to ${currentTrack.artist}'s first song in Library`
                  }
                  style={{ cursor: 'pointer' }}
                  onMouseEnter={(e) => (e.currentTarget.style.textDecoration = 'underline')}
                  onMouseLeave={(e) => (e.currentTarget.style.textDecoration = 'none')}
                >
                  {currentTrack.artist}
                </span>
                {' — '}
                <span>{currentTrack.album}</span>
              </div>
              <div className="lcd-scrubber-row">
                <span className="lcd-time">{formatDuration(currentTime)}</span>
                <div
                  className="lcd-scrubber-track"
                  onClick={(e) => {
                    if (!audioRef.current || !duration) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                    audioRef.current.currentTime = pct * duration;
                    setCurrentTime(pct * duration);
                  }}
                >
                  <div
                    className="lcd-scrubber-fill"
                    style={{
                      width: `${duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0}%`,
                    }}
                  />
                  <div
                    className="lcd-scrubber-diamond"
                    style={{
                      left: `${duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0}%`,
                    }}
                  />
                </div>
                <span
                  className="lcd-time"
                  onClick={() => setShowRemainingTime(!showRemainingTime)}
                  title="Click to toggle Remaining / Total Time"
                >
                  {showRemainingTime
                    ? `-${formatDuration(Math.max(0, duration - currentTime))}`
                    : formatDuration(duration)}
                </span>
              </div>
            </div>
          ) : (
            <div className="lcd-content">
              <div className="lcd-title" style={{ fontSize: 13, letterSpacing: 0.4 }}>
                RetroTunes
              </div>
              <div className="lcd-subtitle" style={{ marginBottom: 0 }}>
                {tracks.length.toLocaleString()} Songs • {distinctAlbums.length.toLocaleString()} Albums
              </div>
            </div>
          )}

          {activeLyrics && (
            <button
              className="lcd-mode-btn"
              style={{ marginLeft: 8, marginRight: 0, width: 'auto', padding: '0 6px', fontSize: 10, fontWeight: 700 }}
              onClick={() => setShowLyricsModal(true)}
              title="View Synchronized .LRC Karaoke Lyrics"
            >
              <FileText size={11} style={{ marginRight: 3 }} /> .LRC
            </button>
          )}
        </div>

        {/* Right: View Switcher, SSO Badge, Preferences, Diagnostics & Search */}
        <div className="top-right-controls no-drag">
          <div className="segmented-group" title="Switch Library View Mode">
            <button
              className={`segmented-btn ${viewMode === 'list' ? 'active' : ''}`}
              onClick={() => setViewMode('list')}
            >
              <List size={13} /> List
            </button>
            <button
              className={`segmented-btn ${viewMode === 'grid' ? 'active' : ''}`}
              onClick={() => setViewMode('grid')}
            >
              <Grid size={13} /> Grid
            </button>
            <button
              className={`segmented-btn ${viewMode === 'coverflow' ? 'active' : ''}`}
              onClick={() => setViewMode('coverflow')}
            >
              <Layers size={13} /> Cover Flow
            </button>
          </div>

          <button
            className="aqua-btn"
            onClick={() => setShowPreferences(true)}
            title="Open Aqua Preferences & API Connection Testers"
          >
            <Settings size={13} /> Prefs
          </button>

          <div className="aqua-pill-search">
            <Search size={12} color="#64748b" />
            <input
              placeholder="Search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button
                style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}
                onClick={() => setSearchQuery('')}
              >
                <X size={11} color="#64748b" />
              </button>
            )}
          </div>
        </div>
      </header>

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
                      className={`source-item ${nav.kind === 'music' ? 'selected' : ''}`}
                      onClick={() => setNav({ kind: 'music' })}
                    >
                      <div className="source-item-left">
                        <Music size={14} color={nav.kind === 'music' ? '#fff' : '#2563eb'} />
                        <span className="source-item-label">Music</span>
                      </div>
                      <span className="source-badge">{tracks.length}</span>
                    </div>
                  )}

                  {showMovies && (
                    <div
                      className={`source-item ${nav.kind === 'movies' ? 'selected' : ''}`}
                      onClick={() => setNav({ kind: 'movies' })}
                    >
                      <div className="source-item-left">
                        <Film size={14} color={nav.kind === 'movies' ? '#fff' : '#7c3aed'} />
                        <span className="source-item-label">Movies</span>
                      </div>
                      <span className="source-badge">{videos.filter((v) => v.type === 'movie').length}</span>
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
                      <span className="source-badge">
                        {videos.filter((v) => v.type === 'music_video').length}
                      </span>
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
                    <div
                      className={`source-item ${nav.kind === 'cache' ? 'selected' : ''}`}
                      onClick={() => setNav({ kind: 'cache' })}
                    >
                      <div className="source-item-left">
                        <HardDrive size={14} color={nav.kind === 'cache' ? '#fff' : '#d97706'} />
                        <span className="source-item-label">Local Cache</span>
                      </div>
                      <span className="source-badge">
                        {cacheStats ? `${cacheStats.audioCount + cacheStats.videoCount}` : 0}
                      </span>
                    </div>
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
                            <span className="source-item-label">Downloads</span>
                          </div>
                          {arrQueue.length > 0 && <span className="source-badge">{arrQueue.length}</span>}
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
              (effectivePerms.manageUac > 0 ||
                effectivePerms.approveUploads > 0 ||
                effectivePerms.approveStore > 0) && (
                <>
                  <div
                    className="source-section-header"
                    onContextMenu={(e) => {
                      if (effectivePerms.manageUac > 0) {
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
                    {effectivePerms.manageUac > 0 && (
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

                  {effectivePerms.manageUac > 0 &&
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
                            e.preventDefault();
                            setContextMenu({
                              x: e.clientX,
                              y: e.clientY,
                              kind: 'uac_role',
                              uacRole: role,
                            });
                          }}
                          onDragEnter={(e) => {
                            if (e.dataTransfer.types.includes('application/x-rtunes-uac-user')) {
                              e.preventDefault();
                              setDragOverUacRoleId(role.id);
                            }
                          }}
                          onDragOver={(e) => {
                            if (e.dataTransfer.types.includes('application/x-rtunes-uac-user')) {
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
                          onDrop={(e) => void handleDropUserOnRole(role, e)}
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

                  {effectivePerms.manageUac > 0 && (
                    <div
                      className={`source-item ${nav.kind === 'uac_all_users' ? 'selected' : ''}`}
                      onClick={() => setNav({ kind: 'uac_all_users' })}
                    >
                      <div className="source-item-left">
                        <Users size={14} color={nav.kind === 'uac_all_users' ? '#fff' : '#334155'} />
                        <span className="source-item-label">All Users</span>
                      </div>
                      <span className="source-badge">{uacUsers.length}</span>
                    </div>
                  )}

                  {(effectivePerms.manageUac > 0 ||
                    effectivePerms.approveUploads > 0 ||
                    effectivePerms.approveStore > 0) && (
                    <div
                      className={`source-item ${nav.kind === 'uac_approvals' ? 'selected' : ''}`}
                      onClick={() => setNav({ kind: 'uac_approvals' })}
                    >
                      <div className="source-item-left">
                        <Clock
                          size={14}
                          color={
                            nav.kind === 'uac_approvals'
                              ? '#fff'
                              : pendingApprovalCount > 0
                                ? '#d97706'
                                : '#475569'
                          }
                        />
                        <span className="source-item-label">Pending Approvals</span>
                      </div>
                      {pendingApprovalCount > 0 && (
                        <span
                          className="source-badge"
                          style={
                            nav.kind === 'uac_approvals'
                              ? undefined
                              : { background: '#fef3c7', color: '#92400e', fontWeight: 700 }
                          }
                        >
                          {pendingApprovalCount}
                        </span>
                      )}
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
          {(nav.kind === 'music' || nav.kind === 'playlist') && (
            <>
              {/* Action / Toolbar Strip */}
              <div
                style={{
                  height: 34,
                  minHeight: 34,
                  background: 'linear-gradient(180deg, #f3f6fa 0%, #dce2ec 100%)',
                  borderBottom: '1px solid #98a2b3',
                  padding: '0 14px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <strong>
                    {nav.kind === 'playlist'
                      ? playlists.find((p) => p.id === nav.id)?.name || 'Playlist'
                      : 'Music Library'}
                  </strong>
                  {nav.kind === 'playlist' &&
                    (() => {
                      const pl = playlists.find((p) => p.id === nav.id);
                      if (!pl) return null;
                      return (
                        <>
                          <span
                            style={{
                              fontSize: 10,
                              fontWeight: 700,
                              padding: '1px 6px',
                              borderRadius: 4,
                              background: pl.egenius_seed_track_id ? '#dbeafe' : '#e2e8f0',
                              color: pl.egenius_seed_track_id ? '#1d4ed8' : '#334155',
                              textTransform: 'uppercase',
                            }}
                          >
                            {pl.egenius_seed_track_id ? 'eGenius' : pl.is_smart ? 'Smart' : pl.media_type || 'music'}
                          </span>
                          {Boolean(pl.egenius_seed_track_id) && (
                            <>
                              <div style={{ display: 'inline-flex', gap: 3, alignItems: 'center' }}>
                                <button
                                  className={`aqua-btn ${(pl.limit_value ?? 25) === 25 ? 'primary' : ''}`}
                                  style={{ padding: '1px 7px', fontSize: 11 }}
                                  onClick={async () => {
                                    const res = await invokeRpc<{
                                      playlistId: number;
                                      mix: { tracks: TrackRow[]; distinctArtists: number };
                                    }>('egenius:refreshPlaylist', {
                                      playlistId: pl.id,
                                      limit: 25,
                                      mode: pl.egenius_mode || 'balanced',
                                    });
                                    setPlaylistTracks(res.mix.tracks);
                                    await refreshAllData();
                                    showToast(`eGenius updated to 25 tracks (${res.mix.distinctArtists} artists).`);
                                  }}
                                >
                                  25
                                </button>
                                <button
                                  className={`aqua-btn ${pl.limit_value === 50 ? 'primary' : ''}`}
                                  style={{ padding: '1px 7px', fontSize: 11 }}
                                  onClick={async () => {
                                    const res = await invokeRpc<{
                                      playlistId: number;
                                      mix: { tracks: TrackRow[]; distinctArtists: number };
                                    }>('egenius:refreshPlaylist', {
                                      playlistId: pl.id,
                                      limit: 50,
                                      mode: pl.egenius_mode || 'balanced',
                                    });
                                    setPlaylistTracks(res.mix.tracks);
                                    await refreshAllData();
                                    showToast(`eGenius updated to 50 tracks (${res.mix.distinctArtists} artists).`);
                                  }}
                                >
                                  50
                                </button>
                              </div>
                              <div style={{ display: 'inline-flex', gap: 3, alignItems: 'center' }}>
                                {(
                                  [
                                    { id: 'hits', label: 'Hits' },
                                    { id: 'balanced', label: 'Balanced' },
                                    { id: 'deep', label: 'Deep Cuts' },
                                  ] as const
                                ).map((m) => (
                                  <button
                                    key={m.id}
                                    className={`aqua-btn ${(pl.egenius_mode || 'balanced') === m.id ? 'primary' : ''}`}
                                    style={{ padding: '1px 7px', fontSize: 11 }}
                                    onClick={async () => {
                                      const res = await invokeRpc<{
                                        playlistId: number;
                                        mix: { tracks: TrackRow[]; distinctArtists: number };
                                      }>('egenius:refreshPlaylist', {
                                        playlistId: pl.id,
                                        limit: pl.limit_value === 50 ? 50 : 25,
                                        mode: m.id,
                                      });
                                      setPlaylistTracks(res.mix.tracks);
                                      await refreshAllData();
                                      showToast(`eGenius "${m.label}" mix (${res.mix.distinctArtists} artists).`);
                                    }}
                                  >
                                    {m.label}
                                  </button>
                                ))}
                              </div>
                              <div style={{ display: 'inline-flex', gap: 3, alignItems: 'center' }}>
                                {(
                                  [
                                    { label: 'Strict 0.80', threshold: 0.8 },
                                    { label: 'Scene 0.55', threshold: 0.55 },
                                    { label: 'Wide 0.35', threshold: 0.35 },
                                  ] as const
                                ).map((sc) => {
                                  const activeTh = pl.egenius_scene_threshold ?? 0.55;
                                  const isSel = Math.abs(activeTh - sc.threshold) < 0.05;
                                  return (
                                    <button
                                      key={sc.label}
                                      className={`aqua-btn ${isSel ? 'primary' : ''}`}
                                      style={{ padding: '1px 7px', fontSize: 11 }}
                                      onClick={async () => {
                                        const res = await invokeRpc<{
                                          playlistId: number;
                                          mix: { tracks: TrackRow[]; distinctArtists: number };
                                        }>('egenius:refreshPlaylist', {
                                          playlistId: pl.id,
                                          limit: pl.limit_value === 50 ? 50 : 25,
                                          mode: pl.egenius_mode || 'balanced',
                                          sceneThreshold: sc.threshold,
                                        });
                                        setPlaylistTracks(res.mix.tracks);
                                        await refreshAllData();
                                        showToast(`eGenius "${sc.label}" crossover (${res.mix.distinctArtists} artists).`);
                                      }}
                                    >
                                      {sc.label}
                                    </button>
                                  );
                                })}
                              </div>
                              {!(
                                (settings?.appMode === 'desktop-server' ||
                                  settings?.appMode === 'headless-server') &&
                                settings?.serverSidebarVisibility?.genreMap === false
                              ) &&
                                effectivePerms.featGenreMap > 0 && (
                                <button
                                  className="aqua-btn"
                                  style={{ padding: '1px 8px' }}
                                  onClick={() => {
                                    setPrefsInitialTab('genreMap');
                                    setShowPreferences(true);
                                  }}
                                >
                                  Genre Map
                                </button>
                              )}
                              <button
                                className="aqua-btn"
                                style={{ padding: '1px 8px', color: '#1d4ed8' }}
                                onClick={async () => {
                                  const res = await invokeRpc<{
                                    playlistId: number;
                                    mix: { tracks: TrackRow[]; distinctArtists: number };
                                  }>('egenius:refreshPlaylist', {
                                    playlistId: pl.id,
                                    limit: pl.limit_value === 50 ? 50 : 25,
                                    mode: pl.egenius_mode || 'balanced',
                                  });
                                  setPlaylistTracks(res.mix.tracks);
                                  await refreshAllData();
                                  showToast(`Refreshed eGenius mix (${res.mix.distinctArtists} artists).`);
                                }}
                              >
                                <RefreshCw size={11} /> Refresh Mix
                              </button>
                              <button
                                className="aqua-btn"
                                style={{ padding: '1px 8px' }}
                                onClick={async () => {
                                  await invokeRpc('egenius:convertToStandard', pl.id);
                                  await refreshAllData();
                                  showToast(`Saved "${pl.name}" as a Standard Playlist.`);
                                }}
                              >
                                Save as Standard Playlist
                              </button>
                            </>
                          )}
                          {!pl.is_smart && (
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
                                  pl.id,
                                  nextOrder.map((t) => t.id)
                                );
                                showToast(`Saved current order for "${pl.name}".`);
                              }}
                            >
                              Reset Order from Sort
                            </button>
                          )}
                          {Boolean(pl.is_smart) && (
                            <>
                              <button
                                className="aqua-btn"
                                style={{ padding: '1px 8px' }}
                                onClick={() => {
                                  setEditingPlaylist(pl);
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
                                  const nextTracks = await invokeRpc<TrackRow[]>('playlists:regenerate', pl.id);
                                  setPlaylistTracks(nextTracks);
                                  await refreshAllData();
                                  showToast(`Regenerated "${pl.name}" (${nextTracks.length} tracks).`);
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
                          {Boolean(pl.ai_prompt) && (
                            <button
                              className="aqua-btn"
                              style={{ padding: '1px 8px', color: '#1d4ed8' }}
                              title={`Rerun AI with prompt: "${pl.ai_prompt}"`}
                              onClick={async () => {
                                const nextTracks = await invokeRpc<TrackRow[]>('playlists:rerunAi', pl.id);
                                setPlaylistTracks(nextTracks);
                                await refreshAllData();
                                showToast(`AI generated a fresh mix for "${pl.name}" (${nextTracks.length} tracks).`);
                              }}
                            >
                              <Sparkles size={11} /> Rerun AI
                            </button>
                          )}
                          <button
                            className="aqua-btn"
                            style={{ padding: '1px 8px', color: '#b91c1c' }}
                            onClick={async () => {
                              await invokeRpc('playlists:delete', pl.id);
                              await refreshAllData();
                              setNav({ kind: 'music' });
                            }}
                          >
                            Delete Playlist
                          </button>
                        </>
                      );
                    })()}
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
                  <button
                    className="aqua-btn"
                    onClick={() => setShowColumnPopover(!showColumnPopover)}
                    title="Configure Table Columns & Order"
                  >
                    <Settings size={12} /> Columns
                  </button>
                  {showColumnPopover && (
                    <div
                      style={{
                        position: 'absolute',
                        top: 28,
                        left: 0,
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
                            onClick={() => void saveColumnConfig(DEFAULT_TABLE_COLUMNS)}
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

                  {effectivePerms.mediaUpload > 0 && (
                    <button className="aqua-btn" onClick={handleScanDirectoryQuick}>
                      <FolderSearch size={12} /> Import Music...
                    </button>
                  )}
                  {effectivePerms.rescanLibrary > 0 && (
                    <button
                      className="aqua-btn"
                      onClick={() => void invokeRpc('indexer:scan')}
                      disabled={indexProgress.running}
                    >
                      <RefreshCw size={12} /> Rescan Library
                    </button>
                  )}
                  {effectivePerms.libMusic >= 2 && (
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
                <div
                  className="coverflow-stage"
                  onWheel={(e) => {
                    if (distinctAlbums.length === 0) return;
                    const primaryDelta =
                      Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
                    if (Math.abs(primaryDelta) < 1) return;
                    coverFlowWheelAccumRef.current += primaryDelta;
                    const stepThreshold = 36;
                    if (Math.abs(coverFlowWheelAccumRef.current) >= stepThreshold) {
                      const steps = Math.trunc(coverFlowWheelAccumRef.current / stepThreshold);
                      coverFlowWheelAccumRef.current -= steps * stepThreshold;
                      setCoverFlowIndex((i) =>
                        Math.max(0, Math.min(distinctAlbums.length - 1, i + steps))
                      );
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowLeft') {
                      setCoverFlowIndex((i) => Math.max(0, i - 1));
                    } else if (e.key === 'ArrowRight') {
                      setCoverFlowIndex((i) => Math.min(distinctAlbums.length - 1, i + 1));
                    }
                  }}
                  tabIndex={0}
                >
                  {distinctAlbums.length === 0 ? (
                    <div
                      style={{
                        flex: 1,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: '#cbd5e1',
                        gap: 8,
                      }}
                    >
                      <Disc size={44} color="#60a5fa" />
                      <div style={{ fontWeight: 700, fontSize: 13 }}>
                        Cover Flow Ready — Library Currently Empty
                      </div>
                      <div style={{ fontSize: 11, color: '#94a3b8' }}>
                        Click "Scan Folder / Import Media..." or configure your NFS/SMB Music Root in Preferences to populate Cover Flow.
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="coverflow-3d-viewport">
                        {distinctAlbums.map((alb, idx) => {
                          const offset = idx - coverFlowRenderPos;
                          const absOffset = Math.abs(offset);
                          if (absOffset > 6.5) return null;
                          const clamped = Math.max(-1, Math.min(1, offset));
                          const translateX = offset * 56 + clamped * 52;
                          const translateZ =
                            55 - Math.min(1, absOffset) * 145 - Math.max(0, absOffset - 1) * 18;
                          const rotateY = -clamped * 58;
                          const zIndex = Math.round(30 - absOffset * 2);
                          const opacity = absOffset > 5 ? Math.max(0, 1 - (absOffset - 5) * 0.7) : 1;
                          const artUrl = getArtworkUrl(alb.coverArtPath);

                          return (
                            <div
                              key={`${alb.artist}-${alb.album}`}
                              className="coverflow-card"
                              style={{
                                transform: `translate3d(${translateX.toFixed(2)}px, 0, ${translateZ.toFixed(2)}px) rotateY(${rotateY.toFixed(2)}deg)`,
                                zIndex,
                                opacity,
                              }}
                              onClick={() => setCoverFlowIndex(idx)}
                              onDoubleClick={() => {
                                if (alb.tracks[0]) void playTrack(alb.tracks[0]);
                              }}
                            >
                              {artUrl ? (
                                <img src={artUrl} alt={alb.album} />
                              ) : (
                                <div
                                  className="cf-fallback"
                                  style={{
                                    background: 'linear-gradient(135deg, #1e3a8a 0%, #0f172a 100%)',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    padding: 10,
                                    textAlign: 'center',
                                    color: '#e2e8f0',
                                  }}
                                >
                                  <Disc size={36} color="#93c5fd" />
                                  <span style={{ fontSize: 10, fontWeight: 700, marginTop: 6 }}>
                                    {alb.album}
                                  </span>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      {distinctAlbums[coverFlowIndex] && (
                        <div className="coverflow-caption">
                          <div className="coverflow-caption-title">
                            {distinctAlbums[coverFlowIndex].album}
                          </div>
                          <div className="coverflow-caption-artist">
                            {distinctAlbums[coverFlowIndex].artist}
                          </div>
                        </div>
                      )}

                      <input
                        type="range"
                        className="aqua-slider coverflow-scrollbar"
                        min={0}
                        max={Math.max(0, distinctAlbums.length - 1)}
                        value={coverFlowIndex}
                        onChange={(e) => setCoverFlowIndex(Number(e.target.value))}
                      />
                    </>
                  )}
                </div>
              )}

              {/* Column Browser (when in List mode) */}
              {viewMode === 'list' && (
                <div className="column-browser">
                  <div className="column-pane">
                    <div className="column-pane-header">Genres ({genres.length - 1})</div>
                    <div className="column-pane-list">
                      {genres.map((g) => (
                        <div
                          key={g}
                          className={`column-pane-item ${selectedGenre === g ? 'selected' : ''}`}
                          onClick={() => {
                            setSelectedGenre(g);
                            setSelectedArtist('All');
                            setSelectedAlbum('All');
                          }}
                        >
                          {g === 'All' ? `All (${genres.length - 1} Genres)` : g}
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="column-pane">
                    <div className="column-pane-header">Artists ({artists.length - 1})</div>
                    <div className="column-pane-list">
                      {artists.map((a) => (
                        <div
                          key={a}
                          className={`column-pane-item ${selectedArtist === a ? 'selected' : ''}`}
                          onClick={() => {
                            setSelectedArtist(a);
                            setSelectedAlbum('All');
                          }}
                        >
                          {a === 'All' ? `All (${artists.length - 1} Artists)` : a}
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="column-pane">
                    <div className="column-pane-header">Albums ({albums.length - 1})</div>
                    <div className="column-pane-list">
                      {albums.map((alb) => (
                        <div
                          key={alb}
                          className={`column-pane-item ${selectedAlbum === alb ? 'selected' : ''}`}
                          onClick={() => setSelectedAlbum(alb)}
                        >
                          {alb === 'All' ? `All (${albums.length - 1} Albums)` : alb}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Album Grid View OR Striped rTunes Table */}
              {viewMode === 'grid' ? (
                <div
                  style={{
                    flex: 1,
                    overflowY: 'auto',
                    padding: 18,
                    background: '#1e2229',
                    color: '#f8fafc',
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
                    gap: 18,
                    alignContent: 'start',
                  }}
                >
                  {distinctAlbums.length === 0 ? (
                    <div style={{ gridColumn: '1 / -1', textAlign: 'center', padding: 48, color: '#94a3b8' }}>
                      No albums indexed yet. Use "Scan Folder / Import Media..." above to index your library.
                    </div>
                  ) : (
                    distinctAlbums.map((alb) => {
                      const artUrl = getArtworkUrl(alb.coverArtPath);
                      return (
                        <div
                          key={`${alb.artist}-${alb.album}`}
                          style={{ cursor: 'pointer', textAlign: 'center' }}
                          onClick={() => {
                            if (alb.tracks.some((t) => !t.metadata_loaded || !t.cover_art_path)) {
                              void invokeRpc('tracks:hydrateAlbum', alb.artist, alb.album);
                            }
                          }}
                          onDoubleClick={() => {
                            if (alb.tracks[0]) void playTrack(alb.tracks[0]);
                          }}
                        >
                          <div
                            style={{
                              width: '100%',
                              aspectRatio: '1/1',
                              background: '#0f172a',
                              borderRadius: 4,
                              boxShadow: '0 6px 14px rgba(0,0,0,0.55)',
                              overflow: 'hidden',
                              marginBottom: 6,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            {artUrl ? (
                              <img
                                src={artUrl}
                                alt={alb.album}
                                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                              />
                            ) : (
                              <Disc size={40} color="#64748b" />
                            )}
                          </div>
                          <div style={{ fontWeight: 700, fontSize: 11.5 }}>{alb.album}</div>
                          <div style={{ fontSize: 10.5, color: '#94a3b8' }}>{alb.artist}</div>
                        </div>
                      );
                    })
                  )}
                </div>
              ) : (
                <div className="rtunes-table-container">
                  <table className="rtunes-table">
                    <thead>
                      <tr>
                        {visibleTrackColumns.map((col) => (
                          <th
                            key={col.id}
                            style={col.width ? { width: col.width } : undefined}
                            className={col.sortKey && sortCol === col.sortKey ? 'sorted' : ''}
                            onClick={() => {
                              if (col.sortKey) handleSortHeader(col.sortKey);
                            }}
                            title={col.label}
                          >
                            {col.label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {filteredTracks.length === 0 ? (
                        <tr>
                          <td
                            colSpan={Math.max(1, visibleTrackColumns.length)}
                            style={{ textAlign: 'center', padding: 36, color: '#64748b' }}
                          >
                            No tracks in this view. Configure your NFS/SMB Music Root in Preferences or click{' '}
                            <strong>"Import Music..."</strong> above.
                          </td>
                        </tr>
                      ) : (
                        <>
                          {filteredTracks.slice(0, visibleTrackLimit).map((track, idx) => {
                            const isCurrent = currentTrack?.id === track.id;
                            const isSelectedRow = selectedTrackIds.includes(track.id);
                            const activePlaylist =
                              nav.kind === 'playlist'
                                ? playlists.find((p) => p.id === nav.id)
                                : undefined;
                            const visibleCols = visibleTrackColumns;
                            return (
                              <tr
                                key={nav.kind === 'playlist' ? `${track.id}-${idx}` : track.id}
                                data-track-id={track.id}
                                className={isCurrent || isSelectedRow ? 'active-row' : ''}
                                style={
                                  dragOverPlaylistIdx === idx &&
                                  nav.kind === 'playlist' &&
                                  !activePlaylist?.is_smart
                                    ? { boxShadow: 'inset 0 2px 0 #2563eb' }
                                    : undefined
                                }
                                draggable
                                onMouseEnter={() => setHoveredTrackId(track.id)}
                                onMouseLeave={() =>
                                  setHoveredTrackId((prev) => (prev === track.id ? null : prev))
                                }
                                onClick={(e) => {
                                  if (e.ctrlKey || e.metaKey) {
                                    setSelectedTrackIds((prev) =>
                                      prev.includes(track.id)
                                        ? prev.filter((id) => id !== track.id)
                                        : [...prev, track.id]
                                    );
                                  } else {
                                    setSelectedTrackIds([track.id]);
                                  }
                                }}
                                onContextMenu={(e) => openTrackContextMenu(e, track, activePlaylist)}
                                onDragStart={(e) => {
                                  if (nav.kind === 'playlist' && !activePlaylist?.is_smart) {
                                    setDraggedPlaylistIdx(idx);
                                  }
                                  const payload = JSON.stringify({ kind: 'track', id: track.id, title: track.title });
                                  e.dataTransfer.effectAllowed = 'copyMove';
                                  e.dataTransfer.setData('text/plain', String(track.id));
                                  e.dataTransfer.setData('application/x-rtunes-media', payload);
                                  e.dataTransfer.setData('application/json', payload);
                                }}
                                onDragEnter={(e) => {
                                  if (
                                    nav.kind === 'playlist' &&
                                    !activePlaylist?.is_smart &&
                                    draggedPlaylistIdx !== null
                                  ) {
                                    e.preventDefault();
                                  }
                                }}
                                onDragOver={(e) => {
                                  if (
                                    nav.kind === 'playlist' &&
                                    !activePlaylist?.is_smart &&
                                    draggedPlaylistIdx !== null
                                  ) {
                                    e.preventDefault();
                                    e.dataTransfer.dropEffect = 'move';
                                    if (dragOverPlaylistIdx !== idx) {
                                      setDragOverPlaylistIdx(idx);
                                    }
                                  }
                                }}
                                onDrop={(e) => {
                                  if (
                                    nav.kind === 'playlist' &&
                                    !activePlaylist?.is_smart &&
                                    draggedPlaylistIdx !== null
                                  ) {
                                    e.preventDefault();
                                    const from = draggedPlaylistIdx;
                                    setDraggedPlaylistIdx(null);
                                    setDragOverPlaylistIdx(null);
                                    void reorderPlaylistTrack(from, idx);
                                  }
                                }}
                                onDragEnd={() => {
                                  setDraggedPlaylistIdx(null);
                                  setDragOverPlaylistIdx(null);
                                }}
                                onDoubleClick={() => void playTrack(track)}
                              >
                                {visibleCols.map((col) => {
                                  switch (col.id) {
                                    case 'track_num': {
                                      const canEditPos =
                                        nav.kind === 'playlist' && !activePlaylist?.is_smart;
                                      const playlistPos = playlistPositionMap.get(track.id) ?? idx + 1;
                                      const playlistIdx = playlistPos - 1;
                                      const isEditingThis =
                                        canEditPos && editingPlaylistPos?.idx === playlistIdx;
                                      const commitPos = () => {
                                        if (!editingPlaylistPos) return;
                                        const parsed = Number(editingPlaylistPos.value);
                                        setEditingPlaylistPos(null);
                                        if (Number.isFinite(parsed)) {
                                          const targetIdx = Math.max(
                                            0,
                                            Math.min(playlistTracks.length - 1, Math.round(parsed) - 1)
                                          );
                                          void reorderPlaylistTrack(playlistIdx, targetIdx);
                                        }
                                      };
                                      return (
                                        <td
                                          key={col.id}
                                          title={canEditPos ? 'Click to edit playlist position' : undefined}
                                          style={{
                                            textAlign: 'right',
                                            color: isCurrent || isSelectedRow ? '#fff' : '#64748b',
                                            cursor: canEditPos ? 'pointer' : undefined,
                                          }}
                                          onClick={(e) => {
                                            if (!canEditPos) return;
                                            e.stopPropagation();
                                            setEditingPlaylistPos({ idx: playlistIdx, value: String(playlistPos) });
                                          }}
                                        >
                                          {isEditingThis ? (
                                            <input
                                              type="text"
                                              inputMode="numeric"
                                              autoFocus
                                              className="aqua-pos-input"
                                              value={editingPlaylistPos.value}
                                              onClick={(e) => e.stopPropagation()}
                                              onChange={(e) =>
                                                setEditingPlaylistPos({
                                                  idx: playlistIdx,
                                                  value: e.target.value.replace(/[^0-9]/g, ''),
                                                })
                                              }
                                              onBlur={commitPos}
                                              onKeyDown={(e) => {
                                                if (e.key === 'Enter') {
                                                  e.preventDefault();
                                                  commitPos();
                                                } else if (e.key === 'Escape') {
                                                  e.preventDefault();
                                                  setEditingPlaylistPos(null);
                                                }
                                              }}
                                            />
                                          ) : isCurrent && isPlaying ? (
                                            <span
                                              className="aqua-playing-speaker"
                                              title="Now Playing"
                                              style={{
                                                filter:
                                                  isCurrent || isSelectedRow
                                                    ? 'drop-shadow(0 1px 0 rgba(0,0,0,0.45))'
                                                    : 'drop-shadow(0 1px 0 rgba(255,255,255,0.8))',
                                              }}
                                            >
                                              <svg
                                                width="13"
                                                height="13"
                                                viewBox="0 0 16 16"
                                                fill="none"
                                                aria-label="Playing"
                                              >
                                                <path
                                                  d="M2.5 6.2H5.2L9.2 2.8V13.2L5.2 9.8H2.5V6.2Z"
                                                  fill={isCurrent || isSelectedRow ? '#ffffff' : '#334155'}
                                                />
                                                <path
                                                  d="M11.2 5.3C12 6.1 12.4 7 12.4 8C12.4 9 12 9.9 11.2 10.7"
                                                  stroke={isCurrent || isSelectedRow ? '#dbeafe' : '#2563eb'}
                                                  strokeWidth="1.5"
                                                  strokeLinecap="round"
                                                />
                                                <path
                                                  d="M13 3.6C14.3 4.8 14.9 6.3 14.9 8C14.9 9.7 14.3 11.2 13 12.4"
                                                  stroke={isCurrent || isSelectedRow ? '#dbeafe' : '#2563eb'}
                                                  strokeWidth="1.5"
                                                  strokeLinecap="round"
                                                />
                                              </svg>
                                            </span>
                                          ) : nav.kind === 'playlist' ? (
                                            playlistPos
                                          ) : (
                                            track.track_num || idx + 1
                                          )}
                                        </td>
                                      );
                                    }
                                    case 'cache':
                                      return (
                                        <td key={col.id} style={{ textAlign: 'center' }}>
                                          <input
                                            type="checkbox"
                                            checked={Boolean(track.keep_cached || track.local_cache_path)}
                                            onChange={() => void handleToggleTrackCache(track)}
                                            title="Keep Cached Locally on SSD for instant ePod sync"
                                          />
                                        </td>
                                      );
                                    case 'title':
                                      return (
                                        <td key={col.id} style={{ fontWeight: isCurrent ? 700 : 500 }}>
                                          <div
                                            style={{
                                              display: 'flex',
                                              alignItems: 'center',
                                              justifyContent: 'space-between',
                                              gap: 6,
                                            }}
                                          >
                                            <span
                                              style={{
                                                flex: 1,
                                                minWidth: 0,
                                                overflow: 'hidden',
                                                textOverflow: 'ellipsis',
                                                whiteSpace: 'nowrap',
                                              }}
                                            >
                                              {track.title}
                                            </span>
                                            {activePlaylist &&
                                              !activePlaylist.is_smart &&
                                              hoveredTrackId === track.id && (
                                                <button
                                                  type="button"
                                                  title="Remove from Playlist"
                                                  onClick={async (e) => {
                                                    e.stopPropagation();
                                                    await invokeRpc(
                                                      'playlists:removeTrack',
                                                      activePlaylist.id,
                                                      track.id
                                                    );
                                                    const trks = await invokeRpc<TrackRow[]>(
                                                      'playlists:getTracks',
                                                      activePlaylist.id
                                                    );
                                                    setPlaylistTracks(trks);
                                                    const updatedPls =
                                                      await invokeRpc<PlaylistRow[]>('playlists:list');
                                                    setPlaylists(updatedPls);
                                                    showToast(
                                                      `Removed "${track.title}" from "${activePlaylist.name}".`
                                                    );
                                                  }}
                                                  style={{
                                                    border: 'none',
                                                    background: 'rgba(239,68,68,0.12)',
                                                    color: isCurrent || isSelectedRow ? '#fff' : '#dc2626',
                                                    borderRadius: 4,
                                                    padding: '0 5px',
                                                    fontSize: 12,
                                                    fontWeight: 700,
                                                    cursor: 'pointer',
                                                    lineHeight: 1.3,
                                                    flexShrink: 0,
                                                  }}
                                                >
                                                  ×
                                                </button>
                                              )}
                                          </div>
                                        </td>
                                      );
                                    case 'duration':
                                      return (
                                        <td key={col.id} style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                                          {formatDuration(track.duration)}
                                        </td>
                                      );
                                    case 'artist':
                                      return <td key={col.id}>{track.artist}</td>;
                                    case 'album':
                                      return <td key={col.id}>{track.album}</td>;
                                    case 'genre':
                                      return <td key={col.id}>{track.genre}</td>;
                                    case 'year':
                                      return (
                                        <td key={col.id} style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                                          {track.year || '—'}
                                        </td>
                                      );
                                    case 'rating':
                                      return (
                                        <td key={col.id}>
                                          <div className="star-rating">
                                            {[1, 2, 3, 4, 5].map((star) => (
                                              <span
                                                key={star}
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  const nextVal = track.local_star_rating === star ? 0 : star;
                                                  void handleRateTrack(track.id, nextVal);
                                                }}
                                              >
                                                {star <= track.local_star_rating ? (
                                                  '★'
                                                ) : (
                                                  <span className="star-dot">•</span>
                                                )}
                                              </span>
                                            ))}
                                          </div>
                                        </td>
                                      );
                                    case 'loved':
                                      return (
                                        <td key={col.id} style={{ textAlign: 'center' }}>
                                          <span
                                            style={{
                                              cursor: 'pointer',
                                              color: track.is_loved
                                                ? isCurrent
                                                  ? '#fecdd3'
                                                  : '#e11d48'
                                                : '#94a3b8',
                                              fontSize: 13,
                                            }}
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              void handleRateTrack(
                                                track.id,
                                                track.local_star_rating,
                                                !track.is_loved
                                              );
                                            }}
                                            title="Toggle Loved & Push Feedback to ListenBrainz"
                                          >
                                            {track.is_loved ? '♥' : '♡'}
                                          </span>
                                        </td>
                                      );
                                    case 'lb_plays':
                                      return (
                                        <td key={col.id} style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                                          {(track.global_listen_count || 0).toLocaleString()}
                                        </td>
                                      );
                                    case 'lastfm_plays':
                                      return (
                                        <td key={col.id} style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                                          {(track.lastfm_plays || 0).toLocaleString()}
                                        </td>
                                      );
                                    case 'audiodb_plays':
                                      return (
                                        <td key={col.id} style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                                          {(track.audiodb_plays || 0).toLocaleString()}
                                        </td>
                                      );
                                    case 'combined_global_plays': {
                                      const gTotal =
                                        track.combined_global_plays ??
                                        (track.global_listen_count || 0) +
                                          (track.lastfm_plays || 0) +
                                          (track.audiodb_plays || 0);
                                      return (
                                        <td key={col.id}>
                                          <span
                                            style={{
                                              fontFamily: 'var(--font-mono)',
                                              fontSize: 10.5,
                                              fontWeight: 600,
                                              padding: '1px 6px',
                                              borderRadius: 9,
                                              background: isCurrent ? 'rgba(255,255,255,0.22)' : '#e0f2fe',
                                              color: isCurrent ? '#fff' : '#0369a1',
                                            }}
                                          >
                                            {gTotal.toLocaleString()}
                                          </span>
                                        </td>
                                      );
                                    }
                                    case 'rel_score':
                                      return (
                                        <td key={col.id}>
                                          <span
                                            style={{
                                              fontFamily: 'var(--font-mono)',
                                              fontSize: 10.5,
                                              fontWeight: 700,
                                              padding: '1px 5px',
                                              borderRadius: 4,
                                              background:
                                                track.artist_relative_popularity_score >= 65
                                                  ? isCurrent
                                                    ? 'rgba(255,255,255,0.25)'
                                                    : '#dcfce7'
                                                  : 'transparent',
                                              color:
                                                track.artist_relative_popularity_score >= 65 && !isCurrent
                                                  ? '#166534'
                                                  : 'inherit',
                                            }}
                                          >
                                            {track.artist_relative_popularity_score.toFixed(1)}
                                          </span>
                                        </td>
                                      );
                                    case 'rarity_mult':
                                      return (
                                        <td key={col.id} style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                                          {(track.artist_rarity_multiplier ?? 1.0).toFixed(2)}×
                                        </td>
                                      );
                                    case 'final_score':
                                      return (
                                        <td key={col.id} style={{ fontFamily: 'var(--font-mono)', fontSize: 11, fontWeight: 700 }}>
                                          {(track.discovery_score ?? 0).toFixed(1)}
                                        </td>
                                      );
                                    case 'play_count':
                                      return (
                                        <td key={col.id} style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                                          {track.play_count}
                                        </td>
                                      );
                                    case 'format':
                                      return (
                                        <td key={col.id} style={{ fontSize: 10.5 }}>
                                          {track.format} {track.bitrate ? `${track.bitrate}k` : ''}
                                        </td>
                                      );
                                    default:
                                      return <td key={col.id} />;
                                  }
                                })}
                              </tr>
                            );
                          })}
                          {filteredTracks.length > visibleTrackLimit && (
                            <tr>
                              <td
                                colSpan={Math.max(1, visibleTrackColumns.length)}
                                style={{
                                  textAlign: 'center',
                                  padding: '10px 14px',
                                  background: '#e2e8f0',
                                  borderTop: '1px solid #cbd5e1',
                                }}
                              >
                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                                  <span style={{ fontSize: 11.5, fontWeight: 600, color: '#334155' }}>
                                    Showing {visibleTrackLimit.toLocaleString()} of{' '}
                                    {filteredTracks.length.toLocaleString()} songs in view
                                  </span>
                                  <button
                                    className="aqua-btn primary"
                                    onClick={() => setVisibleTrackLimit((prev) => prev + 5000)}
                                  >
                                    Show +5,000 More Songs
                                  </button>
                                  <button
                                    className="aqua-btn"
                                    onClick={() => setVisibleTrackLimit(filteredTracks.length)}
                                  >
                                    Show All ({filteredTracks.length.toLocaleString()})
                                  </button>
                                </div>
                              </td>
                            </tr>
                          )}
                        </>
                      )}
                    </tbody>
                  </table>

                  {/* Mixed / Video Playlist Videos Section */}
                  {nav.kind === 'playlist' && playlistVideos.length > 0 && (
                    <div style={{ borderTop: '2px solid #94a3b8', background: '#f8fafc' }}>
                      <div
                        style={{
                          padding: '6px 12px',
                          background: 'linear-gradient(180deg, #e2e8f0 0%, #cbd5e1 100%)',
                          fontWeight: 700,
                          fontSize: 11.5,
                          color: '#1e293b',
                          borderBottom: '1px solid #94a3b8',
                        }}
                      >
                        Movies & TV Episodes in Playlist ({playlistVideos.length})
                      </div>
                      <table className="rtunes-table">
                        <thead>
                          <tr>
                            <th style={{ width: 65 }}>Play</th>
                            <th style={{ width: 75 }}>Type</th>
                            <th>Title</th>
                            <th style={{ width: 160 }}>Show / Year</th>
                            <th style={{ width: 90 }}>Duration</th>
                            <th style={{ width: 70 }}>Remove</th>
                          </tr>
                        </thead>
                        <tbody>
                          {playlistVideos.map((v) => (
                            <tr
                              key={`plv-${v.id}`}
                              onDoubleClick={async () => {
                                setActiveVideo(v);
                                await invokeRpc('videos:markWatched', v.id, true);
                              }}
                            >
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
                              <td style={{ textTransform: 'uppercase', fontSize: 10.5, fontWeight: 700 }}>
                                {v.type}
                              </td>
                              <td style={{ fontWeight: 600 }}>{v.title}</td>
                              <td>
                                {v.type === 'tv'
                                  ? `${v.show_name || ''} ${
                                      v.season === 0
                                        ? '(Special)'
                                        : v.season
                                        ? `S${String(v.season).padStart(2, '0')}E${String(v.episode || 1).padStart(2, '0')}`
                                        : ''
                                    }`
                                  : v.year || '—'}
                              </td>
                              <td style={{ fontFamily: 'var(--font-mono)' }}>{formatDuration(v.duration)}</td>
                              <td>
                                <button
                                  className="aqua-btn"
                                  style={{ padding: '1px 6px', color: '#b91c1c' }}
                                  onClick={async () => {
                                    await invokeRpc('playlists:removeVideo', nav.id, v.id);
                                    const updatedVids = await invokeRpc<VideoRow[]>('playlists:getVideos', nav.id);
                                    setPlaylistVideos(updatedVids);
                                    const updatedPls = await invokeRpc<PlaylistRow[]>('playlists:list');
                                    setPlaylists(updatedPls);
                                  }}
                                >
                                  ✕
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </>
          )}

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
                          <td style={{ fontFamily: 'var(--font-mono)' }}>
                            {formatDuration(ab.current_time_sec || 0)}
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
              searchQuery={searchQuery}
              onSelectView={(next) => setNav(next)}
              onRefreshData={() => refreshUacState()}
              externalTrigger={uacModalTrigger}
              onOpenContextMenu={(e, kind, user, roleId) => {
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
              approvalRequired={effectivePerms.storeRequest === 1}
              onSettingsUpdated={(updated) => setSettings(updated)}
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
              ? `DB Sync: ${indexProgress.processed.toLocaleString()}/${indexProgress.total.toLocaleString()}`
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
            setPrefsInitialTab('paths');
          }}
          onSaved={(updated) => {
            setSettings(updated);
            void refreshAllData();
          }}
          onAuthChanged={setAuthState}
          onOpenUac={() => {
            setShowPreferences(false);
            setPrefsInitialTab('paths');
            setNav({ kind: 'uac_all_users' });
          }}
          onProfileUpdated={() => {
            void refreshUacState();
          }}
          onSignedOut={() => {
            setShowPinUnlockModal(true);
            void refreshUacState();
          }}
          onOpenUpload={() => {
            setShowPreferences(false);
            setShowUploadWizard(true);
          }}
          onOpenDiagnostics={() => {
            setShowPreferences(false);
            setShowDiagnostics(true);
          }}
          onOpenAbout={() => {
            setShowPreferences(false);
            setShowAbout(true);
          }}
          onOpenNewPlaylist={() => {
            setShowPreferences(false);
            setNewPlaylistName('New Playlist');
            setNewPlaylistMediaType('mixed');
            setShowNewPlaylistModal(true);
          }}
          onOpenNewSmartPlaylist={() => {
            setShowPreferences(false);
            setEditingPlaylist(null);
            setShowSmartModal(true);
          }}
          onRescanLibrary={() => {
            void invokeRpc('indexer:scan');
            showToast('Library scan started in background.');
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
                      }>('egenius:createPlaylist', { trackId: t.id, limit: 25, mode: 'balanced' });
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
                {detailItem.track.is_loved ? '♥' : ''}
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

      {showServerSetupModal && (
        <ServerSetupModal
          serverUrl={onboardingServerUrl}
          onClose={onboardingServerUrl ? () => setShowServerSetupModal(false) : undefined}
          onCompleted={() => {
            setShowServerSetupModal(false);
            setOnboardingServerUrl(undefined);
            resetSharedEventSource();
            void refreshAllData();
          }}
        />
      )}

      {showPinUnlockModal && (
        <UnifiedAuthModal
          serverUrl={onboardingServerUrl}
          authInfo={activeAuthInfo}
          onClose={() => setShowPinUnlockModal(false)}
          onUnlocked={() => {
            setShowPinUnlockModal(false);
            setOnboardingServerUrl(undefined);
            resetSharedEventSource();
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
