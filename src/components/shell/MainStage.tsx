import React from 'react';
import {
  Activity,
  Film,
  FolderSearch,
  Image,
  MoreHorizontal,
  Play,
  RefreshCw,
  Settings,
  Sparkles,
  Tv,
  Upload,
} from 'lucide-react';
import { invokeRpc, getMediaBaseUrl, appendAuthTokenParam } from '../../bridge';
import {
  CoverFlowStage,
  VirtualizedTrackTable,
  VirtualizedAlbumGrid,
  VirtualizedColumnPane,
  DEFAULT_EGENIUS_COLUMNS,
  DEFAULT_LIBRARY_COLUMNS,
  DEFAULT_PLAYLIST_COLUMNS,
  type TableColumnConfig,
} from '../VirtualizedMediaViews';
import { StorefrontView } from '../StorefrontView';
import { UacWorkspaceView, type UacViewSelection } from '../UacWorkspaceView';
import { DeviceSummaryView } from '../DeviceSummaryView';
import { DownloadsQueueView } from '../storefront/DownloadsQueue';
import { StoreApprovalsView } from '../StoreApprovalsView';
import { StoreConfiguratorView } from '../StoreConfiguratorView';
import type { NavSelection } from './Sidebar';
import type {
  AppSettings,
  ArrQueueItem,
  AudiobookRow,
  BookRow,
  CacheStats,
  CallerMeResponse,
  DeviceCatalog,
  DeviceCatalogCategory,
  DeviceCatalogItem,
  DeviceInfo,
  EGeniusProfileRecord,
  PendingApprovalsPayload,
  PhotoRow,
  PlaylistRow,
  RolePermissions,
  RoleRecord,
  TrackRow,
  UserRecord,
  VideoRow,
} from '../../types';

