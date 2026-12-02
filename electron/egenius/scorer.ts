import { getCoreDb, getLibraryRevision, TrackRow } from '../db';
import { cosineSimilarityUnit, normalizeVector, parseSonicFeatures } from '../sonicAnalyzer';
import {
  normalizeArtistKey,
  readCachedArtistAffinity,
  resolveArtistAffinity,
  resolveTrackAffinity,
  warmHop1Affinities,
} from './affinityCache';
import { resolveListenBrainzRadio } from './affinityProvider';
import { createSharedArtistScorer } from './genreMatrix';
import {
  CompiledAst,
  compileExpression,
  compileScript,
  EvalContextNamespaces,
  evaluateCompiled,
} from './sandboxEval';
import {
  computeTasteLikeliness,
  getCandidateFeedback,
  getUserTasteProfile,
} from './tasteProfile';
import {
  ArtistAffinityRecord,
  EGeniusAdvancedConfig,
  EGeniusBasicConfig,
  EGeniusEngine,
  EGeniusProfileConfig,
  MixDepthMode,
  ScoredCandidate,
  TagWeight,
  VariantType,
} from './types';
import { classifyVariant, evaluateVariantParity } from './variantFilter';

export function clampMixLimit(raw?: number | null): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 25;
  return Math.max(5, Math.min(500, Math.round(n)));
}

function tokenizeGenre(genre: string | null | undefined): string[] {
  if (!genre) return [];
  return genre
    .toLowerCase()
    .split(/[,;/|&]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
}

function buildTagMap(tags: TagWeight[], fallbackGenre?: string | null): Map<string, number> {
  const map = new Map<string, number>();
  for (const t of tags) {
    const k = t.name.trim().toLowerCase();
    if (k) map.set(k, Math.max(0.1, (t.count || 50) / 100));
  }
  if (map.size === 0 && fallbackGenre) {
    for (const tok of tokenizeGenre(fallbackGenre)) {
      map.set(tok, 0.7);
    }
  }
  return map;
}

function computeWeightedJaccard(a: Map<string, number>, b: Map<string, number>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  let union = 0;
  const allKeys = new Set([...a.keys(), ...b.keys()]);
  for (const k of allKeys) {
    const wa = a.get(k) || 0;
    const wb = b.get(k) || 0;
    intersection += Math.min(wa, wb);
    union += Math.max(wa, wb);
  }
  return union > 0 ? intersection / union : 0;
}

function computeAsymmetricCosine(setA: Set<string>, setB: Set<string>, alpha = 0.65): number {
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const item of setA) {
    if (setB.has(item)) inter++;
  }
  if (inter === 0) return 0;
  const aClamp = Math.max(0.05, Math.min(0.95, alpha));
  const denom = Math.pow(setA.size, aClamp) * Math.pow(setB.size, 1 - aClamp);
  return denom > 0 ? Math.max(0, Math.min(1, inter / denom)) : 0;
}

function computeEraScore(seedYear: number | null, candYear: number | null): number {
  if (!seedYear || !candYear || seedYear <= 1900 || candYear <= 1900) {
    return 0.45;
  }
  const diff = Math.abs(seedYear - candYear);
  const sigma = 6;
  return Math.exp(-(diff * diff) / (2 * sigma * sigma));
}

function computeRelDepthScore(
  seedRel: number,
  candRel: number,
  candCombinedGlobalPlays: number,
  mode: MixDepthMode
): number {
  const rel = Number.isFinite(candRel) ? candRel : 0;
  if (mode === 'hits') {
    if (rel >= 75.0) return 1.0;
    if (rel >= 70.0) return 0.9;
    if (rel >= 50.0) return 0.55;
    return 0.25;
  }
  if (mode === 'deep') {
    if (rel >= 15.0 && rel <= 55.0) {
      const lowGlobalBonus = candCombinedGlobalPlays > 0 && candCombinedGlobalPlays < 50000 ? 0.15 : 0;
      return Math.min(1, 0.84 + lowGlobalBonus);
    }
    if (rel > 55.0 && rel <= 70.0) return 0.45;
    return 0.35;
  }
  const tierDiff = Math.abs((seedRel || 50.0) - rel);
  const tierProximity = Math.exp(-(tierDiff * tierDiff) / (2 * 22.0 * 22.0));
  const standoutLift = rel >= 60.0 ? 0.15 : 0;
  return Math.min(1, tierProximity * 0.85 + standoutLift);
}

interface LibraryPriors {
  revision: number;
  builtAt: number;
  totalDocs: number;
  genreDocFreq: Map<string, number>;
  sonicMean: number[];
  sonicStd: number[];
  hasSonicStats: boolean;
}

let cachedLibraryPriors: LibraryPriors | null = null;

