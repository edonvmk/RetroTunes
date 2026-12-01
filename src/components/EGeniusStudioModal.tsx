import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronRight, Code2, Plus, Save, Sliders, Sparkles, Trash2, X } from 'lucide-react';
import { invokeRpc } from '../bridge';
import type {
  EGeniusAdvancedConfig,
  EGeniusBasicConfig,
  EGeniusFormulaConfig,
  EGeniusProfileConfig,
  EGeniusProfileRecord,
  EGeniusProfileTier,
  EGeniusScriptConfig,
  PlaylistRow,
  TrackRow,
} from '../types';

interface EGeniusStudioModalProps {
  mode: 'create' | 'customize';
  seedTrack?: TrackRow | null;
  playlist?: PlaylistRow | null;
  profiles: EGeniusProfileRecord[];
  onProfilesChanged: () => Promise<void> | void;
  onApply: (payload: {
    profileId?: number;
    profile: EGeniusProfileConfig;
    limit: 25 | 50;
    mixMode: 'hits' | 'balanced' | 'deep';
  }) => Promise<void>;
  onClose: () => void;
}

const DEFAULT_BASIC: EGeniusBasicConfig = {
  sonicSimilarity: 55,
  genreCohesion: 65,
  sceneDiscovery: 70,
  popularityBias: 35,
  eraProximity: 45,
  personalTaste: 60,
};

const DEFAULT_ADVANCED: EGeniusAdvancedConfig = {
  wSonic: 0.25,
  wGenre: 0.2,
  wScene: 0.25,
  wPopularity: 0.1,
  wEra: 0.1,
  wTaste: 0.1,
  wVariant: 0.05,
  alpha: 0.65,
  useCsls: true,
  genreMode: 'asym_cosine',
  popMode: 'linear',
  normalization: 'relative',
  minArtistGap: 8,
  maxPerAlbum: 1,
  excludeLive: true,
  excludeInstrumental: true,
};

const DEFAULT_FORMULA: EGeniusFormulaConfig = {
  filter: 'user.loved != -1 && track.is_live == 0 && track.is_instrumental == 0',
  score: 'sonic.csls * 0.30 + genre.asym_cosine * 0.25 + lb.similar_artist * 0.20 + pop.log_ratio * 0.10 + user.taste_likeliness * 0.15',
  minArtistGap: 8,
  maxPerAlbum: 1,
};

const DEFAULT_SCRIPT: EGeniusScriptConfig = {
  code: [
    'if (user.loved == -1) { return 0; }',
    'let core = sonic.csls * 0.40 + genre.asym_cosine * 0.30 + user.taste_likeliness * 0.30;',
    'if (user.loved == 1) { core = core + 0.15; }',
    'return clamp(core, 0, 1.5);',
  ].join('\n'),
  includeDisliked: false,
  minArtistGap: 8,
  maxPerAlbum: 1,
};

const VARIABLE_REFERENCE_GROUPS: { label: string; tokens: string[] }[] = [
  {
    label: 'sonic.*',
    tokens: [
      'sonic.csls',
      'sonic.sim',
      'sonic.z_sim',
      'sonic.hex_match',
      'sonic.hex_prefix_match',
      'sonic.bpm_ratio',
      'sonic.energy',
      'sonic.tempo',
      'sonic.grit',
      'sonic.brightness',
      'sonic.low_end',
      'sonic.dynamics',
      'sonic.harmony',
      'sonic.rhythm',
    ],
  },
  {
    label: 'genre.*',
    tokens: ['genre.raw', 'genre.pmi', 'genre.asym_cosine'],
  },
  {
    label: 'lb.* & pop.*',
    tokens: [
      'lb.track_plays',
      'lb.track_listeners',
      'lb.artist_top_plays',
      'lb.artist_total_plays',
      'lb.replay_ratio',
      'lb.similar_artist',
      'pop.relative',
      'pop.log_ratio',
      'pop.rarity',
    ],
  },
  {
    label: 'track.* & user.*',
    tokens: [
      'track.year',
      'track.era_sim',
      'track.duration',
      'track.is_live',
      'track.is_instrumental',
      'track.variant_sim',
      'user.loved',
      'user.rating',
      'user.play_count',
      'user.taste_likeliness',
    ],
  },
  {
    label: 'Math Helpers',
    tokens: [
      'ln(x)',
      'log10(x)',
      'sqrt(x)',
      'abs(x)',
      'min(a, b)',
      'max(a, b)',
      'clamp(x, 0, 1)',
      'pow(x, y)',
      'round(x)',
    ],
  },
];

