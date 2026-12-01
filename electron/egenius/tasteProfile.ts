import { getCoreDb, getLibraryRevision, TrackRow } from '../db';
import { cosineSimilarityUnit, normalizeVector, parseSonicFeatures } from '../sonicAnalyzer';
import { normalizeArtistKey } from './affinityProvider';
import { createSharedArtistScorer } from './genreMatrix';

export interface UserTrackFeedback {
  loved: number; // -1 | 0 | 1
  rating: number; // 0..5
  playCount: number;
}

export interface UserTasteProfile {
  userId: number;
  builtAt: number;
  libraryRevision: number;
  signalCount: number;
  posSignalWeight: number;
  negSignalWeight: number;
  posSonicCentroid: number[] | null;
  negSonicCentroid: number[] | null;
  posHexMap: Map<string, number>;
  negHexMap: Map<string, number>;
  posGenreMap: Map<string, number>;
  negGenreMap: Map<string, number>;
  artistNetMap: Map<string, number>;
  trackFeedbackByUid: Map<string, UserTrackFeedback>;
  trackFeedbackById: Map<number, UserTrackFeedback>;
}

const profileCache = new Map<number, UserTasteProfile>();

export function invalidateUserTasteProfile(userId?: number): void {
  if (typeof userId === 'number') {
    profileCache.delete(userId);
  } else {
    profileCache.clear();
  }
}

