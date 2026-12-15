import { getCoreDb, getUsersDb, TrackRow } from '../db';
import { getCallerContext } from '../auth/callerContext';
import { logger } from '../logger';
import { getSettings, saveSettings } from '../settings';
import { normalizeArtistKey } from './affinityProvider';
import {
  clampMixLimit,
  DEFAULT_ADVANCED_CONFIG,
  DEFAULT_BASIC_CONFIG,
  gatherAndScoreCandidates,
} from './scorer';
import { sequenceMix } from './sequencer';
import { classifyVariant } from './variantFilter';
import {
  EGeniusEngine,
  EGeniusPreviewResult,
  EGeniusProfileConfig,
  EGeniusProfileRecord,
  EGeniusProfileTier,
  MixDepthMode,
  MixRequest,
  MixResult,
  TrackExplanation,
} from './types';

export type {
  EGeniusEngine,
  EGeniusPreviewResult,
  EGeniusProfileConfig,
  EGeniusProfileRecord,
  EGeniusProfileTier,
  MixDepthMode,
  MixRequest,
  MixResult,
  TrackExplanation,
} from './types';
export { clampMixLimit } from './scorer';
export { classifyVariant, isInterludeOrSkit } from './variantFilter';
export {
  getGenreMatrixData,
  rebuildGenreMatrix,
  setGenreMatrixCell,
  resetGenreMatrixCell,
  testArtistsAgainstGenre,
  computeGenreArtistSlice,
  normalizeGenreTag,
} from './genreMatrix';
export type { RebuildGenreMatrixOptions } from './genreMatrix';
export {
  compileExpression,
  compileScript,
  evaluateCompiled,
  validateEGeniusExpression,
  createSampleEvalContext,
  SandboxSecurityError,
  SandboxSyntaxError,
  SandboxStepLimitError,
} from './sandboxEval';
export {
  getUserTasteProfile,
  computeTasteLikeliness,
  invalidateUserTasteProfile,
} from './tasteProfile';

const BUILTIN_PROFILES: EGeniusProfileRecord[] = [
  {
    id: -1,
    userId: 0,
    name: 'Balanced Discovery',
    description: 'Balances Sonic DNA, ListenBrainz/MusicBrainz scene bridges, era proximity, and personal taste.',
    tier: 'basic',
    config: { tier: 'basic', basic: DEFAULT_BASIC_CONFIG },
    isDefault: true,
    isBuiltIn: true,
    createdAt: '',
    updatedAt: '',
  },
  {
    id: -2,
    userId: 0,
    name: 'Sonic Twin',
    description: 'Prioritizes bliss-rs 8D Sonic DNA similarity with CSLS hubness debiasing and BPM/energy match.',
    tier: 'advanced',
    config: {
      tier: 'advanced',
      advanced: {
        ...DEFAULT_ADVANCED_CONFIG,
        wSonic: 0.45,
        wGenre: 0.15,
        wScene: 0.15,
        wPopularity: 0.05,
        wEra: 0.1,
        wTaste: 0.1,
        useCsls: true,
      },
    },
    isDefault: false,
    isBuiltIn: true,
    createdAt: '',
    updatedAt: '',
  },
  {
    id: -3,
    userId: 0,
    name: 'Deep Cuts & Rarity',
    description: 'Sublinear popularity scaling that boosts underground & high-rarity tracks in the same subgenre scene.',
    tier: 'formula',
    config: {
      tier: 'formula',
      formula: {
        filter: 'user.loved != -1 && sonic.csls >= 0.35',
        score: 'sonic.csls * 0.35 + genre.asym_cosine * 0.30 + pop.rarity * 0.20 + user.taste_likeliness * 0.15',
        minArtistGap: 10,
        maxPerAlbum: 1,
      },
    },
    isDefault: false,
    isBuiltIn: true,
    createdAt: '',
    updatedAt: '',
  },
  {
    id: -4,
    userId: 0,
    name: 'For You Personal Mix',
    description: 'Custom script blending CSLS acoustics, Asymmetric Cosine genre, and user taste affinity boosts.',
    tier: 'script',
    config: {
      tier: 'script',
      script: {
        code: [
          'if (user.loved == -1) { return 0; }',
          'let core = sonic.csls * 0.40 + genre.asym_cosine * 0.30 + user.taste_likeliness * 0.30;',
          'if (user.loved == 1) { core = core + 0.15; }',
          'return clamp(core, 0, 1.5);',
        ].join('\n'),
        includeDisliked: false,
        minArtistGap: 8,
        maxPerAlbum: 1,
      },
    },
    isDefault: false,
    isBuiltIn: true,
    createdAt: '',
    updatedAt: '',
  },
];

