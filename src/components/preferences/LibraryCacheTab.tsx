import React from 'react';
import { RefreshCw } from 'lucide-react';
import { invokeRpc } from '../../bridge';
import { PrefsFormContext } from './usePrefsForm';
import { useSharedSections } from './SharedSections';

interface LibraryCacheTabProps {
  prefs: PrefsFormContext;
  onRescanLibrary: any;
}

export const LibraryCacheTab: React.FC<LibraryCacheTabProps> = ({ prefs, onRescanLibrary }) => {
  const {
    isServerContext,
    librarySubTab,
    setLibrarySubTab,
    form,
    setStatusBanner,
    isRemoteClient,
    hasElectronBridge,
    perms,
    updateField,
    browseDirectory,
  } = prefs;
  const { renderMediaRootsSection, renderSharesSection, renderBinariesCard, renderSonicCard } = useSharedSections(prefs);

  return (
    <>
      {!isRemoteClient ? (
            <>
              <div className="prefs-subtabs">
                <div className="segmented-group">
                  <button
                    type="button"
                    className={`segmented-btn ${librarySubTab === 'pathsShares' ? 'active' : ''}`}
                    onClick={() => setLibrarySubTab('pathsShares')}
                  >
                    Paths &amp; Shares
                  </button>
                  <button
                    type="button"
                    className={`segmented-btn ${librarySubTab === 'ssdBinaries' ? 'active' : ''}`}
                    onClick={() => setLibrarySubTab('ssdBinaries')}
                  >
                    SSD Cache &amp; Binaries
                  </button>
                </div>
              </div>

              {librarySubTab === 'pathsShares' && (
                <>
                  {renderMediaRootsSection(form, updateField, 'local', false)}
                  {renderSharesSection(false)}
                  <div className="aqua-group-box">
                    <strong style={{ display: 'block', marginBottom: 8 }}>
                      Library Scanning &amp; Metadata Strategy
                    </strong>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, fontWeight: 600, cursor: 'pointer', marginBottom: 10 }}>
                      <input
                        type="checkbox"
                        checked={form.backgroundWatchers !== false}
                        onChange={(e) => updateField('backgroundWatchers', e.target.checked)}
                      />
                      <span>Enable background filesystem watchers &amp; periodic scans</span>
                    </label>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
                      Media Metadata Hydration:
                    </label>
                    <select
                      className="aqua-input"
                      style={{ width: '100%', marginBottom: 10 }}
                      value={form.metadataHydrationMode || 'hybrid'}
                      onChange={(e) => updateField('metadataHydrationMode', e.target.value as any)}
                    >
                      <option value="hybrid">Hybrid (Recommended): Phased Scan + Gentle Background Tagging</option>
                      <option value="on_demand">On-Demand Only: Load Tags/Covers When Viewing or Playing</option>
                    </select>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
                      Lyric Import:
                    </label>
                    <select
                      className="aqua-input"
                      style={{ width: '100%', marginBottom: 10 }}
                      value={(form as any).lyricImportMode || 'auto'}
                      onChange={(e) => updateField('lyricImportMode' as any, e.target.value as any)}
                    >
                      <option value="auto">Automatic (Recommended): Background Sweep + Auto-Fetch on Play</option>
                      <option value="on_demand">On-Demand Only: Import During Manual Hydration (No Background Sweep)</option>
                      <option value="off">Off: Disable Local &amp; Provider Lyric Import</option>
                    </select>
                    <button
                      type="button"
                      className="aqua-btn primary"
                      onClick={async () => {
                        setStatusBanner('Cleaning library filenames & queuing tag hydration...');
                        const res = await invokeRpc<{
                          tracksCleaned: number;
                          videosCleaned: number;
                          tvReclassified: number;
                        }>('indexer:cleanAllTitles', true);
                        setStatusBanner(
                          `Cleaned ${res.tracksCleaned} song titles, ${res.videosCleaned} video titles (${res.tvReclassified} TV specials reclassified).`
                        );
                      }}
                    >
                      <RefreshCw size={12} /> Clean All Library Titles &amp; Hydrate Metadata Now
                    </button>
                  </div>
                  {renderSonicCard(false)}
                </>
              )}

              {librarySubTab === 'ssdBinaries' && (
                <>
                  <div className="aqua-group-box">
                    <strong style={{ display: 'block', marginBottom: 10 }}>
                      Local SSD Pre-Cache Quota
                    </strong>
                    <div style={{ marginBottom: 10 }}>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                        Local Pre-Cache Directory:
                      </label>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input
                          className="aqua-input"
                          style={{ flex: 1 }}
                          value={form.localCachePath || ''}
                          onChange={(e) => updateField('localCachePath', e.target.value)}
                        />
                        <button
                          type="button"
                          className="aqua-btn"
                          onClick={() => void browseDirectory('localCachePath', 'Select Local Pre-Cache Directory', 'local')}
                        >
                          Browse...
                        </button>
                      </div>
                    </div>
                    <div style={{ marginBottom: 12 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                        <span style={{ fontWeight: 600 }}>Maximum Local Cache Quota:</span>
                        <span style={{ fontWeight: 700, color: '#1d4ed8' }}>{form.cacheMaxSizeGb} GB</span>
                      </div>
                      <input
                        type="range"
                        min={10}
                        max={500}
                        step={5}
                        value={form.cacheMaxSizeGb}
                        onChange={(e) => updateField('cacheMaxSizeGb', Number(e.target.value))}
                        style={{ width: '100%' }}
                      />
                    </div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, cursor: 'pointer', marginBottom: 6 }}>
                      <input
                        type="checkbox"
                        checked={form.autoCachePlayback !== false}
                        onChange={(e) => updateField('autoCachePlayback', e.target.checked)}
                      />
                      Auto-Cache Played Media Locally
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, cursor: 'pointer', marginBottom: 12 }}>
                      <input
                        type="checkbox"
                        checked={form.autoEvictLru}
                        onChange={(e) => updateField('autoEvictLru', e.target.checked)}
                      />
                      Enable Automatic LRU Eviction when cache exceeds quota
                    </label>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="aqua-btn primary"
                        onClick={async () => {
                          await invokeRpc('cache:precacheAllPlaylists');
                          setStatusBanner('Queued all playlist tracks for local SSD caching.');
                        }}
                      >
                        Pre-Cache All Playlists Now
                      </button>
                      <button
                        type="button"
                        className="aqua-btn"
                        onClick={async () => {
                          const res = await invokeRpc<{ deletedFiles: number }>('cache:clear');
                          setStatusBanner(`Cleared ${res.deletedFiles} cached files.`);
                        }}
                      >
                        Clear Local Cache
                      </button>
                    </div>
                  </div>
                  {renderBinariesCard(form, updateField, 'local', false)}
                </>
              )}
            </>
          ) : (
            <div className="aqua-group-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 8, flexWrap: 'wrap' }}>
                <strong>Local SSD Pre-Cache Quota</strong>
                {isServerContext && perms.localCacheTier === 1 && (
                  <span className="aqua-banner warn" style={{ padding: '2px 8px' }}>
                    Role Cache Quota: Capped at {perms.localCacheLimitMb} MB
                  </span>
                )}
              </div>
              {hasElectronBridge && (
                <div style={{ marginBottom: 10 }}>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                    Local Pre-Cache Directory:
                  </label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="aqua-input"
                      style={{ flex: 1 }}
                      value={form.localCachePath || ''}
                      onChange={(e) => updateField('localCachePath', e.target.value)}
                    />
                    <button
                      type="button"
                      className="aqua-btn"
                      onClick={() => void browseDirectory('localCachePath', 'Select Local Pre-Cache Directory', 'local')}
                    >
                      Browse...
                    </button>
                  </div>
                </div>
              )}
              <div style={{ marginBottom: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                  <span style={{ fontWeight: 600 }}>Maximum Local Cache Quota:</span>
                  <span style={{ fontWeight: 700, color: '#1d4ed8' }}>{form.cacheMaxSizeGb} GB</span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={500}
                  step={5}
                  value={form.cacheMaxSizeGb}
                  onChange={(e) => updateField('cacheMaxSizeGb', Number(e.target.value))}
                  style={{ width: '100%' }}
                />
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, cursor: 'pointer', marginBottom: 6 }}>
                <input
                  type="checkbox"
                  checked={form.autoCachePlayback !== false}
                  onChange={(e) => updateField('autoCachePlayback', e.target.checked)}
                />
                Auto-Cache Played Media Locally (Reduces server streaming)
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, cursor: 'pointer', marginBottom: 12 }}>
                <input
                  type="checkbox"
                  checked={form.autoEvictLru}
                  onChange={(e) => updateField('autoEvictLru', e.target.checked)}
                />
                Enable Automatic LRU Eviction when cache exceeds quota
              </label>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="aqua-btn primary"
                  onClick={async () => {
                    await invokeRpc('cache:precacheAllPlaylists');
                    setStatusBanner('Queued all playlist tracks for local SSD caching.');
                  }}
                >
                  Pre-Cache All Playlists Now
                </button>
                <button
                  type="button"
                  className="aqua-btn"
                  onClick={async () => {
                    const res = await invokeRpc<{ deletedFiles: number }>('cache:clear');
                    setStatusBanner(`Cleared ${res.deletedFiles} cached files.`);
                  }}
                >
                  Clear Local Cache
                </button>
                <button
                  type="button"
                  className="aqua-btn"
                  style={{ color: '#b91c1c' }}
                  onClick={async () => {
                    if (
                      !window.confirm(
                        'Rebuild Local Mirror Cache? This clears your local synced tracks/videos/photos and re-syncs from the server.'
                      )
                    ) {
                      return;
                    }
                    await invokeRpc('db:rebuild');
                    setStatusBanner('Local mirror cleared; full server re-sync started.');
                  }}
                >
                  Rebuild Local Mirror Cache...
                </button>
              </div>
            </div>
      )}
    </>
  );
};