function basicToAdvanced(basic: EGeniusBasicConfig): EGeniusAdvancedConfig {
  const sum = Math.max(
    1,
    basic.sonicSimilarity +
      basic.genreCohesion +
      basic.sceneDiscovery +
      basic.popularityBias +
      basic.eraProximity +
      basic.personalTaste
  );
  return {
    ...DEFAULT_ADVANCED,
    wSonic: Number((basic.sonicSimilarity / sum).toFixed(2)),
    wGenre: Number((basic.genreCohesion / sum).toFixed(2)),
    wScene: Number((basic.sceneDiscovery / sum).toFixed(2)),
    wPopularity: Number((basic.popularityBias / sum).toFixed(2)),
    wEra: Number((basic.eraProximity / sum).toFixed(2)),
    wTaste: Number((basic.personalTaste / sum).toFixed(2)),
    wVariant: 0.08,
  };
}

function advancedToFormula(adv: EGeniusAdvancedConfig): EGeniusFormulaConfig {
  const sonicTerm = adv.useCsls
    ? 'sonic.csls'
    : adv.normalization === 'relative'
    ? 'sonic.z_sim'
    : 'sonic.sim';
  const popTerm = adv.popMode === 'log_ratio' ? 'pop.log_ratio' : 'pop.relative';
  const genreTerm =
    adv.genreMode === 'raw'
      ? 'genre.raw'
      : adv.genreMode === 'pmi'
      ? 'genre.pmi'
      : 'genre.asym_cosine';
  const filterParts = ['user.loved != -1'];
  if (adv.excludeLive !== false) filterParts.push('track.is_live == 0');
  if (adv.excludeInstrumental !== false) filterParts.push('track.is_instrumental == 0');
  const score = [
    `(${adv.wSonic.toFixed(2)} * ${sonicTerm})`,
    `(${adv.wGenre.toFixed(2)} * ${genreTerm})`,
    `(${adv.wScene.toFixed(2)} * max(genre.raw, lb.similar_artist))`,
    `(${adv.wPopularity.toFixed(2)} * ${popTerm})`,
    `(${adv.wEra.toFixed(2)} * track.era_sim)`,
    `(${adv.wTaste.toFixed(2)} * user.taste_likeliness)`,
    `(${adv.wVariant.toFixed(2)} * track.variant_sim)`,
  ].join(' + ');
  return {
    filter: filterParts.join(' && '),
    score,
    minArtistGap: adv.minArtistGap,
    maxPerAlbum: adv.maxPerAlbum,
  };
}

function advancedToScript(adv: EGeniusAdvancedConfig): EGeniusScriptConfig {
  const formula = advancedToFormula(adv);
  const lines = ['if (user.loved == -1) { return 0; }'];
  if (adv.excludeLive !== false) {
    lines.push('if (track.is_live == 1) { return 0; }');
  }
  if (adv.excludeInstrumental !== false) {
    lines.push('if (track.is_instrumental == 1) { return 0; }');
  }
  lines.push(`let base = ${formula.score};`);
  lines.push('if (user.loved == 1) { base = base * 1.10; }');
  lines.push('return clamp(base, 0, 2);');
  return {
    code: lines.join('\n'),
    includeDisliked: false,
    minArtistGap: adv.minArtistGap,
    maxPerAlbum: adv.maxPerAlbum,
  };
}