function tokenizeGenres(genreRaw: string | null | undefined): string[] {
  if (!genreRaw) return [];
  return genreRaw
    .toLowerCase()
    .split(/[,;/|&]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
}

export function getUserTasteProfile(userId: number | null | undefined): UserTasteProfile {
  const uid = typeof userId === 'number' && userId > 0 ? userId : 0;
  const rev = getLibraryRevision();
  const cached = profileCache.get(uid);
  if (cached && cached.libraryRevision === rev && Date.now() - cached.builtAt < 60_000) {
    return cached;
  }

  const db = getCoreDb();
  const trackFeedbackByUid = new Map<string, UserTrackFeedback>();
  const trackFeedbackById = new Map<number, UserTrackFeedback>();

  type FeedbackJoinRow = {
    track_id: number;
    track_uid: string | null;
    artist: string;
    genre: string;
    sonic_dna: string;
    sonic_features_json: string;
    loved: number;
    rating: number;
    play_count: number;
  };

  let rows: FeedbackJoinRow[] = [];
  if (uid > 0) {
    rows = db
      .prepare(
        `SELECT t.id as track_id, t.track_uid, t.artist, t.genre,
                COALESCE(t.sonic_dna, '') as sonic_dna,
                COALESCE(t.sonic_features_json, '') as sonic_features_json,
                COALESCE(uts.loved, 0) as loved,
                COALESCE(uts.rating, 0) as rating,
                COALESCE(uts.play_count, 0) as play_count
         FROM user_track_state uts
         INNER JOIN tracks t ON t.track_uid = uts.track_uid
         WHERE uts.user_id = ?
           AND (uts.loved != 0 OR uts.rating > 0 OR uts.play_count > 0)`
      )
      .all(uid) as FeedbackJoinRow[];
  } else {
    rows = db
      .prepare(
        `SELECT id as track_id, track_uid, artist, genre,
                COALESCE(sonic_dna, '') as sonic_dna,
                COALESCE(sonic_features_json, '') as sonic_features_json,
                COALESCE(is_loved, 0) as loved,
                COALESCE(local_star_rating, 0) as rating,
                COALESCE(play_count, 0) as play_count
         FROM tracks
         WHERE is_loved != 0 OR local_star_rating > 0 OR play_count > 0`
      )
      .all() as FeedbackJoinRow[];
  }

  const posSonicAcc = new Array<number>(8).fill(0);
  const negSonicAcc = new Array<number>(8).fill(0);
  let posSonicWeight = 0;
  let negSonicWeight = 0;
  let posSignalWeight = 0;
  let negSignalWeight = 0;
  let signalCount = 0;

  const posHexMap = new Map<string, number>();
  const negHexMap = new Map<string, number>();
  const posGenreMap = new Map<string, number>();
  const negGenreMap = new Map<string, number>();
  const artistNetMap = new Map<string, number>();

  const sharedScorer = createSharedArtistScorer();

  for (const r of rows) {
    const fb: UserTrackFeedback = {
      loved: Number(r.loved || 0),
      rating: Number(r.rating || 0),
      playCount: Number(r.play_count || 0),
    };
    if (r.track_uid) trackFeedbackByUid.set(r.track_uid, fb);
    trackFeedbackById.set(r.track_id, fb);

    let posW = 0;
    let negW = 0;
    if (fb.loved === 1) posW += 1.0;
    if (fb.loved === -1) negW += 1.25;
    if (fb.rating >= 5) posW += 0.9;
    else if (fb.rating === 4) posW += 0.6;
    else if (fb.rating === 1) negW += 0.7;
    else if (fb.rating === 2) negW += 0.35;
    if (fb.playCount >= 3 && fb.loved >= 0) posW += Math.min(0.45, fb.playCount * 0.05);

    if (posW === 0 && negW === 0) continue;
    signalCount++;

    const aKey = normalizeArtistKey(r.artist);
    if (aKey) {
      artistNetMap.set(aKey, (artistNetMap.get(aKey) || 0) + (posW - negW));
    }

    const parsedFeat = parseSonicFeatures(r.sonic_features_json);
    if (parsedFeat) {
      if (posW > 0) {
        for (let i = 0; i < 8; i++) posSonicAcc[i] += parsedFeat.v[i] * posW;
        posSonicWeight += posW;
      }
      if (negW > 0) {
        for (let i = 0; i < 8; i++) negSonicAcc[i] += parsedFeat.v[i] * negW;
        negSonicWeight += negW;
      }
    }

    const dna = (r.sonic_dna || '').trim().toUpperCase();
    if (dna.length >= 4) {
      const p2 = dna.slice(0, 2);
      const p4 = dna.slice(0, 4);
      if (posW > 0) {
        posHexMap.set(p2, (posHexMap.get(p2) || 0) + posW);
        posHexMap.set(p4, (posHexMap.get(p4) || 0) + posW * 1.4);
      }
      if (negW > 0) {
        negHexMap.set(p2, (negHexMap.get(p2) || 0) + negW);
        negHexMap.set(p4, (negHexMap.get(p4) || 0) + negW * 1.4);
      }
    }

    const artistGenres = sharedScorer.getArtistGenres(r.artist);
    const tokens =
      artistGenres.length > 0
        ? artistGenres.map((g) => ({ tag: g.tag, weight: g.weight }))
        : tokenizeGenres(r.genre).map((g) => ({ tag: g, weight: 0.8 }));

    for (const g of tokens) {
      if (posW > 0) posGenreMap.set(g.tag, (posGenreMap.get(g.tag) || 0) + posW * g.weight);
      if (negW > 0) negGenreMap.set(g.tag, (negGenreMap.get(g.tag) || 0) + negW * g.weight);
    }

    posSignalWeight += posW;
    negSignalWeight += negW;
  }

  const posSonicCentroid =
    posSonicWeight > 0
      ? normalizeVector(posSonicAcc.map((v) => v / posSonicWeight))
      : null;
  const negSonicCentroid =
    negSonicWeight > 0
      ? normalizeVector(negSonicAcc.map((v) => v / negSonicWeight))
      : null;

  const built: UserTasteProfile = {
    userId: uid,
    builtAt: Date.now(),
    libraryRevision: rev,
    signalCount,
    posSignalWeight,
    negSignalWeight,
    posSonicCentroid,
    negSonicCentroid,
    posHexMap,
    negHexMap,
    posGenreMap,
    negGenreMap,
    artistNetMap,
    trackFeedbackByUid,
    trackFeedbackById,
  };
  profileCache.set(uid, built);
  return built;
}

export function getCandidateFeedback(
  profile: UserTasteProfile,
  track: TrackRow
): UserTrackFeedback {
  if (profile.userId === 0) {
    return {
      loved: Number(track.is_loved || 0),
      rating: Number(track.local_star_rating || 0),
      playCount: Number(track.play_count || 0),
    };
  }
  const byUid = track.track_uid ? profile.trackFeedbackByUid.get(track.track_uid) : undefined;
  if (byUid) return byUid;
  return profile.trackFeedbackById.get(track.id) || { loved: 0, rating: 0, playCount: 0 };
}

export function computeTasteLikeliness(
  profile: UserTasteProfile,
  track: TrackRow,
  candidateGenres?: string[]
): number {
  if (profile.signalCount === 0) return 0.5;

  let adjustment = 0;
  let totalParts = 0;

  // 1. Acoustic vector centroid affinity (CSLS-style pos - neg)
  const feat = parseSonicFeatures(track.sonic_features_json);
  if (feat && (profile.posSonicCentroid || profile.negSonicCentroid)) {
    const unit = normalizeVector(feat.v);
    const posSim = profile.posSonicCentroid ? cosineSimilarityUnit(unit, profile.posSonicCentroid) : 0.5;
    const negSim = profile.negSonicCentroid ? cosineSimilarityUnit(unit, profile.negSonicCentroid) : 0;
    const delta = (posSim - 0.5) * 0.5 - negSim * 0.45;
    adjustment += delta;
    totalParts++;
  }

  // 2. Sonic DNA hex bucket affinity
  const dna = (track.sonic_dna || '').trim().toUpperCase();
  if (dna.length >= 4 && (profile.posHexMap.size > 0 || profile.negHexMap.size > 0)) {
    const posBucket =
      (profile.posHexMap.get(dna.slice(0, 2)) || 0) +
      (profile.posHexMap.get(dna.slice(0, 4)) || 0);
    const negBucket =
      (profile.negHexMap.get(dna.slice(0, 2)) || 0) +
      (profile.negHexMap.get(dna.slice(0, 4)) || 0);
    if (posBucket > 0 || negBucket > 0) {
      const denom = posBucket + negBucket + 1;
      adjustment += ((posBucket - negBucket) / denom) * 0.35;
      totalParts++;
    }
  }

  // 3. Genre affinity
  const genres =
    candidateGenres && candidateGenres.length > 0
      ? candidateGenres
      : tokenizeGenres(track.genre);
  if (genres.length > 0 && (profile.posGenreMap.size > 0 || profile.negGenreMap.size > 0)) {
    let posG = 0;
    let negG = 0;
    for (const g of genres) {
      posG += profile.posGenreMap.get(g) || 0;
      negG += profile.negGenreMap.get(g) || 0;
    }
    const normPos = posG / Math.max(1, profile.posSignalWeight);
    const normNeg = negG / Math.max(1, profile.negSignalWeight);
    adjustment += (normPos - normNeg) * 0.4;
    totalParts++;
  }

  // 4. Artist net affinity
  const aKey = normalizeArtistKey(track.artist);
  if (aKey && profile.artistNetMap.has(aKey)) {
    const net = profile.artistNetMap.get(aKey) || 0;
    adjustment += Math.max(-0.35, Math.min(0.35, net * 0.18));
    totalParts++;
  }

  if (totalParts === 0) return 0.5;
  const raw = 0.5 + adjustment;
  return Math.round(Math.max(0, Math.min(1, raw)) * 10000) / 10000;
}
