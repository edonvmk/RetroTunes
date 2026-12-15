import React from 'react';
import { RefreshCw } from 'lucide-react';
import { AppProfile, AuthMode, ServerSidebarVisibility } from '../../types';
import {
  getConfiguredRemoteServerUrl,
  invokeRemoteRpc,
  invokeRpc,
  normalizeServerUrl,
} from '../../bridge';
import { PrefsFormContext } from './usePrefsForm';
import { useSharedSections } from './SharedSections';

interface ServerSystemTabProps {
  prefs: PrefsFormContext;
  onRescanLibrary: any;
  onOpenUac: any;
}

export const ServerSystemTab: React.FC<ServerSystemTabProps> = ({ prefs, onRescanLibrary, onOpenUac }) => {
  const {
    serverSubTab,
    setServerSubTab,
    form,
    setStatusBanner,
    remoteServerLoading,
    remoteServerError,
    effectiveAppMode,
    isHeadlessServer,
    isRemoteClient,
    isDockerMode,
    isProfileLocked,
    hasElectronBridge,
    canManageUac,
    isRemoteDesktopServerMode,
    loadRemoteServerSettings,
    updateField,
    serverHostForm,
    updateServerHostField,
    toggleServerSidebarVisibility,
    invokeForServerScope,
    sanitizeFormForSave,
    browseDirectory,
  } = prefs;
  const { renderMediaRootsSection, renderSharesSection, renderBinariesCard, renderSonicCard } = useSharedSections(prefs);

  return (
    <>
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
                      <option value="proxy-headers">Reverse Proxy Trusted Header (Traefik / Nginx)</option>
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
                        value={serverHostForm.trustedProxyHeader || 'X-Forwarded-User'}
                        onChange={(e) => updateServerHostField('trustedProxyHeader', e.target.value)}
                      />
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
    </>
  );
};