export interface MainStageProps {
  nav: NavSelection;
  setNav: (nav: NavSelection) => void;
  viewMode: 'coverflow' | 'list' | 'grid';
  setViewMode: (mode: 'coverflow' | 'list' | 'grid') => void;
  playlists: PlaylistRow[];
  playlistTracks: TrackRow[];
  playlistVideos: VideoRow[];
  tracks: TrackRow[];
  filteredTracks: TrackRow[];
  distinctAlbums: Array<{
    album: string;
    artist: string;
    year: number | null;
    coverArtPath: string | null;
    tracks: TrackRow[];
  }>;
  coverFlowIndex: number;
  setCoverFlowIndex: (idx: number) => void;
  genres: string[];
  artists: string[];
  albums: string[];
  selectedGenre: string;
  setSelectedGenre: (g: string) => void;
  selectedArtist: string;
  setSelectedArtist: (a: string) => void;
  selectedAlbum: string;
  setSelectedAlbum: (a: string) => void;
  sortCol: keyof TrackRow;
  setSortCol: (col: keyof TrackRow) => void;
  sortAsc: boolean;
  setSortAsc: (asc: boolean) => void;
  activeColumnProfileKind: 'library' | 'playlist' | 'egenius';
  visibleTrackColumns: TableColumnConfig[];
  tableColumns: TableColumnConfig[];
  toggleColumnVisibility: (colId: string) => void;
  showColumnPopover: boolean;
  setShowColumnPopover: React.Dispatch<React.SetStateAction<boolean>>;
  showEgeniusOverflowMenu: boolean;
  setShowEgeniusOverflowMenu: React.Dispatch<React.SetStateAction<boolean>>;
  egeniusProfiles: EGeniusProfileRecord[];
  setEgeniusStudioModal: (modal: any) => void;
  handleCreateEGeniusFromTrack: (track: TrackRow) => void;
  handleRefreshEGeniusPlaylist: (playlistId: number) => void;
  openExplainPopoverForTrack: (track: TrackRow, coords: { x: number; y: number }) => void;
  currentTrack: TrackRow | null;
  isPlaying: boolean;
  playTrack: (track: TrackRow) => void;
  selectedTrackIds: number[];
  setSelectedTrackIds: React.Dispatch<React.SetStateAction<number[]>>;
  openTrackContextMenu: (e: React.MouseEvent, track: TrackRow, playlist?: PlaylistRow) => void;
  getArtworkUrl: (coverArtPath?: string | null) => string | null;
  effectivePerms: RolePermissions;
  isRemoteClientMode: boolean;
  mediaPort: number;
  settings: AppSettings | null;
  videos: VideoRow[];
  groupedTvShows: Array<{
    showName: string;
    posterPath: string | null;
    year: number | null;
    seasons: Map<number, VideoRow[]>;
    allEpisodes: VideoRow[];
  }>;
  selectedTvShow: string | null;
  setSelectedTvShow: (s: string | null) => void;
  selectedTvSeason: number | 'All';
  setSelectedTvSeason: (s: number | 'All') => void;
  setActiveVideo: (v: VideoRow | null) => void;
  books: BookRow[];
  audiobooks: AudiobookRow[];
  photos: PhotoRow[];
  libraryAvailabilityFilter: 'all' | 'cached';
  setLibraryAvailabilityFilter: (f: 'all' | 'cached') => void;
  cacheStats: CacheStats | null;
  arrQueue: ArrQueueItem[];
  devices: DeviceInfo[];
  deviceCatalogs: Record<string, DeviceCatalog>;
  setDeviceCatalogs: React.Dispatch<React.SetStateAction<Record<string, DeviceCatalog>>>;
  handleSyncDevice: (dev: DeviceInfo) => void;
  handleEjectDevice: (dev: DeviceInfo) => void;
  setContextMenu: (menu: any) => void;
  setDetailItem: (item: any) => void;
  refreshAllData: (q?: string) => Promise<void>;
  showToast: (msg: string) => void;
  callerMe: CallerMeResponse;
  uacRoles: RoleRecord[];
  uacUsers: UserRecord[];
  pendingApprovals: PendingApprovalsPayload;
  canViewRbac: boolean;
  canEditRbac: boolean;
  refreshUacState: () => Promise<CallerMeResponse | null>;
  uacModalTrigger: any;
  setUacModalTrigger: (t: any) => void;
  setEditingPlaylist: (pl: PlaylistRow | null) => void;
  setShowSmartModal: (show: boolean) => void;
  setShowIgnoredModal: (show: boolean) => void;
  formatDuration: (secs: number) => string;
  formatBytes: (bytes: number) => string;
  initialLoading: boolean;
  audioRef?: React.RefObject<HTMLAudioElement | null>;
  searchQuery?: string;
  dragOverView?: 'tv' | 'movies' | null;
  setDragOverView?: (v: 'tv' | 'movies' | null) => void;
  setPlaylistTracks?: React.Dispatch<React.SetStateAction<TrackRow[]>>;
  setVideos?: React.Dispatch<React.SetStateAction<VideoRow[]>>;
  isDesktopRemoteClient?: boolean;
  setShowUploadWizard?: (show: boolean) => void;
  saveColumnConfig?: (cols: TableColumnConfig[]) => Promise<void>;
  toastBanner?: string | null;
  handleScanDirectoryQuick?: () => Promise<void>;
  handleDropOnLibraryView?: (target: 'tv' | 'movies', e: React.DragEvent) => void;
  smartExclusions?: number[];
  checkLocalCacheQuotaBeforePin?: (nextKeep: boolean) => boolean;
  syncingPopularity?: boolean;
  indexProgress?: any;
  setAudiobooks?: React.Dispatch<React.SetStateAction<AudiobookRow[]>>;
  isServerContext?: boolean;
  isRemoteSession?: boolean;
  setPlaybackSpeed?: (speed: number) => void;
  playbackSpeed?: number;
  setArrQueue?: React.Dispatch<React.SetStateAction<ArrQueueItem[]>>;
  setDevices?: React.Dispatch<React.SetStateAction<DeviceInfo[]>>;
  syncProgress?: any;
  setSettings?: (s: AppSettings) => void;
  setPendingApprovalCount?: (n: number) => void;
  handleSortHeader?: (col: keyof TrackRow) => void;
  trackTableRef?: React.RefObject<any>;
  playlistPositionMap?: Map<number, number>;
  selectedTrackIdSet?: Set<number>;
  handleSyncListenBrainzPopularity?: () => Promise<void>;
  setTracks?: React.Dispatch<React.SetStateAction<TrackRow[]>>;
  reorderPlaylistTrack?: (fromIdx: number, toIdx: number) => Promise<void>;
  setCacheStats?: (s: CacheStats | null) => void;
  setShowPreferences?: (show: boolean) => void;
  setPrefsInitialTab?: (tab: 'general' | 'genreMap') => void;
  handleRemoveVideoFromPlaylist?: (playlistId: number, videoId: number) => Promise<void>;
  handleToggleTrackCache?: (track: TrackRow) => Promise<void>;
  handleRemoveTrackFromPlaylist?: (playlist: PlaylistRow, track: TrackRow) => Promise<void>;
  handleExplainTrack?: (track: TrackRow, anchor: { x: number; y: number }, playlist?: PlaylistRow) => void | Promise<void>;
  handleRateTrack?: (trackId: number, stars: number | null, loved?: number | boolean) => Promise<void>;
}