function getLibraryPriors(): LibraryPriors {
  const rev = getLibraryRevision();
  if (cachedLibraryPriors && cachedLibraryPriors.revision === rev && Date.now() - cachedLibraryPriors.builtAt < 120_000) {
    return cachedLibraryPriors;
  }

  const db = getCoreDb();
  const rows = db
    .prepare(
      `SELECT genre, COALESCE(sonic_features_json, '') as sonic_features_json
       FROM tracks
       LIMIT 25000`
    )
    .all() as { genre: string; sonic_features_json: string }[];

  const genreDocFreq = new Map<string, number>();
  const sonicSamples: number[][] = [];

  for (const r of rows) {
    const seen = new Set(tokenizeGenre(r.genre));
    for (const g of seen) {
      genreDocFreq.set(g, (genreDocFreq.get(g) || 0) + 1);
    }
    if (r.sonic_features_json) {
      const feat = parseSonicFeatures(r.sonic_features_json);
      if (feat) sonicSamples.push(feat.v);
    }
  }

  const sonicMean = new Array<number>(8).fill(0.5);
  const sonicStd = new Array<number>(8).fill(0.2);
  let hasSonicStats = false;

  if (sonicSamples.length >= 2) {
    hasSonicStats = true;
    const n = sonicSamples.length;
    for (let d = 0; d < 8; d++) {
      let sum = 0;
      for (const s of sonicSamples) sum += s[d];
      sonicMean[d] = sum / n;
      let varSum = 0;
      for (const s of sonicSamples) {
        const diff = s[d] - sonicMean[d];
        varSum += diff * diff;
      }
      sonicStd[d] = Math.max(0.05, Math.sqrt(varSum / n));
    }
  }

  cachedLibraryPriors = {
    revision: rev,
    builtAt: Date.now(),
    totalDocs: Math.max(1, rows.length),
    genreDocFreq,
    sonicMean,
    sonicStd,
    hasSonicStats,
  };
  return cachedLibraryPriors;
}

function computePmiScore(
  seedGenres: Set<string>,
  candGenres: Set<string>,
  priors: LibraryPriors
): number {
  if (seedGenres.size === 0 || candGenres.size === 0) return 0;
  let shared = 0;
  let pmiBonus = 0;
  for (const g of seedGenres) {
    if (!candGenres.has(g)) continue;
    shared++;
    const df = priors.genreDocFreq.get(g) || 1;
    const pG = df / priors.totalDocs;
    const rarity = Math.max(0, Math.min(1, -Math.log2(Math.max(1e-4, pG)) / 10));
    pmiBonus += 0.4 + 0.6 * rarity;
  }
  if (shared === 0) return 0;
  return Math.max(0, Math.min(1, pmiBonus / Math.max(1, Math.min(seedGenres.size, candGenres.size))));
}

