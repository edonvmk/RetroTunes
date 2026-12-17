/**
 * @fileoverview Native iTunes 9 Aqua Store Configurator View (`src/components/StoreConfiguratorView.tsx`).
 *
 * - Responsibility: Admin-only configuration for Lidarr, Radarr, Sonarr, Music Videos, Audiobooks, Books,
 *   Storefront visibility, Connection & Discovery API keys (via AES-256-GCM settings vault), dynamic Role
 *   Acquisition Bindings & Quotas, Schema Drift validation, Server Folder Picker, and Dry-Run Payload Inspector.
 * - Owned RPCs: `store:getConfig`, `store:saveConfig`, `store:pullProfiles`, `store:dryRun`,
 *   `settings:save`, `settings:testConnection`, `fs:browseDirectory`.
 */

import React, { useEffect, useRef, useState } from 'react';
import { Activity } from 'lucide-react';
import { getConfiguredRemoteServerUrl, invokeRemoteRpc, invokeRpc } from '../bridge';
import { AquaBanner, AquaButton, AquaGroupBox, AquaSelect } from './AquaPrimitives';
import { DirectoryPickerModal } from './DirectoryPickerModal';

type ConfigTab = 'lidarr' | 'radarr' | 'sonarr' | 'musicVideos' | 'audiobooks' | 'books' | 'visibility';
type ServarrTab = 'lidarr' | 'radarr' | 'sonarr';

interface StoreRoleSummary {
  id: number;
  name: string;
  key: string;
  isSuperAdmin: boolean;
}

interface StoreConnectionsSummary {
  lidarrUrl: string;
  hasLidarrKey: boolean;
  hasLastfmKey: boolean;
  hasTheAudioDbKey: boolean;
  radarrUrl: string;
  hasRadarrKey: boolean;
  hasTmdbKey: boolean;
  sonarrUrl: string;
  hasSonarrKey: boolean;
  hasTvdbKey: boolean;
  audiobookshelfUrl: string;
  hasAudiobookshelfToken: boolean;
  chaptarrUrl: string;
  hasChaptarrKey: boolean;
}

interface ConnectionDraft {
  lidarrUrl: string;
  lidarrApiKey: string;
  lastfmApiKey: string;
  theAudioDbApiKey: string;
  radarrUrl: string;
  radarrApiKey: string;
  tmdbApiKey: string;
  sonarrUrl: string;
  sonarrApiKey: string;
  tvdbApiKey: string;
  audiobookshelfUrl: string;
  audiobookshelfToken: string;
  chaptarrUrl: string;
  chaptarrApiKey: string;
}

interface StoreConfiguratorViewProps {
  isStandalone: boolean;
  onStatus?: (msg: string) => void;
}

const EMPTY_CONN_DRAFT: ConnectionDraft = {
  lidarrUrl: '',
  lidarrApiKey: '',
  lastfmApiKey: '',
  theAudioDbApiKey: '',
  radarrUrl: '',
  radarrApiKey: '',
  tmdbApiKey: '',
  sonarrUrl: '',
  sonarrApiKey: '',
  tvdbApiKey: '',
  audiobookshelfUrl: '',
  audiobookshelfToken: '',
  chaptarrUrl: '',
  chaptarrApiKey: '',
};

const FALLBACK_ROLES: StoreRoleSummary[] = [
  { id: 1, name: 'Label', key: 'label', isSuperAdmin: true },
  { id: 2, name: 'Manager', key: 'manager', isSuperAdmin: false },
  { id: 3, name: 'Band', key: 'band', isSuperAdmin: false },
  { id: 4, name: 'Roadie', key: 'roadie', isSuperAdmin: false },
];

/**
 * Full-page Aqua Store Configurator workspace for *arr, Discovery APIs, dynamic role quotas, and Store visibility.
 * @calledBy `src/App.tsx`
 * @calls `store:getConfig`, `store:saveConfig`, `store:pullProfiles`, `store:dryRun`, `settings:save`, `settings:testConnection`, `DirectoryPickerModal`
 */
