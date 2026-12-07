/**
 * @fileoverview Native iTunes 9 Aqua Store Configurator View (`src/components/StoreConfiguratorView.tsx`).
 *
 * - Responsibility: Admin-only configuration for Lidarr, Radarr, Sonarr, Music Videos, Audiobooks, Books,
 *   Storefront visibility, Role Acquisition Bindings & Quotas, Schema Drift validation, and Dry-Run Payload Inspector.
 * - Owned RPCs: `store:getConfig`, `store:saveConfig`, `store:pullProfiles`, `store:dryRun`, `settings:save`.
 */

import React, { useEffect, useState } from 'react';
import { invokeRpc } from '../bridge';
import { AquaBanner, AquaButton, AquaGroupBox, AquaSelect } from './AquaPrimitives';

type ConfigTab = 'lidarr' | 'radarr' | 'sonarr' | 'musicVideos' | 'audiobooks' | 'books' | 'visibility';
type ServarrTab = 'lidarr' | 'radarr' | 'sonarr';
type RoleKey = 'label' | 'manager' | 'band' | 'roadie';

interface StoreConfiguratorViewProps {
  isStandalone: boolean;
  onStatus?: (msg: string) => void;
}

export const StoreConfiguratorView: React.FC<StoreConfiguratorViewProps> = ({
  isStandalone,
  onStatus,
}) => {
  const [tab, setTab] = useState<ConfigTab>('lidarr');
  const [config, setConfig] = useState<any>(null);
  const [cached, setCached] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [dryRole, setDryRole] = useState<RoleKey>('band');
  const [dryForeignId, setDryForeignId] = useState('sample-id-123');
  const [dryResult, setDryResult] = useState<any>(null);

  const loadConfig = async () => {
    try {
      const res = await invokeRpc<{ config: any; cached: Record<string, any> }>('store:getConfig');
      setConfig(res.config);
      setCached(res.cached || {});
    } catch (err) {
      setBanner(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void loadConfig();
  }, []);

  const saveConfig = async (nextConfig: any) => {
    setBusy(true);
    try {
      const saved = await invokeRpc('store:saveConfig', nextConfig);
      setConfig(saved);
      setBanner('Store Configurator settings saved.');
      onStatus?.('Store Configurator settings saved.');
    } catch (err) {
      setBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const pullProfiles = async (service: ServarrTab) => {
    setBusy(true);
    setBanner(`Pulling live ${service} profiles & checking schema drift...`);
    try {
      const pulled = await invokeRpc('store:pullProfiles', service);
      setCached((prev) => ({ ...prev, [service]: pulled }));
      setBanner(`Pulled ${service} v${pulled.version} (${pulled.qualityProfiles?.length || 0} profiles).`);
    } catch (err) {
      setBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const runDryRun = async (service: ServarrTab) => {
    setBusy(true);
    try {
      const res = await invokeRpc('store:dryRun', {
        service,
        roleKey: dryRole,
        foreignId: dryForeignId || 'sample-id-123',
      });
      setDryResult(res);
    } catch (err) {
      setBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!config) {
    return (
      <div style={{ padding: 20, fontSize: 12, color: '#475569' }}>
        {banner || 'Loading Store Configurator...'}
      </div>
    );
  }

  const isServarr = tab === 'lidarr' || tab === 'radarr' || tab === 'sonarr';
  const svcCfg = isServarr ? config[tab] : null;
  const svcCached = isServarr ? cached[tab] : null;

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <div
        style={{
          padding: '8px 14px',
          background: 'linear-gradient(180deg, #f3f5f9 0%, #d8dfe9 100%)',
          borderBottom: '1px solid #9aa4b4',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <strong style={{ fontSize: 12.5 }}>Store Configurator</strong>
        <div className="segmented-group">
          {(
            [
              ['lidarr', 'Music (Lidarr)'],
              ['radarr', 'Movies (Radarr)'],
              ['sonarr', 'TV (Sonarr)'],
              ['musicVideos', 'Music Videos'],
              ['audiobooks', 'Audiobooks'],
              ['books', 'Books'],
              ['visibility', 'Visibility'],
            ] as [ConfigTab, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`segmented-btn ${tab === id ? 'active' : ''}`}
              onClick={() => {
                setTab(id);
                setDryResult(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <AquaButton variant="primary" disabled={busy} onClick={() => void saveConfig(config)}>
          Save Config
        </AquaButton>
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
        {banner && <AquaBanner tone="info">{banner}</AquaBanner>}

        {isServarr && svcCfg && (
          <>
            <AquaGroupBox>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <strong>{tab.toUpperCase()} Connection &amp; Defaults</strong>
                <AquaButton disabled={busy} onClick={() => void pullProfiles(tab)}>
                  Pull Profiles &amp; Check Schema Drift
                </AquaButton>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: 11.5 }}>
                <div>
                  <label style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>Root Folder Path</label>
                  <input
                    className="aqua-input"
                    style={{ width: '100%' }}
                    placeholder={svcCached?.rootFolders?.[0]?.path || '/media'}
                    value={svcCfg.rootFolderPath || ''}
                    onChange={(e) =>
                      setConfig({ ...config, [tab]: { ...svcCfg, rootFolderPath: e.target.value } })
                    }
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>Discovery Mode</label>
                  <AquaSelect
                    style={{ width: '100%' }}
                    value={svcCfg.discoveryMode || 'arr_native'}
                    onChange={(e) =>
                      setConfig({ ...config, [tab]: { ...svcCfg, discoveryMode: e.target.value } })
                    }
                  >
                    <option value="arr_native">*arr Native Lookup</option>
                    <option value="public_catalog">Public Catalog (Deezer / IMDb)</option>
                  </AquaSelect>
                </div>
                {tab === 'lidarr' && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, gridColumn: '1 / -1', fontWeight: 600 }}>
                    <input
                      type="checkbox"
                      checked={Boolean(svcCfg.scopeSingleAlbum)}
                      onChange={(e) =>
                        setConfig({ ...config, lidarr: { ...svcCfg, scopeSingleAlbum: e.target.checked } })
                      }
                    />
                    <span>Scope new artists to requested album only (<code>albumsToMonitor</code>)</span>
                  </label>
                )}
              </div>
            </AquaGroupBox>

            {svcCached?.schemaDrift?.hasDrift && (
              <AquaGroupBox>
                <strong style={{ display: 'block', marginBottom: 6 }}>Profile &amp; API Schema Drift Validator</strong>
                {svcCached.schemaDrift.contractWarnings?.map((w: any) => (
                  <AquaBanner key={w.field} tone="warn" style={{ marginBottom: 6 }}>
                    <strong>{w.field}:</strong> {w.message}
                  </AquaBanner>
                ))}
              </AquaGroupBox>
            )}

            {!isStandalone && (
              <AquaGroupBox>
                <strong style={{ display: 'block', marginBottom: 8 }}>
                  Role Acquisition Profiles, Approval Rules, &amp; Quotas
                </strong>
                <table className="rtunes-table" style={{ width: '100%' }}>
                  <thead>
                    <tr>
                      <th>Role</th>
                      <th>Quality Profile ID</th>
                      <th>Approval Policy</th>
                      <th>Quota</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(['label', 'manager', 'band', 'roadie'] as RoleKey[]).map((rk) => {
                      const b = svcCfg.roleBindings?.[rk] || {
                        qualityProfileId: 1,
                        approvalPolicy: 'queue_all',
                        quotaUnlimited: true,
                        quotaCount: 5,
                        quotaPeriod: 'week',
                      };
                      const updateBinding = (patch: any) =>
                        setConfig({
                          ...config,
                          [tab]: {
                            ...svcCfg,
                            roleBindings: { ...svcCfg.roleBindings, [rk]: { ...b, ...patch } },
                          },
                        });
                      return (
                        <tr key={rk}>
                          <td style={{ fontWeight: 700, textTransform: 'capitalize' }}>{rk}</td>
                          <td>
                            <input
                              type="number"
                              className="aqua-input"
                              style={{ width: 64 }}
                              value={b.qualityProfileId}
                              onChange={(e) => updateBinding({ qualityProfileId: Number(e.target.value) || 1 })}
                            />
                          </td>
                          <td>
                            <AquaSelect
                              value={b.approvalPolicy}
                              onChange={(e) => updateBinding({ approvalPolicy: e.target.value })}
                            >
                              <option value="auto_all">Auto-Approve All</option>
                              <option value="auto_existing">Auto Existing Only</option>
                              <option value="queue_all">Queue for Approval</option>
                              <option value="disabled">Disabled</option>
                            </AquaSelect>
                          </td>
                          <td>
                            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginRight: 6 }}>
                              <input
                                type="checkbox"
                                checked={Boolean(b.quotaUnlimited)}
                                onChange={(e) => updateBinding({ quotaUnlimited: e.target.checked })}
                              />
                              <span>Unlimited</span>
                            </label>
                            {!b.quotaUnlimited && (
                              <>
                                <input
                                  type="number"
                                  className="aqua-input"
                                  style={{ width: 48, marginRight: 4 }}
                                  value={b.quotaCount}
                                  onChange={(e) => updateBinding({ quotaCount: Math.max(0, Number(e.target.value) || 0) })}
                                />
                                <AquaSelect
                                  value={b.quotaPeriod}
                                  onChange={(e) => updateBinding({ quotaPeriod: e.target.value })}
                                >
                                  <option value="day">/ day</option>
                                  <option value="week">/ week</option>
                                  <option value="month">/ month</option>
                                </AquaSelect>
                              </>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </AquaGroupBox>
            )}

            <AquaGroupBox>
              <strong style={{ display: 'block', marginBottom: 8 }}>Admin-Only Dry-Run Payload Inspector</strong>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap' }}>
                <AquaSelect value={dryRole} onChange={(e) => setDryRole(e.target.value as RoleKey)}>
                  <option value="label">Label</option>
                  <option value="manager">Manager</option>
                  <option value="band">Band</option>
                  <option value="roadie">Roadie</option>
                </AquaSelect>
                <input
                  className="aqua-input"
                  style={{ width: 180 }}
                  placeholder="Foreign ID"
                  value={dryForeignId}
                  onChange={(e) => setDryForeignId(e.target.value)}
                />
                <AquaButton disabled={busy} onClick={() => void runDryRun(tab)}>
                  Test Outbound Payload
                </AquaButton>
              </div>
              {dryResult && (
                <pre
                  style={{
                    margin: 0,
                    padding: 8,
                    fontSize: 10.5,
                    background: '#0f172a',
                    color: '#e2e8f0',
                    borderRadius: 5,
                    overflowX: 'auto',
                  }}
                >
                  {JSON.stringify(dryResult, null, 2)}
                </pre>
              )}
            </AquaGroupBox>
          </>
        )}

        {(tab === 'musicVideos' || tab === 'audiobooks' || tab === 'books') && (
          <AquaGroupBox>
            <strong style={{ display: 'block', marginBottom: 8 }}>
              {tab === 'musicVideos' ? 'Music Videos (Manual Ingest)' : tab === 'audiobooks' ? 'Audiobookshelf' : 'Chaptarr / Books'}
            </strong>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, marginBottom: 8 }}>
              <input
                type="checkbox"
                checked={Boolean(config[tab]?.enabled)}
                onChange={(e) =>
                  setConfig({ ...config, [tab]: { ...config[tab], enabled: e.target.checked } })
                }
              />
              <span>Enable {tab} storefront / ingest</span>
            </label>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>Root Folder Path</label>
            <input
              className="aqua-input"
              style={{ width: '100%' }}
              value={config[tab]?.rootFolderPath || ''}
              onChange={(e) =>
                setConfig({ ...config, [tab]: { ...config[tab], rootFolderPath: e.target.value } })
              }
            />
          </AquaGroupBox>
        )}

        {tab === 'visibility' && (
          <AquaGroupBox>
            <strong style={{ display: 'block', marginBottom: 8 }}>Storefront Category Visibility</strong>
            {(
              [
                ['showMusicStore', 'Show Music (Lidarr) in rTunes Store'],
                ['showMoviesStore', 'Show Movies (Radarr) in rTunes Store'],
                ['showTvStore', 'Show TV Shows (Sonarr) in rTunes Store'],
                ['showAudiobooksStore', 'Show Audiobooks in rTunes Store'],
                ['showBooksStore', 'Show Books in rTunes Store'],
                ['showRejectionReasons', 'Show Moderator Rejection Reasons to Requesters'],
              ] as [string, string][]
            ).map(([key, label]) => (
              <label key={key} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, marginBottom: 6 }}>
                <input
                  type="checkbox"
                  checked={Boolean(config.visibility?.[key])}
                  onChange={(e) =>
                    setConfig({
                      ...config,
                      visibility: { ...config.visibility, [key]: e.target.checked },
                    })
                  }
                />
                <span>{label}</span>
              </label>
            ))}
          </AquaGroupBox>
        )}
      </div>
    </div>
  );
};
