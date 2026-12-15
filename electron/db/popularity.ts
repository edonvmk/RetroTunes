import { logger } from '../logger';
import { classifyVariant, isInterludeOrSkit } from '../egenius/variantFilter';
import { getDb } from './open';

/**
 * Recalculates artist_median_listen_count, artist_relative_popularity_score (0.0-100.0),
 * artist_rarity_multiplier (0.10x-10.00x), and discovery_score (0.0-1000.0)
 * strictly from combined_global_plays (LB + Last.fm + AudioDB), excluding personal play_count.
 */
export function recalculateArtistPopularityScores(): { artistsUpdated: number; tracksUpdated: number } {
  const start = Date.now();
  const db = getDb();

  // Keep combined_global_plays in sync first
  db.exec(`
    UPDATE tracks
    SET combined_global_plays = COALESCE(global_listen_count, 0) + COALESCE(lastfm_plays, 0) + COALESCE(audiodb_plays, 0)
  `);

  const allTracks = db
    .prepare(
      `SELECT id, artist, title, album, genre, duration, combined_global_plays
       FROM tracks
       WHERE artist IS NOT NULL AND artist != ''`
    )
    .all() as {
      id: number;
      artist: string;
      title: string;
      album: string;
      genre: string;
      duration: number;
      combined_global_plays: number;
    }[];

  const byArtist = new Map<string, typeof allTracks>();
  const globalStudioCounts: number[] = [];

  for (const t of allTracks) {
    const list = byArtist.get(t.artist) || [];
    list.push(t);
    byArtist.set(t.artist, list);

    const variant = classifyVariant(t);
    if (variant === 'studio_vocal' && !isInterludeOrSkit(t) && (t.combined_global_plays || 0) > 0) {
      globalStudioCounts.push(t.combined_global_plays);
    }
  }

  let globalStudioMedian = 100;
  if (globalStudioCounts.length > 0) {
    globalStudioCounts.sort((a, b) => a - b);
    const gm = Math.floor(globalStudioCounts.length / 2);
    globalStudioMedian =
      globalStudioCounts.length % 2 !== 0
        ? globalStudioCounts[gm]
        : (globalStudioCounts[gm - 1] + globalStudioCounts[gm]) / 2.0;
    globalStudioMedian = Math.max(globalStudioMedian, 10);
  }

  // Compute each artist's studio baseline + peak/total global popularity for rarity ranking
  const artistStats = new Map<
    string,
    { smoothedMedian: number; peakOrTotalLog: number; hasGlobal: boolean; peakPlays: number; sumPlays: number }
  >();
  let minLogPop = Infinity;
  let maxLogPop = -Infinity;

  for (const [artist, rows] of byArtist.entries()) {
    const studioRows = rows.filter(
      (r) => classifyVariant(r) === 'studio_vocal' && !isInterludeOrSkit(r)
    );
    const baselinePool = (studioRows.length > 0 ? studioRows : rows)
      .map((r) => r.combined_global_plays || 0)
      .sort((a, b) => a - b);

    const nonZeroPool = baselinePool.filter((c) => c > 0);
    const medianPool = nonZeroPool.length > 0 ? nonZeroPool : baselinePool;
    const mid = Math.floor(medianPool.length / 2);
    const rawMedian =
      medianPool.length === 0
        ? 0
        : medianPool.length % 2 !== 0
          ? medianPool[mid]
          : (medianPool[mid - 1] + medianPool[mid]) / 2.0;

    // Bayesian smoothing (prior weight = 5 tracks at globalStudioMedian)
    const n = nonZeroPool.length;
    const smoothedMedian = Math.max(
      1.0,
      (n * rawMedian + 5 * globalStudioMedian) / (n + 5)
    );

    const peakPlays = rows.reduce((mx, r) => Math.max(mx, r.combined_global_plays || 0), 0);
    const sumPlays = rows.reduce((acc, r) => acc + (r.combined_global_plays || 0), 0);
    const hasGlobal = peakPlays > 0;
    const peakOrTotalLog = hasGlobal ? Math.log10(Math.max(1, peakPlays)) : 0;

    if (hasGlobal) {
      if (peakOrTotalLog < minLogPop) minLogPop = peakOrTotalLog;
      if (peakOrTotalLog > maxLogPop) maxLogPop = peakOrTotalLog;
    }

    artistStats.set(artist, { smoothedMedian, peakOrTotalLog, hasGlobal, peakPlays, sumPlays });
  }

  const logSpan = Number.isFinite(minLogPop) && maxLogPop > minLogPop ? maxLogPop - minLogPop : 1;

  const updateTrack = db.prepare(`
    UPDATE tracks
    SET artist_median_listen_count = ?,
        artist_relative_popularity_score = ?,
        artist_rarity_multiplier = ?,
        discovery_score = ?,
        artist_top_track_plays = MAX(COALESCE(artist_top_track_plays, 0), ?),
        artist_total_plays = MAX(COALESCE(artist_total_plays, 0), ?)
    WHERE id = ?
  `);

  let tracksUpdated = 0;
  const runTx = db.transaction(() => {
    for (const [artist, rows] of byArtist.entries()) {
      const st = artistStats.get(artist)!;
      let rarityMult = 1.0;
      if (st.hasGlobal) {
        const norm = Math.max(0, Math.min(1, (st.peakOrTotalLog - minLogPop) / logSpan));
        // 10.00x (least popular) -> 0.10x (most popular) on logarithmic curve
        rarityMult = Math.round(Math.max(0.1, Math.min(10.0, 10.0 * Math.pow(0.01, norm))) * 100) / 100;
      }

      for (const r of rows) {
        const plays = r.combined_global_plays || 0;
        let relScore = 0.0;
        if (plays > 0) {
          const ratio = plays / st.smoothedMedian;
          const sigmoid = 1 / (1 + Math.exp(-1.15 * Math.log2(ratio)));
          relScore = Math.round(Math.max(0, Math.min(100, sigmoid * 100)) * 10) / 10;
        }
        const discoveryScore = Math.round(Math.min(1000, relScore * rarityMult) * 10) / 10;

        updateTrack.run(
          Math.round(st.smoothedMedian * 10) / 10,
          relScore,
          rarityMult,
          discoveryScore,
          st.peakPlays,
          st.sumPlays,
          r.id
        );
        tracksUpdated++;
      }
    }
  });

  runTx();
  logger.info(
    'DB',
    `Recalculated Bounded 3-Tier Popularity across ${byArtist.size} artists (${tracksUpdated} tracks).`,
    { artistsUpdated: byArtist.size, tracksUpdated, globalStudioMedian },
    Date.now() - start
  );
  return { artistsUpdated: byArtist.size, tracksUpdated };
}