export const StoreConfiguratorView: React.FC<StoreConfiguratorViewProps> = ({
  isStandalone,
  onStatus,
}) => {
  const [tab, setTab] = useState<ConfigTab>('lidarr');
  const [config, setConfig] = useState<any>(null);
  const [roles, setRoles] = useState<StoreRoleSummary[]>(FALLBACK_ROLES);
  const [connections, setConnections] = useState<StoreConnectionsSummary | null>(null);
  const [connDraft, setConnDraft] = useState<ConnectionDraft>(EMPTY_CONN_DRAFT);
  const [connDirty, setConnDirty] = useState(false);
  const [cached, setCached] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ tone: 'info' | 'warn'; text: string } | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string; latencyMs?: number } | null>(null);
  const [dryRole, setDryRole] = useState<string>('band');
  const [dryForeignId, setDryForeignId] = useState('sample-id-123');
  const [dryResult, setDryResult] = useState<any>(null);
  const [dirPicker, setDirPicker] = useState<{
    tabKey: 'musicVideos' | 'audiobooks' | 'books';
    title: string;
    initialPath: string;
  } | null>(null);
  const autoPulledRef = useRef<Set<ServarrTab>>(new Set());

  const hasElectronBridge = typeof window !== 'undefined' && Boolean(window.rtunesElectron?.invoke);
  const useRemoteTargetRpc = !isStandalone && Boolean(getConfiguredRemoteServerUrl()) && hasElectronBridge;

  const invokeTargetRpc = <T = any>(channel: string, ...args: unknown[]): Promise<T> =>
    useRemoteTargetRpc ? invokeRemoteRpc<T>(channel, ...args) : invokeRpc<T>(channel, ...args);

  /**
   * Loads Store Configurator rules, dynamic UAC roles, masked connection state, and cached *arr profiles.
   * @calledBy `StoreConfiguratorView` mount & post-save refresh
   * @calls `invokeRpc('store:getConfig')`
   */
  const loadConfig = async () => {
    try {
      const res = await invokeRpc<{
        config: any;
        roles?: StoreRoleSummary[];
        connections?: StoreConnectionsSummary;
        cached: Record<string, any>;
      }>('store:getConfig');
      setConfig(res.config);
      if (Array.isArray(res.roles) && res.roles.length > 0) {
        setRoles(res.roles);
        if (!res.roles.some((r) => r.key === dryRole)) {
          setDryRole(res.roles[0].key);
        }
      }
      if (res.connections) {
        setConnections(res.connections);
        setConnDraft({
          ...EMPTY_CONN_DRAFT,
          lidarrUrl: res.connections.lidarrUrl || '',
          radarrUrl: res.connections.radarrUrl || '',
          sonarrUrl: res.connections.sonarrUrl || '',
          audiobookshelfUrl: res.connections.audiobookshelfUrl || '',
          chaptarrUrl: res.connections.chaptarrUrl || '',
        });
        setConnDirty(false);
      }
      setCached(res.cached || {});
    } catch (err) {
      setBanner({ tone: 'warn', text: err instanceof Error ? err.message : String(err) });
    }
  };

  useEffect(() => {
    void loadConfig();
  }, []);

  /**
   * Pulls live rootFolders, qualityProfiles, and metadataProfiles for a Servarr service.
   * @param service Target *arr service (`lidarr` | `radarr` | `sonarr`).
   * @param silent Auto-pull quietly without noisy failure banners if offline.
   * @calledBy Pull Profiles button, tab-switch auto-pull
   * @calls `invokeRpc('store:pullProfiles', service)`
   */
  const pullProfiles = async (service: ServarrTab, silent = false) => {
    if (!silent) {
      setBusy(true);
      setBanner({ tone: 'info', text: `Pulling live ${service} profiles & checking schema drift...` });
    }
    try {
      const pulled = await invokeRpc('store:pullProfiles', service);
      setCached((prev) => ({ ...prev, [service]: pulled }));
      if (!silent) {
        setBanner({
          tone: 'info',
          text: `Pulled ${service} v${pulled.version} (${pulled.qualityProfiles?.length || 0} quality profiles, ${pulled.rootFolders?.length || 0} root folders).`,
        });
      }
    } catch (err) {
      if (!silent) {
        setBanner({ tone: 'warn', text: err instanceof Error ? err.message : String(err) });
      }
    } finally {
      if (!silent) setBusy(false);
    }
  };

  // Auto-pull profiles when switching to a configured *arr tab that has no cached profiles yet
  useEffect(() => {
    if (tab !== 'lidarr' && tab !== 'radarr' && tab !== 'sonarr') return;
    if (!connections || autoPulledRef.current.has(tab)) return;
    const isConfigured =
      (tab === 'lidarr' && connections.lidarrUrl && connections.hasLidarrKey) ||
      (tab === 'radarr' && connections.radarrUrl && connections.hasRadarrKey) ||
      (tab === 'sonarr' && connections.sonarrUrl && connections.hasSonarrKey);
    const hasProfiles = Boolean(cached[tab]?.qualityProfiles?.length);
    if (isConfigured && !hasProfiles) {
      autoPulledRef.current.add(tab);
      void pullProfiles(tab, true);
    }
  }, [tab, connections, cached]);

  /**
   * Persists both Store Configurator rules (`store:saveConfig`) and any modified Connection/API key settings (`settings:save`).
   * @calledBy `Save Config` button
   * @calls `invokeTargetRpc('settings:save')`, `invokeRpc('store:saveConfig')`
   */
  const saveAllConfig = async () => {
    setBusy(true);
    try {
      const settingsPatch: Record<string, unknown> = {};
      if (connDirty || Object.values(connDraft).some((v) => v.trim().length > 0)) {
        if (connections) {
          if (connDraft.lidarrUrl !== connections.lidarrUrl) settingsPatch.lidarrUrl = connDraft.lidarrUrl.trim();
          if (connDraft.radarrUrl !== connections.radarrUrl) settingsPatch.radarrUrl = connDraft.radarrUrl.trim();
          if (connDraft.sonarrUrl !== connections.sonarrUrl) settingsPatch.sonarrUrl = connDraft.sonarrUrl.trim();
          if (connDraft.audiobookshelfUrl !== connections.audiobookshelfUrl) {
            settingsPatch.audiobookshelfUrl = connDraft.audiobookshelfUrl.trim();
          }
          if (connDraft.chaptarrUrl !== connections.chaptarrUrl) settingsPatch.chaptarrUrl = connDraft.chaptarrUrl.trim();
        }
        const secretFields: Array<keyof ConnectionDraft> = [
          'lidarrApiKey',
          'lastfmApiKey',
          'theAudioDbApiKey',
          'radarrApiKey',
          'tmdbApiKey',
          'sonarrApiKey',
          'tvdbApiKey',
          'audiobookshelfToken',
          'chaptarrApiKey',
        ];
        for (const f of secretFields) {
          if (connDraft[f].trim()) {
            settingsPatch[f] = connDraft[f].trim();
          }
        }
      }

      if (Object.keys(settingsPatch).length > 0) {
        await invokeTargetRpc('settings:save', settingsPatch);
      }
      const saved = await invokeRpc('store:saveConfig', config);
      setConfig(saved);
      await loadConfig();
      setBanner({ tone: 'info', text: 'Store Configurator & encrypted gateway keys saved.' });
      onStatus?.('Store Configurator settings saved.');
    } catch (err) {
      setBanner({ tone: 'warn', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  /**
   * Tests a *arr, ABS, Chaptarr, or discovery metadata API connection using unsaved draft overrides if provided.
   * @calledBy `Test` buttons in service connection cards
   * @calls `invokeTargetRpc('settings:testConnection')`
   */
  const runConnectionTest = async (
    target: 'lidarr' | 'radarr' | 'sonarr' | 'tmdb' | 'tvdb' | 'audiobookshelf' | 'chaptarr'
  ) => {
    setBusy(true);
    setTestResult(null);
    try {
      const override: Record<string, string> = {};
      if (connDraft.lidarrUrl.trim()) override.lidarrUrl = connDraft.lidarrUrl.trim();
      if (connDraft.lidarrApiKey.trim()) override.lidarrApiKey = connDraft.lidarrApiKey.trim();
      if (connDraft.radarrUrl.trim()) override.radarrUrl = connDraft.radarrUrl.trim();
      if (connDraft.radarrApiKey.trim()) override.radarrApiKey = connDraft.radarrApiKey.trim();
      if (connDraft.sonarrUrl.trim()) override.sonarrUrl = connDraft.sonarrUrl.trim();
      if (connDraft.sonarrApiKey.trim()) override.sonarrApiKey = connDraft.sonarrApiKey.trim();
      if (connDraft.tmdbApiKey.trim()) override.tmdbApiKey = connDraft.tmdbApiKey.trim();
      if (connDraft.tvdbApiKey.trim()) override.tvdbApiKey = connDraft.tvdbApiKey.trim();
      if (connDraft.audiobookshelfUrl.trim()) override.audiobookshelfUrl = connDraft.audiobookshelfUrl.trim();
      if (connDraft.audiobookshelfToken.trim()) override.audiobookshelfToken = connDraft.audiobookshelfToken.trim();
      if (connDraft.chaptarrUrl.trim()) override.chaptarrUrl = connDraft.chaptarrUrl.trim();
      if (connDraft.chaptarrApiKey.trim()) override.chaptarrApiKey = connDraft.chaptarrApiKey.trim();

      const res = await invokeTargetRpc<{ ok: boolean; message: string; latencyMs?: number }>(
        'settings:testConnection',
        target,
        override
      );
      setTestResult(res);
    } catch (err) {
      setTestResult({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  /**
   * Opens either native OS folder picker (Electron local server) or Aqua Server Folder Picker Modal (WebUI / Remote Desktop).
   * @calledBy `Browse...` buttons in Music Videos / Audiobooks / Books tabs
   * @calls `invokeRpc('dialog:selectDirectory')` or mounts `<DirectoryPickerModal />`
   */
  const openRootFolderBrowser = async (tabKey: 'musicVideos' | 'audiobooks' | 'books', title: string) => {
    const initialPath = config?.[tabKey]?.rootFolderPath || '';
    if (hasElectronBridge && !useRemoteTargetRpc) {
      const selected = await invokeRpc<string | null>('dialog:selectDirectory', title);
      if (selected) {
        setConfig((prev: any) => ({
          ...prev,
          [tabKey]: { ...prev[tabKey], rootFolderPath: selected },
        }));
      }
      return;
    }
    setDirPicker({ tabKey, title, initialPath });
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
      setBanner({ tone: 'warn', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const updateConnField = (field: keyof ConnectionDraft, value: string) => {
    setConnDirty(true);
    setConnDraft((prev) => ({ ...prev, [field]: value }));
  };

  if (!config) {
    return (
      <div style={{ padding: 20, fontSize: 12, color: '#475569' }}>
        {banner?.text || 'Loading Store Configurator...'}
      </div>
    );
  }

  const isServarr = tab === 'lidarr' || tab === 'radarr' || tab === 'sonarr';
  const svcCfg = isServarr ? config[tab] : null;
  const svcCached = isServarr ? cached[tab] : null;
  const pulledRoots: Array<{ path: string; freeSpace?: number }> = Array.isArray(svcCached?.rootFolders)
    ? svcCached.rootFolders
    : [];
  const pulledQualities: Array<{ id: number; name: string }> = Array.isArray(svcCached?.qualityProfiles)
    ? svcCached.qualityProfiles
    : [];
  const pulledMetadata: Array<{ id: number; name: string }> = Array.isArray(svcCached?.metadataProfiles)
    ? svcCached.metadataProfiles
    : [];

  const standaloneBinding = svcCfg?.roleBindings?.label || {
    qualityProfileId: pulledQualities[0]?.id || 1,
    approvalPolicy: 'auto_all',
    quotaUnlimited: true,
    quotaCount: 0,
    quotaPeriod: 'week',
    overQuotaBehavior: 'manual_approval',
  };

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
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', minWidth: 0, flex: '1 1 auto' }}>
          <strong style={{ fontSize: 12.5, whiteSpace: 'nowrap' }}>Store Configurator</strong>
          <div className="segmented-group" style={{ flexWrap: 'wrap' }}>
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
                  setBanner(null);
                  setTestResult(null);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <AquaButton variant="primary" disabled={busy} onClick={() => void saveAllConfig()} style={{ flexShrink: 0 }}>
          {busy ? 'Working...' : 'Save Config'}
        </AquaButton>
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
        {banner && <AquaBanner tone={banner.tone}>{banner.text}</AquaBanner>}
        {testResult && (
          <AquaBanner tone={testResult.ok ? 'info' : 'warn'}>
            {testResult.message}
            {typeof testResult.latencyMs === 'number' ? ` (${testResult.latencyMs}ms)` : ''}
          </AquaBanner>
        )}

        {isServarr && svcCfg && (
          <>
            <AquaGroupBox>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
                <strong>{tab.toUpperCase()} Gateway &amp; Discovery API Keys (Encrypted Vault)</strong>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <AquaButton disabled={busy} onClick={() => void runConnectionTest(tab)}>
                    <Activity size={12} /> Test {tab.toUpperCase()}
                  </AquaButton>
                  {tab === 'radarr' && (
                    <AquaButton disabled={busy} onClick={() => void runConnectionTest('tmdb')}>
                      Test TMDB
                    </AquaButton>
                  )}
                  {tab === 'sonarr' && (
                    <AquaButton disabled={busy} onClick={() => void runConnectionTest('tvdb')}>
                      Test TVDB
                    </AquaButton>
                  )}
                  <AquaButton disabled={busy} onClick={() => void pullProfiles(tab, false)}>
                    Pull Profiles &amp; Drift
                  </AquaButton>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: 11.5 }}>
                <div>
                  <label style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>
                    {tab.toUpperCase()} Server URL
                  </label>
                  <input
                    className="aqua-input"
                    style={{ width: '100%' }}
                    placeholder={tab === 'lidarr' ? 'http://192.168.1.50:8686' : tab === 'radarr' ? 'http://192.168.1.50:7878' : 'http://192.168.1.50:8989'}
                    value={connDraft[`${tab}Url` as keyof ConnectionDraft]}
                    onChange={(e) => updateConnField(`${tab}Url` as keyof ConnectionDraft, e.target.value)}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>
                    {tab.toUpperCase()} API Key
                  </label>
                  <input
                    type="password"
                    className="aqua-input"
                    style={{ width: '100%' }}
                    placeholder={
                      (tab === 'lidarr' && connections?.hasLidarrKey) ||
                      (tab === 'radarr' && connections?.hasRadarrKey) ||
                      (tab === 'sonarr' && connections?.hasSonarrKey)
                        ? '•••••••• (Saved in vault — enter new key to replace)'
                        : 'Enter API key'
                    }
                    value={connDraft[`${tab}ApiKey` as keyof ConnectionDraft]}
                    onChange={(e) => updateConnField(`${tab}ApiKey` as keyof ConnectionDraft, e.target.value)}
                  />
                </div>

                {tab === 'lidarr' && (
                  <>
                    <div>
                      <label style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>Last.fm API Key</label>
                      <input
                        type="password"
                        className="aqua-input"
                        style={{ width: '100%' }}
                        placeholder={connections?.hasLastfmKey ? '•••••••• (Saved in vault)' : 'Optional Last.fm key'}
                        value={connDraft.lastfmApiKey}
                        onChange={(e) => updateConnField('lastfmApiKey', e.target.value)}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>TheAudioDB API Key</label>
                      <input
                        type="password"
                        className="aqua-input"
                        style={{ width: '100%' }}
                        placeholder={connections?.hasTheAudioDbKey ? '•••••••• (Saved in vault, default: 123)' : 'Default public tier: 123'}
                        value={connDraft.theAudioDbApiKey}
                        onChange={(e) => updateConnField('theAudioDbApiKey', e.target.value)}
                      />
                    </div>
                  </>
                )}

                {tab === 'radarr' && (
                  <div>
                    <label style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>TMDB API Key</label>
                    <input
                      type="password"
                      className="aqua-input"
                      style={{ width: '100%' }}
                      placeholder={connections?.hasTmdbKey ? '•••••••• (Saved in vault)' : 'Enter TMDB v3/v4 API key'}
                      value={connDraft.tmdbApiKey}
                      onChange={(e) => updateConnField('tmdbApiKey', e.target.value)}
                    />
                  </div>
                )}

                {tab === 'sonarr' && (
                  <div>
                    <label style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>TVDB v4 API Key</label>
                    <input
                      type="password"
                      className="aqua-input"
                      style={{ width: '100%' }}
                      placeholder={connections?.hasTvdbKey ? '•••••••• (Saved in vault)' : 'Enter TVDB v4 API key'}
                      value={connDraft.tvdbApiKey}
                      onChange={(e) => updateConnField('tvdbApiKey', e.target.value)}
                    />
                  </div>
                )}
              </div>
            </AquaGroupBox>

            <AquaGroupBox>
              <strong style={{ display: 'block', marginBottom: 8 }}>
                {tab.toUpperCase()} Acquisition Defaults &amp; Auto-Tagging
              </strong>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: 11.5 }}>
                <div>
                  <label style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>Root Folder Path</label>
                  {pulledRoots.length > 0 ? (
                    <AquaSelect
                      style={{ width: '100%' }}
                      value={svcCfg.rootFolderPath || pulledRoots[0].path}
                      onChange={(e) =>
                        setConfig({ ...config, [tab]: { ...svcCfg, rootFolderPath: e.target.value } })
                      }
                    >
                      {svcCfg.rootFolderPath && !pulledRoots.some((r) => r.path === svcCfg.rootFolderPath) && (
                        <option value={svcCfg.rootFolderPath}>{svcCfg.rootFolderPath} (Custom)</option>
                      )}
                      {pulledRoots.map((rf) => (
                        <option key={rf.path} value={rf.path}>
                          {rf.path}
                        </option>
                      ))}
                    </AquaSelect>
                  ) : (
                    <input
                      className="aqua-input"
                      style={{ width: '100%' }}
                      placeholder={tab === 'lidarr' ? '/music (or Pull Profiles)' : tab === 'radarr' ? '/movies' : '/tv'}
                      value={svcCfg.rootFolderPath || ''}
                      onChange={(e) =>
                        setConfig({ ...config, [tab]: { ...svcCfg, rootFolderPath: e.target.value } })
                      }
                    />
                  )}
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
                  <div>
                    <label style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>Metadata Profile</label>
                    {pulledMetadata.length > 0 ? (
                      <AquaSelect
                        style={{ width: '100%' }}
                        value={String(svcCfg.metadataProfileId || pulledMetadata[0].id)}
                        onChange={(e) =>
                          setConfig({ ...config, lidarr: { ...svcCfg, metadataProfileId: Number(e.target.value) || 1 } })
                        }
                      >
                        {pulledMetadata.map((mp) => (
                          <option key={mp.id} value={String(mp.id)}>
                            {mp.name} (#{mp.id})
                          </option>
                        ))}
                      </AquaSelect>
                    ) : (
                      <input
                        type="number"
                        className="aqua-input"
                        style={{ width: '100%' }}
                        value={svcCfg.metadataProfileId || 1}
                        onChange={(e) =>
                          setConfig({ ...config, lidarr: { ...svcCfg, metadataProfileId: Number(e.target.value) || 1 } })
                        }
                      />
                    )}
                  </div>
                )}

                <div>
                  <label style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>Base Auto-Tag Label</label>
                  <input
                    className="aqua-input"
                    style={{ width: '100%' }}
                    placeholder="rtunes"
                    value={svcCfg.autoTag ?? 'rtunes'}
                    onChange={(e) =>
                      setConfig({ ...config, [tab]: { ...svcCfg, autoTag: e.target.value } })
                    }
                  />
                </div>

                <label style={{ display: 'flex', alignItems: 'center', gap: 6, gridColumn: '1 / -1', fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={Boolean(svcCfg.appendRoleTag)}
                    onChange={(e) =>
                      setConfig({ ...config, [tab]: { ...svcCfg, appendRoleTag: e.target.checked } })
                    }
                  />
                  <span>
                    Append requester role tag (e.g. <code>{(svcCfg.autoTag || 'rtunes').trim() || 'rtunes'}-band</code>)
                  </span>
                </label>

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

            {isStandalone ? (
              <AquaGroupBox>
                <strong style={{ display: 'block', marginBottom: 8 }}>
                  Standalone Owner Acquisition Profile
                </strong>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: 11.5 }}>
                  <div>
                    <label style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>Quality Profile</label>
                    {pulledQualities.length > 0 ? (
                      <AquaSelect
                        style={{ width: '100%' }}
                        value={String(standaloneBinding.qualityProfileId || pulledQualities[0].id)}
                        onChange={(e) => {
                          const nextQ = Number(e.target.value) || 1;
                          setConfig({
                            ...config,
                            [tab]: {
                              ...svcCfg,
                              roleBindings: {
                                ...svcCfg.roleBindings,
                                label: { ...standaloneBinding, qualityProfileId: nextQ },
                              },
                            },
                          });
                        }}
                      >
                        {pulledQualities.map((qp) => (
                          <option key={qp.id} value={String(qp.id)}>
                            {qp.name} (#{qp.id})
                          </option>
                        ))}
                      </AquaSelect>
                    ) : (
                      <input
                        type="number"
                        className="aqua-input"
                        style={{ width: '100%' }}
                        value={standaloneBinding.qualityProfileId || 1}
                        onChange={(e) => {
                          const nextQ = Number(e.target.value) || 1;
                          setConfig({
                            ...config,
                            [tab]: {
                              ...svcCfg,
                              roleBindings: {
                                ...svcCfg.roleBindings,
                                label: { ...standaloneBinding, qualityProfileId: nextQ },
                              },
                            },
                          });
                        }}
                      />
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'flex-end', fontSize: 11, color: '#475569' }}>
                    Standalone local owner requests bypass multi-user quotas and dispatch immediately.
                  </div>
                </div>
              </AquaGroupBox>
            ) : (
              <AquaGroupBox>
                <strong style={{ display: 'block', marginBottom: 8 }}>
                  Role Acquisition Profiles, Approval Rules, &amp; Quotas
                </strong>
                <table className="rtunes-table" style={{ width: '100%' }}>
                  <thead>
                    <tr>
                      <th>Role</th>
                      <th>Quality Profile</th>
                      <th>Approval Policy</th>
                      <th>Quota</th>
                      <th>Over-Quota Behavior</th>
                    </tr>
                  </thead>
                  <tbody>
                    {roles.map((role) => {
                      const rk = role.key;
                      const b = svcCfg.roleBindings?.[rk] || {
                        qualityProfileId: pulledQualities[0]?.id || 1,
                        approvalPolicy: role.isSuperAdmin ? 'auto_all' : 'approve_to_quota',
                        quotaUnlimited: role.isSuperAdmin,
                        quotaCount: 5,
                        quotaPeriod: 'week',
                        overQuotaBehavior: 'manual_approval',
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
                        <tr key={role.id}>
                          <td style={{ fontWeight: 700 }}>{role.name}</td>
                          <td>
                            {pulledQualities.length > 0 ? (
                              <AquaSelect
                                value={String(b.qualityProfileId)}
                                onChange={(e) => updateBinding({ qualityProfileId: Number(e.target.value) || 1 })}
                              >
                                {b.qualityProfileId && !pulledQualities.some((q) => q.id === Number(b.qualityProfileId)) && (
                                  <option value={String(b.qualityProfileId)}>Profile #{b.qualityProfileId}</option>
                                )}
                                {pulledQualities.map((qp) => (
                                  <option key={qp.id} value={String(qp.id)}>
                                    {qp.name}
                                  </option>
                                ))}
                              </AquaSelect>
                            ) : (
                              <input
                                type="number"
                                className="aqua-input"
                                style={{ width: 64 }}
                                value={b.qualityProfileId}
                                onChange={(e) => updateBinding({ qualityProfileId: Number(e.target.value) || 1 })}
                              />
                            )}
                          </td>
                          <td>
                            <AquaSelect
                              value={b.approvalPolicy}
                              onChange={(e) => updateBinding({ approvalPolicy: e.target.value })}
                            >
                              <option value="auto_all">Auto-Approve All</option>
                              <option value="approve_to_quota">Approve to Quota</option>
                              <option value="auto_existing">Auto-Approve Existing Only</option>
                              <option value="queue_all">Queue All for Approval</option>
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
                          <td>
                            {b.quotaUnlimited || b.approvalPolicy === 'disabled' ? (
                              <span style={{ fontSize: 11, color: '#64748b' }}>N/A</span>
                            ) : (
                              <AquaSelect
                                value={b.overQuotaBehavior || 'hard_limit'}
                                onChange={(e) => updateBinding({ overQuotaBehavior: e.target.value })}
                              >
                                <option value="manual_approval">Manual Approval (Queue)</option>
                                <option value="auto_queue_next_cycle">Auto-Queue Next Cycle</option>
                                <option value="hard_limit">Hard Limit (Auto-Cancel)</option>
                              </AquaSelect>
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
                <AquaSelect value={dryRole} onChange={(e) => setDryRole(e.target.value)}>
                  {roles.map((r) => (
                    <option key={r.id} value={r.key}>
                      {r.name}
                    </option>
                  ))}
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
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
              <strong>
                {tab === 'musicVideos'
                  ? 'Music Videos (Manual Ingest)'
                  : tab === 'audiobooks'
                  ? 'Audiobookshelf Connection & Root Path'
                  : 'Chaptarr / eBooks Connection & Root Path'}
              </strong>
              {tab === 'audiobooks' && (
                <AquaButton disabled={busy} onClick={() => void runConnectionTest('audiobookshelf')}>
                  <Activity size={12} /> Test Audiobookshelf
                </AquaButton>
              )}
              {tab === 'books' && (
                <AquaButton disabled={busy} onClick={() => void runConnectionTest('chaptarr')}>
                  <Activity size={12} /> Test Chaptarr
                </AquaButton>
              )}
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, marginBottom: 10 }}>
              <input
                type="checkbox"
                checked={Boolean(config[tab]?.enabled)}
                onChange={(e) =>
                  setConfig({ ...config, [tab]: { ...config[tab], enabled: e.target.checked } })
                }
              />
              <span>Enable {tab === 'musicVideos' ? 'Music Videos' : tab === 'audiobooks' ? 'Audiobooks' : 'Books'} storefront / ingest</span>
            </label>

            {tab === 'audiobooks' && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10, fontSize: 11.5 }}>
                <div>
                  <label style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>Audiobookshelf URL</label>
                  <input
                    className="aqua-input"
                    style={{ width: '100%' }}
                    placeholder="http://192.168.1.50:13378"
                    value={connDraft.audiobookshelfUrl}
                    onChange={(e) => updateConnField('audiobookshelfUrl', e.target.value)}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>Audiobookshelf API Token</label>
                  <input
                    type="password"
                    className="aqua-input"
                    style={{ width: '100%' }}
                    placeholder={connections?.hasAudiobookshelfToken ? '•••••••• (Saved in vault)' : 'Enter API token'}
                    value={connDraft.audiobookshelfToken}
                    onChange={(e) => updateConnField('audiobookshelfToken', e.target.value)}
                  />
                </div>
              </div>
            )}

            {tab === 'books' && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10, fontSize: 11.5 }}>
                <div>
                  <label style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>Chaptarr / eBooks URL</label>
                  <input
                    className="aqua-input"
                    style={{ width: '100%' }}
                    placeholder="http://192.168.1.50:8787"
                    value={connDraft.chaptarrUrl}
                    onChange={(e) => updateConnField('chaptarrUrl', e.target.value)}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>Chaptarr API Key</label>
                  <input
                    type="password"
                    className="aqua-input"
                    style={{ width: '100%' }}
                    placeholder={connections?.hasChaptarrKey ? '•••••••• (Saved in vault)' : 'Enter API key'}
                    value={connDraft.chaptarrApiKey}
                    onChange={(e) => updateConnField('chaptarrApiKey', e.target.value)}
                  />
                </div>
              </div>
            )}

            <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>Root Folder Path</label>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                className="aqua-input"
                style={{ flex: 1 }}
                value={config[tab]?.rootFolderPath || ''}
                onChange={(e) =>
                  setConfig({ ...config, [tab]: { ...config[tab], rootFolderPath: e.target.value } })
                }
              />
              <AquaButton
                onClick={() =>
                  void openRootFolderBrowser(
                    tab,
                    tab === 'musicVideos'
                      ? 'Select Music Videos Root Folder'
                      : tab === 'audiobooks'
                      ? 'Select Audiobooks Root Folder'
                      : 'Select Books Root Folder'
                  )
                }
              >
                Browse...
              </AquaButton>
            </div>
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

      {dirPicker && (
        <DirectoryPickerModal
          title={dirPicker.title}
          initialPath={dirPicker.initialPath}
          useRemoteRpc={useRemoteTargetRpc}
          onClose={() => setDirPicker(null)}
          onSelect={(selectedPath) => {
            setConfig((prev: any) => ({
              ...prev,
              [dirPicker.tabKey]: { ...prev[dirPicker.tabKey], rootFolderPath: selectedPath },
            }));
            setDirPicker(null);
          }}
        />
      )}
    </div>
  );
};
