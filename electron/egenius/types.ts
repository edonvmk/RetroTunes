import { TrackRow } from '../db';

export type VariantType =
  | 'studio_vocal'
  | 'instrumental'
  | 'acoustic'
  | 'live'
  | 'remix_demo'
  | 'skit';

export type MixDepthMode = 'hits' | 'balanced' | 'deep';

export type EGeniusProfileTier = 'basic' | 'advanced' | 'formula' | 'script';

export type EGeniusEngine = 'rtunes_hybrid' | 'bliss_acoustic' | 'listenbrainz_radio';
export type BlissPathMode = 'seed_anchored' | 'chained_path';
export type BlissDistanceMetric = 'cosine' | 'euclidean';
export type ListenBrainzRadioMode = 'easy' | 'medium' | 'hard';

export interface EGeniusBasicConfig {
  sonicSimilarity: number;    // 0..100
  genreCohesion: number;      // 0..100
  sceneDiscovery: number;     // 0..100
  popularityBias: number;     // 0..100
  eraProximity: number;       // 0..100
  personalTaste: number;      // 0..100
}

export interface EGeniusAdvancedConfig {
  wSonic: number;             // weight 0..1
  wGenre: number;             // weight 0..1
  wScene: number;             // weight 0..1
  wPopularity: number;        // weight 0..1
  wEra: number;               // weight 0..1
  wTaste: number;             // weight 0..1
  wVariant: number;           // weight 0..1
  alpha: number;              // Asymmetric Cosine alpha 0..1 (default 0.65)
  useCsls: boolean;           // Use CSLS hubness debiasing for sonic similarity
  genreMode?: 'raw' | 'pmi' | 'asym_cosine'; // Genre Matrix normalization mode
  popMode: 'linear' | 'log_ratio';
  normalization: 'relative' | 'absolute';
  minArtistGap: number;       // default 8
  maxPerAlbum: number;        // default 1
  excludeLive?: boolean;      // default true
  excludeInstrumental?: boolean; // default true
}

export interface EGeniusFormulaConfig {
  filter?: string;            // Boolean math filter expression (0 skips track)
  score: string;              // Scoring math expression
  minArtistGap?: number;
  maxPerAlbum?: number;
}

export interface EGeniusScriptConfig {
  code: string;               // Sandboxed script returning a score (<= 0 excludes)
  includeDisliked?: boolean;
  minArtistGap?: number;
  maxPerAlbum?: number;
}

export interface EGeniusProfileConfig {
  tier: EGeniusProfileTier;
  engine?: EGeniusEngine;
  blissMode?: BlissPathMode;
  blissMetric?: BlissDistanceMetric;
  lbRadioMode?: ListenBrainzRadioMode;
  limit?: number;
  basic?: EGeniusBasicConfig;
  advanced?: EGeniusAdvancedConfig;
  formula?: EGeniusFormulaConfig;
  script?: EGeniusScriptConfig;
}

export interface EGeniusProfileRecord {
  id: number;
  userId: number;
  name: string;
  description: string;
  tier: EGeniusProfileTier;
  config: EGeniusProfileConfig;
  isDefault: boolean;
  isBuiltIn?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SimilarArtistEntry {
  name: string;
  match: number; // 0..1
  mbid?: string;
}

export interface TagWeight {
  name: string;
  count: number; // 0..100 normalized
}

export interface SimilarTrackEntry {
  artist: string;
  title: string;
  match: number; // 0..1
  mbid?: string;
}

export interface ArtistAffinityRecord {
  artistKey: string;
  artistName: string;
  similarArtists: SimilarArtistEntry[];
  topTags: TagWeight[];
  updatedAt: number;
  fromCache: boolean;
}

export interface TrackAffinityRecord {
  trackKey: string;
  similarTracks: SimilarTrackEntry[];
  updatedAt: number;
  fromCache: boolean;
}

export interface MixRequest {
  seedTrackId: number;
  limit?: number;
  mode?: MixDepthMode;
  sceneThreshold?: number;
  excludeTrackIds?: number[];
  offlineOnly?: boolean;
  profileId?: number;
  profile?: EGeniusProfileConfig;
  userId?: number | null;
}

export interface ScoreContributions {
  sonic: number;
  genre: number;
  scene: number;
  popularity: number;
  era: number;
  taste: number;
}

export interface ScoreBreakdown {
  graphScore: number;       // 0..1
  tagScore: number;         // 0..1
  eraScore: number;         // 0..1
  relDepthScore: number;    // 0..1
  variantScore: number;     // 0..1
  sonicScore: number;       // 0..1
  tasteScore: number;       // 0..1
  contributions: ScoreContributions;
  compositeScore: number;   // final weighted score
  hopLevel: 0 | 1 | 2;      // 0 = local/sonic/era fallback, 1 = Hop-1 direct, 2 = Hop-2 bridge
  variantType: VariantType;
  reasons: string[];
}

export interface ScoredCandidate {
  track: TrackRow;
  breakdown: ScoreBreakdown;
}

export interface MixResult {
  seedTrack: TrackRow;
  seedVariant: VariantType;
  mode: MixDepthMode;
  sceneThreshold: number;
  limit: number;
  engine?: EGeniusEngine;
  profileId?: number;
  profileTier?: EGeniusProfileTier;
  tracks: TrackRow[];
  scored: ScoredCandidate[];
  distinctArtists: number;
  hop1Count: number;
  hop2Count: number;
  cacheHit: boolean;
  elapsedMs: number;
}

export interface TrackExplanation {
  seedTrack: TrackRow;
  candidateTrack: TrackRow;
  breakdown: ScoreBreakdown;
}

export interface EGeniusPreviewResult {
  ok: boolean;
  seedTrack?: TrackRow;
  engine?: EGeniusEngine;
  tracks: TrackRow[];
  scored: ScoredCandidate[];
  validationError?: string;
  elapsedMs: number;
}
