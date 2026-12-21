import React from 'react';
import {
  Music,
  Film,
  Tv,
  Video,
  BookOpen,
  Headphones,
  Image,
  HardDrive,
  ShoppingBag,
  Upload,
  Settings,
  Download,
  Disc,
  Shield,
  ShieldCheck,
  Users,
  Sparkles,
  Usb,
  Layers,
} from 'lucide-react';
import { invokeRpc } from '../../bridge';
import { EGeniusAtomIcon } from '../ExplainTrackPopover';
import type {
  AppSettings,
  ArrQueueItem,
  AudiobookRow,
  BookRow,
  CacheStats,
  CallerMeResponse,
  DeviceCatalog,
  DeviceCatalogCategory,
  DeviceInfo,
  PhotoRow,
  PlaylistRow,
  RolePermissions,
  RoleRecord,
  TrackRow,
  UserRecord,
  VideoRow,
} from '../../types';

export type NavSelection =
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

export interface SidebarProps {
  settings: AppSettings | null;
  effectivePerms: RolePermissions;
  devices: DeviceInfo[];
  nav: NavSelection;
  setNav: (nav: NavSelection) => void;
  libraryAvailabilityFilter: 'all' | 'cached';
  setLibraryAvailabilityFilter: (filter: 'all' | 'cached') => void;
  tracks: TrackRow[];
  movieCount: number;
  groupedTvShows: Array<{ showName: string }>;
  musicVideoCount: number;
  audiobooks: AudiobookRow[];
  books: BookRow[];
  photos: PhotoRow[];
  expandedLocalCache: boolean;
  setExpandedLocalCache: React.Dispatch<React.SetStateAction<boolean>>;
  cacheStats: CacheStats | null;
  videos: VideoRow[];
  pendingApprovalCount: number;
  arrQueue: ArrQueueItem[];
  expandedDevices: Record<string, boolean>;
  setExpandedDevices: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  deviceCatalogs: Record<string, DeviceCatalog>;
  setDeviceCatalogs: React.Dispatch<React.SetStateAction<Record<string, DeviceCatalog>>>;
  refreshAllData: (q?: string) => Promise<void>;
  setNewPlaylistName: (name: string) => void;
  setNewPlaylistMediaType: (t: 'music' | 'video' | 'mixed') => void;
  setShowNewPlaylistModal: (show: boolean) => void;
  setEditingPlaylist: (pl: PlaylistRow | null) => void;
  isServerContext: boolean;
  isStandaloneAuthMode: boolean;
  currentTrack: TrackRow | null;
  getArtworkUrl: (coverArtPath?: string | null) => string | null;
  dragOverDeviceUuid: string | null;
  setDragOverDeviceUuid: (uuid: string | null) => void;
  handleDropOnDevice: (dev: DeviceInfo, e: React.DragEvent) => void;
  setContextMenu: (menu: any) => void;
  setShowAddDeviceWizard: (show: boolean) => void;
  setShowUploadWizard: (show: boolean) => void;
  canViewRbac: boolean;
  canEditRbac: boolean;
  callerMe: CallerMeResponse;
  uacRoles: RoleRecord[];
  uacUsers: UserRecord[];
  dragOverUacRoleId: number | null;
  setDragOverUacRoleId: (id: number | null) => void;
  handleDropUserOnRole: (role: RoleRecord, e: React.DragEvent) => void;
  setUacModalTrigger: (trigger: any) => void;
  playlists: PlaylistRow[];
  dragOverPlaylistId: number | null;
  setDragOverPlaylistId: (id: number | null) => void;
  handleDropOnPlaylist: (pl: PlaylistRow, e: React.DragEvent) => void;
  handleCreatePlaylist?: () => void;
  setShowSmartModal: (show: boolean) => void;
  setShowAiPlaylistModal: (show: boolean) => void;
  setEgeniusStudioModal: (modal: any) => void;
  isRemoteClientMode: boolean;
  isRemoteSession: boolean;
  openServerAuthModal: () => void;
  setShowPreferences: (show: boolean) => void;
  setPrefsInitialTab: (tab: 'general' | 'genreMap') => void;
  setShowDiagnostics: (show: boolean) => void;
}

/**
 * Memoized left Source Sidebar listing libraries, Local Cache, rTunes Store,
 * connected portable devices (ePod / MTP / UMS), playlists, and Access Control roles.
 * @calledBy src/App.tsx
 * @calls invokeRpc
 */
export const Sidebar = React.memo<SidebarProps>(({
  settings,
  effectivePerms,
  devices,
  nav,
  setNav,
  libraryAvailabilityFilter,
  setLibraryAvailabilityFilter,
  tracks,
  movieCount,
  groupedTvShows,
  musicVideoCount,
  audiobooks,
  books,
  photos,
  expandedLocalCache,
  setExpandedLocalCache,
  cacheStats,
  videos,
  pendingApprovalCount,
  arrQueue,
  expandedDevices,
  setExpandedDevices,
  deviceCatalogs,
  setDeviceCatalogs,
  refreshAllData,
  setNewPlaylistName,
  setNewPlaylistMediaType,
  setShowNewPlaylistModal,
  setEditingPlaylist,
  isServerContext,
  isStandaloneAuthMode,
  currentTrack,
  getArtworkUrl,
  dragOverDeviceUuid,
  setDragOverDeviceUuid,
  handleDropOnDevice,
  setContextMenu,
  setShowAddDeviceWizard,
  setShowUploadWizard,
  canViewRbac,
  canEditRbac,
  callerMe,
  uacRoles,
  uacUsers,
  dragOverUacRoleId,
  setDragOverUacRoleId,
  handleDropUserOnRole,
  setUacModalTrigger,
  playlists,
  dragOverPlaylistId,
  setDragOverPlaylistId,
  handleDropOnPlaylist,
  handleCreatePlaylist,
  setShowSmartModal,
  setShowAiPlaylistModal,
  setEgeniusStudioModal,
  isRemoteClientMode,
  isRemoteSession,
  openServerAuthModal,
  setShowPreferences,
  setPrefsInitialTab,
  setShowDiagnostics,
}) => {
  return (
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
  );
});
Sidebar.displayName = 'Sidebar';