import React from 'react';
import { X } from 'lucide-react';
import {
  invokeRpc,
  normalizeServerUrl,
  getConfiguredRemoteServerUrl,
  resetSharedEventSource,
} from '../../bridge';
import { PreferencesModal } from '../PreferencesModal';
import { SmartPlaylistModal } from '../SmartPlaylistModal';
import { AiPlaylistModal } from '../AiPlaylistModal';
import { EGeniusStudioModal } from '../EGeniusStudioModal';
import { AddDeviceWizardModal } from '../AddDeviceWizardModal';
import { UploadMediaWizardModal } from '../UploadMediaWizardModal';
import { DiagnosticsModal } from '../DiagnosticsModal';
import { AboutCreditsModal } from '../AboutCreditsModal';
import {
  UnifiedAuthModal,
  ServerSetupModal,
  ClientOnboardingModal,
} from '../OnboardingAuthModals';
import type { NavSelection } from './Sidebar';
import type {
  AppSettings,
  AuthState,
  CallerMeResponse,
  DeviceInfo,
  PlaylistRow,
  RemoteAuthInfo,
  RolePermissions,
  RuntimeModeInfo,
  TrackRow,
  VideoRow,
} from '../../types';

export interface ModalHostProps {
  showAbout: boolean;
  setShowAbout: (show: boolean) => void;
  showPreferences: boolean;
  setShowPreferences: (show: boolean) => void;
  prefsInitialTab: 'general' | 'genreMap';
  settings: AppSettings | null;
  setSettings: (s: AppSettings) => void;
  authState: AuthState;
  setAuthState: (a: AuthState) => void;
  effectivePerms: RolePermissions;
  isRemoteClientMode: boolean;
  refreshAllData: (q?: string) => Promise<void>;
  refreshUacState: (cfgOverride?: AppSettings | null) => Promise<CallerMeResponse | null>;
  showToast: (msg: string) => void;
  showSmartModal: boolean;
  setShowSmartModal: (show: boolean) => void;
  editingPlaylist: PlaylistRow | null;
  setEditingPlaylist: (pl: PlaylistRow | null) => void;
  setNav: (nav: NavSelection) => void;
  showAiPlaylistModal: boolean;
  setShowAiPlaylistModal: (show: boolean) => void;
  egeniusStudioModal: any;
  setEgeniusStudioModal: (modal: any) => void;
  tracks: TrackRow[];
  refreshEGeniusProfiles: () => Promise<void>;
  showAddDeviceWizard: boolean;
  setShowAddDeviceWizard: (show: boolean) => void;
  showUploadWizard: boolean;
  setShowUploadWizard: (show: boolean) => void;
  showDiagnostics: boolean;
  setShowDiagnostics: (show: boolean) => void;
  showPinUnlockModal: boolean;
  setShowPinUnlockModal: (show: boolean) => void;
  showServerSetupModal: boolean;
  setShowServerSetupModal: (show: boolean) => void;
  showClientOnboardingModal: boolean;
  setShowClientOnboardingModal: (show: boolean) => void;
  activeAuthInfo: RemoteAuthInfo | null;
  onboardingServerUrl: string | undefined;
  setOnboardingServerUrl: (url: string | undefined) => void;
  openServerAuthModal: (explicitUrl?: string, explicitInfo?: RemoteAuthInfo | null) => Promise<void>;
  detailItem: any;
  setDetailItem: (item: any) => void;
  showLyricsModal: boolean;
  setShowLyricsModal: (show: boolean) => void;
  activeLyrics: string | null;
  currentTrack: TrackRow | null;
  showNewPlaylistModal: boolean;
  setShowNewPlaylistModal: (show: boolean) => void;
  newPlaylistName: string;
  setNewPlaylistName: (name: string) => void;
  newPlaylistMediaType: 'music' | 'video' | 'mixed';
  setNewPlaylistMediaType: (t: 'music' | 'video' | 'mixed') => void;
  handleConfirmCreatePlaylist: () => Promise<void>;
  showIgnoredModal: boolean;
  setShowIgnoredModal: (show: boolean) => void;
  smartExclusions: any[];
  setSmartExclusions: React.Dispatch<React.SetStateAction<any[]>>;
  activeVideo: VideoRow | null;
  setActiveVideo: (v: VideoRow | null) => void;
  mediaPort: number;
  getArtworkUrl: (coverArtPath?: string | null) => string | null;
  formatDuration: (secs: number) => string;
  formatBytes: (bytes: number) => string;
  toastBanner: string | null;
  runtimeInfo?: RuntimeModeInfo | null;
  callerMe?: CallerMeResponse | null;
  isServerContext?: boolean;
  setPrefsInitialTab?: (tab: 'general' | 'genreMap') => void;
  applyLoadedTableColumns?: (s: AppSettings) => void;
  isDesktopRemoteClient?: boolean;
  setDevices?: React.Dispatch<React.SetStateAction<DeviceInfo[]>>;
  nav?: NavSelection;
  setPlaylistTracks?: React.Dispatch<React.SetStateAction<TrackRow[]>>;
  egeniusProfiles?: any[];
  setActiveAuthInfo?: (info: RemoteAuthInfo | null) => void;
  initialLoading?: boolean;
}

export const ModalHost: React.FC<ModalHostProps> = ({
  showAbout,
  setShowAbout,
  showPreferences,
  setShowPreferences,
  prefsInitialTab,
  settings,
  setSettings,
  authState,
  setAuthState,
  effectivePerms,
  isRemoteClientMode,
  refreshAllData,
  refreshUacState,
  showToast,
  showSmartModal,
  setShowSmartModal,
  editingPlaylist,
  setEditingPlaylist,
  setNav,
  showAiPlaylistModal,
  setShowAiPlaylistModal,
  egeniusStudioModal,
  setEgeniusStudioModal,
  tracks,
  refreshEGeniusProfiles,
  showAddDeviceWizard,
  setShowAddDeviceWizard,
  showUploadWizard,
  setShowUploadWizard,
  showDiagnostics,
  setShowDiagnostics,
  showPinUnlockModal,
  setShowPinUnlockModal,
  showServerSetupModal,
  setShowServerSetupModal,
  showClientOnboardingModal,
  setShowClientOnboardingModal,
  activeAuthInfo,
  onboardingServerUrl,
  setOnboardingServerUrl,
  openServerAuthModal,
  detailItem,
  setDetailItem,
  showLyricsModal,
  setShowLyricsModal,
  activeLyrics,
  currentTrack,
  showNewPlaylistModal,
  setShowNewPlaylistModal,
  newPlaylistName,
  setNewPlaylistName,
  newPlaylistMediaType,
  setNewPlaylistMediaType,
  handleConfirmCreatePlaylist,
  showIgnoredModal,
  setShowIgnoredModal,
  smartExclusions,
  setSmartExclusions,
  activeVideo,
  setActiveVideo,
  mediaPort,
  getArtworkUrl,
  formatDuration,
  formatBytes,
  toastBanner,
  runtimeInfo = null,
  callerMe = null,
  isServerContext = false,
  setPrefsInitialTab = () => {},
  applyLoadedTableColumns = () => {},
  isDesktopRemoteClient = false,
  setDevices = () => {},
  nav = { kind: 'music' },
  setPlaylistTracks = () => {},
  egeniusProfiles = [],
  setActiveAuthInfo = () => {},
  initialLoading = false,
}) => {
  return (
    <>
      {/*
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
    </>
  );
};
