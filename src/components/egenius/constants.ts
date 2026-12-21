import type {
  EGeniusAdvancedConfig,
  EGeniusBasicConfig,
  EGeniusEngine,
  EGeniusFormulaConfig,
  EGeniusScriptConfig,
} from '../../types';

export type EGeniusStudioTab = 'genius_mix' | 'tone_board' | 'studio_console' | 'custom_dsp';
export type CustomDspMode = 'formula' | 'script';

export type GeniusMixPresetId =
  | 'balanced'
  | 'acoustic_twins'
  | 'same_scene'
  | 'crowd_pleasers'
  | 'deep_cuts'
  | 'time_capsule'
  | 'for_you';

export interface GeniusMixPreset {
  id: GeniusMixPresetId;
  label: string;
  desc: string;
  config: EGeniusBasicConfig;
}

export const TRACK_COUNT_PRESETS = [10, 25, 50, 75, 100] as const;

export const DEFAULT_BASIC: EGeniusBasicConfig = {
  sonicSimilarity: 55,
  genreCohesion: 65,
  sceneDiscovery: 70,
  popularityBias: 35,
  eraProximity: 45,
  personalTaste: 60,
};

export const GENIUS_MIX_PRESETS: GeniusMixPreset[] = [
  {
    id: 'balanced',
    label: 'Balanced Discovery',
    desc: 'Even blend of sound, genre, related artists, era, and your personal taste.',
    config: { ...DEFAULT_BASIC },
  },
  {
    id: 'acoustic_twins',
    label: 'Acoustic Twins',
    desc: 'Stays closest to the seed track’s tempo, energy, and overall sound.',
    config: {
      sonicSimilarity: 90,
      genreCohesion: 55,
      sceneDiscovery: 35,
      popularityBias: 40,
      eraProximity: 50,
      personalTaste: 45,
    },
  },
  {
    id: 'same_scene',
    label: 'Same Genre & Scene',
    desc: 'Follows closely related artists, subgenres, and community scenes.',
    config: {
      sonicSimilarity: 45,
      genreCohesion: 85,
      sceneDiscovery: 90,
      popularityBias: 35,
      eraProximity: 55,
      personalTaste: 50,
    },
  },
  {
    id: 'crowd_pleasers',
    label: 'Crowd Pleasers',
    desc: 'Favors well-known standout tracks and familiar favorites.',
    config: {
      sonicSimilarity: 50,
      genreCohesion: 65,
      sceneDiscovery: 60,
      popularityBias: 85,
      eraProximity: 45,
      personalTaste: 65,
    },
  },
  {
    id: 'deep_cuts',
    label: 'Deep Cuts & Rarities',
    desc: 'Surfaces lesser-known album tracks and hidden gems from the same vibe.',
    config: {
      sonicSimilarity: 60,
      genreCohesion: 75,
      sceneDiscovery: 70,
      popularityBias: 10,
      eraProximity: 45,
      personalTaste: 55,
    },
  },
  {
    id: 'time_capsule',
    label: 'Era Time Capsule',
    desc: 'Keeps the mix anchored to songs released around the same years.',
    config: {
      sonicSimilarity: 50,
      genreCohesion: 60,
      sceneDiscovery: 55,
      popularityBias: 45,
      eraProximity: 95,
      personalTaste: 50,
    },
  },
  {
    id: 'for_you',
    label: 'Personal Favorites',
    desc: 'Leans heavily into your loved songs, ratings, and listening history.',
    config: {
      sonicSimilarity: 55,
      genreCohesion: 55,
      sceneDiscovery: 55,
      popularityBias: 40,
      eraProximity: 35,
      personalTaste: 95,
    },
  },
];

export function findMatchingMixPreset(basic: EGeniusBasicConfig): GeniusMixPresetId | 'custom' {
  for (const preset of GENIUS_MIX_PRESETS) {
    const c = preset.config;
    if (
      basic.sonicSimilarity === c.sonicSimilarity &&
      basic.genreCohesion === c.genreCohesion &&
      basic.sceneDiscovery === c.sceneDiscovery &&
      basic.popularityBias === c.popularityBias &&
      basic.eraProximity === c.eraProximity &&
      basic.personalTaste === c.personalTaste
    ) {
      return preset.id;
    }
  }
  return 'custom';
}

export const ENGINE_SIMPLE_DESC: Record<EGeniusEngine, string> = {
  rtunes_hybrid: 'Blends sound similarity, genre, related artists, era, and your taste.',
  bliss_acoustic: 'Matches songs purely by how they sound, tempo, energy, and mood.',
  listenbrainz_radio: 'Builds radio from ListenBrainz similar artists in your library.',
};

export const DEFAULT_ADVANCED: EGeniusAdvancedConfig = {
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

export const DEFAULT_FORMULA: EGeniusFormulaConfig = {
  filter: 'user.loved != -1 && track.is_live == 0 && track.is_instrumental == 0',
  score:
    'sonic.csls * 0.30 + genre.asym_cosine * 0.25 + lb.similar_artist * 0.20 + pop.log_ratio * 0.10 + user.taste_likeliness * 0.15',
  minArtistGap: 8,
  maxPerAlbum: 1,
};

export const DEFAULT_SCRIPT: EGeniusScriptConfig = {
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

export const VARIABLE_REFERENCE_GROUPS: { label: string; tokens: string[] }[] = [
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

export function clampLimit(raw: number): number {
  if (!Number.isFinite(raw)) return 25;
  return Math.max(5, Math.min(500, Math.round(raw)));
}

export function basicToAdvanced(basic: EGeniusBasicConfig): EGeniusAdvancedConfig {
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

export function advancedToFormula(adv: EGeniusAdvancedConfig, engine: EGeniusEngine): EGeniusFormulaConfig {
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

export function advancedToScript(adv: EGeniusAdvancedConfig, engine: EGeniusEngine): EGeniusScriptConfig {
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

export const ENGINE_META: Record<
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


