import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Sparkles,
  X,
} from 'lucide-react';
import { invokeRpc } from '../../bridge';
import { AquaButton, AquaGroupBox, AquaSelect } from '../AquaPrimitives';
import {
  DEFAULT_ADVANCED,
  DEFAULT_BASIC,
  DEFAULT_FORMULA,
  DEFAULT_SCRIPT,
  TRACK_COUNT_PRESETS,
  VARIABLE_REFERENCE_GROUPS,
  advancedToFormula,
  advancedToScript,
  basicToAdvanced,
  clampLimit,
  findMatchingMixPreset,
  type CustomDspMode,
  type EGeniusStudioTab,
} from './constants';
import { EngineOptionsBanner, EngineSelector } from './EngineSelector';
import { LivePreviewSidebar } from './LivePreviewSidebar';
import { ProfileSwitcher } from './ProfileSwitcher';
import { CustomDsp } from './tiers/CustomDsp';
import { GeniusMix } from './tiers/GeniusMix';
import { StudioConsole } from './tiers/StudioConsole';
import { ToneBoard } from './tiers/ToneBoard';
import type {
  BlissDistanceMetric,
  BlissPathMode,
  EGeniusAdvancedConfig,
  EGeniusBasicConfig,
  EGeniusEngine,
  EGeniusFormulaConfig,
  EGeniusPreviewResult,
  EGeniusProfileConfig,
  EGeniusProfileRecord,
  EGeniusProfileTier,
  EGeniusScriptConfig,
  ListenBrainzRadioMode,
  PlaylistRow,
  TrackRow,
} from '../../types';

interface EGeniusStudioModalProps {
  mode: 'create' | 'customize';
  seedTrack?: TrackRow | null;
  playlist?: PlaylistRow | null;
  libraryTracks?: TrackRow[];
  focusField?: 'limit';
  profiles: EGeniusProfileRecord[];
  onProfilesChanged: () => Promise<void> | void;
  onApply: (payload: {
    profileId?: number;
    profile: EGeniusProfileConfig;
    limit: number;
    mixMode: 'hits' | 'balanced' | 'deep';
  }) => Promise<void>;
  onClose: () => void;
}

function resolveTabForProfile(prof: EGeniusProfileRecord | null): EGeniusStudioTab {
  if (!prof) return 'genius_mix';
  const tier = prof.config?.tier || prof.tier || 'basic';
  if (tier === 'advanced') return 'studio_console';
  if (tier === 'formula' || tier === 'script') return 'custom_dsp';
  const basic = prof.config?.basic ? { ...DEFAULT_BASIC, ...prof.config.basic } : DEFAULT_BASIC;
  return findMatchingMixPreset(basic) === 'custom' ? 'tone_board' : 'genius_mix';
}

function resolveDspModeForProfile(prof: EGeniusProfileRecord | null): CustomDspMode {
  const tier = prof?.config?.tier || prof?.tier;
  return tier === 'formula' ? 'formula' : 'script';
}

function tabToBackendTier(tab: EGeniusStudioTab, dspMode: CustomDspMode): EGeniusProfileTier {
  if (tab === 'studio_console') return 'advanced';
  if (tab === 'custom_dsp') return dspMode === 'formula' ? 'formula' : 'script';
  return 'basic';
}