function mapProfileRow(row: any): EGeniusProfileRecord {
  let config: EGeniusProfileConfig = { tier: 'basic', basic: DEFAULT_BASIC_CONFIG };
  try {
    config = JSON.parse(row.profile_json) as EGeniusProfileConfig;
  } catch {
    config = { tier: 'basic', basic: DEFAULT_BASIC_CONFIG };
  }
  const tier: EGeniusProfileTier =
    row.tier === 'advanced' || row.tier === 'formula' || row.tier === 'script'
      ? row.tier
      : 'basic';
  return {
    id: Number(row.id),
    userId: Number(row.user_id || 0),
    name: String(row.name || 'Untitled Profile'),
    description: String(row.description || ''),
    tier,
    config: { ...config, tier },
    isDefault: Boolean(row.is_default),
    isBuiltIn: false,
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

export function listEGeniusProfiles(userId?: number | null): EGeniusProfileRecord[] {
  const uid = typeof userId === 'number' && userId > 0 ? userId : 0;
  const rows = getUsersDb()
    .prepare(
      `SELECT * FROM user_egenius_profiles
       WHERE user_id = ?
       ORDER BY is_default DESC, updated_at DESC, id DESC`
    )
    .all(uid);
  const custom = rows.map(mapProfileRow);
  const hasCustomDefault = custom.some((p) => p.isDefault);
  const builtins = BUILTIN_PROFILES.map((p) => ({
    ...p,
    isDefault: !hasCustomDefault && p.id === -1,
  }));
  return [...custom, ...builtins];
}

export function getEGeniusProfileById(
  profileId: number | null | undefined,
  userId?: number | null
): EGeniusProfileRecord | null {
  if (!profileId) return null;
  if (profileId < 0) {
    return BUILTIN_PROFILES.find((p) => p.id === profileId) || null;
  }
  const uid = typeof userId === 'number' && userId > 0 ? userId : 0;
  const row = getUsersDb()
    .prepare('SELECT * FROM user_egenius_profiles WHERE id = ? AND user_id = ?')
    .get(profileId, uid);
  return row ? mapProfileRow(row) : null;
}

export function saveEGeniusProfile(
  userId: number | null | undefined,
  input: {
    id?: number;
    name: string;
    description?: string;
    config: EGeniusProfileConfig;
    isDefault?: boolean;
  }
): EGeniusProfileRecord {
  const uid = typeof userId === 'number' && userId > 0 ? userId : 0;
  const db = getUsersDb();
  const name = (input.name || '').trim();
  if (!name) throw new Error('Profile name is required.');

  const tier: EGeniusProfileTier =
    input.config?.tier === 'advanced' ||
    input.config?.tier === 'formula' ||
    input.config?.tier === 'script'
      ? input.config.tier
      : 'basic';
  const normalizedConfig: EGeniusProfileConfig = { ...input.config, tier };
  const serialized = JSON.stringify(normalizedConfig);
  const isDef = input.isDefault ? 1 : 0;

  let savedId = input.id && input.id > 0 ? input.id : 0;
  db.transaction(() => {
    if (isDef === 1) {
      db.prepare('UPDATE user_egenius_profiles SET is_default = 0 WHERE user_id = ?').run(uid);
    }
    if (savedId > 0) {
      const existing = db
        .prepare('SELECT id FROM user_egenius_profiles WHERE id = ? AND user_id = ?')
        .get(savedId, uid) as { id: number } | undefined;
      if (!existing) {
        throw new Error(`eGenius profile #${savedId} not found for your account.`);
      }
      db.prepare(
        `UPDATE user_egenius_profiles
         SET name = ?, description = ?, tier = ?, profile_json = ?, is_default = ?, updated_at = datetime('now')
         WHERE id = ? AND user_id = ?`
      ).run(name, input.description?.trim() || '', tier, serialized, isDef, savedId, uid);
    } else {
      const info = db
        .prepare(
          `INSERT INTO user_egenius_profiles (user_id, name, description, tier, profile_json, is_default)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(uid, name, input.description?.trim() || '', tier, serialized, isDef);
      savedId = Number(info.lastInsertRowid);
    }
  })();

  const row = db
    .prepare('SELECT * FROM user_egenius_profiles WHERE id = ? AND user_id = ?')
    .get(savedId, uid);
  const saved = mapProfileRow(row);
  logger.info(
    'PLAYBACK',
    `Saved eGenius profile "${saved.name}" (#${saved.id})`,
    { profileId: saved.id, userId: uid, tier: saved.tier, isDefault: saved.isDefault },
    undefined,
    'egenius'
  );
  return saved;
}

export function deleteEGeniusProfile(
  userId: number | null | undefined,
  profileId: number
): { ok: boolean } {
  if (profileId < 0) {
    throw new Error('Built-in starter presets cannot be deleted.');
  }
  const uid = typeof userId === 'number' && userId > 0 ? userId : 0;
  const info = getUsersDb()
    .prepare('DELETE FROM user_egenius_profiles WHERE id = ? AND user_id = ?')
    .run(profileId, uid);
  if (info.changes === 0) {
    throw new Error(`eGenius profile #${profileId} not found for your account.`);
  }
  logger.info(
    'PLAYBACK',
    `Deleted eGenius profile #${profileId}`,
    { profileId, userId: uid },
    undefined,
    'egenius'
  );
  return { ok: true };
}

export function getLastUsedEGeniusProfileId(userId?: number | null): number | null {
  const uid = typeof userId === 'number' && userId > 0 ? userId : 0;
  if (uid > 0) {
    try {
      const row = getUsersDb()
        .prepare('SELECT last_used_egenius_profile_id FROM users WHERE id = ?')
        .get(uid) as { last_used_egenius_profile_id: number | null } | undefined;
      if (row && typeof row.last_used_egenius_profile_id === 'number' && row.last_used_egenius_profile_id !== 0) {
        return row.last_used_egenius_profile_id;
      }
      return null;
    } catch {
      return null;
    }
  }
  const settingVal = getSettings().lastUsedEgeniusProfileId;
  return typeof settingVal === 'number' && settingVal !== 0 ? settingVal : null;
}

export function setLastUsedEGeniusProfileId(userId: number | null | undefined, profileId: number | null): void {
  const uid = typeof userId === 'number' && userId > 0 ? userId : 0;
  if (uid > 0) {
    try {
      getUsersDb()
        .prepare('UPDATE users SET last_used_egenius_profile_id = ? WHERE id = ?')
        .run(profileId ?? null, uid);
    } catch {
      // Non-fatal
    }
    return;
  }
  try {
    saveSettings({ lastUsedEgeniusProfileId: profileId ?? null });
  } catch {
    // Non-fatal
  }
}

function resolveEffectiveProfile(
  userId: number,
  explicitProfile?: EGeniusProfileConfig,
  explicitProfileId?: number
): { profile?: EGeniusProfileConfig; profileId?: number } {
  if (explicitProfile) {
    return { profile: explicitProfile, profileId: explicitProfileId };
  }
  if (explicitProfileId) {
    const rec = getEGeniusProfileById(explicitProfileId, userId);
    if (rec) return { profile: rec.config, profileId: rec.id };
  }
  const list = listEGeniusProfiles(userId);
  // 1. Signed-in user's explicit personal default (is_default = 1)
  const customDefault = list.find((p) => !p.isBuiltIn && p.isDefault);
  if (customDefault) {
    return { profile: customDefault.config, profileId: customDefault.id };
  }
  // 2. Signed-in user's last-used profile ID
  const lastId = getLastUsedEGeniusProfileId(userId);
  if (lastId) {
    const lastRec = getEGeniusProfileById(lastId, userId);
    if (lastRec) return { profile: lastRec.config, profileId: lastRec.id };
  }
  // 3. Built-in Balanced Discovery fallback
  const builtin = list.find((p) => p.id === -1) || list[0];
  return { profile: builtin?.config, profileId: builtin?.id };
}

export async function generateMix(req: MixRequest): Promise<MixResult> {
  const start = Date.now();
  const db = getCoreDb();
  const seedTrack = db.prepare('SELECT * FROM tracks WHERE id = ?').get(req.seedTrackId) as
    | TrackRow
    | undefined;
  if (!seedTrack) {
    throw new Error(`Seed track ${req.seedTrackId} not found in SQLite library.`);
  }

  const caller = getCallerContext();
  const effectiveUserId = (req.userId != null ? req.userId : caller.userId) ?? 0;

  const resolved = resolveEffectiveProfile(effectiveUserId, req.profile, req.profileId);
  const resolvedProfile = resolved.profile;
  const resolvedProfileId = resolved.profileId;
  const activeEngine: EGeniusEngine = resolvedProfile?.engine || 'rtunes_hybrid';

  const limit = clampMixLimit(req.limit ?? resolvedProfile?.limit ?? 25);
  const mode: MixDepthMode =
    req.mode === 'hits' || req.mode === 'deep' ? req.mode : 'balanced';
  const sceneThreshold =
    typeof req.sceneThreshold === 'number' && Number.isFinite(req.sceneThreshold)
      ? Math.max(0.1, Math.min(0.95, req.sceneThreshold))
      : 0.55;

  const gathered = await gatherAndScoreCandidates(
    seedTrack,
    mode,
    req.excludeTrackIds || [],
    Boolean(req.offlineOnly),
    sceneThreshold,
    { profile: resolvedProfile, userId: effectiveUserId, targetLimit: limit }
  );

  const { tracks, scored } = sequenceMix(seedTrack, gathered.candidates, limit, {
    minArtistGap: gathered.minArtistGap,
    maxPerAlbum: gathered.maxPerAlbum,
    blissMode: resolvedProfile?.blissMode,
    blissMetric: resolvedProfile?.blissMetric,
  });
  const distinctArtists = new Set(tracks.map((t) => normalizeArtistKey(t.artist))).size;
  const elapsedMs = Date.now() - start;

  setLastUsedEGeniusProfileId(effectiveUserId, resolvedProfileId ?? -1);

  logger.info(
    'PLAYBACK',
    `eGenius generated ${tracks.length}-track mix from "${seedTrack.title}" by ${seedTrack.artist}`,
    {
      seedTrackId: seedTrack.id,
      engine: activeEngine,
      mode,
      limit,
      profileId: resolvedProfileId,
      profileTier: resolvedProfile?.tier || 'basic',
      distinctArtists,
      hop1Count: gathered.hop1Count,
      hop2Count: gathered.hop2Count,
      cacheHit: gathered.cacheHit,
    },
    elapsedMs,
    'egenius'
  );

  return {
    seedTrack,
    seedVariant: gathered.seedVariant,
    engine: activeEngine,
    mode,
    sceneThreshold,
    limit,
    profileId: resolvedProfileId,
    profileTier: resolvedProfile?.tier || 'basic',
    tracks,
    scored,
    distinctArtists,
    hop1Count: gathered.hop1Count,
    hop2Count: gathered.hop2Count,
    cacheHit: gathered.cacheHit,
    elapsedMs,
  };
}

export async function refreshMix(
  playlistId: number,
  overrides: {
    limit?: number;
    mode?: MixDepthMode;
    sceneThreshold?: number;
    profileId?: number;
    profile?: EGeniusProfileConfig;
  } = {}
): Promise<MixResult> {
  const db = getCoreDb();
  const pl = db.prepare('SELECT * FROM playlists WHERE id = ?').get(playlistId) as
    | {
        id: number;
        name: string;
        limit_value: number | null;
        egenius_seed_track_id: number | null;
        egenius_mode: MixDepthMode | null;
        egenius_scene_threshold: number | null;
        egenius_profile_id?: number | null;
      }
    | undefined;

  if (!pl || !pl.egenius_seed_track_id) {
    throw new Error(`Playlist ${playlistId} is not an eGenius playlist.`);
  }

  const limit = clampMixLimit(
    overrides.limit !== undefined ? overrides.limit : pl.limit_value ?? overrides.profile?.limit ?? 25
  );
  const mode: MixDepthMode =
    overrides.mode || (pl.egenius_mode === 'hits' || pl.egenius_mode === 'deep' ? pl.egenius_mode : 'balanced');
  const sceneThreshold =
    typeof overrides.sceneThreshold === 'number'
      ? overrides.sceneThreshold
      : typeof pl.egenius_scene_threshold === 'number'
      ? pl.egenius_scene_threshold
      : 0.55;
  const profileId = overrides.profileId ?? pl.egenius_profile_id ?? undefined;

  const mix = await generateMix({
    seedTrackId: pl.egenius_seed_track_id,
    limit,
    mode,
    sceneThreshold,
    profileId,
    profile: overrides.profile,
  });

  const scoredMap = new Map(mix.scored.map((s) => [s.track.id, s.breakdown]));
  const seedBreakdownJson = JSON.stringify({
    graphScore: 1,
    tagScore: 1,
    eraScore: 1,
    relDepthScore: 1,
    variantScore: 1,
    sonicScore: 1,
    tasteScore: 1,
    contributions: { sonic: 1, genre: 1, scene: 1, popularity: 1, era: 1, taste: 1 },
    compositeScore: 1,
    hopLevel: 0,
    variantType: mix.seedVariant,
    reasons: ['Seed track — origin of this eGenius Radio mix'],
  });

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE playlists
       SET limit_value = ?, track_limit = ?, egenius_mode = ?, egenius_scene_threshold = ?, egenius_profile_id = ?
       WHERE id = ?`
    ).run(limit, limit, mode, sceneThreshold, mix.profileId ?? profileId ?? null, playlistId);
    db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ?').run(playlistId);
    const ins = db.prepare(
      `INSERT INTO playlist_tracks (playlist_id, track_id, position, egenius_score, egenius_reason, egenius_breakdown_json)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    mix.tracks.forEach((t, idx) => {
      if (t.id === mix.seedTrack.id) {
        ins.run(
          playlistId,
          t.id,
          idx + 1,
          1.0,
          'Seed track — origin of this eGenius Radio mix',
          seedBreakdownJson
        );
        return;
      }
      const bd = scoredMap.get(t.id);
      ins.run(
        playlistId,
        t.id,
        idx + 1,
        bd ? Number(bd.compositeScore) : null,
        bd ? bd.reasons.join(' · ') : null,
        bd ? JSON.stringify(bd) : null
      );
    });
  });
  tx();

  return mix;
}

export async function previewCandidates(req: {
  seedTrackId: number;
  profileId?: number;
  profile?: EGeniusProfileConfig;
  limit?: number;
  mode?: MixDepthMode;
  sceneThreshold?: number;
  userId?: number | null;
}): Promise<EGeniusPreviewResult> {
  const start = Date.now();
  const db = getCoreDb();
  const seedTrack = db.prepare('SELECT * FROM tracks WHERE id = ?').get(req.seedTrackId) as
    | TrackRow
    | undefined;
  if (!seedTrack) {
    return {
      ok: false,
      engine: req.profile?.engine || 'rtunes_hybrid',
      tracks: [],
      scored: [],
      validationError: `Seed track ${req.seedTrackId} not found in SQLite library.`,
      elapsedMs: Date.now() - start,
    };
  }

  const caller = getCallerContext();
  const effectiveUserId = (req.userId != null ? req.userId : caller.userId) ?? 0;
  const resolved = resolveEffectiveProfile(effectiveUserId, req.profile, req.profileId);
  const resolvedProfile = resolved.profile;
  const activeEngine: EGeniusEngine = resolvedProfile?.engine || 'rtunes_hybrid';
  const limit = clampMixLimit(req.limit ?? 20);
  const mode: MixDepthMode =
    req.mode === 'hits' || req.mode === 'deep' ? req.mode : 'balanced';
  const sceneThreshold =
    typeof req.sceneThreshold === 'number' && Number.isFinite(req.sceneThreshold)
      ? Math.max(0.1, Math.min(0.95, req.sceneThreshold))
      : 0.55;

  try {
    const gathered = await gatherAndScoreCandidates(seedTrack, mode, [], true, sceneThreshold, {
      profile: resolvedProfile,
      userId: effectiveUserId,
      targetLimit: limit,
    });
    const { tracks, scored } = sequenceMix(seedTrack, gathered.candidates, limit, {
      minArtistGap: gathered.minArtistGap,
      maxPerAlbum: gathered.maxPerAlbum,
      blissMode: resolvedProfile?.blissMode,
      blissMetric: resolvedProfile?.blissMetric,
    });
    return {
      ok: true,
      seedTrack,
      engine: activeEngine,
      tracks,
      scored,
      elapsedMs: Date.now() - start,
    };
  } catch (err) {
    return {
      ok: false,
      seedTrack,
      engine: activeEngine,
      tracks: [],
      scored: [],
      validationError: (err as Error).message,
      elapsedMs: Date.now() - start,
    };
  }
}

export async function explainTrack(
  seedTrackId: number,
  candidateTrackId: number,
  mode: MixDepthMode = 'balanced',
  options: { profileId?: number; profile?: EGeniusProfileConfig; userId?: number | null } = {}
): Promise<TrackExplanation | null> {
  const db = getCoreDb();
  const seedTrack = db.prepare('SELECT * FROM tracks WHERE id = ?').get(seedTrackId) as
    | TrackRow
    | undefined;
  const candidateTrack = db.prepare('SELECT * FROM tracks WHERE id = ?').get(candidateTrackId) as
    | TrackRow
    | undefined;
  if (!seedTrack || !candidateTrack) return null;

  if (seedTrack.id === candidateTrack.id) {
    return {
      seedTrack,
      candidateTrack,
      breakdown: {
        graphScore: 1,
        tagScore: 1,
        eraScore: 1,
        relDepthScore: 1,
        variantScore: 1,
        sonicScore: 1,
        tasteScore: 1,
        contributions: {
          sonic: 1,
          genre: 1,
          scene: 1,
          popularity: 1,
          era: 1,
          taste: 1,
        },
        compositeScore: 1,
        hopLevel: 0,
        variantType: classifyVariant(seedTrack),
        reasons: ['Seed track — origin of this eGenius Radio mix'],
      },
    };
  }

  const caller = getCallerContext();
  const effectiveUserId = options.userId !== undefined ? options.userId : caller.userId ?? 0;
  let profile = options.profile;
  if (!profile && options.profileId) {
    profile = getEGeniusProfileById(options.profileId, effectiveUserId)?.config;
  } else if (!profile) {
    const list = listEGeniusProfiles(effectiveUserId);
    const def = list.find((p) => p.isDefault) || list[0];
    if (def) profile = def.config;
  }

  const gathered = await gatherAndScoreCandidates(seedTrack, mode, [], true, 0.55, {
    profile,
    userId: effectiveUserId,
    forceIncludeTrackId: candidateTrackId,
  });
  const match = gathered.candidates.find((c) => c.track.id === candidateTrackId);
  if (!match) return null;
  return {
    seedTrack,
    candidateTrack,
    breakdown: match.breakdown,
  };
}
