import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Pause, Play, RefreshCw, RotateCcw, Save } from 'lucide-react';
import { subscribeEvent } from '../../bridge';
import type {
  AppSettings,
  HydrationProgress,
  MetadataDomain,
  MetadataProviderConfig,
} from '../../types';
import { AquaBanner, AquaButton, AquaGroupBox, AquaSelect } from '../AquaPrimitives';
import type { PrefsFormContext } from './usePrefsForm';

export interface MetadataHydrationPanelProps {
  prefs: PrefsFormContext;
  scope: 'local' | 'serverHost';
  useRemoteRpc?: boolean;
}

const STEP_LABELS: Record<HydrationProgress['activeStep'], string> = {
  idle: 'Idle',
  id3: 'ID3 Tags',
  cover_art: 'Cover Art',
  lyrics: 'Lyrics (LRCLIB)',
  popularity: 'Popularity',
  video_posters: 'Video Posters',
};

const DOMAIN_LABELS: Record<MetadataDomain, string> = {
  music: 'Music',
  lyrics: 'Lyrics',
  video: 'Video',
  books: 'Books & Audiobooks',
};

const DOMAIN_ORDER: MetadataDomain[] = ['music', 'lyrics', 'video', 'books'];

const LRCLIB_PRESETS: Record<
  '45' | '90' | '180' | '6000',
  { authMode: NonNullable<AppSettings['lrclibAuthMode']>; rpm: number }
> = {
  '45': { authMode: 'generic', rpm: 45 },
  '90': { authMode: 'user_agent', rpm: 90 },
  '180': { authMode: 'app_id', rpm: 180 },
  '6000': { authMode: 'api_key', rpm: 6000 },
};

function calcPct(done: number, total: number): number {
  if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((done / total) * 100)));
}

function safeCount(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? Math.floor(num) : fallback;
}

/**
 * Shared Snow Leopard Aqua metadata hydration, LRCLIB tier configuration, and
 * provider priority panel mounted under both `Library & Cache → Metadata`
 * (`scope="local"`) and `Server & System → Metadata` (`scope="serverHost"`).
 * @calledBy LibraryCacheTab, ServerSystemTab
 * @calls invokeForServerScope, subscribeEvent
 */