export const EGeniusStudioModal: React.FC<EGeniusStudioModalProps> = ({
  mode,
  seedTrack,
  playlist,
  libraryTracks,
  focusField,
  profiles,
  onProfilesChanged,
  onApply,
  onClose,
}) => {
  const initialProfile = useMemo(() => {
    if (playlist?.egenius_profile_id) {
      const found = profiles.find((p) => p.id === playlist.egenius_profile_id);
      if (found) return found;
    }
    return profiles.find((p) => p.isDefault) || profiles[0] || null;
  }, [playlist?.egenius_profile_id, profiles]);

  const initialTab = useMemo(() => resolveTabForProfile(initialProfile), [initialProfile]);
  const initialDspMode = useMemo(() => resolveDspModeForProfile(initialProfile), [initialProfile]);

  const [selectedProfileId, setSelectedProfileId] = useState<number>(initialProfile?.id ?? -1);
  const [sonicEnabled, setSonicEnabled] = useState<boolean>(true);
  useEffect(() => {
    void invokeRpc<{ sonicEnabled?: boolean }>('settings:get')
      .then((cfg) => {
        if (cfg && cfg.sonicEnabled === false) setSonicEnabled(false);
      })
      .catch(() => {});
  }, []);

  const [activeTab, setActiveTab] = useState<EGeniusStudioTab>(initialTab);
  const [dspMode, setDspMode] = useState<CustomDspMode>(initialDspMode);
  const tier = tabToBackendTier(activeTab, dspMode);

  const [engine, setEngine] = useState<EGeniusEngine>(initialProfile?.config?.engine || 'rtunes_hybrid');
  const [blissMode, setBlissMode] = useState<BlissPathMode>(
    initialProfile?.config?.blissMode || 'seed_anchored'
  );
  const [blissMetric, setBlissMetric] = useState<BlissDistanceMetric>(
    initialProfile?.config?.blissMetric || 'cosine'
  );
  const [lbRadioMode, setLbRadioMode] = useState<ListenBrainzRadioMode>(
    initialProfile?.config?.lbRadioMode || 'medium'
  );

  const [basicCfg, setBasicCfg] = useState<EGeniusBasicConfig>(
    initialProfile?.config?.basic ? { ...DEFAULT_BASIC, ...initialProfile.config.basic } : { ...DEFAULT_BASIC }
  );
  const [advCfg, setAdvCfg] = useState<EGeniusAdvancedConfig>(
    initialProfile?.config?.advanced
      ? { ...DEFAULT_ADVANCED, ...initialProfile.config.advanced }
      : { ...DEFAULT_ADVANCED }
  );
  const [formulaCfg, setFormulaCfg] = useState<EGeniusFormulaConfig>(
    initialProfile?.config?.formula
      ? { ...DEFAULT_FORMULA, ...initialProfile.config.formula }
      : { ...DEFAULT_FORMULA }
  );
  const [scriptCfg, setScriptCfg] = useState<EGeniusScriptConfig>(
    initialProfile?.config?.script
      ? { ...DEFAULT_SCRIPT, ...initialProfile.config.script }
      : { ...DEFAULT_SCRIPT }
  );

  const [mixMode, setMixMode] = useState<'hits' | 'balanced' | 'deep'>(
    playlist?.egenius_mode === 'hits' || playlist?.egenius_mode === 'deep'
      ? playlist.egenius_mode
      : 'balanced'
  );
  const [limit, setLimit] = useState<number>(
    clampLimit(playlist?.limit_value ?? initialProfile?.config?.limit ?? 25)
  );

  const [showRefBar, setShowRefBar] = useState<boolean>(true);
  const [activeField, setActiveField] = useState<'filter' | 'score' | 'script'>(
    initialDspMode === 'formula' ? 'score' : 'script'
  );
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const scoreTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const scriptTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const customLimitInputRef = useRef<HTMLInputElement | null>(null);
  const limitSelectRef = useRef<HTMLSelectElement | null>(null);

  const [validationState, setValidationState] = useState<{
    checking: boolean;
    valid: boolean;
    nodeCount?: number;
    sampleOutput?: number;
    error?: string;
  }>({ checking: false, valid: true });

  const [showSaveAsBox, setShowSaveAsBox] = useState(false);
  const [saveAsName, setSaveAsName] = useState('');
  const [saveAsDesc, setSaveAsDesc] = useState('');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Preview Seed & Live "Genius Preview" Sidebar State
  const resolvedInitialSeed = useMemo(() => {
    if (seedTrack) return seedTrack;
    if (playlist?.egenius_seed_track_id && libraryTracks) {
      const match = libraryTracks.find((t) => t.id === playlist.egenius_seed_track_id);
      if (match) return match;
    }
    return libraryTracks && libraryTracks.length > 0 ? libraryTracks[0] : null;
  }, [seedTrack, playlist?.egenius_seed_track_id, libraryTracks]);

  const [previewSeedId, setPreviewSeedId] = useState<number>(resolvedInitialSeed?.id ?? 0);
  useEffect(() => {
    if (resolvedInitialSeed?.id && previewSeedId === 0) {
      setPreviewSeedId(resolvedInitialSeed.id);
    }
  }, [resolvedInitialSeed?.id, previewSeedId]);

  const previewSeedTrack = useMemo(() => {
    if (seedTrack && seedTrack.id === previewSeedId) return seedTrack;
    return libraryTracks?.find((t) => t.id === previewSeedId) || resolvedInitialSeed || null;
  }, [seedTrack, libraryTracks, previewSeedId, resolvedInitialSeed]);

  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<EGeniusPreviewResult | null>(null);
  const prevRankMapRef = useRef<Map<number, number>>(new Map());
  const [rankDeltas, setRankDeltas] = useState<Map<number, 'NEW' | number>>(new Map());

  useEffect(() => {
    if (focusField === 'limit') {
      const t = setTimeout(() => {
        if (activeTab === 'genius_mix') {
          limitSelectRef.current?.focus();
        } else {
          customLimitInputRef.current?.focus();
          customLimitInputRef.current?.select();
        }
      }, 60);
      return () => clearTimeout(t);
    }
  }, [focusField, activeTab]);

  const selectedProfile = useMemo(
    () => profiles.find((p) => p.id === selectedProfileId) || null,
    [profiles, selectedProfileId]
  );

  const builtInProfiles = useMemo(() => profiles.filter((p) => p.isBuiltIn), [profiles]);
  const userProfiles = useMemo(() => profiles.filter((p) => !p.isBuiltIn), [profiles]);

  const loadProfileIntoDraft = (prof: EGeniusProfileRecord) => {
    setSelectedProfileId(prof.id);
    const nextTab = resolveTabForProfile(prof);
    const nextDspMode = resolveDspModeForProfile(prof);
    setActiveTab(nextTab);
    if (nextTab === 'custom_dsp') {
      setDspMode(nextDspMode);
      setActiveField(nextDspMode === 'formula' ? 'score' : 'script');
    }
    setEngine(prof.config?.engine || 'rtunes_hybrid');
    setBlissMode(prof.config?.blissMode || 'seed_anchored');
    setBlissMetric(prof.config?.blissMetric || 'cosine');
    setLbRadioMode(prof.config?.lbRadioMode || 'medium');
    if (typeof prof.config?.limit === 'number') {
      setLimit(clampLimit(prof.config.limit));
    }
    setBasicCfg(
      prof.config?.basic ? { ...DEFAULT_BASIC, ...prof.config.basic } : { ...DEFAULT_BASIC }
    );
    setAdvCfg(
      prof.config?.advanced ? { ...DEFAULT_ADVANCED, ...prof.config.advanced } : { ...DEFAULT_ADVANCED }
    );
    setFormulaCfg(
      prof.config?.formula ? { ...DEFAULT_FORMULA, ...prof.config.formula } : { ...DEFAULT_FORMULA }
    );
    setScriptCfg(
      prof.config?.script ? { ...DEFAULT_SCRIPT, ...prof.config.script } : { ...DEFAULT_SCRIPT }
    );
    const tabLabels: Record<EGeniusStudioTab, string> = {
      genius_mix: 'Genius Mix',
      tone_board: 'Tone Board',
      studio_console: 'Studio Console',
      custom_dsp: nextDspMode === 'formula' ? 'Custom DSP · Formula' : 'Custom DSP · Script',
    };
    setStatusMsg(`Loaded "${prof.name}" (${tabLabels[nextTab]})`);
  };

  const buildCurrentConfig = useCallback((): EGeniusProfileConfig => {
    return {
      tier,
      engine,
      blissMode,
      blissMetric,
      lbRadioMode,
      limit: clampLimit(limit),
      basic: basicCfg,
      advanced: advCfg,
      formula: formulaCfg,
      script: scriptCfg,
    };
  }, [tier, engine, blissMode, blissMetric, lbRadioMode, limit, basicCfg, advCfg, formulaCfg, scriptCfg]);

  const handleTabSwitch = (nextTab: EGeniusStudioTab) => {
    if (nextTab === activeTab) return;
    if ((activeTab === 'genius_mix' || activeTab === 'tone_board') && nextTab === 'studio_console') {
      setAdvCfg(basicToAdvanced(basicCfg));
    } else if ((activeTab === 'genius_mix' || activeTab === 'tone_board') && nextTab === 'custom_dsp') {
      const derivedAdv = basicToAdvanced(basicCfg);
      setFormulaCfg(advancedToFormula(derivedAdv, engine));
      setScriptCfg(advancedToScript(derivedAdv, engine));
    } else if (activeTab === 'studio_console' && nextTab === 'custom_dsp') {
      setFormulaCfg(advancedToFormula(advCfg, engine));
      setScriptCfg(advancedToScript(advCfg, engine));
    }
    setActiveTab(nextTab);
  };

  const handleDspModeChange = (nextMode: CustomDspMode) => {
    setDspMode(nextMode);
    setActiveField(nextMode === 'formula' ? 'score' : 'script');
  };

  const runValidation = useCallback(async (): Promise<boolean> => {
    if (activeTab !== 'custom_dsp') {
      setValidationState({ checking: false, valid: true });
      return true;
    }
    setValidationState((prev) => ({ ...prev, checking: true }));
    try {
      if (dspMode === 'script') {
        const res = await invokeRpc<{
          valid: boolean;
          nodeCount?: number;
          sampleOutput?: number;
          error?: string;
        }>('egenius:validateExpression', { mode: 'script', code: scriptCfg.code || '' });
        setValidationState({ checking: false, ...res });
        return res.valid;
      }

      let totalNodes = 0;
      if ((formulaCfg.filter || '').trim().length > 0) {
        const fRes = await invokeRpc<{ valid: boolean; nodeCount?: number; error?: string }>(
          'egenius:validateExpression',
          { mode: 'expression', code: formulaCfg.filter || '' }
        );
        if (!fRes.valid) {
          setValidationState({
            checking: false,
            valid: false,
            error: `Filter error: ${fRes.error || 'Invalid filter expression'}`,
          });
          return false;
        }
        totalNodes += fRes.nodeCount || 0;
      }

      const sRes = await invokeRpc<{
        valid: boolean;
        nodeCount?: number;
        sampleOutput?: number;
        error?: string;
      }>('egenius:validateExpression', { mode: 'expression', code: formulaCfg.score || '' });
      if (!sRes.valid) {
        setValidationState({
          checking: false,
          valid: false,
          error: `Score error: ${sRes.error || 'Invalid score expression'}`,
        });
        return false;
      }
      setValidationState({
        checking: false,
        valid: true,
        nodeCount: totalNodes + (sRes.nodeCount || 0),
        sampleOutput: sRes.sampleOutput,
      });
      return true;
    } catch (err) {
      setValidationState({
        checking: false,
        valid: false,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }, [activeTab, dspMode, formulaCfg.filter, formulaCfg.score, scriptCfg.code]);

  useEffect(() => {
    if (activeTab !== 'custom_dsp') {
      setValidationState({ checking: false, valid: true });
      return;
    }
    const timer = setTimeout(() => {
      void runValidation();
    }, 260);
    return () => clearTimeout(timer);
  }, [activeTab, runValidation]);

  const runLivePreview = useCallback(async () => {
    const activeSeedId = previewSeedTrack?.id || seedTrack?.id;
    if (!activeSeedId) return;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const res = await invokeRpc<EGeniusPreviewResult>('egenius:previewCandidates', {
        seedTrackId: activeSeedId,
        profile: buildCurrentConfig(),
        limit: 20,
        mode: mixMode,
      });
      if (!res.ok) {
        setPreviewError(res.validationError || 'Preview failed');
        return;
      }
      const nextDeltas = new Map<number, 'NEW' | number>();
      const nextRanks = new Map<number, number>();
      const hadPrev = prevRankMapRef.current.size > 0;
      res.tracks.forEach((tr, idx) => {
        const rank = idx + 1;
        nextRanks.set(tr.id, rank);
        if (hadPrev) {
          const oldRank = prevRankMapRef.current.get(tr.id);
          if (oldRank === undefined) {
            nextDeltas.set(tr.id, 'NEW');
          } else {
            nextDeltas.set(tr.id, oldRank - rank);
          }
        }
      });
      prevRankMapRef.current = nextRanks;
      setRankDeltas(nextDeltas);
      setPreviewData(res);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : String(err));
    } finally {
      setPreviewLoading(false);
    }
  }, [previewSeedTrack?.id, seedTrack?.id, buildCurrentConfig, mixMode]);

  // Auto-debounce preview on Tabs 1–3; explicit refresh on Tab 4 (Custom DSP)
  useEffect(() => {
    if (activeTab === 'custom_dsp') return;
    if (!previewSeedTrack?.id && !seedTrack?.id) return;
    const timer = setTimeout(() => {
      void runLivePreview();
    }, 200);
    return () => clearTimeout(timer);
  }, [
    activeTab,
    previewSeedTrack?.id,
    seedTrack?.id,
    engine,
    blissMode,
    blissMetric,
    lbRadioMode,
    mixMode,
    basicCfg,
    advCfg,
    runLivePreview,
  ]);

  // Run initial preview once if opened directly onto a Tab 4 profile
  const didInitialCustomDspPreview = useRef(false);
  useEffect(() => {
    if (
      activeTab === 'custom_dsp' &&
      !didInitialCustomDspPreview.current &&
      (previewSeedTrack?.id || seedTrack?.id)
    ) {
      didInitialCustomDspPreview.current = true;
      void runLivePreview();
    }
  }, [activeTab, previewSeedTrack?.id, seedTrack?.id, runLivePreview]);

  const insertTokenAtCursor = (token: string) => {
    if (dspMode === 'formula' && activeField === 'filter') {
      const el = filterInputRef.current;
      const cur = formulaCfg.filter || '';
      const start = el?.selectionStart ?? cur.length;
      const end = el?.selectionEnd ?? cur.length;
      setFormulaCfg((p) => ({ ...p, filter: cur.slice(0, start) + token + cur.slice(end) }));
      return;
    }
    if (dspMode === 'formula') {
      const el = scoreTextareaRef.current;
      const cur = formulaCfg.score || '';
      const start = el?.selectionStart ?? cur.length;
      const end = el?.selectionEnd ?? cur.length;
      setFormulaCfg((p) => ({ ...p, score: cur.slice(0, start) + token + cur.slice(end) }));
      return;
    }
    const el = scriptTextareaRef.current;
    const cur = scriptCfg.code || '';
    const start = el?.selectionStart ?? cur.length;
    const end = el?.selectionEnd ?? cur.length;
    setScriptCfg((p) => ({ ...p, code: cur.slice(0, start) + token + cur.slice(end) }));
  };

  const handleSaveProfile = async (asNew: boolean, makeDefault = false) => {
    const valid = await runValidation();
    if (!valid) return;
    if (!asNew && (!selectedProfile || selectedProfile.isBuiltIn)) {
      setSaveAsName(selectedProfile ? `${selectedProfile.name} Custom` : 'My eGenius Profile');
      setSaveAsDesc(selectedProfile?.description || '');
      setShowSaveAsBox(true);
      return;
    }
    const targetName = asNew ? saveAsName.trim() : selectedProfile!.name;
    if (!targetName) {
      setStatusMsg('Enter a profile name before saving.');
      return;
    }
    setBusy(true);
    try {
      const saved = await invokeRpc<EGeniusProfileRecord>('egenius:saveProfile', {
        ...(asNew ? {} : { id: selectedProfile!.id }),
        name: targetName,
        description: asNew ? saveAsDesc.trim() : selectedProfile?.description || '',
        config: buildCurrentConfig(),
        isDefault: makeDefault || (!asNew && Boolean(selectedProfile?.isDefault)),
      });
      await onProfilesChanged();
      if (saved?.id) {
        setSelectedProfileId(saved.id);
      }
      setShowSaveAsBox(false);
      setStatusMsg(
        makeDefault
          ? `Saved "${targetName}" and set as your default engine.`
          : `Saved profile "${targetName}".`
      );
    } catch (err) {
      setStatusMsg(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleSetDefault = async () => {
    if (!selectedProfile) return;
    if (selectedProfile.isBuiltIn) {
      setSaveAsName(`${selectedProfile.name} (Default)`);
      setSaveAsDesc(selectedProfile.description || '');
      setShowSaveAsBox(true);
      setStatusMsg('Built-in presets must be saved as a personal profile to set as default.');
      return;
    }
    await handleSaveProfile(false, true);
  };

  const handleDeleteProfile = async () => {
    if (!selectedProfile || selectedProfile.isBuiltIn) return;
    setBusy(true);
    try {
      await invokeRpc('egenius:deleteProfile', selectedProfile.id);
      await onProfilesChanged();
      const fallback = builtInProfiles[0];
      if (fallback) loadProfileIntoDraft(fallback);
      setStatusMsg(`Deleted profile "${selectedProfile.name}".`);
    } catch (err) {
      setStatusMsg(`Delete failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleApplyClick = async () => {
    const valid = await runValidation();
    if (!valid) return;
    setBusy(true);
    try {
      const cfg = buildCurrentConfig();
      const passId =
        selectedProfile &&
        selectedProfile.tier === cfg.tier &&
        JSON.stringify(selectedProfile.config) === JSON.stringify(cfg)
          ? selectedProfile.id
          : undefined;
      await onApply({
        profileId: passId,
        profile: cfg,
        limit: clampLimit(limit),
        mixMode,
      });
      onClose();
    } catch (err) {
      setStatusMsg(`Apply failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const isCustomDsp = activeTab === 'custom_dsp';
  const canApply = !busy && (!isCustomDsp || validationState.valid);

  const stageTabs: { id: EGeniusStudioTab; num: string; label: string }[] = [
    { id: 'genius_mix', num: '1', label: 'Genius Mix' },
    { id: 'tone_board', num: '2', label: 'Tone Board' },
    { id: 'studio_console', num: '3', label: 'Studio Console' },
    { id: 'custom_dsp', num: '4', label: 'Custom DSP' },
  ];

  const previewScoreMap = useMemo(() => {
    const map = new Map<number, number>();
    previewData?.scored.forEach((s) => map.set(s.track.id, s.breakdown.compositeScore));
    return map;
  }, [previewData]);

  const previewReasonMap = useMemo(() => {
    const map = new Map<number, string>();
    previewData?.scored.forEach((s) => map.set(s.track.id, s.breakdown.reasons.join(' · ')));
    return map;
  }, [previewData]);

  return (
    <div className="aqua-modal-backdrop" onClick={onClose}>
      <div
        className="aqua-window"
        style={{ width: 1180, maxWidth: '97vw', height: 690, maxHeight: '94vh' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Brushed Metal Window Titlebar */}
        <div className="aqua-window-titlebar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Sparkles size={14} color="#1d4ed8" />
            <span>
              eGenius Engine Studio{' '}
              {mode === 'create' && seedTrack
                ? `— Seed: "${seedTrack.title}" (${seedTrack.artist})`
                : playlist
                ? `— ${playlist.name}`
                : ''}
            </span>
          </div>
          <AquaButton type="button" style={{ padding: '1px 6px' }} onClick={onClose}>
            <X size={13} />
          </AquaButton>
        </div>

        {/* 3-Column Body */}
        <div style={{ flex: 1, display: 'flex', minHeight: 0, overflow: 'hidden' }}>
          {/* Column 1: Saved Profiles Sidebar */}
          <ProfileSwitcher
            builtInProfiles={builtInProfiles}
            userProfiles={userProfiles}
            selectedProfileId={selectedProfileId}
            selectedProfile={selectedProfile}
            canApply={canApply}
            busy={busy}
            onSelectProfile={loadProfileIntoDraft}
            onNewProfile={() => {
              setSaveAsName(selectedProfile ? `${selectedProfile.name} Copy` : 'My Custom Engine');
              setSaveAsDesc(selectedProfile?.description || '');
              setShowSaveAsBox(true);
            }}
            onSaveProfile={() => void handleSaveProfile(false, false)}
            onToggleSaveAs={() => {
              setSaveAsName(selectedProfile ? `${selectedProfile.name} Custom` : 'My Custom Engine');
              setSaveAsDesc(selectedProfile?.description || '');
              setShowSaveAsBox((prev) => !prev);
            }}
            onSetDefault={() => void handleSetDefault()}
            onDeleteProfile={() => void handleDeleteProfile()}
          />

          {/* Column 2: 4-Stage Aqua Workbench */}
          <div
            style={{
              flex: 1,
              minWidth: 0,
              display: 'flex',
              flexDirection: 'column',
              background: '#f5f6f8',
              borderRight: '1px solid #b5bdca',
              overflow: 'hidden',
            }}
          >
            {/* Segmented Stage Bar (+ Engine / Mix Count controls on Tabs 2–4) */}
            <div
              style={{
                padding: '10px 14px',
                borderBottom: '1px solid #cbd2dd',
                background: 'linear-gradient(180deg, #eef1f5 0%, #e1e6ee 100%)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                <div className="segmented-group" style={{ display: 'inline-flex' }}>
                  {stageTabs.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      className={`segmented-btn ${activeTab === tab.id ? 'active' : ''}`}
                      onClick={() => handleTabSwitch(tab.id)}
                      style={{ fontSize: 11.5 }}
                    >
                      {tab.num}. {tab.label}
                    </button>
                  ))}
                </div>

                {activeTab !== 'genius_mix' && (
                  <EngineSelector
                    engine={engine}
                    sonicEnabled={sonicEnabled}
                    onEngineChange={setEngine}
                  />
                )}
              </div>

              {activeTab !== 'genius_mix' && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 11, fontWeight: 700, color: '#334155' }}>Tracks:</span>
                    <div className="segmented-group">
                      {TRACK_COUNT_PRESETS.map((n) => (
                        <button
                          key={n}
                          type="button"
                          className={`segmented-btn ${limit === n ? 'active' : ''}`}
                          onClick={() => setLimit(n)}
                        >
                          {n}
                        </button>
                      ))}
                    </div>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginLeft: 4 }}>
                      <span style={{ fontSize: 10.5, color: '#475569' }}>Custom:</span>
                      <input
                        ref={customLimitInputRef}
                        type="number"
                        min={5}
                        max={500}
                        className="aqua-input"
                        style={{ width: 62, fontSize: 11.5, padding: '2px 6px', fontFamily: 'var(--font-mono)' }}
                        value={limit}
                        onChange={(e) => setLimit(clampLimit(Number(e.target.value)))}
                      />
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                    <span style={{ fontSize: 11, fontWeight: 700, color: '#334155' }}>Mix Depth:</span>
                    <AquaSelect
                      style={{ fontSize: 11, padding: '2px 7px' }}
                      value={mixMode}
                      onChange={(e) => setMixMode(e.target.value as 'hits' | 'balanced' | 'deep')}
                    >
                      <option value="hits">Hits</option>
                      <option value="balanced">Balanced</option>
                      <option value="deep">Deep Cuts</option>
                    </AquaSelect>
                  </div>
                </div>
              )}
            </div>

            {showSaveAsBox && (
              <div
                style={{
                  margin: '10px 14px 0',
                  padding: 10,
                  borderRadius: 6,
                  background: '#eef4ff',
                  border: '1px solid #93c5fd',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <input
                  type="text"
                  className="aqua-input"
                  placeholder="Profile Name..."
                  value={saveAsName}
                  onChange={(e) => setSaveAsName(e.target.value)}
                  style={{ flex: '1 1 180px' }}
                />
                <input
                  type="text"
                  className="aqua-input"
                  placeholder="Short description (optional)"
                  value={saveAsDesc}
                  onChange={(e) => setSaveAsDesc(e.target.value)}
                  style={{ flex: '2 1 220px' }}
                />
                <AquaButton
                  type="button"
                  variant="primary"
                  disabled={busy}
                  onClick={() => void handleSaveProfile(true, false)}
                >
                  Create Profile
                </AquaButton>
                <AquaButton type="button" onClick={() => setShowSaveAsBox(false)}>
                  Cancel
                </AquaButton>
              </div>
            )}

            {/* Main Workbench Scroll Area */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '12px 14px' }}>
              {activeTab !== 'genius_mix' && (
                <EngineOptionsBanner
                  engine={engine}
                  blissMode={blissMode}
                  blissMetric={blissMetric}
                  lbRadioMode={lbRadioMode}
                  onBlissModeChange={setBlissMode}
                  onBlissMetricChange={setBlissMetric}
                  onLbRadioModeChange={setLbRadioMode}
                />
              )}

              {/* Tab 1: Genius Mix (Dropdown-Only Preset Mode) */}
              {activeTab === 'genius_mix' && (
                <GeniusMix
                  engine={engine}
                  sonicEnabled={sonicEnabled}
                  blissMode={blissMode}
                  blissMetric={blissMetric}
                  lbRadioMode={lbRadioMode}
                  basicCfg={basicCfg}
                  limit={limit}
                  mixMode={mixMode}
                  limitSelectRef={limitSelectRef}
                  onEngineChange={setEngine}
                  onBlissModeChange={setBlissMode}
                  onBlissMetricChange={setBlissMetric}
                  onLbRadioModeChange={setLbRadioMode}
                  onSelectPreset={(cfg) => setBasicCfg(cfg)}
                  onLimitChange={(n) => setLimit(clampLimit(n))}
                  onMixModeChange={setMixMode}
                  onPromoteToToneBoard={() => handleTabSwitch('tone_board')}
                />
              )}

              {/* Tab 2: Tone Board (6 High-Level Percentage Sliders) */}
              {activeTab === 'tone_board' && (
                <ToneBoard
                  engine={engine}
                  basicCfg={basicCfg}
                  onChange={setBasicCfg}
                  onPromoteToStudioConsole={() => handleTabSwitch('studio_console')}
                />
              )}

              {/* Tab 3: Studio Console (Multi-Signal Weights & Distance Math) */}
              {activeTab === 'studio_console' && (
                <StudioConsole
                  advCfg={advCfg}
                  onChange={setAdvCfg}
                  onExportToScript={() => handleTabSwitch('custom_dsp')}
                />
              )}

              {/* Tab 4: Custom DSP (Formula Expression & Custom DSP Script) */}
              {activeTab === 'custom_dsp' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <AquaGroupBox style={{ padding: 10 }}>
                    <CustomDsp
                      dspMode={dspMode}
                      formulaCfg={formulaCfg}
                      scriptCfg={scriptCfg}
                      filterInputRef={filterInputRef}
                      scoreTextareaRef={scoreTextareaRef}
                      scriptTextareaRef={scriptTextareaRef}
                      previewLoading={previewLoading}
                      onModeChange={handleDspModeChange}
                      onFocusField={(field) => setActiveField(field)}
                      onRunPreview={() => void runLivePreview()}
                      onFormulaChange={setFormulaCfg}
                      onScriptChange={setScriptCfg}
                    />

                    {/* Validation Badge */}
                    <div style={{ marginTop: 8, fontSize: 11 }}>
                      {validationState.valid ? (
                        <span style={{ color: '#15803d', fontWeight: 600 }}>
                          ✓ AST Valid ({validationState.nodeCount ?? 0} nodes
                          {typeof validationState.sampleOutput === 'number'
                            ? ` · sample = ${validationState.sampleOutput.toFixed(3)}`
                            : ''}
                          )
                        </span>
                      ) : (
                        <div
                          style={{
                            padding: '5px 8px',
                            borderRadius: 5,
                            background: '#fef2f2',
                            border: '1px solid #fca5a5',
                            color: '#991b1b',
                            fontFamily: 'var(--font-mono)',
                          }}
                        >
                          {validationState.error}
                        </div>
                      )}
                    </div>

                    {/* Variable & Function Chips */}
                    <div style={{ marginTop: 8, borderTop: '1px solid #cbd5e1', paddingTop: 7 }}>
                      <button
                        type="button"
                        style={{
                          background: 'none',
                          border: 'none',
                          padding: 0,
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 4,
                          fontSize: 11,
                          fontWeight: 700,
                          color: '#334155',
                        }}
                        onClick={() => setShowRefBar((p) => !p)}
                      >
                        {showRefBar ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        Cross-Engine Variables &amp; Math Functions (click to insert)
                      </button>
                      {showRefBar && (
                        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 5 }}>
                          {VARIABLE_REFERENCE_GROUPS.map((grp) => (
                            <div key={grp.label} style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                              <span style={{ fontSize: 10, fontWeight: 700, color: '#64748b', minWidth: 96 }}>
                                {grp.label}
                              </span>
                              {grp.tokens.map((tok) => (
                                <AquaButton
                                  key={tok}
                                  type="button"
                                  style={{
                                    padding: '1px 5px',
                                    fontSize: 9.5,
                                    fontFamily: 'var(--font-mono)',
                                    background: '#ffffff',
                                  }}
                                  onClick={() => insertTokenAtCursor(tok)}
                                >
                                  {tok}
                                </AquaButton>
                              ))}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </AquaGroupBox>
                </div>
              )}
            </div>
          </div>

          {/* Column 3: Live "Genius Preview" Sidebar */}
          <LivePreviewSidebar
            seedTrack={seedTrack}
            libraryTracks={libraryTracks}
            previewSeedId={previewSeedId}
            previewSeedTrack={previewSeedTrack}
            previewLoading={previewLoading}
            previewError={previewError}
            previewData={previewData}
            previewScoreMap={previewScoreMap}
            previewReasonMap={previewReasonMap}
            rankDeltas={rankDeltas}
            onRefreshPreview={() => void runLivePreview()}
            onSelectSeedId={(id) => {
              prevRankMapRef.current = new Map();
              setRankDeltas(new Map());
              setPreviewSeedId(id);
            }}
          />
        </div>

        {/* Footer */}
        <div
          style={{
            padding: '10px 16px',
            borderTop: '1px solid #9da6b4',
            background: '#dfe4ec',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <div style={{ fontSize: 11, color: '#15803d', fontWeight: 600 }}>
            {statusMsg && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <CheckCircle2 size={13} /> {statusMsg}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <AquaButton type="button" onClick={onClose}>
              Cancel
            </AquaButton>
            <AquaButton
              type="button"
              variant="primary"
              disabled={!canApply}
              onClick={() => void handleApplyClick()}
            >
              {busy
                ? 'Generating...'
                : mode === 'create'
                ? 'Start eGenius Radio'
                : 'Apply & Refresh Mix'}
            </AquaButton>
          </div>
        </div>
      </div>
    </div>
  );
};
