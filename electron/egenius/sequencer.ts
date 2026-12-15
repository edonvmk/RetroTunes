import { TrackRow } from '../db';
import { cosineSimilarityUnit, normalizeVector, parseSonicFeatures } from '../sonicAnalyzer';
import { normalizeArtistKey } from './affinityProvider';
import { BlissDistanceMetric, BlissPathMode, ScoredCandidate } from './types';

function computeTrackStepSimilarity(
  a: TrackRow,
  b: TrackRow,
  metric: BlissDistanceMetric
): number {
  const fa = parseSonicFeatures(a.sonic_features_json);
  const fb = parseSonicFeatures(b.sonic_features_json);
  if (fa && fb) {
    if (metric === 'euclidean') {
      let sq = 0;
      for (let i = 0; i < 8; i++) {
        const d = (fa.v[i] ?? 0.5) - (fb.v[i] ?? 0.5);
        sq += d * d;
      }
      const dist = Math.sqrt(sq / 8);
      return Math.max(0, 1 - dist);
    }
    const cos = cosineSimilarityUnit(normalizeVector(fa.v), normalizeVector(fb.v));
    const bpmProx =
      fa.bpm > 0 && fb.bpm > 0
        ? Math.min(fa.bpm, fb.bpm) / Math.max(fa.bpm, fb.bpm)
        : 0.9;
    return cos * 0.8 + bpmProx * 0.2;
  }
  const dnaA = (a.sonic_dna || '').trim().toUpperCase();
  const dnaB = (b.sonic_dna || '').trim().toUpperCase();
  if (dnaA.length === 8 && dnaB.length === 8) {
    let diff = 0;
    for (let i = 0; i < 8; i++) {
      const na = parseInt(dnaA[i], 16);
      const nb = parseInt(dnaB[i], 16);
      if (Number.isFinite(na) && Number.isFinite(nb)) {
        diff += Math.abs(na - nb) / 15;
      }
    }
    return Math.max(0, 1 - diff / 8);
  }
  return 0.5;
}

function weightedSampleFromPool(pool: ScoredCandidate[], count: number): ScoredCandidate[] {
  const remaining = [...pool];
  const sampled: ScoredCandidate[] = [];

  while (sampled.length < count && remaining.length > 0) {
    let totalWeight = 0;
    const weights = remaining.map((c) => {
      const heartBoost = c.track.is_loved === 1 ? 1.25 : (c.track.local_star_rating || 0) >= 5 ? 1.15 : 1.0;
      const w = Math.pow(Math.max(0.01, c.breakdown.compositeScore) * heartBoost, 1.8);
      totalWeight += w;
      return w;
    });

    let r = Math.random() * totalWeight;
    let pickedIdx = 0;
    for (let i = 0; i < weights.length; i++) {
      r -= weights[i];
      if (r <= 0) {
        pickedIdx = i;
        break;
      }
    }
    sampled.push(remaining.splice(pickedIdx, 1)[0]);
  }
  return sampled;
}