export const DEFAULT_ADVANCED_CONFIG: EGeniusAdvancedConfig = {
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

export const DEFAULT_BASIC_CONFIG: EGeniusBasicConfig = {
  sonicSimilarity: 55,
  genreCohesion: 65,
  sceneDiscovery: 70,
  popularityBias: 35,
  eraProximity: 45,
  personalTaste: 60,
};

export function normalizeBasicToAdvanced(basic: EGeniusBasicConfig = DEFAULT_BASIC_CONFIG): EGeniusAdvancedConfig {
  const sum =
    Math.max(
      1,
      (basic.sonicSimilarity || 0) +
        (basic.genreCohesion || 0) +
        (basic.sceneDiscovery || 0) +
        (basic.popularityBias || 0) +
        (basic.eraProximity || 0) +
        (basic.personalTaste || 0)
    );
  return {
    wSonic: (basic.sonicSimilarity || 0) / sum,
    wGenre: (basic.genreCohesion || 0) / sum,
    wScene: (basic.sceneDiscovery || 0) / sum,
    wPopularity: (basic.popularityBias || 0) / sum,
    wEra: (basic.eraProximity || 0) / sum,
    wTaste: (basic.personalTaste || 0) / sum,
    wVariant: 0.08,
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
}

export function compileProfileToFormula(profile: EGeniusProfileConfig): {
  filter?: string;
  score: string;
  alpha: number;
  minArtistGap: number;
  maxPerAlbum: number;
  includeDisliked: boolean;
  excludeLive: boolean;
  excludeInstrumental: boolean;
} {
  if (profile.tier === 'formula' && profile.formula?.score?.trim()) {
    return {
      filter: profile.formula.filter?.trim() || undefined,
      score: profile.formula.score.trim(),
      alpha: 0.65,
      minArtistGap: profile.formula.minArtistGap ?? 8,
      maxPerAlbum: profile.formula.maxPerAlbum ?? 1,
      includeDisliked: false,
      excludeLive: true,
      excludeInstrumental: true,
    };
  }

  if (profile.tier === 'script' && profile.script?.code?.trim()) {
    return {
      score: profile.script.code.trim(),
      alpha: 0.65,
      minArtistGap: profile.script.minArtistGap ?? 8,
      maxPerAlbum: profile.script.maxPerAlbum ?? 1,
      includeDisliked: Boolean(profile.script.includeDisliked),
      excludeLive: true,
      excludeInstrumental: true,
    };
  }

  const engine: EGeniusEngine = profile.engine || 'rtunes_hybrid';
  const adv =
    profile.tier === 'advanced' && profile.advanced
      ? { ...DEFAULT_ADVANCED_CONFIG, ...profile.advanced }
      : normalizeBasicToAdvanced(profile.basic);

  const sonicTerm =
    engine === 'bliss_acoustic' && profile.blissMetric === 'euclidean'
      ? 'bliss.euclidean_sim'
      : adv.useCsls
      ? 'sonic.csls'
      : adv.normalization === 'relative'
      ? 'sonic.z_sim'
      : 'sonic.sim';
  const popTerm = adv.popMode === 'log_ratio' ? 'pop.log_ratio' : 'pop.relative';
  const sceneTerm =
    engine === 'listenbrainz_radio'
      ? 'max(lb.radio_score, lb.similar_artist)'
      : 'max(genre.raw, lb.similar_artist)';
  const genreTerm =
    adv.genreMode === 'raw'
      ? 'genre.raw'
      : adv.genreMode === 'pmi'
      ? 'genre.pmi'
      : adv.genreMode === 'asym_cosine'
      ? 'genre.asym_cosine'
      : adv.normalization === 'relative'
      ? 'max(genre.asym_cosine, genre.pmi)'
      : 'genre.raw';

  let score: string;
  if (engine === 'bliss_acoustic') {
    score = [
      `(${Math.max(0.45, adv.wSonic).toFixed(4)} * ${sonicTerm})`,
      `(0.1800 * bliss.bpm_ratio)`,
      `(${Math.max(0.05, adv.wGenre * 0.5).toFixed(4)} * ${genreTerm})`,
      `(${Math.max(0.10, adv.wTaste).toFixed(4)} * user.taste_likeliness)`,
      `(${adv.wEra.toFixed(4)} * track.era_sim)`,
      `(${adv.wVariant.toFixed(4)} * track.variant_sim)`,
    ].join(' + ');
  } else if (engine === 'listenbrainz_radio') {
    score = [
      `(${Math.max(0.45, adv.wScene).toFixed(4)} * ${sceneTerm})`,
      `(${Math.max(0.15, adv.wGenre).toFixed(4)} * ${genreTerm})`,
      `(${Math.max(0.10, adv.wTaste).toFixed(4)} * user.taste_likeliness)`,
      `(${adv.wPopularity.toFixed(4)} * ${popTerm})`,
      `(${adv.wSonic.toFixed(4)} * ${sonicTerm})`,
      `(${adv.wEra.toFixed(4)} * track.era_sim)`,
    ].join(' + ');
  } else {
    score = [
      `(${adv.wSonic.toFixed(4)} * ${sonicTerm})`,
      `(${adv.wGenre.toFixed(4)} * ${genreTerm})`,
      `(${adv.wScene.toFixed(4)} * ${sceneTerm})`,
      `(${adv.wPopularity.toFixed(4)} * ${popTerm})`,
      `(${adv.wEra.toFixed(4)} * track.era_sim)`,
      `(${adv.wTaste.toFixed(4)} * user.taste_likeliness)`,
      `(${adv.wVariant.toFixed(4)} * track.variant_sim)`,
    ].join(' + ');
  }

  const excludeLive = adv.excludeLive !== false;
  const excludeInstrumental = adv.excludeInstrumental !== false;
  const filterParts = ['user.loved != -1'];
  if (excludeLive) filterParts.push('track.is_live == 0');
  if (excludeInstrumental) filterParts.push('track.is_instrumental == 0');

  return {
    filter: filterParts.join(' && '),
    score,
    alpha: adv.alpha,
    minArtistGap: adv.minArtistGap,
    maxPerAlbum: adv.maxPerAlbum,
    includeDisliked: false,
    excludeLive,
    excludeInstrumental,
  };
}

export interface GatherAndScoreResult {
  seedTrack: TrackRow;
  seedVariant: VariantType;
  candidates: ScoredCandidate[];
  cacheHit: boolean;
  hop1Count: number;
  hop2Count: number;
  minArtistGap: number;
  maxPerAlbum: number;
}

export async function gatherAndScoreCandidates(
  seedTrack: TrackRow,
  mode: MixDepthMode,
  excludeTrackIds: number[] = [],
  offlineOnly = false,
  sceneThreshold = 0.55,
  options: {
    profile?: EGeniusProfileConfig;
    userId?: number | null;
    forceIncludeTrackId?: number;
    targetLimit?: number;
  } = {}
): Promise<GatherAndScoreResult> {
  const db = getCoreDb();
  const seedVariant = classifyVariant(seedTrack);
  const seedArtistKey = normalizeArtistKey(seedTrack.artist);
  const priors = getLibraryPriors();
  const userProfile = getUserTasteProfile(options.userId);
  const targetLimit = clampMixLimit(options.targetLimit ?? options.profile?.limit ?? 25);
  const poolScale = Math.max(1, Math.ceil(targetLimit / 50));

  const activeProfile: EGeniusProfileConfig = options.profile || {
    tier: 'basic',
    engine: 'rtunes_hybrid',
    basic: DEFAULT_BASIC_CONFIG,
  };
  const activeEngine: EGeniusEngine = activeProfile.engine || 'rtunes_hybrid';
  const compiledSpec = compileProfileToFormula(activeProfile);

  let compiledFilter: CompiledAst | null = null;
  let compiledScorer: CompiledAst | null = null;
  if (activeProfile.tier === 'script' && activeProfile.script?.code) {
    compiledScorer = compileScript(activeProfile.script.code);
  } else {
    if (compiledSpec.filter) {
      compiledFilter = compileExpression(compiledSpec.filter);
    }
    compiledScorer = compileExpression(compiledSpec.score);
  }

  const needsLbRadio =
    activeEngine === 'listenbrainz_radio' ||
    (activeProfile.formula?.score || '').includes('lb.radio_score') ||
    (activeProfile.formula?.filter || '').includes('lb.radio_score') ||
    (activeProfile.script?.code || '').includes('lb.radio_score');

  const [seedArtistAff, seedTrackAff, lbRadioData] = await Promise.all([
    resolveArtistAffinity(seedTrack.artist, { offlineOnly }),
    resolveTrackAffinity(seedTrack, { offlineOnly }),
    needsLbRadio
      ? resolveListenBrainzRadio(seedTrack, activeProfile.lbRadioMode || 'medium', { offlineOnly })
      : Promise.resolve(null),
  ]);
  const cacheHit =
    seedArtistAff.fromCache || seedTrackAff.fromCache || Boolean(lbRadioData?.fromCache);

  const seedTagMap = buildTagMap(seedArtistAff.topTags, seedTrack.genre);
  const seedGenreSet = new Set<string>([
    ...tokenizeGenre(seedTrack.genre),
    ...Array.from(seedTagMap.keys()),
  ]);

  // Hop-1: direct similar tracks + similar artists (ListenBrainz / MusicBrainz / local)
  const hop1ArtistScores = new Map<string, number>();
  const hop1ArtistNames: string[] = [];
  for (const sim of seedArtistAff.similarArtists.slice(0, 20 * poolScale)) {
    const k = normalizeArtistKey(sim.name);
    if (!k || k === seedArtistKey) continue;
    hop1ArtistScores.set(k, Math.max(hop1ArtistScores.get(k) || 0, sim.match));
    hop1ArtistNames.push(sim.name);
  }

  if (lbRadioData) {
    for (const [ak, sc] of Object.entries(lbRadioData.artistScores)) {
      if (!ak || ak === seedArtistKey) continue;
      hop1ArtistScores.set(ak, Math.max(hop1ArtistScores.get(ak) || 0, sc));
      hop1ArtistNames.push(ak);
    }
  }

  const similarTrackLookup = new Map<string, number>();
  for (const st of seedTrackAff.similarTracks) {
    const tk = `${normalizeArtistKey(st.artist)}::${st.title.trim().toLowerCase()}`;
    similarTrackLookup.set(tk, st.match);
    const ak = normalizeArtistKey(st.artist);
    if (ak && ak !== seedArtistKey && !hop1ArtistScores.has(ak)) {
      hop1ArtistScores.set(ak, st.match * 0.9);
      hop1ArtistNames.push(st.artist);
    }
  }

  // Hop-2: warm top Hop-1 artists and extract scene bridges
  const hop1Records: ArtistAffinityRecord[] = await warmHop1Affinities(hop1ArtistNames.slice(0, 4), {
    offlineOnly,
  });
  const hop2ArtistScores = new Map<string, number>();
  for (const h1 of hop1Records) {
    const h1TagMap = buildTagMap(h1.topTags, seedTrack.genre);
    const sharedWithSeed = seedTagMap.size > 0 ? computeWeightedJaccard(seedTagMap, h1TagMap) : 0.5;
    if (seedTagMap.size > 0 && sharedWithSeed < 0.05) continue;

    for (const sim2 of h1.similarArtists.slice(0, 18 * poolScale)) {
      const k2 = normalizeArtistKey(sim2.name);
      if (!k2 || k2 === seedArtistKey || hop1ArtistScores.has(k2)) continue;
      const bridgeScore = Math.min(0.75, sim2.match * 0.72 + sharedWithSeed * 0.2);
      hop2ArtistScores.set(k2, Math.max(hop2ArtistScores.get(k2) || 0, bridgeScore));
    }
  }

  const sharedScorer = createSharedArtistScorer();
  const seedGenresFromMatrix = sharedScorer.getArtistGenres(seedTrack.artist);
  const primarySeedGenre = seedGenresFromMatrix[0]?.tag || tokenizeGenre(seedTrack.genre)[0] || '';
  const scenePeerArtists = primarySeedGenre
    ? sharedScorer
        .getGenrePeers(primarySeedGenre, Math.min(0.45, sceneThreshold * 0.8))
        .slice(0, 45 * poolScale)
        .map((a) => a.artistName)
    : [];

  const candidateMap = new Map<number, TrackRow>();
  const excludeSet = new Set<number>([seedTrack.id, ...excludeTrackIds]);

  const targetArtists = Array.from(
    new Set([
      seedTrack.artist,
      ...hop1ArtistNames.slice(0, 35 * poolScale),
      ...Array.from(hop2ArtistScores.keys()).slice(0, 35 * poolScale),
      ...scenePeerArtists,
    ])
  ).filter(Boolean);

  if (targetArtists.length > 0) {
    const placeholders = targetArtists.map(() => '?').join(',');
    const graphRows = db
      .prepare(
        `SELECT * FROM tracks
         WHERE LOWER(artist) IN (${placeholders})
           AND COALESCE(exclude_from_smart_playlists, 0) = 0
         ORDER BY is_loved DESC, artist_relative_popularity_score DESC
         LIMIT ?`
      )
      .all(...targetArtists.map((a) => a.toLowerCase()), Math.max(1500, targetLimit * 18)) as TrackRow[];
    for (const r of graphRows) {
      if (!excludeSet.has(r.id)) candidateMap.set(r.id, r);
    }
  }

  // Pull Z-order sonic neighbors if seed track has sonic_zorder analyzed
  if (typeof seedTrack.sonic_zorder === 'number' && Number.isFinite(seedTrack.sonic_zorder)) {
    const zSpan = 0x10000000 * Math.min(4, poolScale);
    const zMin = Math.max(0, seedTrack.sonic_zorder - zSpan);
    const zMax = seedTrack.sonic_zorder + zSpan;
    const sonicRows = db
      .prepare(
        `SELECT * FROM tracks
         WHERE sonic_zorder BETWEEN ? AND ?
           AND COALESCE(exclude_from_smart_playlists, 0) = 0
         ORDER BY ABS(sonic_zorder - ?) ASC
         LIMIT ?`
      )
      .all(zMin, zMax, seedTrack.sonic_zorder, Math.max(300, targetLimit * 8)) as TrackRow[];
    for (const r of sonicRows) {
      if (!excludeSet.has(r.id)) candidateMap.set(r.id, r);
    }
  }

  // Local genre fallback pool (scaled by targetLimit)
  if (candidateMap.size < Math.max(250, targetLimit * 4)) {
    const genreTokens = tokenizeGenre(seedTrack.genre);
    if (genreTokens.length > 0) {
      const genreClauses = genreTokens.slice(0, 3).map(() => 'genre LIKE ? COLLATE NOCASE');
      const genreParams = genreTokens.slice(0, 3).map((g) => `%${g}%`);
      const localGenreRows = db
        .prepare(
          `SELECT * FROM tracks
           WHERE (${genreClauses.join(' OR ')})
             AND COALESCE(exclude_from_smart_playlists, 0) = 0
           ORDER BY is_loved DESC, artist_relative_popularity_score DESC
           LIMIT ?`
        )
        .all(...genreParams, Math.max(700, targetLimit * 8)) as TrackRow[];
      for (const r of localGenreRows) {
        if (!excludeSet.has(r.id)) candidateMap.set(r.id, r);
      }
    }
  }

  // Local era fallback pool
  if (candidateMap.size < Math.max(120, targetLimit * 3) && seedTrack.year) {
    const eraRows = db
      .prepare(
        `SELECT * FROM tracks
         WHERE year BETWEEN ? AND ?
           AND COALESCE(exclude_from_smart_playlists, 0) = 0
         ORDER BY is_loved DESC, artist_relative_popularity_score DESC
         LIMIT ?`
      )
      .all(seedTrack.year - 6, seedTrack.year + 6, Math.max(400, targetLimit * 6)) as TrackRow[];
    for (const r of eraRows) {
      if (!excludeSet.has(r.id)) candidateMap.set(r.id, r);
    }
  }

  // Broad library fallback when custom limit > 50 or bliss_acoustic needs wider acoustic coverage
  if (candidateMap.size < Math.max(targetLimit * 3, activeEngine === 'bliss_acoustic' ? 400 : 120)) {
    const broadLimit = Math.max(500, targetLimit * 6);
    const broadRows = db
      .prepare(
        `SELECT * FROM tracks
         WHERE COALESCE(exclude_from_smart_playlists, 0) = 0
         ORDER BY is_loved DESC, artist_relative_popularity_score DESC, id ASC
         LIMIT ?`
      )
      .all(broadLimit) as TrackRow[];
    for (const r of broadRows) {
      if (!excludeSet.has(r.id)) candidateMap.set(r.id, r);
    }
  }

  // Ensure explainTrack target track is always evaluated even if outside bounded candidate pools
  if (
    typeof options.forceIncludeTrackId === 'number' &&
    options.forceIncludeTrackId > 0 &&
    options.forceIncludeTrackId !== seedTrack.id &&
    !candidateMap.has(options.forceIncludeTrackId)
  ) {
    const forced = db.prepare('SELECT * FROM tracks WHERE id = ?').get(options.forceIncludeTrackId) as
      | TrackRow
      | undefined;
    if (forced) {
      candidateMap.set(forced.id, forced);
    }
  }

  const seedFeat = parseSonicFeatures(seedTrack.sonic_features_json);
  const seedUnit = seedFeat ? normalizeVector(seedFeat.v) : null;
  const seedZVec =
    seedFeat && priors.hasSonicStats
      ? normalizeVector(seedFeat.v.map((val, d) => (val - priors.sonicMean[d]) / priors.sonicStd[d]))
      : null;
  const seedDna = (seedTrack.sonic_dna || '').trim().toUpperCase();
  const seedRk = Number(seedTrack.csls_r_k || 0);

  const pairScoreCache = new Map<
    string,
    { localGenreSim: number; lastfmArtistSim: number; combinedArtistSim: number }
  >();
  const scored: ScoredCandidate[] = [];
  let hop1Count = 0;
  let hop2Count = 0;

  for (const cand of candidateMap.values()) {
    const parity = evaluateVariantParity(seedVariant, seedTrack.duration, cand);
    const allowLiveOverride = !compiledSpec.excludeLive && parity.candidateVariant === 'live';
    const allowInstOverride = !compiledSpec.excludeInstrumental && parity.candidateVariant === 'instrumental';
    const isForcedExplainTarget = options.forceIncludeTrackId === cand.id;
    if (parity.excluded && !allowLiveOverride && !allowInstOverride && !isForcedExplainTarget) {
      continue;
    }

    const fb = getCandidateFeedback(userProfile, cand);
    // Hard-exclude disliked tracks by default unless script explicitly opted into includeDisliked
    if (fb.loved === -1 && !compiledSpec.includeDisliked && !isForcedExplainTarget) {
      continue;
    }

    const candArtistKey = normalizeArtistKey(cand.artist);
    const candTrackKey = `${candArtistKey}::${(cand.title || '').trim().toLowerCase()}`;
    const directTrackMatch = similarTrackLookup.get(candTrackKey) || 0;
    const h1ArtistMatch = hop1ArtistScores.get(candArtistKey) || 0;
    const h2ArtistMatch = hop2ArtistScores.get(candArtistKey) || 0;

    let pair = pairScoreCache.get(candArtistKey);
    if (!pair) {
      pair = sharedScorer.scorePair(seedTrack.artist, cand.artist);
      if (pair.localGenreSim <= 0) {
        const candAff = readCachedArtistAffinity(cand.artist);
        const candTagMap = buildTagMap(candAff?.topTags || [], cand.genre);
        const jac = computeWeightedJaccard(seedTagMap, candTagMap);
        if (jac > 0) {
          pair = {
            ...pair,
            localGenreSim: jac,
            combinedArtistSim: Math.max(pair.combinedArtistSim, jac * 0.8),
          };
        }
      }
      pairScoreCache.set(candArtistKey, pair);
    }

    const candMbid = (cand.mbid_recording || '').trim().toLowerCase();
    const radioArtistScore = lbRadioData ? lbRadioData.artistScores[candArtistKey] || 0 : 0;
    const radioRecScore = lbRadioData
      ? (candMbid ? lbRadioData.recordingScores[`mbid:${candMbid}`] || 0 : 0) ||
        lbRadioData.recordingScores[candTrackKey] ||
        0
      : 0;
    const radioScore = Math.max(radioRecScore, radioArtistScore);

    let hopLevel: 0 | 1 | 2 = 0;
    let graphScore = Math.max(0.18, pair.combinedArtistSim);
    if (candArtistKey === seedArtistKey) {
      hopLevel = 1;
      graphScore = 0.85;
    } else if (directTrackMatch > 0 || h1ArtistMatch > 0 || radioScore > 0) {
      hopLevel = 1;
      graphScore = Math.max(directTrackMatch, h1ArtistMatch, radioScore, pair.combinedArtistSim);
      hop1Count++;
    } else if (h2ArtistMatch > 0 || pair.combinedArtistSim >= sceneThreshold) {
      hopLevel = 2;
      graphScore = Math.max(h2ArtistMatch, pair.combinedArtistSim);
      hop2Count++;
    }

    const candTokens = tokenizeGenre(cand.genre);
    const candGenreSet = new Set<string>(candTokens);
    const pmiScore = computePmiScore(seedGenreSet, candGenreSet, priors);
    const asymCosine = computeAsymmetricCosine(seedGenreSet, candGenreSet, compiledSpec.alpha);
    const tagScore = Math.max(pair.localGenreSim, asymCosine);

    // Sonic namespace computation
    const candFeat = parseSonicFeatures(cand.sonic_features_json);
    const candDna = (cand.sonic_dna || '').trim().toUpperCase();
    let hexMatch = 0;
    let hexPrefixMatch = 0;
    if (seedDna.length === 8 && candDna.length === 8) {
      hexMatch = seedDna === candDna ? 1 : 0;
      let matchChars = 0;
      for (let idx = 0; idx < 8; idx++) {
        if (seedDna[idx] === candDna[idx]) matchChars++;
        else break;
      }
      hexPrefixMatch = matchChars / 8;
    }

    let sonicSim = 0.5;
    let cslsSim = 0.5;
    let zSim = 0.5;
    let euclideanSim = 0.5;
    let bpmRatio = 0.85;
    if (seedUnit && candFeat) {
      const candUnit = normalizeVector(candFeat.v);
      sonicSim = cosineSimilarityUnit(seedUnit, candUnit);
      if (seedFeat) {
        let sqSum = 0;
        for (let d = 0; d < 8; d++) {
          const diff = (seedFeat.v[d] ?? 0.5) - (candFeat.v[d] ?? 0.5);
          sqSum += diff * diff;
        }
        euclideanSim = Math.max(0, Math.min(1, 1 - Math.sqrt(sqSum / 8)));
      } else {
        euclideanSim = sonicSim;
      }
      const candRk = Number(cand.csls_r_k || 0);
      if (seedRk > 0 || candRk > 0) {
        const rawCsls = 2 * sonicSim - seedRk - candRk;
        cslsSim = Math.max(0, Math.min(1, 0.5 + rawCsls));
      } else {
        cslsSim = sonicSim;
      }
      if (seedZVec && priors.hasSonicStats) {
        const candZVec = normalizeVector(
          candFeat.v.map((val, d) => (val - priors.sonicMean[d]) / priors.sonicStd[d])
        );
        zSim = Math.max(0, Math.min(1, (cosineSimilarityUnit(seedZVec, candZVec) + 1) * 0.5));
      } else {
        zSim = sonicSim;
      }
      if (seedFeat && seedFeat.bpm > 0 && candFeat.bpm > 0) {
        bpmRatio = Math.min(seedFeat.bpm, candFeat.bpm) / Math.max(seedFeat.bpm, candFeat.bpm);
      }
    } else if (hexPrefixMatch > 0) {
      sonicSim = Math.max(0.45, hexPrefixMatch);
      cslsSim = sonicSim;
      zSim = sonicSim;
      euclideanSim = sonicSim;
    }

    const eraScore = computeEraScore(seedTrack.year, cand.year);
    const trackPlays = Number(cand.combined_global_plays ?? cand.global_listen_count ?? 0);
    const trackListeners = Number(cand.lb_unique_listeners || cand.audiodb_listeners || 0);
    const artistTopPlays = Math.max(trackPlays, Number(cand.artist_top_track_plays || 0));
    const artistTotalPlays = Math.max(artistTopPlays, Number(cand.artist_total_plays || 0));
    const relDepthScore = computeRelDepthScore(
      seedTrack.artist_relative_popularity_score || 50.0,
      cand.artist_relative_popularity_score || 0,
      trackPlays,
      mode
    );
    const logRatio =
      artistTopPlays > 0 && trackPlays > 0
        ? Math.max(0, Math.min(1, Math.log1p(trackPlays) / Math.log1p(artistTopPlays)))
        : relDepthScore;
    const rarityNorm = Math.max(0, Math.min(1, (cand.artist_rarity_multiplier || 1.0) / 10.0));
    const tasteLikeliness = computeTasteLikeliness(userProfile, cand, candTokens);

    const candVariant = parity.candidateVariant;
    const vVec = candFeat?.v || [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5];
    const rtunesComposite = Math.max(
      0,
      Math.min(
        1,
        cslsSim * 0.25 +
          asymCosine * 0.2 +
          graphScore * 0.25 +
          eraScore * 0.1 +
          relDepthScore * 0.1 +
          tasteLikeliness * 0.1
      )
    );

    const evalCtx: EvalContextNamespaces = {
      rtunes: {
        composite: rtunesComposite,
        scene: graphScore,
        era: eraScore,
        variant_sim: parity.variantScore,
      },
      bliss: {
        euclidean_sim: euclideanSim,
        cosine_sim: sonicSim,
        chain_step_sim: Math.max(0, Math.min(1, sonicSim * 0.75 + bpmRatio * 0.25)),
        hex_match: hexMatch,
        csls: cslsSim,
        z_sim: zSim,
        bpm_ratio: bpmRatio,
      },
      sonic: {
        hex_match: hexMatch,
        hex_prefix_match: hexPrefixMatch,
        sim: sonicSim,
        csls: cslsSim,
        z_sim: zSim,
        bpm_ratio: bpmRatio,
        energy: vVec[0],
        tempo: vVec[1],
        grit: vVec[2],
        brightness: vVec[3],
        low_end: vVec[4],
        dynamics: vVec[5],
        harmony: vVec[6],
        rhythm: vVec[7],
      },
      genre: {
        raw: pair.localGenreSim,
        pmi: pmiScore,
        asym_cosine: asymCosine,
      },
      lb: {
        track_plays: trackPlays,
        track_listeners: trackListeners,
        artist_top_plays: artistTopPlays,
        artist_total_plays: artistTotalPlays,
        replay_ratio: trackListeners > 0 ? trackPlays / Math.max(1, trackListeners) : 1.0,
        similar_artist: graphScore,
        radio_score: activeEngine === 'listenbrainz_radio' || lbRadioData ? radioScore : graphScore,
      },
      pop: {
        relative: relDepthScore,
        log_ratio: logRatio,
        rarity: rarityNorm,
      },
      track: {
        year: cand.year || 0,
        era_sim: eraScore,
        duration: cand.duration || 0,
        is_live: candVariant === 'live' ? 1 : 0,
        is_instrumental: candVariant === 'instrumental' ? 1 : 0,
        variant_sim: parity.variantScore,
      },
      user: {
        loved: fb.loved,
        rating: fb.rating,
        play_count: fb.playCount,
        taste_likeliness: tasteLikeliness,
      },
    };

    if (compiledFilter) {
      const keep = evaluateCompiled(compiledFilter, evalCtx);
      if (!keep) continue;
    }

    const astScore = compiledScorer ? evaluateCompiled(compiledScorer, evalCtx) : 0;
    if (activeProfile.tier === 'script' && astScore <= 0) continue;

    // Scene Crossover Threshold enforcement for standard tiers
    const minGate = Math.max(0.1, sceneThreshold * 0.65);
    const sceneCohesionMult =
      activeProfile.tier === 'formula' || activeProfile.tier === 'script'
        ? 1.0
        : candArtistKey === seedArtistKey || directTrackMatch > 0
        ? 1.0
        : tagScore >= sceneThreshold
        ? 1.1
        : tagScore >= minGate
        ? 0.85
        : 0.35;

    const rarityBonus =
      hopLevel === 2
        ? Math.min(1.18, 1.0 + Math.max(0, (cand.artist_rarity_multiplier || 1.0) - 1.0) * 0.025)
        : 1.0;
    const loveBoost = fb.loved === 1 ? 1.08 : fb.rating >= 4 ? 1.04 : 1.0;
    const compositeScore =
      Math.max(0, astScore) * parity.parityMultiplier * loveBoost * rarityBonus * sceneCohesionMult;

    const activeSonicScore =
      activeEngine === 'bliss_acoustic' && activeProfile.blissMetric === 'euclidean'
        ? euclideanSim
        : cslsSim;

    const reasons: string[] = [];
    if (activeEngine === 'listenbrainz_radio' && radioScore > 0) {
      reasons.push(`ListenBrainz Radio (${Math.round(radioScore * 100)}%)`);
    }
    if (candFeat && activeSonicScore >= 0.7) {
      reasons.push(
        activeEngine === 'bliss_acoustic'
          ? `bliss-rs ${activeProfile.blissMetric === 'euclidean' ? 'Euclidean' : 'Cosine'} (${Math.round(activeSonicScore * 100)}%)`
          : `Sonic DNA CSLS (${Math.round(cslsSim * 100)}%)`
      );
    }
    if (directTrackMatch > 0) reasons.push(`Direct track affinity (${Math.round(directTrackMatch * 100)}%)`);
    else if (hopLevel === 1) reasons.push(radioScore > 0 ? 'LB Radio / Hop-1 artist' : 'Hop-1 similar artist');
    else if (hopLevel === 2) reasons.push('Hop-2 scene bridge');
    else reasons.push('Local sonic/genre match');
    if (tagScore >= 0.25) reasons.push(`Genre cohesion (${tagScore.toFixed(2)})`);
    if (eraScore >= 0.75 && cand.year) reasons.push(`Era match (${cand.year})`);
    if (tasteLikeliness >= 0.65) reasons.push(`Personal taste (${Math.round(tasteLikeliness * 100)}%)`);
    reasons.push(parity.reason);

    scored.push({
      track: cand,
      breakdown: {
        graphScore,
        tagScore,
        eraScore,
        relDepthScore,
        variantScore: parity.variantScore,
        sonicScore: activeSonicScore,
        tasteScore: tasteLikeliness,
        contributions: {
          sonic: activeSonicScore,
          genre: asymCosine,
          scene: graphScore,
          popularity: logRatio,
          era: eraScore,
          taste: tasteLikeliness,
        },
        compositeScore,
        hopLevel,
        variantType: candVariant,
        reasons,
      },
    });
  }

  scored.sort((a, b) => b.breakdown.compositeScore - a.breakdown.compositeScore);

  return {
    seedTrack,
    seedVariant,
    candidates: scored,
    cacheHit,
    hop1Count,
    hop2Count,
    minArtistGap: compiledSpec.minArtistGap,
    maxPerAlbum: compiledSpec.maxPerAlbum,
  };
}