export const MainStage: React.FC<MainStageProps> = ({
  nav,
  setNav,
  viewMode,
  setViewMode,
  playlists,
  playlistTracks,
  playlistVideos,
  tracks,
  filteredTracks,
  distinctAlbums,
  coverFlowIndex,
  setCoverFlowIndex,
  genres,
  artists,
  albums,
  selectedGenre,
  setSelectedGenre,
  selectedArtist,
  setSelectedArtist,
  selectedAlbum,
  setSelectedAlbum,
  sortCol,
  setSortCol,
  sortAsc,
  setSortAsc,
  activeColumnProfileKind,
  visibleTrackColumns,
  tableColumns,
  toggleColumnVisibility,
  showColumnPopover,
  setShowColumnPopover,
  showEgeniusOverflowMenu,
  setShowEgeniusOverflowMenu,
  egeniusProfiles,
  setEgeniusStudioModal,
  handleCreateEGeniusFromTrack,
  handleRefreshEGeniusPlaylist,
  openExplainPopoverForTrack,
  currentTrack,
  isPlaying,
  playTrack,
  selectedTrackIds,
  setSelectedTrackIds,
  openTrackContextMenu,
  getArtworkUrl,
  effectivePerms,
  isRemoteClientMode,
  mediaPort,
  settings,
  videos,
  groupedTvShows,
  selectedTvShow,
  setSelectedTvShow,
  selectedTvSeason,
  setSelectedTvSeason,
  setActiveVideo,
  books,
  audiobooks,
  photos,
  libraryAvailabilityFilter,
  setLibraryAvailabilityFilter,
  cacheStats,
  arrQueue,
  devices,
  deviceCatalogs,
  setDeviceCatalogs,
  handleSyncDevice,
  handleEjectDevice,
  setContextMenu,
  setDetailItem,
  refreshAllData,
  showToast,
  callerMe,
  uacRoles,
  uacUsers,
  pendingApprovals,
  canViewRbac,
  canEditRbac,
  refreshUacState,
  uacModalTrigger,
  setUacModalTrigger,
  setEditingPlaylist,
  setShowSmartModal,
  setShowIgnoredModal,
  formatDuration,
  formatBytes,
  initialLoading,
  audioRef = { current: null },
  searchQuery = '',
  dragOverView = null,
  setDragOverView = () => {},
  setPlaylistTracks = () => {},
  setVideos = () => {},
  isDesktopRemoteClient = false,
  setShowUploadWizard = () => {},
  saveColumnConfig = async () => {},
  toastBanner = null,
  handleScanDirectoryQuick = async () => {},
  handleDropOnLibraryView = () => {},
  smartExclusions = [],
  checkLocalCacheQuotaBeforePin = () => true,
  syncingPopularity = false,
  indexProgress = null,
  setAudiobooks = () => {},
  isServerContext = false,
  isRemoteSession = false,
  setPlaybackSpeed = () => {},
  playbackSpeed = 1.0,
  setArrQueue = () => {},
  setDevices = () => {},
  syncProgress = null,
  setSettings = () => {},
  setPendingApprovalCount = () => {},
  handleSortHeader = () => {},
  trackTableRef = { current: null },
  playlistPositionMap = new Map(),
  selectedTrackIdSet = new Set(),
  handleSyncListenBrainzPopularity = async () => {},
  setTracks = () => {},
  reorderPlaylistTrack = async () => {},
  setCacheStats = () => {},
  setShowPreferences = () => {},
  setPrefsInitialTab = () => {},
  handleRemoveVideoFromPlaylist = async () => {},
  handleToggleTrackCache = async () => {},
  handleRemoveTrackFromPlaylist = async () => {},
  handleExplainTrack = () => {},
  handleRateTrack = async () => {},
}) => {
  return (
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
                      disabled={indexProgress?.running}
                    >
                      <RefreshCw size={12} />{' '}
                      {isDesktopRemoteClient
                        ? indexProgress?.running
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
                  onChangeIndex={(v) =>
                    setCoverFlowIndex(typeof v === 'function' ? v(coverFlowIndex) : v)
                  }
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
  );
};