import React from 'react';
import { Activity, RefreshCw } from 'lucide-react';
import { getConfiguredRemoteServerUrl } from '../../bridge';
import { useSharedSections } from './SharedSections';
import { PrefsFormContext } from './usePrefsForm';


interface StoreApisTabProps {
  prefs: PrefsFormContext;
  onOpenStoreConfigurator: any;
}

export const StoreApisTab: React.FC<StoreApisTabProps> = ({ prefs, onOpenStoreConfigurator }) => {
  const {
    form,
    remoteServerLoading,
    remoteServerError,
    isRemoteDesktopApiMode,
    loadRemoteServerSettings,
    apiForm,
    updateApiField,
    runTest,
  } = prefs;
  const { renderTestBadge } = useSharedSections(prefs);


  return (
    <>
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
                  Homelab Media Servers (Immich)
                </strong>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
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
    </>
  );
};