export const EGeniusStudioModal: React.FC<EGeniusStudioModalProps> = ({
  mode,
  seedTrack,
  playlist,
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

  const [selectedProfileId, setSelectedProfileId] = useState<number>(initialProfile?.id ?? -1);
  const [tier, setTier] = useState<EGeniusProfileTier>(initialProfile?.config?.tier || 'basic');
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
  const [limit, setLimit] = useState<25 | 50>(playlist?.limit_value === 50 ? 50 : 25);

  const [showRefBar, setShowRefBar] = useState<boolean>(true);
  const [activeField, setActiveField] = useState<'filter' | 'score' | 'script'>('score');
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const scoreTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const scriptTextareaRef = useRef<HTMLTextAreaElement | null>(null);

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

  const selectedProfile = useMemo(
    () => profiles.find((p) => p.id === selectedProfileId) || null,
    [profiles, selectedProfileId]
  );

  const builtInProfiles = useMemo(() => profiles.filter((p) => p.isBuiltIn), [profiles]);
  const userProfiles = useMemo(() => profiles.filter((p) => !p.isBuiltIn), [profiles]);

  const loadProfileIntoDraft = (prof: EGeniusProfileRecord) => {
    setSelectedProfileId(prof.id);
    const nextTier = prof.config?.tier || prof.tier || 'basic';
    setTier(nextTier);
    if (prof.config?.basic) setBasicCfg({ ...DEFAULT_BASIC, ...prof.config.basic });
    else setBasicCfg({ ...DEFAULT_BASIC });
    if (prof.config?.advanced) setAdvCfg({ ...DEFAULT_ADVANCED, ...prof.config.advanced });
    else if (prof.config?.basic) setAdvCfg(basicToAdvanced(prof.config.basic));
    else setAdvCfg({ ...DEFAULT_ADVANCED });
    if (prof.config?.formula) setFormulaCfg({ ...DEFAULT_FORMULA, ...prof.config.formula });
    if (prof.config?.script) setScriptCfg({ ...DEFAULT_SCRIPT, ...prof.config.script });
    setShowSaveAsBox(false);
    setStatusMsg(`Loaded preset "${prof.name}".`);
  };

  const buildCurrentConfig = useCallback((): EGeniusProfileConfig => {
    if (tier === 'basic') return { tier: 'basic', basic: basicCfg };
    if (tier === 'advanced') return { tier: 'advanced', advanced: advCfg };
    if (tier === 'formula') return { tier: 'formula', formula: formulaCfg };
    return { tier: 'script', script: scriptCfg };
  }, [tier, basicCfg, advCfg, formulaCfg, scriptCfg]);

  const runValidation = useCallback(async (): Promise<boolean> => {
    if (tier !== 'formula' && tier !== 'script') {
      setValidationState({ checking: false, valid: true });
      return true;
    }
    setValidationState((prev) => ({ ...prev, checking: true }));
    try {
      if (tier === 'script') {
        const res = await invokeRpc<{
          valid: boolean;
          nodeCount?: number;
          sampleOutput?: number;
          error?: string;
        }>('egenius:validateExpression', { mode: 'script', code: scriptCfg.code || '' });
        setValidationState({ checking: false, ...res });
        return Boolean(res.valid);
      }

      let totalNodes = 0;
      const filterCode = (formulaCfg.filter || '').trim();
      if (filterCode) {
        const fRes = await invokeRpc<{
          valid: boolean;
          nodeCount?: number;
          error?: string;
        }>('egenius:validateExpression', { mode: 'expression', code: filterCode });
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
  }, [tier, formulaCfg.filter, formulaCfg.score, scriptCfg.code]);

  useEffect(() => {
    if (tier !== 'formula' && tier !== 'script') {
      setValidationState({ checking: false, valid: true });
      return;
    }
    const timer = setTimeout(() => {
      void runValidation();
    }, 280);
    return () => clearTimeout(timer);
  }, [tier, runValidation]);

  const insertTokenAtCursor = (token: string) => {
    if (tier === 'formula' && activeField === 'filter') {
      const el = filterInputRef.current;
      const cur = formulaCfg.filter || '';
      const start = el?.selectionStart ?? cur.length;
      const end = el?.selectionEnd ?? cur.length;
      const next = cur.slice(0, start) + token + cur.slice(end);
      setFormulaCfg((p) => ({ ...p, filter: next }));
      return;
    }
    if (tier === 'formula') {
      const el = scoreTextareaRef.current;
      const cur = formulaCfg.score || '';
      const start = el?.selectionStart ?? cur.length;
      const end = el?.selectionEnd ?? cur.length;
      const next = cur.slice(0, start) + token + cur.slice(end);
      setFormulaCfg((p) => ({ ...p, score: next }));
      return;
    }
    if (tier === 'script') {
      const el = scriptTextareaRef.current;
      const cur = scriptCfg.code || '';
      const start = el?.selectionStart ?? cur.length;
      const end = el?.selectionEnd ?? cur.length;
      const next = cur.slice(0, start) + token + cur.slice(end);
      setScriptCfg((p) => ({ ...p, code: next }));
    }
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
      if (fallback) {
        loadProfileIntoDraft(fallback);
      }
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
        selectedProfile && selectedProfile.tier === cfg.tier && JSON.stringify(selectedProfile.config) === JSON.stringify(cfg)
          ? selectedProfile.id
          : undefined;
      await onApply({
        profileId: passId,
        profile: cfg,
        limit,
        mixMode,
      });
      onClose();
    } catch (err) {
      setStatusMsg(`Apply failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const isTier3 = tier === 'formula' || tier === 'script';
  const canApply = !busy && (!isTier3 || validationState.valid);

  return (
    <div className="aqua-modal-backdrop" onClick={onClose}>
      <div
        className="aqua-window"
        style={{ width: 920, maxWidth: '96vw', height: 640, maxHeight: '92vh' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Titlebar */}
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
          <button className="aqua-btn" style={{ padding: '1px 6px' }} onClick={onClose}>
            <X size={13} />
          </button>
        </div>

        {/* Body Split Pane */}
        <div style={{ flex: 1, display: 'flex', minHeight: 0, overflow: 'hidden' }}>
          {/* Left Saved Profiles Sidebar */}
          <div
            style={{
              width: 230,
              minWidth: 230,
              background: '#d6dde6',
              borderRight: '1px solid #8c96a5',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              overflow: 'hidden',
            }}
          >
            <div style={{ flex: 1, overflowY: 'auto', padding: '8px 0' }}>
              <div className="source-section-header">
                <span>BUILT-IN PRESETS</span>
              </div>
              {builtInProfiles.map((prof) => {
                const active = selectedProfileId === prof.id;
                return (
                  <div
                    key={prof.id}
                    className={`source-item ${active ? 'selected' : ''}`}
                    style={{ paddingLeft: 14 }}
                    onClick={() => loadProfileIntoDraft(prof)}
                    title={prof.description}
                  >
                    <div className="source-item-left">
                      <span className="source-item-label">{prof.name}</span>
                    </div>
                    <span className="source-badge" style={{ textTransform: 'uppercase', fontSize: 9 }}>
                      {prof.tier}
                    </span>
                  </div>
                );
              })}

              <div className="source-section-header" style={{ marginTop: 8 }}>
                <span>MY SAVED PROFILES</span>
                <button
                  type="button"
                  style={{
                    background: 'none',
                    border: 'none',
                    cursor: 'pointer',
                    color: '#2563eb',
                    fontWeight: 700,
                    fontSize: 10,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 2,
                  }}
                  onClick={() => {
                    setSaveAsName(selectedProfile ? `${selectedProfile.name} Copy` : 'My Custom Engine');
                    setSaveAsDesc(selectedProfile?.description || '');
                    setShowSaveAsBox(true);
                  }}
                  title="Save current configuration as a new personal profile"
                >
                  <Plus size={11} /> New
                </button>
              </div>
              {userProfiles.length === 0 ? (
                <div style={{ padding: '6px 14px', fontSize: 11, color: '#475569', fontStyle: 'italic' }}>
                  No custom profiles saved yet.
                </div>
              ) : (
                userProfiles.map((prof) => {
                  const active = selectedProfileId === prof.id;
                  return (
                    <div
                      key={prof.id}
                      className={`source-item ${active ? 'selected' : ''}`}
                      style={{ paddingLeft: 14 }}
                      onClick={() => loadProfileIntoDraft(prof)}
                      title={prof.description}
                    >
                      <div className="source-item-left">
                        <span className="source-item-label">{prof.name}</span>
                      </div>
                      <div style={{ display: 'flex', gap: 3, alignItems: 'center' }}>
                        {prof.isDefault && (
                          <span
                            className="source-badge"
                            style={{
                              fontSize: 9,
                              background: active ? 'rgba(255,255,255,0.9)' : '#dcfce7',
                              color: '#166534',
                            }}
                          >
                            Default
                          </span>
                        )}
                        <span className="source-badge" style={{ textTransform: 'uppercase', fontSize: 9 }}>
                          {prof.tier}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Profile Management Action Cluster */}
            <div
              style={{
                padding: 10,
                borderTop: '1px solid #9aa4b4',
                background: '#cbd3de',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
                <button
                  type="button"
                  className="aqua-btn"
                  disabled={!canApply || !selectedProfile || selectedProfile.isBuiltIn}
                  onClick={() => void handleSaveProfile(false, false)}
                  title={
                    selectedProfile?.isBuiltIn
                      ? 'Built-in presets are read-only; use Save As New'
                      : 'Overwrite selected saved profile'
                  }
                >
                  <Save size={11} /> Save
                </button>
                <button
                  type="button"
                  className="aqua-btn"
                  disabled={!canApply}
                  onClick={() => {
                    setSaveAsName(selectedProfile ? `${selectedProfile.name} Custom` : 'My Custom Engine');
                    setSaveAsDesc(selectedProfile?.description || '');
                    setShowSaveAsBox((prev) => !prev);
                  }}
                >
                  <Plus size={11} /> Save As...
                </button>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 5 }}>
                <button
                  type="button"
                  className="aqua-btn"
                  disabled={!canApply || !selectedProfile}
                  onClick={() => void handleSetDefault()}
                >
                  Set as My Default
                </button>
                <button
                  type="button"
                  className="aqua-btn"
                  disabled={busy || !selectedProfile || selectedProfile.isBuiltIn}
                  style={{ color: selectedProfile && !selectedProfile.isBuiltIn ? '#b91c1c' : '#94a3b8' }}
                  title="Delete selected personal profile"
                  onClick={() => void handleDeleteProfile()}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          </div>

          {/* Right Editor Workspace */}
          <div
            style={{
              flex: 1,
              padding: 14,
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              background: '#f3f6fa',
            }}
          >
            {/* Save As Inline Aqua Form */}
            {showSaveAsBox && (
              <div className="epod-capacity-card" style={{ background: '#eff6ff', borderColor: '#60a5fa' }}>
                <div style={{ fontWeight: 700, fontSize: 11.5, marginBottom: 6, color: '#1e3a8a' }}>
                  Save Current Engine as Personal Profile
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.2fr auto auto', gap: 6, alignItems: 'center' }}>
                  <input
                    className="aqua-input"
                    placeholder="Profile Name (e.g. Late Night Chill)"
                    value={saveAsName}
                    onChange={(e) => setSaveAsName(e.target.value)}
                  />
                  <input
                    className="aqua-input"
                    placeholder="Optional short description"
                    value={saveAsDesc}
                    onChange={(e) => setSaveAsDesc(e.target.value)}
                  />
                  <button
                    type="button"
                    className="aqua-btn primary"
                    disabled={busy || !saveAsName.trim()}
                    onClick={() => void handleSaveProfile(true, false)}
                  >
                    Create Profile
                  </button>
                  <button type="button" className="aqua-btn" onClick={() => setShowSaveAsBox(false)}>
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* Top 3-Tier Tab Bar + Length/Depth Controls */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <div className="segmented-group">
                <button
                  type="button"
                  className={`segmented-btn ${tier === 'basic' ? 'active' : ''}`}
                  onClick={() => setTier('basic')}
                >
                  <Sliders size={12} /> Tier 1: Basic Sliders
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${tier === 'advanced' ? 'active' : ''}`}
                  onClick={() => setTier('advanced')}
                >
                  <Sliders size={12} /> Tier 2: Advanced Controls
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${isTier3 ? 'active' : ''}`}
                  onClick={() => setTier(tier === 'script' ? 'script' : 'formula')}
                >
                  <Code2 size={12} /> Tier 3: Formula &amp; Script
                </button>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div className="segmented-group" title="Mix Popularity Depth">
                  {(
                    [
                      { id: 'hits', label: 'Hits' },
                      { id: 'balanced', label: 'Balanced' },
                      { id: 'deep', label: 'Deep Cuts' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      className={`segmented-btn ${mixMode === m.id ? 'active' : ''}`}
                      onClick={() => setMixMode(m.id)}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
                <div className="segmented-group" title="Target Track Count">
                  {([25, 50] as const).map((cnt) => (
                    <button
                      key={cnt}
                      type="button"
                      className={`segmented-btn ${limit === cnt ? 'active' : ''}`}
                      onClick={() => setLimit(cnt)}
                    >
                      {cnt}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* TIER 1: BASIC SLIDERS */}
            {tier === 'basic' && (
              <div className="epod-capacity-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <div>
                    <strong style={{ fontSize: 12.5 }}>Basic Discovery Sliders</strong>
                    <div style={{ fontSize: 11, color: '#475569' }}>
                      Adjust how strongly each musical dimension influences eGenius Radio selection.
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="aqua-btn"
                      onClick={() => {
                        setAdvCfg(basicToAdvanced(basicCfg));
                        setTier('advanced');
                      }}
                    >
                      Fork to Advanced
                    </button>
                    <button
                      type="button"
                      className="aqua-btn"
                      onClick={() => {
                        setFormulaCfg(advancedToFormula(basicToAdvanced(basicCfg)));
                        setTier('formula');
                      }}
                    >
                      Fork to Formula
                    </button>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  {(
                    [
                      {
                        key: 'sonicSimilarity' as const,
                        label: 'Sonic Similarity (bliss-rs CSLS)',
                        hint: 'Acoustic timbre, energy, tempo, and dynamics match',
                      },
                      {
                        key: 'genreCohesion' as const,
                        label: 'Genre Matrix (Asymmetric Cosine)',
                        hint: 'Co-occurrence subgenre closeness across your library',
                      },
                      {
                        key: 'sceneDiscovery' as const,
                        label: 'Scene / Artist Graph (LB + MB)',
                        hint: 'Hop-1 & Hop-2 related artists and ListenBrainz radio graph',
                      },
                      {
                        key: 'eraProximity' as const,
                        label: 'Era Proximity',
                        hint: 'Release-year closeness to the seed recording',
                      },
                      {
                        key: 'popularityBias' as const,
                        label: 'Deep-Cut Rarity / Popularity',
                        hint: 'Artist relative popularity & sublinear crate-digging lift',
                      },
                      {
                        key: 'personalTaste' as const,
                        label: 'Personal Taste Likeliness',
                        hint: 'Your loves, dislikes, stars, and replay affinity profile',
                      },
                    ] as const
                  ).map((item) => (
                    <div
                      key={item.key}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 6,
                        background: '#ffffff',
                        border: '1px solid #cbd5e1',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                        <span style={{ fontWeight: 700, fontSize: 11.5 }}>{item.label}</span>
                        <span
                          style={{
                            fontFamily: 'var(--font-mono)',
                            fontSize: 11,
                            fontWeight: 700,
                            color: '#1d4ed8',
                            background: '#dbeafe',
                            padding: '1px 6px',
                            borderRadius: 4,
                          }}
                        >
                          {basicCfg[item.key]}%
                        </span>
                      </div>
                      <input
                        type="range"
                        className="aqua-slider"
                        min={0}
                        max={100}
                        step={5}
                        value={basicCfg[item.key]}
                        onChange={(e) =>
                          setBasicCfg((prev) => ({ ...prev, [item.key]: Number(e.target.value) }))
                        }
                      />
                      <div style={{ fontSize: 10.5, color: '#64748b', marginTop: 4 }}>{item.hint}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* TIER 2: ADVANCED CONTROLS */}
            {tier === 'advanced' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="epod-capacity-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <strong style={{ fontSize: 12 }}>Signal Weights &amp; Acoustic Debiasing</strong>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="aqua-btn"
                        onClick={() => {
                          setFormulaCfg(advancedToFormula(advCfg));
                          setTier('formula');
                        }}
                      >
                        Fork to JSON Formula
                      </button>
                      <button
                        type="button"
                        className="aqua-btn"
                        onClick={() => {
                          setScriptCfg(advancedToScript(advCfg));
                          setTier('script');
                        }}
                      >
                        Fork to Custom Script
                      </button>
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8 }}>
                    {(
                      [
                        ['wSonic', 'Sonic Weight'],
                        ['wGenre', 'Genre Weight'],
                        ['wScene', 'Scene Weight'],
                        ['wPopularity', 'Popularity Weight'],
                        ['wEra', 'Era Weight'],
                        ['wTaste', 'User Taste Weight'],
                        ['wVariant', 'Variant Parity'],
                      ] as const
                    ).map(([key, label]) => (
                      <div
                        key={key}
                        style={{
                          padding: '6px 8px',
                          background: '#ffffff',
                          border: '1px solid #cbd5e1',
                          borderRadius: 5,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, fontWeight: 700 }}>
                          <span>{label}</span>
                          <span style={{ fontFamily: 'var(--font-mono)', color: '#1d4ed8' }}>
                            {advCfg[key].toFixed(2)}
                          </span>
                        </div>
                        <input
                          type="range"
                          className="aqua-slider"
                          min={0}
                          max={1}
                          step={0.05}
                          value={advCfg[key]}
                          onChange={(e) =>
                            setAdvCfg((prev) => ({ ...prev, [key]: Number(e.target.value) }))
                          }
                        />
                      </div>
                    ))}
                  </div>
                </div>

                <div className="epod-capacity-card">
                  <strong style={{ display: 'block', fontSize: 12, marginBottom: 8 }}>
                    Normalization &amp; Sequencing Rules
                  </strong>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                        Genre Matrix Normalization:
                      </label>
                      <select
                        className="aqua-input"
                        style={{ width: '100%' }}
                        value={advCfg.genreMode || 'asym_cosine'}
                        onChange={(e) =>
                          setAdvCfg((p) => ({
                            ...p,
                            genreMode: e.target.value as 'raw' | 'pmi' | 'asym_cosine',
                          }))
                        }
                      >
                        <option value="asym_cosine">Asymmetric Cosine (Recommended)</option>
                        <option value="pmi">Pointwise Mutual Info (PMI)</option>
                        <option value="raw">Raw Weighted Jaccard</option>
                      </select>
                      {(advCfg.genreMode || 'asym_cosine') === 'asym_cosine' && (
                        <div style={{ marginTop: 6 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5 }}>
                            <span>Asymmetry Alpha:</span>
                            <code>{advCfg.alpha.toFixed(2)}</code>
                          </div>
                          <input
                            type="range"
                            className="aqua-slider"
                            min={0}
                            max={1}
                            step={0.05}
                            value={advCfg.alpha}
                            onChange={(e) =>
                              setAdvCfg((p) => ({ ...p, alpha: Number(e.target.value) }))
                            }
                          />
                        </div>
                      )}
                    </div>

                    <div>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                        Popularity Scaling Mode:
                      </label>
                      <select
                        className="aqua-input"
                        style={{ width: '100%' }}
                        value={advCfg.popMode}
                        onChange={(e) =>
                          setAdvCfg((p) => ({ ...p, popMode: e.target.value as 'linear' | 'log_ratio' }))
                        }
                      >
                        <option value="linear">Relative Depth Curve (linear)</option>
                        <option value="log_ratio">Sublinear Log-Ratio (log_ratio)</option>
                      </select>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 600, margin: '8px 0 3px' }}>
                        Sonic Normalization:
                      </label>
                      <select
                        className="aqua-input"
                        style={{ width: '100%' }}
                        value={advCfg.normalization}
                        onChange={(e) =>
                          setAdvCfg((p) => ({
                            ...p,
                            normalization: e.target.value as 'relative' | 'absolute',
                          }))
                        }
                      >
                        <option value="relative">Relative Library Z-Score Zoom</option>
                        <option value="absolute">Absolute Cosine Space</option>
                      </select>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                        <div>
                          <label style={{ display: 'block', fontSize: 10.5, fontWeight: 600 }}>
                            Min Artist Gap:
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={25}
                            className="aqua-input"
                            style={{ width: '100%' }}
                            value={advCfg.minArtistGap}
                            onChange={(e) =>
                              setAdvCfg((p) => ({ ...p, minArtistGap: Number(e.target.value) || 0 }))
                            }
                          />
                        </div>
                        <div>
                          <label style={{ display: 'block', fontSize: 10.5, fontWeight: 600 }}>
                            Max Per Album:
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={10}
                            className="aqua-input"
                            style={{ width: '100%' }}
                            value={advCfg.maxPerAlbum}
                            onChange={(e) =>
                              setAdvCfg((p) => ({ ...p, maxPerAlbum: Math.max(1, Number(e.target.value) || 1) }))
                            }
                          />
                        </div>
                      </div>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={advCfg.useCsls}
                          onChange={(e) => setAdvCfg((p) => ({ ...p, useCsls: e.target.checked }))}
                        />
                        <span>Use CSLS Hubness Debiasing</span>
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={advCfg.excludeLive !== false}
                          onChange={(e) => setAdvCfg((p) => ({ ...p, excludeLive: e.target.checked }))}
                        />
                        <span>Exclude Live Versions</span>
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={advCfg.excludeInstrumental !== false}
                          onChange={(e) =>
                            setAdvCfg((p) => ({ ...p, excludeInstrumental: e.target.checked }))
                          }
                        />
                        <span>Exclude Instrumentals</span>
                      </label>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* TIER 3: FORMULA & CUSTOM SCRIPT EDITOR */}
            {isTier3 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="epod-capacity-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
                    <div className="segmented-group">
                      <button
                        type="button"
                        className={`segmented-btn ${tier === 'formula' ? 'active' : ''}`}
                        onClick={() => setTier('formula')}
                      >
                        JSON Formula (filter + score)
                      </button>
                      <button
                        type="button"
                        className={`segmented-btn ${tier === 'script' ? 'active' : ''}`}
                        onClick={() => setTier('script')}
                      >
                        Custom Script (let / if-else / return)
                      </button>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <button
                        type="button"
                        className="aqua-btn"
                        onClick={() => void runValidation()}
                      >
                        Validate AST
                      </button>
                      {validationState.checking ? (
                        <span style={{ fontSize: 11, color: '#475569' }}>Checking AST...</span>
                      ) : validationState.valid ? (
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 700,
                            padding: '2px 8px',
                            borderRadius: 10,
                            background: '#dcfce7',
                            color: '#166534',
                            border: '1px solid #86efac',
                          }}
                        >
                          Valid AST ({validationState.nodeCount ?? 0} nodes · sample: {validationState.sampleOutput ?? 0})
                        </span>
                      ) : (
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 700,
                            padding: '2px 8px',
                            borderRadius: 10,
                            background: '#fee2e2',
                            color: '#b91c1c',
                            border: '1px solid #fca5a5',
                          }}
                        >
                          Syntax / Sandbox Error
                        </span>
                      )}
                    </div>
                  </div>

                  {tier === 'formula' ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div>
                        <label style={{ display: 'block', fontSize: 11, fontWeight: 700, marginBottom: 3 }}>
                          Filter Expression (0 excludes track, optional):
                        </label>
                        <input
                          ref={filterInputRef}
                          className="aqua-input"
                          style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
                          placeholder="user.loved != -1 && sonic.csls >= 0.35"
                          value={formulaCfg.filter || ''}
                          onFocus={() => setActiveField('filter')}
                          onChange={(e) => setFormulaCfg((p) => ({ ...p, filter: e.target.value }))}
                        />
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: 11, fontWeight: 700, marginBottom: 3 }}>
                          Score Expression:
                        </label>
                        <textarea
                          ref={scoreTextareaRef}
                          className="aqua-input"
                          rows={4}
                          style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: 11.5, resize: 'vertical' }}
                          value={formulaCfg.score}
                          onFocus={() => setActiveField('score')}
                          onChange={(e) => setFormulaCfg((p) => ({ ...p, score: e.target.value }))}
                        />
                      </div>
                      <div style={{ display: 'flex', gap: 12 }}>
                        <div>
                          <label style={{ fontSize: 11, fontWeight: 600, marginRight: 6 }}>Min Artist Gap:</label>
                          <input
                            type="number"
                            min={0}
                            max={25}
                            className="aqua-input"
                            style={{ width: 64 }}
                            value={formulaCfg.minArtistGap ?? 8}
                            onChange={(e) =>
                              setFormulaCfg((p) => ({ ...p, minArtistGap: Number(e.target.value) || 0 }))
                            }
                          />
                        </div>
                        <div>
                          <label style={{ fontSize: 11, fontWeight: 600, marginRight: 6 }}>Max Per Album:</label>
                          <input
                            type="number"
                            min={1}
                            max={10}
                            className="aqua-input"
                            style={{ width: 64 }}
                            value={formulaCfg.maxPerAlbum ?? 1}
                            onChange={(e) =>
                              setFormulaCfg((p) => ({
                                ...p,
                                maxPerAlbum: Math.max(1, Number(e.target.value) || 1),
                              }))
                            }
                          />
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div>
                        <label style={{ display: 'block', fontSize: 11, fontWeight: 700, marginBottom: 3 }}>
                          Sandboxed Custom Script (`let` / `if-else` / `return`; score &le; 0 excludes):
                        </label>
                        <textarea
                          ref={scriptTextareaRef}
                          className="aqua-input"
                          rows={7}
                          style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: 11.5, resize: 'vertical' }}
                          value={scriptCfg.code}
                          onFocus={() => setActiveField('script')}
                          onChange={(e) => setScriptCfg((p) => ({ ...p, code: e.target.value }))}
                        />
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 600, cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={Boolean(scriptCfg.includeDisliked)}
                            onChange={(e) =>
                              setScriptCfg((p) => ({ ...p, includeDisliked: e.target.checked }))
                            }
                          />
                          <span>Pass Disliked (`user.loved == -1`) tracks to script (override hard exclusion)</span>
                        </label>
                        <div style={{ display: 'flex', gap: 10 }}>
                          <div>
                            <label style={{ fontSize: 11, fontWeight: 600, marginRight: 5 }}>Min Gap:</label>
                            <input
                              type="number"
                              min={0}
                              max={25}
                              className="aqua-input"
                              style={{ width: 60 }}
                              value={scriptCfg.minArtistGap ?? 8}
                              onChange={(e) =>
                                setScriptCfg((p) => ({ ...p, minArtistGap: Number(e.target.value) || 0 }))
                              }
                            />
                          </div>
                          <div>
                            <label style={{ fontSize: 11, fontWeight: 600, marginRight: 5 }}>Max/Album:</label>
                            <input
                              type="number"
                              min={1}
                              max={10}
                              className="aqua-input"
                              style={{ width: 60 }}
                              value={scriptCfg.maxPerAlbum ?? 1}
                              onChange={(e) =>
                                setScriptCfg((p) => ({
                                  ...p,
                                  maxPerAlbum: Math.max(1, Number(e.target.value) || 1),
                                }))
                              }
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {!validationState.valid && validationState.error && (
                    <div
                      style={{
                        marginTop: 8,
                        padding: '6px 10px',
                        borderRadius: 5,
                        background: '#fef2f2',
                        border: '1px solid #fca5a5',
                        color: '#991b1b',
                        fontFamily: 'var(--font-mono)',
                        fontSize: 11,
                      }}
                    >
                      {validationState.error}
                    </div>
                  )}

                  {/* Collapsible Reference Pill Bar */}
                  <div style={{ marginTop: 10, borderTop: '1px solid #cbd5e1', paddingTop: 8 }}>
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
                      Available Variables &amp; Math Functions Reference (click token to insert)
                    </button>
                    {showRefBar && (
                      <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 5 }}>
                        {VARIABLE_REFERENCE_GROUPS.map((grp) => (
                          <div key={grp.label} style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: 10, fontWeight: 700, color: '#64748b', minWidth: 78 }}>
                              {grp.label}
                            </span>
                            {grp.tokens.map((tok) => (
                              <button
                                key={tok}
                                type="button"
                                className="aqua-btn"
                                style={{
                                  padding: '1px 6px',
                                  fontSize: 10,
                                  fontFamily: 'var(--font-mono)',
                                  background: '#ffffff',
                                }}
                                onClick={() => insertTokenAtCursor(tok)}
                              >
                                {tok}
                              </button>
                            ))}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Modal Footer */}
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
            <button type="button" className="aqua-btn" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="aqua-btn primary"
              disabled={!canApply}
              onClick={() => void handleApplyClick()}
            >
              {busy
                ? 'Generating...'
                : mode === 'create'
                ? 'Start eGenius Radio'
                : 'Apply & Refresh Mix'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
