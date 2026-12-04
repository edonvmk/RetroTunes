import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Play,
  Plus,
  RefreshCw,
  Save,
  Sliders,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { invokeRpc } from '../bridge';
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
} from '../types';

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

const TRACK_COUNT_PRESETS = [10, 25, 50, 75, 100] as const;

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
  score:
    'sonic.csls * 0.30 + genre.asym_cosine * 0.25 + lb.similar_artist * 0.20 + pop.log_ratio * 0.10 + user.taste_likeliness * 0.15',
  minArtistGap: 8,
  maxPerAlbum: 1,
};

const DEFAULT_SCRIPT: EGeniusScriptConfig = {
  code: [
    'if (user.loved == -1) { return 0; }',
    'let core = rtunes.composite * 0.45 + bliss.euclidean_sim * 0.30 + lb.radio_score * 0.25;',
    'if (user.loved == 1) { core = core + 0.15; }',
    'return clamp(core, 0, 1.5);',
  ].join('\n'),
  includeDisliked: false,
  minArtistGap: 8,
  maxPerAlbum: 1,
};

const VARIABLE_REFERENCE_GROUPS: { label: string; tokens: string[] }[] = [
  {
    label: 'rtunes.* & bliss.*',
    tokens: [
      'rtunes.composite',
      'rtunes.scene',
      'rtunes.era',
      'rtunes.variant_sim',
      'bliss.euclidean_sim',
      'bliss.cosine_sim',
      'bliss.chain_step_sim',
      'bliss.csls',
      'bliss.z_sim',
      'bliss.bpm_ratio',
      'bliss.hex_match',
    ],
  },
  {
    label: 'sonic.* (8D)',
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
      'lb.radio_score',
      'lb.similar_artist',
      'lb.track_plays',
      'lb.track_listeners',
      'lb.artist_top_plays',
      'lb.artist_total_plays',
      'lb.replay_ratio',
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

function clampLimit(raw: number): number {
  if (!Number.isFinite(raw)) return 25;
  return Math.max(5, Math.min(500, Math.round(raw)));
}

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

function advancedToFormula(adv: EGeniusAdvancedConfig, engine: EGeniusEngine): EGeniusFormulaConfig {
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

  let score: string;
  if (engine === 'bliss_acoustic') {
    score = [
      `(${adv.wSonic.toFixed(2)} * bliss.euclidean_sim)`,
      `(${adv.wGenre.toFixed(2)} * ${genreTerm})`,
      `(${adv.wTaste.toFixed(2)} * user.taste_likeliness)`,
      `(${adv.wEra.toFixed(2)} * track.era_sim)`,
      `(0.15 * bliss.bpm_ratio)`,
    ].join(' + ');
  } else if (engine === 'listenbrainz_radio') {
    score = [
      `(${adv.wScene.toFixed(2)} * lb.radio_score)`,
      `(${adv.wGenre.toFixed(2)} * ${genreTerm})`,
      `(${adv.wTaste.toFixed(2)} * user.taste_likeliness)`,
      `(${adv.wPopularity.toFixed(2)} * ${popTerm})`,
      `(${adv.wSonic.toFixed(2)} * ${sonicTerm})`,
    ].join(' + ');
  } else {
    score = [
      `(${adv.wSonic.toFixed(2)} * ${sonicTerm})`,
      `(${adv.wGenre.toFixed(2)} * ${genreTerm})`,
      `(${adv.wScene.toFixed(2)} * max(genre.raw, lb.similar_artist))`,
      `(${adv.wPopularity.toFixed(2)} * ${popTerm})`,
      `(${adv.wEra.toFixed(2)} * track.era_sim)`,
      `(${adv.wTaste.toFixed(2)} * user.taste_likeliness)`,
      `(${adv.wVariant.toFixed(2)} * track.variant_sim)`,
    ].join(' + ');
  }

  return {
    filter: filterParts.join(' && '),
    score,
    minArtistGap: adv.minArtistGap,
    maxPerAlbum: adv.maxPerAlbum,
  };
}

function advancedToScript(adv: EGeniusAdvancedConfig, engine: EGeniusEngine): EGeniusScriptConfig {
  const formula = advancedToFormula(adv, engine);
  const lines = ['if (user.loved == -1) { return 0; }'];
  if (adv.excludeLive !== false) lines.push('if (track.is_live == 1) { return 0; }');
  if (adv.excludeInstrumental !== false) lines.push('if (track.is_instrumental == 1) { return 0; }');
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

const ENGINE_META: Record<
  EGeniusEngine,
  { name: string; badge: string; desc: string }
> = {
  rtunes_hybrid: {
    name: 'rTunes Hybrid Engine',
    badge: 'Hybrid',
    desc: 'Blends bliss-rs Sonic DNA (CSLS), Asymmetric Cosine genre map, ListenBrainz/MB scene graph, era & personal taste.',
  },
  bliss_acoustic: {
    name: 'bliss-rs Pure Acoustic',
    badge: 'bliss-rs',
    desc: 'Pure acoustic proximity in 8D timbre/tempo/dynamics space with optional Seed-Anchored or Chained DJ Path sequencing.',
  },
  listenbrainz_radio: {
    name: 'ListenBrainz Radio',
    badge: 'LB Radio',
    desc: 'Queries ListenBrainz /1/lb-radio/ similar-artist discovery (Easy / Medium / Hard) filtered against your owned library.',
  },
};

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

  const [selectedProfileId, setSelectedProfileId] = useState<number>(initialProfile?.id ?? -1);
  const [sonicEnabled, setSonicEnabled] = useState<boolean>(true);
  useEffect(() => {
    void invokeRpc<{ sonicEnabled?: boolean }>('settings:get')
      .then((cfg) => {
        if (cfg && cfg.sonicEnabled === false) setSonicEnabled(false);
      })
      .catch(() => {});
  }, []);
  const [tier, setTier] = useState<EGeniusProfileTier>(initialProfile?.config?.tier || 'basic');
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
  const [activeField, setActiveField] = useState<'filter' | 'score' | 'script'>('score');
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const scoreTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const scriptTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const customLimitInputRef = useRef<HTMLInputElement | null>(null);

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
        customLimitInputRef.current?.focus();
        customLimitInputRef.current?.select();
      }, 60);
      return () => clearTimeout(t);
    }
  }, [focusField]);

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
    setStatusMsg(`Loaded "${prof.name}" (${nextTier})`);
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

  const handleTierSwitch = (nextTier: EGeniusProfileTier) => {
    if (tier === 'basic' && nextTier === 'advanced') {
      setAdvCfg(basicToAdvanced(basicCfg));
    } else if (tier === 'basic' && nextTier === 'formula') {
      setFormulaCfg(advancedToFormula(basicToAdvanced(basicCfg), engine));
    } else if (tier === 'basic' && nextTier === 'script') {
      setScriptCfg(advancedToScript(basicToAdvanced(basicCfg), engine));
    } else if (tier === 'advanced' && nextTier === 'formula') {
      setFormulaCfg(advancedToFormula(advCfg, engine));
    } else if (tier === 'advanced' && nextTier === 'script') {
      setScriptCfg(advancedToScript(advCfg, engine));
    } else if (tier === 'formula' && nextTier === 'script') {
      setScriptCfg({
        code: [
          formulaCfg.filter ? `if (!(${formulaCfg.filter})) { return 0; }` : 'if (user.loved == -1) { return 0; }',
          `return clamp(${formulaCfg.score || 'rtunes.composite'}, 0, 2);`,
        ].join('\n'),
        includeDisliked: false,
        minArtistGap: formulaCfg.minArtistGap ?? 8,
        maxPerAlbum: formulaCfg.maxPerAlbum ?? 1,
      });
    }
    setTier(nextTier);
  };

  const runValidation = useCallback(async (): Promise<boolean> => {
    if (tier === 'basic' || tier === 'advanced') {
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
  }, [tier, formulaCfg.filter, formulaCfg.score, scriptCfg.code]);

  useEffect(() => {
    if (tier !== 'formula' && tier !== 'script') {
      setValidationState({ checking: false, valid: true });
      return;
    }
    const timer = setTimeout(() => {
      void runValidation();
    }, 260);
    return () => clearTimeout(timer);
  }, [tier, runValidation]);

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
    if (tier === 'script') return;
    if (!previewSeedTrack?.id && !seedTrack?.id) return;
    const timer = setTimeout(() => {
      void runLivePreview();
    }, 200);
    return () => clearTimeout(timer);
  }, [
    tier,
    previewSeedTrack?.id,
    seedTrack?.id,
    engine,
    blissMode,
    blissMetric,
    lbRadioMode,
    mixMode,
    basicCfg,
    advCfg,
    formulaCfg,
    runLivePreview,
  ]);

  // Run initial preview once if opened directly onto a Tab 4 profile
  const didInitialScriptPreview = useRef(false);
  useEffect(() => {
    if (tier === 'script' && !didInitialScriptPreview.current && (previewSeedTrack?.id || seedTrack?.id)) {
      didInitialScriptPreview.current = true;
      void runLivePreview();
    }
  }, [tier, previewSeedTrack?.id, seedTrack?.id, runLivePreview]);

  const insertTokenAtCursor = (token: string) => {
    if (tier === 'formula' && activeField === 'filter') {
      const el = filterInputRef.current;
      const cur = formulaCfg.filter || '';
      const start = el?.selectionStart ?? cur.length;
      const end = el?.selectionEnd ?? cur.length;
      setFormulaCfg((p) => ({ ...p, filter: cur.slice(0, start) + token + cur.slice(end) }));
      return;
    }
    if (tier === 'formula') {
      const el = scoreTextareaRef.current;
      const cur = formulaCfg.score || '';
      const start = el?.selectionStart ?? cur.length;
      const end = el?.selectionEnd ?? cur.length;
      setFormulaCfg((p) => ({ ...p, score: cur.slice(0, start) + token + cur.slice(end) }));
      return;
    }
    if (tier === 'script') {
      const el = scriptTextareaRef.current;
      const cur = scriptCfg.code || '';
      const start = el?.selectionStart ?? cur.length;
      const end = el?.selectionEnd ?? cur.length;
      setScriptCfg((p) => ({ ...p, code: cur.slice(0, start) + token + cur.slice(end) }));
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

  const isFormulaOrScript = tier === 'formula' || tier === 'script';
  const canApply = !busy && (!isFormulaOrScript || validationState.valid);

  const stageTabs: { id: EGeniusProfileTier; num: string; label: string }[] = [
    { id: 'basic', num: '1', label: 'Genius Mix' },
    { id: 'advanced', num: '2', label: 'Tone Board' },
    { id: 'formula', num: '3', label: 'Studio Console' },
    { id: 'script', num: '4', label: 'Custom DSP' },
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
          <button className="aqua-btn" style={{ padding: '1px 6px' }} onClick={onClose}>
            <X size={13} />
          </button>
        </div>

        {/* 3-Column Body */}
        <div style={{ flex: 1, display: 'flex', minHeight: 0, overflow: 'hidden' }}>
          {/* Column 1: Saved Profiles Sidebar */}
          <div
            style={{
              width: 220,
              flexShrink: 0,
              background: 'linear-gradient(180deg, #dde3eb 0%, #cdd5e0 100%)',
              borderRight: '1px solid #9da6b4',
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
            }}
          >
            <div style={{ flex: 1, overflowY: 'auto', padding: '10px 0' }}>
              <div className="source-section-title" style={{ paddingLeft: 12 }}>
                BUILT-IN PRESETS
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

              <div
                className="source-section-title"
                style={{
                  paddingLeft: 12,
                  marginTop: 12,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  paddingRight: 10,
                }}
              >
                <span>MY PROFILES</span>
                <button
                  type="button"
                  className="aqua-btn"
                  style={{ padding: '1px 6px', fontSize: 10 }}
                  onClick={() => {
                    setSaveAsName(selectedProfile ? `${selectedProfile.name} Copy` : 'My Custom Engine');
                    setSaveAsDesc(selectedProfile?.description || '');
                    setShowSaveAsBox(true);
                  }}
                >
                  <Plus size={10} /> New
                </button>
              </div>
              {userProfiles.length === 0 ? (
                <div style={{ padding: '6px 14px', fontSize: 11, color: '#475569', fontStyle: 'italic' }}>
                  No saved personal profiles.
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
                  disabled={!selectedProfile || selectedProfile.isBuiltIn || busy}
                  onClick={() => void handleDeleteProfile()}
                  title="Delete selected personal profile"
                  style={{ color: '#b91c1c' }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          </div>

          {/* Column 2: 4-Stage Apple-Esque Workbench */}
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
            {/* Segmented Stage Bar + Mix Count */}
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
                      className={`segmented-btn ${tier === tab.id ? 'active' : ''}`}
                      onClick={() => handleTierSwitch(tab.id)}
                      style={{ fontSize: 11.5 }}
                    >
                      {tab.num}. {tab.label}
                    </button>
                  ))}
                </div>

                {/* Engine Picker Pill */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: '#334155' }}>Engine:</span>
                  <select
                    className="aqua-input"
                    style={{ fontSize: 11.5, padding: '3px 8px', fontWeight: 600 }}
                    value={engine}
                    onChange={(e) => setEngine(e.target.value as EGeniusEngine)}
                  >
                    <option value="rtunes_hybrid">rTunes Hybrid (Default)</option>
                    <option
                      value="bliss_acoustic"
                      disabled={!sonicEnabled}
                      title={sonicEnabled ? undefined : 'Sonic DNA is disabled in Preferences'}
                    >
                      bliss-rs Pure Acoustic{!sonicEnabled ? ' (Sonic DNA Disabled)' : ''}
                    </option>
                    <option value="listenbrainz_radio">ListenBrainz Radio</option>
                  </select>
                </div>
              </div>

              {/* Mix Count Presets + Custom Numeric (5..500) + Depth */}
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
                  <select
                    className="aqua-input"
                    style={{ fontSize: 11, padding: '2px 7px' }}
                    value={mixMode}
                    onChange={(e) => setMixMode(e.target.value as 'hits' | 'balanced' | 'deep')}
                  >
                    <option value="hits">Hits</option>
                    <option value="balanced">Balanced</option>
                    <option value="deep">Deep Cuts</option>
                  </select>
                </div>
              </div>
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
                <button
                  type="button"
                  className="aqua-btn primary"
                  disabled={busy}
                  onClick={() => void handleSaveProfile(true, false)}
                >
                  Create Profile
                </button>
                <button type="button" className="aqua-btn" onClick={() => setShowSaveAsBox(false)}>
                  Cancel
                </button>
              </div>
            )}

            {/* Main Workbench Scroll Area */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '12px 14px' }}>
              {/* Dynamic Engine Options Banner */}
              <div
                className="aqua-group-box"
                style={{
                  marginBottom: 10,
                  padding: '8px 12px',
                  background: '#ffffff',
                  borderColor: '#cbd5e1',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 700, color: '#0f172a' }}>
                      {ENGINE_META[engine].name}
                    </div>
                    <div style={{ fontSize: 11, color: '#475569' }}>{ENGINE_META[engine].desc}</div>
                  </div>
                  {engine === 'bliss_acoustic' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <label style={{ fontSize: 11, fontWeight: 600 }}>
                        Path:
                        <select
                          className="aqua-input"
                          style={{ marginLeft: 5, fontSize: 11, padding: '2px 6px' }}
                          value={blissMode}
                          onChange={(e) => setBlissMode(e.target.value as BlissPathMode)}
                        >
                          <option value="seed_anchored">Seed-Anchored</option>
                          <option value="chained_path">Chained DJ Path (A→B→C)</option>
                        </select>
                      </label>
                      <label style={{ fontSize: 11, fontWeight: 600 }}>
                        Metric:
                        <select
                          className="aqua-input"
                          style={{ marginLeft: 5, fontSize: 11, padding: '2px 6px' }}
                          value={blissMetric}
                          onChange={(e) => setBlissMetric(e.target.value as BlissDistanceMetric)}
                        >
                          <option value="cosine">Cosine (Timbre/CSLS)</option>
                          <option value="euclidean">Euclidean 8D</option>
                        </select>
                      </label>
                    </div>
                  )}
                  {engine === 'listenbrainz_radio' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 11, fontWeight: 600 }}>LB Discovery Mode:</span>
                      <div className="segmented-group">
                        {(['easy', 'medium', 'hard'] as ListenBrainzRadioMode[]).map((m) => (
                          <button
                            key={m}
                            type="button"
                            className={`segmented-btn ${lbRadioMode === m ? 'active' : ''}`}
                            onClick={() => setLbRadioMode(m)}
                            style={{ textTransform: 'capitalize' }}
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Stage 1: Genius Mix */}
              {tier === 'basic' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div
                    className="aqua-group-box"
                    style={{ padding: 12, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px 16px' }}
                  >
                    {(engine === 'bliss_acoustic'
                      ? ([
                          ['sonicSimilarity', '8D Acoustic Similarity (bliss-rs)', 'Energy, tempo, timbre, grit & brightness'],
                          ['genreCohesion', 'Genre Guardrail', 'Prevents extreme genre whiplash during acoustic walks'],
                          ['eraProximity', 'Era Proximity', 'Release year closeness to seed'],
                          ['personalTaste', 'Personal Taste Affinity', 'Owned ♥ / ⊘ & user rating resonance'],
                        ] as const)
                      : engine === 'listenbrainz_radio'
                      ? ([
                          ['sceneDiscovery', 'LB Radio Similarity Weight', 'Adheres closely to /1/lb-radio/ community scores'],
                          ['genreCohesion', 'Subgenre Cohesion', 'Tightens Asymmetric Cosine tag intersection'],
                          ['popularityBias', 'Mainstream vs Deep Cuts', 'Balances top plays vs deeper album cuts'],
                          ['sonicSimilarity', 'Sonic DNA Tiebreaker', 'Orders Radio hits using local acoustic vectors'],
                          ['personalTaste', 'Personal Taste Affinity', 'Boosts owned ♥ & highly rated artists'],
                        ] as const)
                      : ([
                          ['sonicSimilarity', 'Sonic Similarity', '8D bliss-rs acoustic match & BPM coherence'],
                          ['genreCohesion', 'Genre Matrix', 'Subgenre Asymmetric Cosine adjacency tightness'],
                          ['sceneDiscovery', 'Scene / Artist Graph', 'ListenBrainz & MusicBrainz Hop-1/Hop-2 bridges'],
                          ['popularityBias', 'Deep-Cut Rarity Bias', 'Higher values boost popular tracks; lower favors rarities'],
                          ['eraProximity', 'Era Proximity', 'Release-year closeness to the seed track'],
                          ['personalTaste', 'Personal Taste', 'User ♥ / ⊘ feedback, ratings & replay history'],
                        ] as const)
                    ).map(([key, label, hint]) => (
                      <div key={key} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontSize: 11.5, fontWeight: 700, color: '#1e293b' }}>{label}</span>
                          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, fontWeight: 700, color: '#1d4ed8' }}>
                            {basicCfg[key]}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={basicCfg[key]}
                          onChange={(e) =>
                            setBasicCfg((prev) => ({ ...prev, [key]: Number(e.target.value) }))
                          }
                        />
                        <span style={{ fontSize: 10, color: '#64748b' }}>{hint}</span>
                      </div>
                    ))}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="aqua-btn"
                      onClick={() => handleTierSwitch('advanced')}
                    >
                      <Sliders size={11} /> Promote to Tone Board &rarr;
                    </button>
                  </div>
                </div>
              )}

              {/* Stage 2: Tone Board */}
              {tier === 'advanced' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div className="aqua-group-box" style={{ padding: 12 }}>
                    <div style={{ fontSize: 11.5, fontWeight: 700, marginBottom: 8 }}>
                      Multi-Signal Engine Weights &amp; Distance Math
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                      {(
                        [
                          ['wSonic', 'Sonic'],
                          ['wGenre', 'Genre'],
                          ['wScene', 'Scene'],
                          ['wPopularity', 'Popularity'],
                          ['wEra', 'Era'],
                          ['wTaste', 'User Taste'],
                          ['wVariant', 'Variant'],
                          ['alpha', 'Asym Alpha'],
                        ] as const
                      ).map(([key, label]) => (
                        <div key={key}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, fontWeight: 600 }}>
                            <span>{label}</span>
                            <span style={{ fontFamily: 'var(--font-mono)' }}>{Number(advCfg[key]).toFixed(2)}</span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.05}
                            value={advCfg[key]}
                            onChange={(e) =>
                              setAdvCfg((p) => ({ ...p, [key]: Number(e.target.value) }))
                            }
                            style={{ width: '100%' }}
                          />
                        </div>
                      ))}
                    </div>

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(3, 1fr)',
                        gap: 8,
                        marginTop: 10,
                        paddingTop: 10,
                        borderTop: '1px solid #e2e8f0',
                      }}
                    >
                      <label style={{ fontSize: 11, fontWeight: 600 }}>
                        Genre Metric
                        <select
                          className="aqua-input"
                          style={{ width: '100%', marginTop: 3 }}
                          value={advCfg.genreMode}
                          onChange={(e) =>
                            setAdvCfg((p) => ({
                              ...p,
                              genreMode: e.target.value as 'raw' | 'pmi' | 'asym_cosine',
                            }))
                          }
                        >
                          <option value="asym_cosine">Asymmetric Cosine</option>
                          <option value="pmi">PMI Co-occurrence</option>
                          <option value="raw">Raw Weighted Jaccard</option>
                        </select>
                      </label>
                      <label style={{ fontSize: 11, fontWeight: 600 }}>
                        Popularity Scaling
                        <select
                          className="aqua-input"
                          style={{ width: '100%', marginTop: 3 }}
                          value={advCfg.popMode}
                          onChange={(e) =>
                            setAdvCfg((p) => ({ ...p, popMode: e.target.value as 'linear' | 'log_ratio' }))
                          }
                        >
                          <option value="log_ratio">Sublinear Log Ratio</option>
                          <option value="linear">Relative Linear</option>
                        </select>
                      </label>
                      <label style={{ fontSize: 11, fontWeight: 600 }}>
                        Vector Normalization
                        <select
                          className="aqua-input"
                          style={{ width: '100%', marginTop: 3 }}
                          value={advCfg.normalization}
                          onChange={(e) =>
                            setAdvCfg((p) => ({
                              ...p,
                              normalization: e.target.value as 'relative' | 'absolute',
                            }))
                          }
                        >
                          <option value="relative">Z-Score (Library Relative)</option>
                          <option value="absolute">Raw Cosine Vector</option>
                        </select>
                      </label>
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, marginTop: 10, alignItems: 'center' }}>
                      <label style={{ fontSize: 11, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <input
                          type="checkbox"
                          checked={advCfg.useCsls}
                          onChange={(e) => setAdvCfg((p) => ({ ...p, useCsls: e.target.checked }))}
                        />
                        CSLS Hubness Debiasing
                      </label>
                      <label style={{ fontSize: 11, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <input
                          type="checkbox"
                          checked={advCfg.excludeLive}
                          onChange={(e) => setAdvCfg((p) => ({ ...p, excludeLive: e.target.checked }))}
                        />
                        Exclude Live Versions
                      </label>
                      <label style={{ fontSize: 11, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <input
                          type="checkbox"
                          checked={advCfg.excludeInstrumental}
                          onChange={(e) =>
                            setAdvCfg((p) => ({ ...p, excludeInstrumental: e.target.checked }))
                          }
                        />
                        Exclude Instrumentals
                      </label>
                      <label style={{ fontSize: 11, fontWeight: 600 }}>
                        Min Artist Gap:
                        <input
                          type="number"
                          min={0}
                          max={25}
                          className="aqua-input"
                          style={{ width: 54, marginLeft: 5 }}
                          value={advCfg.minArtistGap}
                          onChange={(e) =>
                            setAdvCfg((p) => ({ ...p, minArtistGap: Math.max(0, Number(e.target.value) || 0) }))
                          }
                        />
                      </label>
                      <label style={{ fontSize: 11, fontWeight: 600 }}>
                        Max/Album:
                        <input
                          type="number"
                          min={1}
                          max={10}
                          className="aqua-input"
                          style={{ width: 54, marginLeft: 5 }}
                          value={advCfg.maxPerAlbum}
                          onChange={(e) =>
                            setAdvCfg((p) => ({ ...p, maxPerAlbum: Math.max(1, Number(e.target.value) || 1) }))
                          }
                        />
                      </label>
                    </div>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button
                      type="button"
                      className="aqua-btn"
                      onClick={() => handleTierSwitch('formula')}
                    >
                      <Code2 size={11} /> Export to Studio Console &rarr;
                    </button>
                    <button
                      type="button"
                      className="aqua-btn"
                      onClick={() => handleTierSwitch('script')}
                    >
                      <Code2 size={11} /> Export to Custom DSP &rarr;
                    </button>
                  </div>
                </div>
              )}

              {/* Stages 3 & 4: Studio Console & Custom DSP */}
              {(tier === 'formula' || tier === 'script') && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div className="aqua-group-box" style={{ padding: 10 }}>
                    {tier === 'formula' ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div>
                          <label style={{ display: 'block', fontSize: 11, fontWeight: 700, marginBottom: 3 }}>
                            Boolean Candidate Filter Expression (optional):
                          </label>
                          <input
                            ref={filterInputRef}
                            type="text"
                            className="aqua-input"
                            style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
                            value={formulaCfg.filter || ''}
                            onFocus={() => setActiveField('filter')}
                            onChange={(e) => setFormulaCfg((p) => ({ ...p, filter: e.target.value }))}
                          />
                        </div>
                        <div>
                          <label style={{ display: 'block', fontSize: 11, fontWeight: 700, marginBottom: 3 }}>
                            Candidate Ranking Formula Expression:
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
                        <div style={{ display: 'flex', gap: 14 }}>
                          <label style={{ fontSize: 11, fontWeight: 600 }}>
                            Min Artist Gap:{' '}
                            <input
                              type="number"
                              min={0}
                              max={25}
                              className="aqua-input"
                              style={{ width: 58 }}
                              value={formulaCfg.minArtistGap ?? 8}
                              onChange={(e) =>
                                setFormulaCfg((p) => ({ ...p, minArtistGap: Number(e.target.value) || 0 }))
                              }
                            />
                          </label>
                          <label style={{ fontSize: 11, fontWeight: 600 }}>
                            Max Per Album:{' '}
                            <input
                              type="number"
                              min={1}
                              max={10}
                              className="aqua-input"
                              style={{ width: 58 }}
                              value={formulaCfg.maxPerAlbum ?? 1}
                              onChange={(e) =>
                                setFormulaCfg((p) => ({
                                  ...p,
                                  maxPerAlbum: Math.max(1, Number(e.target.value) || 1),
                                }))
                              }
                            />
                          </label>
                        </div>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <label style={{ fontSize: 11, fontWeight: 700 }}>
                            Sandboxed Custom DSP Script (score &le; 0 excludes; press Ctrl+Enter to update preview):
                          </label>
                          <button
                            type="button"
                            className="aqua-btn primary"
                            style={{ padding: '2px 8px', fontSize: 11 }}
                            disabled={previewLoading}
                            onClick={() => void runLivePreview()}
                          >
                            <Play size={10} /> Refresh Preview
                          </button>
                        </div>
                        <textarea
                          ref={scriptTextareaRef}
                          className="aqua-input"
                          rows={7}
                          style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: 11.5, resize: 'vertical' }}
                          value={scriptCfg.code}
                          onFocus={() => setActiveField('script')}
                          onKeyDown={(e) => {
                            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                              e.preventDefault();
                              void runLivePreview();
                            }
                          }}
                          onChange={(e) => setScriptCfg((p) => ({ ...p, code: e.target.value }))}
                        />
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 600, cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={Boolean(scriptCfg.includeDisliked)}
                              onChange={(e) =>
                                setScriptCfg((p) => ({ ...p, includeDisliked: e.target.checked }))
                              }
                            />
                            <span>Pass Disliked (`user.loved == -1`) tracks to script</span>
                          </label>
                          <div style={{ display: 'flex', gap: 10 }}>
                            <label style={{ fontSize: 11, fontWeight: 600 }}>
                              Min Gap:{' '}
                              <input
                                type="number"
                                min={0}
                                max={25}
                                className="aqua-input"
                                style={{ width: 56 }}
                                value={scriptCfg.minArtistGap ?? 8}
                                onChange={(e) =>
                                  setScriptCfg((p) => ({ ...p, minArtistGap: Number(e.target.value) || 0 }))
                                }
                              />
                            </label>
                            <label style={{ fontSize: 11, fontWeight: 600 }}>
                              Max/Album:{' '}
                              <input
                                type="number"
                                min={1}
                                max={10}
                                className="aqua-input"
                                style={{ width: 56 }}
                                value={scriptCfg.maxPerAlbum ?? 1}
                                onChange={(e) =>
                                  setScriptCfg((p) => ({
                                    ...p,
                                    maxPerAlbum: Math.max(1, Number(e.target.value) || 1),
                                  }))
                                }
                              />
                            </label>
                          </div>
                        </div>
                      </div>
                    )}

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

                    {/* Variable & Function Pills */}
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
                                <button
                                  key={tok}
                                  type="button"
                                  className="aqua-btn"
                                  style={{
                                    padding: '1px 5px',
                                    fontSize: 9.5,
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

          {/* Column 3: Live "Genius Preview" Sidebar */}
          <div
            style={{
              width: 315,
              flexShrink: 0,
              background: '#eef2f7',
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
            }}
          >
            <div
              style={{
                padding: '9px 12px',
                borderBottom: '1px solid #c2cad6',
                background: 'linear-gradient(180deg, #e7ecf3 0%, #d8e0eb 100%)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: '#1e293b', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Sparkles size={12} color="#1d4ed8" /> Genius Preview (Top 20)
                </span>
                <button
                  type="button"
                  className="aqua-btn"
                  style={{ padding: '1px 7px', fontSize: 10.5 }}
                  disabled={previewLoading || !previewSeedTrack}
                  onClick={() => void runLivePreview()}
                  title="Recompute live preview"
                >
                  <RefreshCw size={10} /> Refresh
                </button>
              </div>
              {!seedTrack && libraryTracks && libraryTracks.length > 0 ? (
                <select
                  className="aqua-input"
                  style={{ width: '100%', fontSize: 10.5, padding: '2px 6px' }}
                  value={previewSeedId}
                  onChange={(e) => {
                    prevRankMapRef.current = new Map();
                    setRankDeltas(new Map());
                    setPreviewSeedId(Number(e.target.value));
                  }}
                >
                  {libraryTracks.slice(0, 60).map((t) => (
                    <option key={t.id} value={t.id}>
                      Seed: {t.title} — {t.artist}
                    </option>
                  ))}
                </select>
              ) : previewSeedTrack ? (
                <div
                  style={{
                    fontSize: 10.5,
                    color: '#475569',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  Seed: <strong>{previewSeedTrack.title}</strong> ({previewSeedTrack.artist})
                </div>
              ) : null}
            </div>

            {previewError && (
              <div
                style={{
                  margin: '8px 10px 0',
                  padding: '6px 8px',
                  borderRadius: 5,
                  background: '#fef2f2',
                  border: '1px solid #fca5a5',
                  color: '#991b1b',
                  fontSize: 10.5,
                  fontFamily: 'var(--font-mono)',
                }}
              >
                {previewError}
              </div>
            )}

            <div style={{ flex: 1, overflowY: 'auto', padding: '6px 8px' }}>
              {!previewSeedTrack ? (
                <div style={{ padding: 12, fontSize: 11, color: '#64748b', fontStyle: 'italic' }}>
                  Select a seed track to preview engine matches.
                </div>
              ) : previewLoading && !previewData ? (
                <div style={{ padding: 12, fontSize: 11, color: '#475569' }}>
                  Auditioning top candidates...
                </div>
              ) : previewData && previewData.tracks.length === 0 ? (
                <div style={{ padding: 12, fontSize: 11, color: '#64748b' }}>
                  No candidates matched current filter/engine rules.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {(previewData?.tracks || []).map((tr, idx) => {
                    const isSeed = tr.id === previewSeedTrack.id;
                    const score = isSeed ? 1.0 : previewScoreMap.get(tr.id);
                    const delta = rankDeltas.get(tr.id);
                    const reasonText = isSeed
                      ? 'Seed track'
                      : previewReasonMap.get(tr.id) || tr.genre || '';
                    return (
                      <div
                        key={tr.id}
                        title={reasonText}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '5px 7px',
                          borderRadius: 5,
                          background: idx % 2 === 0 ? '#ffffff' : '#edf3fe',
                          border: isSeed ? '1px solid #60a5fa' : '1px solid #dbe2ec',
                        }}
                      >
                        <span
                          style={{
                            width: 18,
                            fontSize: 10,
                            fontFamily: 'var(--font-mono)',
                            color: '#64748b',
                            textAlign: 'right',
                            flexShrink: 0,
                          }}
                        >
                          {idx + 1}
                        </span>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div
                            style={{
                              fontSize: 11,
                              fontWeight: 700,
                              color: '#0f172a',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {tr.title}
                          </div>
                          <div
                            style={{
                              fontSize: 10,
                              color: '#475569',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {tr.artist}
                          </div>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2, flexShrink: 0 }}>
                          <span
                            style={{
                              fontFamily: 'var(--font-mono)',
                              fontSize: 10,
                              fontWeight: 700,
                              color: '#1e40af',
                              background: '#dbeafe',
                              padding: '0 5px',
                              borderRadius: 8,
                            }}
                          >
                            {score != null ? score.toFixed(2) : '—'}
                          </span>
                          {delta !== undefined && delta !== 0 && (
                            <span
                              style={{
                                fontSize: 9,
                                fontWeight: 700,
                                padding: '0 4px',
                                borderRadius: 6,
                                background:
                                  delta === 'NEW'
                                    ? '#fef3c7'
                                    : delta > 0
                                    ? '#dcfce7'
                                    : '#fee2e2',
                                color:
                                  delta === 'NEW'
                                    ? '#92400e'
                                    : delta > 0
                                    ? '#166534'
                                    : '#991b1b',
                              }}
                            >
                              {delta === 'NEW' ? 'NEW' : delta > 0 ? `▲ +${delta}` : `▼ ${delta}`}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {previewData && (
              <div
                style={{
                  padding: '5px 10px',
                  borderTop: '1px solid #cbd2dd',
                  fontSize: 10,
                  color: '#475569',
                  display: 'flex',
                  justifyContent: 'space-between',
                }}
              >
                <span>{previewLoading ? 'Updating...' : `${previewData.tracks.length} preview tracks`}</span>
                <span>{previewData.elapsedMs}ms</span>
              </div>
            )}
          </div>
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