export const MetadataHydrationPanel: React.FC<MetadataHydrationPanelProps> = ({
  prefs,
  scope,
  useRemoteRpc,
}) => {
  const {
    form,
    updateField,
    serverHostForm,
    updateServerHostField,
    isRemoteDesktopServerMode,
    invokeForServerScope,
    settingsSaveSeq,
    setStatusBanner,
  } = prefs;

  const isRemote = useRemoteRpc ?? (scope === 'serverHost' && isRemoteDesktopServerMode);
  const cfg = scope === 'serverHost' ? serverHostForm : form;
  const onChangeField = scope === 'serverHost' ? updateServerHostField : updateField;

  const [progress, setProgress] = useState<HydrationProgress | null>(null);
  const [hydrationError, setHydrationError] = useState<string | null>(null);
  const [hydrationBusy, setHydrationBusy] = useState(false);
  const [cleaningTitles, setCleaningTitles] = useState(false);

  const [providers, setProviders] = useState<MetadataProviderConfig[]>([]);
  const [providersLoading, setProvidersLoading] = useState(false);
  const [providersDirty, setProvidersDirty] = useState(false);
  const [providersSaving, setProvidersSaving] = useState(false);
  const [providersError, setProvidersError] = useState<string | null>(null);

  const loadHydrationStatus = useCallback(async () => {
    try {
      const st = await invokeForServerScope<HydrationProgress>(isRemote, 'hydration:getStatus');
      if (st && typeof st === 'object') {
        setProgress(st);
        setHydrationError(null);
      }
    } catch (err) {
      setHydrationError(
        err instanceof Error ? err.message : 'Unable to load hydration & freshness status.'
      );
    }
  }, [invokeForServerScope, isRemote]);

  const loadProviders = useCallback(async () => {
    setProvidersLoading(true);
    setProvidersError(null);
    try {
      const list = await invokeForServerScope<MetadataProviderConfig[]>(
        isRemote,
        'metadata:getProviders'
      );
      if (Array.isArray(list)) {
        setProviders(list);
        setProvidersDirty(false);
      }
    } catch (err) {
      setProvidersError(
        err instanceof Error ? err.message : 'Unable to load metadata providers.'
      );
    } finally {
      setProvidersLoading(false);
    }
  }, [invokeForServerScope, isRemote]);

  useEffect(() => {
    void loadHydrationStatus();
    void loadProviders();
  }, [loadHydrationStatus, loadProviders]);

  // Re-query freshness counts immediately after Save Preferences persists a new window.
  useEffect(() => {
    if (settingsSaveSeq > 0) {
      void loadHydrationStatus();
    }
  }, [settingsSaveSeq, loadHydrationStatus]);

  useEffect(() => {
    const unsub = subscribeEvent<HydrationProgress>('hydration:progress', (ev) => {
      if (ev && typeof ev.status === 'string') {
        setProgress(ev);
      }
    });
    return unsub;
  }, []);

  useEffect(() => {
    if (progress?.status !== 'running') return;
    const timer = setInterval(() => {
      void loadHydrationStatus();
    }, 2500);
    return () => clearInterval(timer);
  }, [progress?.status, loadHydrationStatus]);

  const handleTogglePaused = async () => {
    const nextPaused = !(progress?.paused ?? false);
    setHydrationBusy(true);
    try {
      const res = await invokeForServerScope<HydrationProgress | { ok?: boolean }>(
        isRemote,
        'hydration:setPaused',
        nextPaused
      );
      if (res && 'status' in res) {
        setProgress(res);
      } else {
        await loadHydrationStatus();
      }
      setStatusBanner(nextPaused ? 'Metadata hydration paused.' : 'Metadata hydration resumed.');
    } catch (err) {
      setStatusBanner(
        `Failed to ${nextPaused ? 'pause' : 'resume'} hydration: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    } finally {
      setHydrationBusy(false);
    }
  };

  const handleRunHydrationNow = async () => {
    setHydrationBusy(true);
    try {
      const res = await invokeForServerScope<HydrationProgress | { ok?: boolean }>(
        isRemote,
        'hydration:runNow'
      );
      if (res && 'status' in res) {
        setProgress(res);
      } else {
        await loadHydrationStatus();
      }
      setStatusBanner('Started metadata hydration sweep.');
    } catch (err) {
      setStatusBanner(
        `Failed to start hydration: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setHydrationBusy(false);
    }
  };

  const handleRetryFailed = async () => {
    setHydrationBusy(true);
    try {
      const res = await invokeForServerScope<HydrationProgress | { ok?: boolean }>(
        isRemote,
        'hydration:retryFailed'
      );
      if (res && 'status' in res) {
        setProgress(res);
      } else {
        await loadHydrationStatus();
      }
      setStatusBanner('Queued failed metadata items for retry.');
    } catch (err) {
      setStatusBanner(
        `Failed to retry items: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setHydrationBusy(false);
    }
  };

  const handleCleanAllTitles = async () => {
    if (
      !window.confirm(
        'Clean all library track and video titles from filenames/tags and queue a full metadata hydration sweep? Existing edited display titles may be normalized.'
      )
    ) {
      return;
    }
    setCleaningTitles(true);
    try {
      setStatusBanner('Cleaning library filenames & queuing tag hydration...');
      const res = await invokeForServerScope<{
        tracksCleaned: number;
        videosCleaned: number;
        tvReclassified: number;
      }>(isRemote, 'indexer:cleanAllTitles', true);
      setStatusBanner(
        `Cleaned ${res.tracksCleaned} song titles, ${res.videosCleaned} video titles (${res.tvReclassified} TV specials reclassified).`
      );
      void loadHydrationStatus();
    } catch (err) {
      setStatusBanner(
        `Clean & hydrate failed: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setCleaningTitles(false);
    }
  };

  const groupedProviders = useMemo(() => {
    const groups: Record<MetadataDomain, MetadataProviderConfig[]> = {
      music: [],
      lyrics: [],
      video: [],
      books: [],
    };
    for (const p of providers) {
      if (groups[p.domain]) {
        groups[p.domain].push(p);
      }
    }
    for (const d of DOMAIN_ORDER) {
      groups[d].sort((a, b) => a.priority - b.priority);
    }
    return groups;
  }, [providers]);

  const toggleProviderEnabled = (id: string, enabled: boolean) => {
    setProviders((prev) => prev.map((p) => (p.id === id ? { ...p, enabled } : p)));
    setProvidersDirty(true);
  };

  const moveProvider = (domain: MetadataDomain, idx: number, dir: -1 | 1) => {
    const list = [...groupedProviders[domain]];
    const targetIdx = idx + dir;
    if (targetIdx < 0 || targetIdx >= list.length) return;
    [list[idx], list[targetIdx]] = [list[targetIdx], list[idx]];
    const reassigned = new Map(list.map((item, i) => [item.id, i + 1]));
    setProviders((prev) =>
      prev.map((p) =>
        reassigned.has(p.id) ? { ...p, priority: reassigned.get(p.id)! } : p
      )
    );
    setProvidersDirty(true);
  };

  const handleSaveProviders = async () => {
    setProvidersSaving(true);
    setProvidersError(null);
    try {
      const payload = providers.map((p) => ({
        id: p.id,
        enabled: p.enabled,
        priority: p.priority,
      }));
      const saved = await invokeForServerScope<MetadataProviderConfig[]>(
        isRemote,
        'metadata:saveProviders',
        payload
      );
      if (Array.isArray(saved)) {
        setProviders(saved);
      }
      setProvidersDirty(false);
      setStatusBanner('Saved metadata provider order and enabled status.');
    } catch (err) {
      setProvidersError(
        err instanceof Error ? err.message : 'Unable to save metadata providers.'
      );
    } finally {
      setProvidersSaving(false);
    }
  };

  const statusLabel =
    progress?.status === 'running'
      ? 'Running'
      : progress?.status === 'paused' || progress?.paused
      ? 'Paused'
      : 'Idle';
  const dotClass =
    progress?.status === 'running'
      ? 'green'
      : progress?.status === 'paused' || progress?.paused
      ? 'red'
      : 'gray';
  const musicTotal = safeCount(progress?.musicTotal);
  const musicHydrated = safeCount(progress?.musicHydrated);
  const lyricsImported = safeCount(progress?.lyricsImported);
  const lyricsMissing = safeCount(progress?.lyricsMissing);
  const videosTotal = safeCount(progress?.videosTotal);
  const videosHydrated = safeCount(progress?.videosHydrated);

  const musicPct = calcPct(musicHydrated, musicTotal);
  const lyricsTotal = lyricsImported + lyricsMissing;
  const lyricsPct = calcPct(lyricsImported, lyricsTotal);
  const videoPct = calcPct(videosHydrated, videosTotal);

  const freshnessWindowValue =
    progress?.metadataFreshnessDays ?? cfg.metadataFreshnessDays ?? 7;
  const freshnessWindowUnit: NonNullable<AppSettings['metadataFreshnessUnit']> =
    progress?.metadataFreshnessUnit ?? cfg.metadataFreshnessUnit ?? 'days';
  const freshnessUnitSuffix =
    freshnessWindowUnit === 'hours'
      ? 'h'
      : freshnessWindowUnit === 'weeks'
      ? 'w'
      : freshnessWindowUnit === 'months'
      ? 'mo'
      : 'd';
  const freshCount =
    progress?.metadataFresh !== undefined
      ? safeCount(progress.metadataFresh)
      : musicHydrated;
  const staleCount = safeCount(progress?.metadataStale);
  const notHydratedCount =
    progress?.metadataNotHydrated !== undefined
      ? safeCount(progress.metadataNotHydrated)
      : Math.max(0, musicTotal - musicHydrated);
  const freshnessTotal = freshCount + staleCount + notHydratedCount;
  const freshPct = calcPct(freshCount, freshnessTotal);
  const stalePct = Math.min(100 - freshPct, calcPct(staleCount, freshnessTotal));
  const notHydratedPct =
    freshnessTotal > 0 ? Math.max(0, 100 - freshPct - stalePct) : 0;

  const preset = cfg.lrclibRateLimitPreset || '45';
  const effectiveAuthMode: NonNullable<AppSettings['lrclibAuthMode']> =
    preset === 'custom'
      ? cfg.lrclibAuthMode || 'generic'
      : LRCLIB_PRESETS[preset].authMode;

  const handlePresetChange = (nextPreset: NonNullable<AppSettings['lrclibRateLimitPreset']>) => {
    onChangeField('lrclibRateLimitPreset', nextPreset);
    if (nextPreset !== 'custom') {
      const spec = LRCLIB_PRESETS[nextPreset];
      onChangeField('lrclibAuthMode', spec.authMode);
      onChangeField('lrclibRequestsPerMin', spec.rpm);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* 1. Live Hydration Progress Card */}
      <AquaGroupBox>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            marginBottom: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <strong>Live Hydration Progress</strong>
            <span
              className="aqua-dev-badge"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
            >
              <span
                className={`status-dot ${dotClass}`}
                style={
                  progress?.status === 'paused' || progress?.paused
                    ? { background: '#d97706', borderColor: '#92400e', boxShadow: 'none' }
                    : undefined
                }
              />
              {statusLabel}
            </span>
            {progress?.failedCount ? (
              <span style={{ fontSize: 10.5, fontWeight: 700, color: '#b45309' }}>
                {progress.failedCount.toLocaleString()} failed
              </span>
            ) : null}
          </div>

          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <AquaButton
              size="sm"
              disabled={hydrationBusy}
              onClick={() => void handleTogglePaused()}
            >
              {progress?.paused ? <Play size={11} /> : <Pause size={11} />}
              {progress?.paused ? 'Resume' : 'Pause'}
            </AquaButton>
            <AquaButton
              size="sm"
              variant="primary"
              disabled={hydrationBusy}
              onClick={() => void handleRunHydrationNow()}
            >
              <RefreshCw size={11} /> Hydrate Now
            </AquaButton>
            <AquaButton
              size="sm"
              disabled={hydrationBusy || !progress || progress.failedCount <= 0}
              onClick={() => void handleRetryFailed()}
            >
              <RotateCcw size={11} /> Retry Failed
              {progress?.failedCount ? ` (${progress.failedCount})` : ''}
            </AquaButton>
          </div>
        </div>

        {hydrationError && (
          <AquaBanner tone="warn" style={{ marginBottom: 10 }}>
            <span>
              <strong>Hydration status unavailable:</strong> {hydrationError}
            </span>
          </AquaBanner>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 3 }}>
              <span style={{ fontWeight: 600 }}>Music (ID3 &amp; Cover Art)</span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, color: '#334155' }}>
                {musicHydrated.toLocaleString()} / {musicTotal.toLocaleString()} ({musicPct}%)
              </span>
            </div>
            <div className="aqua-progress-track">
              <div className="aqua-progress-fill" style={{ width: `${musicPct}%` }} />
            </div>
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 3 }}>
              <span style={{ fontWeight: 600 }}>Lyrics (Local .lrc &amp; LRCLIB)</span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, color: '#334155' }}>
                {lyricsImported.toLocaleString()} imported •{' '}
                {lyricsMissing.toLocaleString()} missing ({lyricsPct}%)
              </span>
            </div>
            <div className="aqua-progress-track">
              <div className="aqua-progress-fill" style={{ width: `${lyricsPct}%` }} />
            </div>
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 3 }}>
              <span style={{ fontWeight: 600 }}>Video / Posters</span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, color: '#334155' }}>
                {videosHydrated.toLocaleString()} / {videosTotal.toLocaleString()} ({videoPct}%)
              </span>
            </div>
            <div className="aqua-progress-track">
              <div className="aqua-progress-fill" style={{ width: `${videoPct}%` }} />
            </div>
          </div>

          <div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'baseline',
                gap: 8,
                flexWrap: 'wrap',
                fontSize: 11,
                marginBottom: 3,
              }}
            >
              <span style={{ fontWeight: 600 }}>
                Metadata Freshness ({freshnessWindowValue}{freshnessUnitSuffix} window)
              </span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, color: '#334155' }}>
                <span style={{ color: '#15803d', fontWeight: 600 }}>
                  {freshCount.toLocaleString()} Fresh
                </span>{' '}
                •{' '}
                <span style={{ color: '#b45309', fontWeight: 600 }}>
                  {staleCount.toLocaleString()} Stale
                </span>{' '}
                •{' '}
                <span style={{ color: '#475569' }}>
                  {notHydratedCount.toLocaleString()} Not Hydrated
                </span>
              </span>
            </div>
            <div
              className="aqua-progress-track"
              style={{ display: 'flex' }}
              title={`Fresh: ${freshCount.toLocaleString()} (${freshPct}%) • Stale: ${staleCount.toLocaleString()} (${stalePct}%) • Not Hydrated: ${notHydratedCount.toLocaleString()} (${notHydratedPct}%)`}
            >
              {freshPct > 0 && (
                <div
                  style={{
                    width: `${freshPct}%`,
                    height: '100%',
                    background:
                      'linear-gradient(180deg, #6ee7b7 0%, #22c55e 52%, #15803d 100%)',
                    boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.45)',
                    transition: 'width 0.25s ease',
                  }}
                />
              )}
              {stalePct > 0 && (
                <div
                  style={{
                    width: `${stalePct}%`,
                    height: '100%',
                    background:
                      'linear-gradient(180deg, #fde68a 0%, #f59e0b 52%, #b45309 100%)',
                    boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.45)',
                    transition: 'width 0.25s ease',
                  }}
                />
              )}
              {notHydratedPct > 0 && (
                <div
                  style={{
                    width: `${notHydratedPct}%`,
                    height: '100%',
                    background:
                      'linear-gradient(180deg, #cbd5e1 0%, #94a3b8 52%, #64748b 100%)',
                    transition: 'width 0.25s ease',
                  }}
                />
              )}
            </div>
          </div>
        </div>

        <div className="aqua-activity-tray">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 10.5 }}>
            <span style={{ fontWeight: 700, color: '#334155' }}>
              Active Step: {STEP_LABELS[progress?.activeStep || 'idle']}
            </span>
            {progress?.updatedAt ? (
              <span style={{ color: '#64748b', fontFamily: 'var(--font-mono)' }}>
                Updated {new Date(progress.updatedAt).toLocaleTimeString()}
              </span>
            ) : null}
          </div>
          <div
            className="aqua-activity-row"
            style={{
              color: progress?.currentItem ? '#0f172a' : '#64748b',
              fontStyle: progress?.currentItem ? 'normal' : 'italic',
            }}
          >
            <span
              style={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={progress?.currentItem || ''}
            >
              {progress?.currentItem || 'Waiting for next metadata hydration pass.'}
            </span>
          </div>
        </div>

        {progress?.lastError && (
          <AquaBanner tone="warn" style={{ marginTop: 10 }}>
            <span>
              <strong>Last Hydration Error:</strong> {progress.lastError}
            </span>
          </AquaBanner>
        )}
      </AquaGroupBox>

      {/* 2. Hydration & Lyric Strategy Card */}
      <AquaGroupBox>
        <strong style={{ display: 'block', marginBottom: 8 }}>Hydration &amp; Lyric Strategy</strong>
        <div style={{ marginBottom: 10 }}>
          <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
            Media Metadata Hydration:
          </label>
          <AquaSelect
            style={{ width: '100%' }}
            value={cfg.metadataHydrationMode || 'hybrid'}
            onChange={(e) =>
              onChangeField(
                'metadataHydrationMode',
                e.target.value as AppSettings['metadataHydrationMode']
              )
            }
          >
            <option value="hybrid">
              Hybrid (Recommended): Phased Scan + Gentle Background Tagging
            </option>
            <option value="on_demand">
              On-Demand Only: Load Tags/Covers When Viewing or Playing
            </option>
          </AquaSelect>
        </div>

        <div style={{ marginBottom: 10 }}>
          <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
            Lyric Import:
          </label>
          <AquaSelect
            style={{ width: '100%' }}
            value={cfg.lyricImportMode || 'auto'}
            onChange={(e) =>
              onChangeField('lyricImportMode', e.target.value as AppSettings['lyricImportMode'])
            }
          >
            <option value="auto">
              Automatic (Recommended): Background Sweep + Auto-Fetch on Play
            </option>
            <option value="on_demand">
              On-Demand Only: Import During Manual Hydration (No Background Sweep)
            </option>
            <option value="off">Off: Disable Local &amp; Provider Lyric Import</option>
          </AquaSelect>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
            gap: 10,
            marginBottom: 10,
          }}
        >
          <div style={{ minWidth: 0 }}>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
              Freshness Window:
            </label>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input
                type="number"
                min={1}
                max={365}
                className="aqua-input"
                style={{ flex: 1, minWidth: 56, height: 26, boxSizing: 'border-box' }}
                value={cfg.metadataFreshnessDays ?? 7}
                onChange={(e) =>
                  onChangeField(
                    'metadataFreshnessDays',
                    Math.max(1, Math.min(365, Number(e.target.value) || 7))
                  )
                }
              />
              <AquaSelect
                aria-label="Freshness Window Unit"
                style={{ width: 96, height: 26, boxSizing: 'border-box', flexShrink: 0 }}
                value={cfg.metadataFreshnessUnit || 'days'}
                onChange={(e) =>
                  onChangeField(
                    'metadataFreshnessUnit',
                    e.target.value as NonNullable<AppSettings['metadataFreshnessUnit']>
                  )
                }
              >
                <option value="hours">Hours</option>
                <option value="days">Days</option>
                <option value="weeks">Weeks</option>
                <option value="months">Months</option>
              </AquaSelect>
            </div>
          </div>
          <div style={{ minWidth: 0 }}>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
              Auto-Scan Interval (minutes):
            </label>
            <input
              type="number"
              min={5}
              max={10080}
              className="aqua-input"
              style={{ width: '100%', height: 26, boxSizing: 'border-box' }}
              value={cfg.metadataFreshnessScanMinutes ?? 60}
              onChange={(e) =>
                onChangeField(
                  'metadataFreshnessScanMinutes',
                  Math.max(5, Math.min(10080, Number(e.target.value) || 60))
                )
              }
            />
          </div>
        </div>

        <AquaButton
          disabled={cleaningTitles}
          onClick={() => void handleCleanAllTitles()}
        >
          <RefreshCw size={12} />{' '}
          {cleaningTitles
            ? 'Cleaning & Queuing Hydration...'
            : 'Clean All Library Titles & Hydrate Metadata Now'}
        </AquaButton>
      </AquaGroupBox>

      {/* 3. LRCLIB Lyric API Card */}
      <AquaGroupBox>
        <strong style={{ display: 'block', marginBottom: 4 }}>LRCLIB Lyric API</strong>
        <p style={{ margin: '0 0 10px', fontSize: 11, color: '#475569' }}>
          Configure your LRCLIB identification tier and request pacing for synchronized <code>.lrc</code> lyric fetching. Click <strong>Save Preferences</strong> to persist changes.
        </p>

        <div style={{ marginBottom: 10 }}>
          <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
            Rate-Limit Tier:
          </label>
          <AquaSelect
            style={{ width: '100%' }}
            value={preset}
            onChange={(e) =>
              handlePresetChange(e.target.value as NonNullable<AppSettings['lrclibRateLimitPreset']>)
            }
          >
            <option value="45">45 req/min — Generic</option>
            <option value="90">90 req/min — Identified User-Agent</option>
            <option value="180">180 req/min — Registered App ID</option>
            <option value="6000">6,000 req/min — Server API Key</option>
            <option value="custom">Custom</option>
          </AquaSelect>
        </div>

        {preset === 'custom' && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 180px', gap: 10, marginBottom: 10 }}>
            <div>
              <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
                Authentication Mode:
              </label>
              <AquaSelect
                style={{ width: '100%' }}
                value={effectiveAuthMode}
                onChange={(e) =>
                  onChangeField(
                    'lrclibAuthMode',
                    e.target.value as NonNullable<AppSettings['lrclibAuthMode']>
                  )
                }
              >
                <option value="generic">Generic (Unidentified)</option>
                <option value="user_agent">Identified User-Agent</option>
                <option value="app_id">Registered App ID</option>
                <option value="api_key">Server API Key</option>
              </AquaSelect>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
                Requests / Min:
              </label>
              <input
                type="number"
                min={1}
                max={6000}
                className="aqua-input"
                style={{ width: '100%' }}
                value={cfg.lrclibRequestsPerMin ?? 45}
                onChange={(e) =>
                  onChangeField(
                    'lrclibRequestsPerMin',
                    Math.max(1, Math.min(6000, Number(e.target.value) || 45))
                  )
                }
              />
            </div>
          </div>
        )}

        {effectiveAuthMode === 'user_agent' && (
          <div>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
              User-Agent:
            </label>
            <input
              type="text"
              className="aqua-input"
              style={{ width: '100%' }}
              placeholder="RetroTunes/1.0 (+https://your-instance.example)"
              value={cfg.lrclibUserAgent || ''}
              onChange={(e) => onChangeField('lrclibUserAgent', e.target.value)}
            />
          </div>
        )}

        {effectiveAuthMode === 'app_id' && (
          <div>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
              Lrclib-App-Id:
            </label>
            <input
              type="text"
              className="aqua-input"
              style={{ width: '100%' }}
              placeholder="Registered LRCLIB App ID"
              value={cfg.lrclibAppId || ''}
              onChange={(e) => onChangeField('lrclibAppId', e.target.value)}
            />
          </div>
        )}

        {effectiveAuthMode === 'api_key' && (
          <div>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
              Lrclib-Api-Key (masked):
            </label>
            <input
              type="password"
              autoComplete="off"
              className="aqua-input"
              style={{ width: '100%' }}
              placeholder="Enter LRCLIB Server API Key"
              value={cfg.lrclibApiKey || ''}
              onChange={(e) => onChangeField('lrclibApiKey', e.target.value)}
            />
          </div>
        )}
      </AquaGroupBox>

      {/* 4. Metadata Providers & Priority Card */}
      <AquaGroupBox>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            marginBottom: 8,
          }}
        >
          <strong>Metadata Providers &amp; Priority</strong>
          <div style={{ display: 'flex', gap: 6 }}>
            <AquaButton
              size="sm"
              disabled={providersLoading || providersSaving}
              onClick={() => void loadProviders()}
            >
              <RefreshCw size={11} /> Reload
            </AquaButton>
            <AquaButton
              size="sm"
              variant="primary"
              disabled={!providersDirty || providersSaving || providersLoading}
              onClick={() => void handleSaveProviders()}
            >
              <Save size={11} /> {providersSaving ? 'Saving...' : 'Save Provider Order'}
            </AquaButton>
          </div>
        </div>

        {providersDirty && (
          <AquaBanner tone="warn" style={{ marginBottom: 8 }}>
            <span>
              <strong>Unsaved provider order:</strong> click <strong>Save Provider Order</strong> above to persist changes (the bottom <em>Save Preferences</em> button does not save provider order).
            </span>
          </AquaBanner>
        )}

        {providersError && (
          <AquaBanner tone="danger" style={{ marginBottom: 8 }}>
            {providersError}
          </AquaBanner>
        )}

        {providersLoading && providers.length === 0 ? (
          <div style={{ fontSize: 11, color: '#64748b' }}>Loading metadata providers...</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {DOMAIN_ORDER.map((domain) => {
              const list = groupedProviders[domain];
              if (list.length === 0) return null;
              return (
                <div key={domain}>
                  <div
                    style={{
                      fontSize: 10.5,
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      letterSpacing: '0.04em',
                      color: '#475569',
                      marginBottom: 4,
                    }}
                  >
                    {DOMAIN_LABELS[domain]}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {list.map((p, idx) => (
                      <div key={p.id} className="aqua-activity-row" style={{ padding: '5px 8px' }}>
                        <label
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 7,
                            cursor: 'pointer',
                            minWidth: 0,
                            flex: 1,
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={p.enabled}
                            onChange={(e) => toggleProviderEnabled(p.id, e.target.checked)}
                          />
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontWeight: 700, color: '#0f172a', fontSize: 11.5 }}>
                              #{idx + 1} {p.name}
                            </div>
                            <div
                              style={{
                                fontSize: 10.5,
                                color: '#64748b',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                              title={p.description}
                            >
                              {p.description}
                            </div>
                          </div>
                        </label>
                        <div style={{ display: 'flex', gap: 3, flexShrink: 0 }}>
                          <AquaButton
                            size="sm"
                            disabled={idx === 0}
                            onClick={() => moveProvider(domain, idx, -1)}
                            title="Move Up"
                            style={{ padding: '1px 5px' }}
                          >
                            <ArrowUp size={11} />
                          </AquaButton>
                          <AquaButton
                            size="sm"
                            disabled={idx === list.length - 1}
                            onClick={() => moveProvider(domain, idx, 1)}
                            title="Move Down"
                            style={{ padding: '1px 5px' }}
                          >
                            <ArrowDown size={11} />
                          </AquaButton>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </AquaGroupBox>
    </div>
  );
};
