import { getCoreDb, getUsersDb, TrackRow } from '../db';
import { getCallerContext } from '../auth/callerContext';
import { logger } from '../logger';
import { normalizeArtistKey, resolveArtistAffinity, resolveTrackAffinity } from './affinityCache';
import { DEFAULT_ADVANCED_CONFIG, DEFAULT_BASIC_CONFIG, gatherAndScoreCandidates } from './scorer';
import { sequenceMix } from './sequencer';
import { classifyVariant } from './variantFilter';
import {
  EGeniusProfileConfig,
  EGeniusProfileRecord,
  EGeniusProfileTier,
  MixDepthMode,
  MixRequest,
  MixResult,
  TrackExplanation,
} from './types';

export * from './types';
export { classifyVariant, isInterludeOrSkit } from './variantFilter';
export * from './genreMatrix';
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
  return mapProfileRow(row);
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
  return { ok: true };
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
  const effectiveUserId = req.userId !== undefined ? req.userId : caller.userId ?? 0;

  let resolvedProfile = req.profile;
  let resolvedProfileId = req.profileId;
  if (!resolvedProfile && resolvedProfileId) {
    const rec = getEGeniusProfileById(resolvedProfileId, effectiveUserId);
    if (rec) resolvedProfile = rec.config;
  } else if (!resolvedProfile) {
    const list = listEGeniusProfiles(effectiveUserId);
    const def = list.find((p) => p.isDefault) || list[0];
    if (def) {
      resolvedProfile = def.config;
      resolvedProfileId = def.id;
    }
  }

  const limit: 25 | 50 = req.limit === 50 ? 50 : 25;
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
    { profile: resolvedProfile, userId: effectiveUserId }
  );

  const { tracks, scored } = sequenceMix(seedTrack, gathered.candidates, limit, {
    minArtistGap: gathered.minArtistGap,
    maxPerAlbum: gathered.maxPerAlbum,
  });
  const distinctArtists = new Set(tracks.map((t) => normalizeArtistKey(t.artist))).size;
  const elapsedMs = Date.now() - start;

  logger.info(
    'SMART_PLAYLIST',
    `eGenius generated ${tracks.length}-track mix from "${seedTrack.title}" by ${seedTrack.artist}`,
    {
      seedTrackId: seedTrack.id,
      mode,
      limit,
      profileId: resolvedProfileId,
      profileTier: resolvedProfile?.tier || 'basic',
      distinctArtists,
      hop1Count: gathered.hop1Count,
      hop2Count: gathered.hop2Count,
      cacheHit: gathered.cacheHit,
    },
    elapsedMs
  );

  return {
    seedTrack,
    seedVariant: gathered.seedVariant,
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
    limit?: 25 | 50;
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

  const limit: 25 | 50 =
    overrides.limit === 50 || (!overrides.limit && pl.limit_value === 50) ? 50 : 25;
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

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE playlists
       SET limit_value = ?, track_limit = ?, egenius_mode = ?, egenius_scene_threshold = ?, egenius_profile_id = ?
       WHERE id = ?`
    ).run(limit, limit, mode, sceneThreshold, profileId ?? null, playlistId);
    db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ?').run(playlistId);
    const ins = db.prepare('INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?)');
    mix.tracks.forEach((t, idx) => ins.run(playlistId, t.id, idx + 1));
  });
  tx();

  return mix;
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

export async function warmCache(seedTrackId: number): Promise<{ ok: boolean }> {
  const db = getCoreDb();
  const seedTrack = db.prepare('SELECT * FROM tracks WHERE id = ?').get(seedTrackId) as
    | TrackRow
    | undefined;
  if (!seedTrack) return { ok: false };
  await Promise.all([
    resolveArtistAffinity(seedTrack.artist, { offlineOnly: false }),
    resolveTrackAffinity(seedTrack, { offlineOnly: false }),
  ]);
  return { ok: true };
}
