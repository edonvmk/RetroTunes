import React from 'react';
import { Sparkles } from 'lucide-react';
import { invokeRpc } from '../../bridge';
import { EGeniusAtomIcon } from '../ExplainTrackPopover';
import type { NavSelection } from './Sidebar';
import type {
  AudiobookRow,
  BookRow,
  CallerMeResponse,
  DeviceCatalog,
  DeviceInfo,
  PhotoRow,
  PlaylistRow,
  RolePermissions,
  RoleRecord,
  TrackRow,
  UserRecord,
  VideoRow,
} from '../../types';

export interface ContextMenusProps {
  contextMenu: any;
  setContextMenu: (menu: any) => void;
  effectivePerms: RolePermissions;
  isRemoteClientMode: boolean;
  playTrack: (track: TrackRow) => void;
  setActiveVideo: (video: VideoRow | null) => void;
  openExplainPopoverForTrack: (track: TrackRow, coords: { x: number; y: number }) => void;
  handleToggleTrackLove: (track: TrackRow, value: -1 | 0 | 1) => void;
  handleCreateEGeniusFromTrack: (track: TrackRow) => void;
  setEgeniusStudioModal: (modal: any) => void;
  playlists: PlaylistRow[];
  setPlaylists: React.Dispatch<React.SetStateAction<PlaylistRow[]>>;
  playlistTracks: TrackRow[];
  setPlaylistTracks: React.Dispatch<React.SetStateAction<TrackRow[]>>;
  setSmartExclusions: React.Dispatch<React.SetStateAction<any[]>>;
  setDeviceCatalogs: React.Dispatch<React.SetStateAction<Record<string, DeviceCatalog>>>;
  handleExplainTrack: (...args: any[]) => void;
  handleRateTrack: (...args: any[]) => void;
  reorderPlaylistTrack: (...args: any[]) => void;
  checkLocalCacheQuotaBeforePin: (...args: any[]) => Promise<boolean>;
  devices: DeviceInfo[];
  nav: NavSelection;
  setNav: (nav: NavSelection) => void;
  refreshAllData: (q?: string) => Promise<void>;
  refreshPlaylistTracks: (playlistId: number) => Promise<void>;
  refreshUacState: () => Promise<CallerMeResponse | null>;
  showToast: (msg: string) => void;
  setDetailItem: (item: any) => void;
  setEditingPlaylist: (pl: PlaylistRow | null) => void;
  setShowSmartModal: (show: boolean) => void;
  handleDeletePlaylist: (playlistId: number) => void;
  handleSyncDevice: (dev: DeviceInfo) => void;
  handleEjectDevice: (dev: DeviceInfo) => void;
  handleDeleteDevice: (dev: DeviceInfo) => void;
  callerMe: CallerMeResponse;
  canEditRbac: boolean;
  uacRoles: RoleRecord[];
  setUacModalTrigger: (trigger: any) => void;
  onSelectTrack?: (track: TrackRow) => void;
  onSelectVideo?: (video: VideoRow) => void;
  onSelectBook?: (book: BookRow) => void;
  onSelectAudiobook?: (ab: AudiobookRow) => void;
  onSelectPhoto?: (photo: PhotoRow) => void;
  onSelectUacUser?: (user: UserRecord) => void;
}

export const ContextMenus: React.FC<ContextMenusProps> = ({
  contextMenu,
  setContextMenu,
  effectivePerms,
  isRemoteClientMode,
  playTrack,
  setActiveVideo,
  openExplainPopoverForTrack,
  handleToggleTrackLove,
  handleCreateEGeniusFromTrack,
  setEgeniusStudioModal,
  playlists,
  setPlaylists,
  playlistTracks,
  setPlaylistTracks,
  setSmartExclusions,
  setDeviceCatalogs,
  handleExplainTrack,
  handleRateTrack,
  reorderPlaylistTrack,
  checkLocalCacheQuotaBeforePin,
  devices,
  nav,
  setNav,
  refreshAllData,
  refreshPlaylistTracks,
  refreshUacState,
  showToast,
  setDetailItem,
  setEditingPlaylist,
  setShowSmartModal,
  handleDeletePlaylist,
  handleSyncDevice,
  handleEjectDevice,
  handleDeleteDevice,
  callerMe,
  canEditRbac,
  uacRoles,
  setUacModalTrigger,
}) => {
  if (!contextMenu) return null;

  return (
    <>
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
                        .filter((r: { id: number }) => r.id !== uacRoleId)
                        .map((r: { id: number }) => r.id);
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
    </>
  );
};