export function sequenceMix(
  seedTrack: TrackRow,
  scoredCandidates: ScoredCandidate[],
  limitInput: number,
  options: {
    minArtistGap?: number;
    maxPerAlbum?: number;
    blissMode?: BlissPathMode;
    blissMetric?: BlissDistanceMetric;
  } = {}
): { tracks: TrackRow[]; scored: ScoredCandidate[] } {
  const limit = Math.max(5, Math.min(500, Math.round(Number(limitInput) || 25)));
  const seedArtistKey = normalizeArtistKey(seedTrack.artist);
  const maxOtherArtistTracks = Math.max(1, Math.ceil(limit / 25));
  const maxSeedArtistTotal = Math.max(2, Math.ceil(limit / 25) + 1);
  const maxPerAlbumOther = Math.max(1, options.maxPerAlbum ?? 1);
  const COOLDOWN_WINDOW = Math.max(0, Math.min(25, options.minArtistGap ?? 8));

  // Take scaled top pool for sampling, and keep the rest as overflow
  const poolSize = Math.max(120, limit * 3);
  const topPool = scoredCandidates.slice(0, poolSize);
  const overflowPool = scoredCandidates.slice(poolSize);
  const sampledOrder = [
    ...weightedSampleFromPool(topPool, topPool.length),
    ...overflowPool,
  ];

  // Enforce hard artist & album caps + deduplicate identical (artist, title)
  const artistCounts = new Map<string, number>([[seedArtistKey, 1]]);
  const albumCounts = new Map<string, number>();
  const seenSongKeys = new Set<string>([
    `${seedArtistKey}::${(seedTrack.title || '').trim().toLowerCase()}`,
  ]);
  const accepted: ScoredCandidate[] = [];

  const tryAccept = (list: ScoredCandidate[]) => {
    for (const cand of list) {
      if (accepted.length >= limit - 1) break;
      const aKey = normalizeArtistKey(cand.track.artist);
      const songKey = `${aKey}::${(cand.track.title || '').trim().toLowerCase()}`;
      if (seenSongKeys.has(songKey)) continue;

      const albKey = `${aKey}::${(cand.track.album || '').trim().toLowerCase()}`;
      const currentArtistCount = artistCounts.get(aKey) || 0;
      const artistCap = aKey === seedArtistKey ? maxSeedArtistTotal : maxOtherArtistTracks;

      if (currentArtistCount >= artistCap) continue;
      if (aKey !== seedArtistKey && (albumCounts.get(albKey) || 0) >= maxPerAlbumOther) continue;

      seenSongKeys.add(songKey);
      artistCounts.set(aKey, currentArtistCount + 1);
      albumCounts.set(albKey, (albumCounts.get(albKey) || 0) + 1);
      accepted.push(cand);
    }
  };

  tryAccept(sampledOrder);

  // Relax artist/album caps only if the candidate pool couldn't fill the requested limit
  if (accepted.length < limit - 1 && scoredCandidates.length > accepted.length) {
    const usedIds = new Set<number>([seedTrack.id, ...accepted.map((a) => a.track.id)]);
    for (const cand of scoredCandidates) {
      if (accepted.length >= limit - 1) break;
      const songKey = `${normalizeArtistKey(cand.track.artist)}::${(cand.track.title || '').trim().toLowerCase()}`;
      if (!usedIds.has(cand.track.id) && !seenSongKeys.has(songKey)) {
        usedIds.add(cand.track.id);
        seenSongKeys.add(songKey);
        accepted.push(cand);
      }
    }
  }

  // Chained DJ Path walk (A -> B -> C optimizing continuous acoustic transitions)
  if (options.blissMode === 'chained_path' && accepted.length > 1) {
    const metric: BlissDistanceMetric = options.blissMetric === 'euclidean' ? 'euclidean' : 'cosine';
    const remaining = [...accepted];
    const chained: ScoredCandidate[] = [];
    const recentArtists: string[] = [seedArtistKey];
    let anchor = seedTrack;

    while (remaining.length > 0 && chained.length < limit - 1) {
      const recentWindow = new Set(recentArtists.slice(-COOLDOWN_WINDOW));
      let bestIdx = -1;
      let bestVal = -Infinity;

      for (let i = 0; i < remaining.length; i++) {
        const cand = remaining[i];
        const aKey = normalizeArtistKey(cand.track.artist);
        if (recentWindow.has(aKey)) continue;
        const stepSim = computeTrackStepSimilarity(anchor, cand.track, metric);
        const val = stepSim * 0.72 + Math.min(1, cand.breakdown.compositeScore) * 0.28;
        if (val > bestVal) {
          bestVal = val;
          bestIdx = i;
        }
      }

      if (bestIdx === -1) {
        bestIdx = 0;
      }
      const [picked] = remaining.splice(bestIdx, 1);
      chained.push(picked);
      recentArtists.push(normalizeArtistKey(picked.track.artist));
      anchor = picked.track;
    }

    return { tracks: [seedTrack, ...chained.map((s) => s.track)], scored: chained };
  }

  // 3-Act Arc + Sliding-Window Cooldown
  const hop1Bucket: ScoredCandidate[] = [];
  const hop2Bucket: ScoredCandidate[] = [];
  const finishBucket: ScoredCandidate[] = [];

  for (const cand of accepted) {
    const isFinishStar =
      cand.track.is_loved === 1 || (cand.track.artist_relative_popularity_score || 0) >= 65.0;
    if (cand.breakdown.hopLevel === 2) {
      hop2Bucket.push(cand);
    } else if (isFinishStar && finishBucket.length < Math.ceil(accepted.length * 0.25)) {
      finishBucket.push(cand);
    } else {
      hop1Bucket.push(cand);
    }
  }

  const orderedPool = [...hop1Bucket, ...hop2Bucket, ...finishBucket];
  const sequenced: ScoredCandidate[] = [];
  const recentArtists: string[] = [seedArtistKey];

  const pending = [...orderedPool];
  while (pending.length > 0 && sequenced.length < limit - 1) {
    const recentWindow = new Set(recentArtists.slice(-COOLDOWN_WINDOW));
    let pickIdx = pending.findIndex((c) => !recentWindow.has(normalizeArtistKey(c.track.artist)));
    if (pickIdx === -1) {
      pickIdx = 0;
    }
    const [picked] = pending.splice(pickIdx, 1);
    sequenced.push(picked);
    recentArtists.push(normalizeArtistKey(picked.track.artist));
  }

  const tracks = [seedTrack, ...sequenced.map((s) => s.track)];
  return { tracks, scored: sequenced };
}
