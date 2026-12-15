import { getDb, getCoreDb, getVideoDb, PlaylistRow } from '../db';
import { getSettings, saveSettings } from '../settings';
import { getCallerContext } from '../auth/callerContext';
import { queueTrackCache } from '../cacheTranscoder';
import {
  evaluateSmartPlaylist,
  getPlaylistTrackCountFast,
  getPlaylistTracks,
  getPlaylistVideoCountFast,
  getPlaylistVideos,
  regenerateSmartPlaylist,
  ignoreTrackInSmartPlaylist,
  excludeTrackFromAllSmartPlaylists,
  getSmartPlaylistExclusions,
  restoreSmartPlaylistExclusion,
  getDistinctSmartFieldValues,
  introspectTrackSchema,
  getUserSmartPlaylistFieldPrefs,
  saveUserSmartPlaylistFieldPrefs,
  SmartField,
  SmartRuleGroup,
} from '../smartPlaylists';
import { rerunAiStandardPlaylist } from '../ai/llamaService';
import {
  generateMix as generateEGeniusMix,
  refreshMix as refreshEGeniusMix,
  previewCandidates as previewEGeniusCandidates,
  explainTrack as explainEGeniusTrack,
  listEGeniusProfiles,
  saveEGeniusProfile,
  deleteEGeniusProfile,
  validateEGeniusExpression,
  EGeniusProfileConfig,
  getGenreMatrixData,
  rebuildGenreMatrix,
  setGenreMatrixCell,
  resetGenreMatrixCell,
  testArtistsAgainstGenre,
  computeGenreArtistSlice,
  RebuildGenreMatrixOptions,
  MixDepthMode,
} from '../egenius';
import { logger } from '../logger';
import { reexportSyncedPlaylistM3u8 } from '../deviceSync';
import { assertPlaylistWriteAccess, RpcRegisterFn } from './permissions';

/**
 * Registers regular, smart, eGenius, GenreMap, and AI playlist RPC channels.
 * @calledBy electron/rpc/index.ts
 * @calls smartPlaylists, egenius, llamaService, deviceSync
 */
export function registerEgeniusRpcHandlers(registerChannel: RpcRegisterFn): void {
  // --- Regular, Smart, eGenius, GenreMap & AI Playlists ---
  registerChannel('playlists:list', () => {
    const db = getDb();
    const caller = getCallerContext();
    const rows = (
      caller.isSuperAdmin || caller.userId === null
        ? db.prepare('SELECT * FROM playlists ORDER BY is_smart DESC, name ASC').all()
        : db
            .prepare(
              'SELECT * FROM playlists WHERE owner_user_id IS NULL OR owner_user_id = ? OR COALESCE(is_shared, 0) = 1 ORDER BY is_smart DESC, name ASC'
            )
            .all(caller.userId)
    ) as PlaylistRow[];
    return rows.map((pl) => {
      const tCount = getPlaylistTrackCountFast(pl);
      const vCount = getPlaylistVideoCountFast(pl.id);
      return {
        ...pl,
        media_type: pl.media_type || 'music',
        trackCount: tCount + vCount,
        audioCount: tCount,
        videoCount: vCount,
      };
    });
  });
  registerChannel('playlists:getTracks', (playlistId: number) => getPlaylistTracks(playlistId));
  registerChannel('playlists:getVideos', (playlistId: number) => getPlaylistVideos(playlistId));
  registerChannel(
    'playlists:previewSmart',
    (
      rulesGroup: SmartRuleGroup,
      limitType: string,
      limitValue: number | null,
      selectionMethod: string
    ) => evaluateSmartPlaylist(rulesGroup, limitType, limitValue, selectionMethod)
  );
  registerChannel(
    'playlists:save',
    (payload: {
      id?: number;
      name: string;
      isSmart: boolean;
      mediaType?: 'music' | 'video' | 'mixed';
      smartRules?: SmartRuleGroup;
      limitType?: string;
      limitValue?: number | null;
      selectionMethod?: string;
      keepCached?: boolean;
      isShared?: boolean;
      aiPrompt?: string | null;
      aiMode?: 'standard' | 'smart' | null;
    }) => {
      const db = getDb();
      const caller = getCallerContext();
      const rulesJson = payload.smartRules ? JSON.stringify(payload.smartRules) : null;
      const mediaType = payload.mediaType || 'music';
      const isShared = (caller.isSuperAdmin || caller.permissions.playlists >= 2) && Boolean(payload.isShared) ? 1 : 0;
      if (payload.id) {
        assertPlaylistWriteAccess(payload.id);
        db.prepare(`
          UPDATE playlists
          SET name = ?, is_smart = ?, media_type = ?, smart_rules_json = ?, limit_type = ?, limit_value = ?, track_limit = ?, selection_method = ?, keep_cached = ?, is_shared = COALESCE(?, is_shared), cached_track_ids_json = NULL, last_regenerated_at = NULL
          WHERE id = ?
        `).run(
          payload.name,
          payload.isSmart ? 1 : 0,
          mediaType,
          rulesJson,
          payload.limitType || 'tracks',
          payload.limitValue ?? null,
          payload.limitType === 'tracks' ? payload.limitValue ?? null : null,
          payload.selectionMethod || 'popularity_desc',
          payload.keepCached ? 1 : 0,
          payload.isShared !== undefined ? isShared : null,
          payload.id
        );
        if (payload.keepCached) {
          for (const t of getPlaylistTracks(payload.id)) {
            queueTrackCache(t.id, true);
          }
        }
        return payload.id;
      }
      const res = db
        .prepare(`
          INSERT INTO playlists (name, is_smart, media_type, smart_rules_json, limit_type, limit_value, track_limit, selection_method, keep_cached, owner_user, owner_user_id, is_shared, ai_prompt, ai_mode)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          payload.name,
          payload.isSmart ? 1 : 0,
          mediaType,
          rulesJson,
          payload.limitType || 'tracks',
          payload.limitValue ?? null,
          payload.limitType === 'tracks' ? payload.limitValue ?? null : null,
          payload.selectionMethod || 'popularity_desc',
          payload.keepCached ? 1 : 0,
          caller.username,
          caller.userId,
          isShared,
          payload.aiPrompt ?? null,
          payload.aiMode ?? null
        );
      const newId = Number(res.lastInsertRowid);
      if (payload.keepCached) {
        for (const t of getPlaylistTracks(newId)) {
          queueTrackCache(t.id, true);
        }
      }
      return newId;
    }
  );
  registerChannel('playlists:regenerate', (playlistId: number) => regenerateSmartPlaylist(playlistId));
  registerChannel('playlists:rerunAi', (playlistId: number) => {
    const db = getDb();
    const pl = db.prepare('SELECT * FROM playlists WHERE id = ?').get(playlistId) as PlaylistRow | undefined;
    if (!pl) return [];
    if (pl.is_smart) {
      return regenerateSmartPlaylist(playlistId);
    }
    const existingRows = db
      .prepare('SELECT track_id FROM playlist_tracks WHERE playlist_id = ?')
      .all(playlistId) as { track_id: number }[];
    const excludeIds = existingRows.map((r) => r.track_id);
    const prompt = pl.ai_prompt || pl.name;
    const nextTracks = rerunAiStandardPlaylist(prompt, excludeIds, Math.max(15, excludeIds.length || 25));
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ?').run(playlistId);
      const ins = db.prepare('INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?)');
      nextTracks.forEach((t, idx) => ins.run(playlistId, t.id, idx + 1));
    });
    tx();
    logger.info('SYSTEM', `Reran AI playlist "${pl.name}" (${nextTracks.length} tracks)`, { playlistId });
    return nextTracks;
  });
  registerChannel(
    'egenius:createPlaylist',
    async (payload: {
      trackId: number;
      limit?: number;
      mode?: MixDepthMode;
      sceneThreshold?: number;
      profileId?: number;
      profile?: EGeniusProfileConfig;
    }) => {
      const db = getDb();
      const caller = getCallerContext();
      const mix = await generateEGeniusMix({
        seedTrackId: payload.trackId,
        limit: payload.limit,
        mode: payload.mode || 'balanced',
        sceneThreshold: payload.sceneThreshold ?? 0.55,
        profileId: payload.profileId,
        profile: payload.profile,
        userId: caller.userId ?? 0,
      });
      const plName = `eGenius: ${mix.seedTrack.title}`;
      const res = db
        .prepare(
          `INSERT INTO playlists (
             name, is_smart, media_type, limit_type, limit_value, track_limit,
             selection_method, egenius_seed_track_id, egenius_mode, egenius_scene_threshold, egenius_profile_id
           ) VALUES (?, 0, 'music', 'tracks', ?, ?, 'egenius', ?, ?, ?, ?)`
        )
        .run(
          plName,
          mix.limit,
          mix.limit,
          mix.seedTrack.id,
          mix.mode,
          mix.sceneThreshold,
          mix.profileId ?? null
        );
      const newId = Number(res.lastInsertRowid);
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
      const ins = db.prepare(
        `INSERT INTO playlist_tracks (playlist_id, track_id, position, egenius_score, egenius_reason, egenius_breakdown_json)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      const tx = db.transaction(() => {
        mix.tracks.forEach((t, idx) => {
          if (t.id === mix.seedTrack.id) {
            ins.run(
              newId,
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
            newId,
            t.id,
            idx + 1,
            bd ? Number(bd.compositeScore) : null,
            bd ? bd.reasons.join(' · ') : null,
            bd ? JSON.stringify(bd) : null
          );
        });
      });
      tx();
      return { playlistId: newId, mix };
    }
  );
  registerChannel(
    'egenius:refreshPlaylist',
    async (payload: {
      playlistId: number;
      limit?: number;
      mode?: MixDepthMode;
      sceneThreshold?: number;
      profileId?: number;
      profile?: EGeniusProfileConfig;
    }) => {
      const mix = await refreshEGeniusMix(payload.playlistId, {
        limit: payload.limit,
        mode: payload.mode,
        sceneThreshold: payload.sceneThreshold,
        profileId: payload.profileId,
        profile: payload.profile,
      });
      return { playlistId: payload.playlistId, mix };
    }
  );
  registerChannel('egenius:convertToStandard', (playlistId: number) => {
    getDb()
      .prepare('UPDATE playlists SET egenius_seed_track_id = NULL, egenius_mode = NULL WHERE id = ?')
      .run(playlistId);
    return { ok: true };
  });
  registerChannel(
    'egenius:explainTrack',
    (payload: {
      seedTrackId: number;
      candidateTrackId: number;
      mode?: MixDepthMode;
      profileId?: number;
      profile?: EGeniusProfileConfig;
    }) =>
      explainEGeniusTrack(payload.seedTrackId, payload.candidateTrackId, payload.mode || 'balanced', {
        profileId: payload.profileId,
        profile: payload.profile,
      })
  );
  registerChannel(
    'egenius:previewCandidates',
    (payload: {
      seedTrackId: number;
      profileId?: number;
      profile?: EGeniusProfileConfig;
      limit?: number;
      mode?: MixDepthMode;
      sceneThreshold?: number;
    }) => {
      const caller = getCallerContext();
      return previewEGeniusCandidates({
        seedTrackId: payload.seedTrackId,
        profileId: payload.profileId,
        profile: payload.profile,
        limit: payload.limit,
        mode: payload.mode,
        sceneThreshold: payload.sceneThreshold,
        userId: caller.userId ?? 0,
      });
    }
  );
  registerChannel('egenius:listProfiles', () => {
    const caller = getCallerContext();
    return listEGeniusProfiles(caller.userId ?? 0);
  });
  registerChannel(
    'egenius:saveProfile',
    (input: {
      id?: number;
      name: string;
      description?: string;
      config: EGeniusProfileConfig;
      isDefault?: boolean;
    }) => {
      const caller = getCallerContext();
      return saveEGeniusProfile(caller.userId ?? 0, input);
    }
  );
  registerChannel('egenius:deleteProfile', (profileId: number) => {
    const caller = getCallerContext();
    return deleteEGeniusProfile(caller.userId ?? 0, profileId);
  });
  registerChannel(
    'egenius:validateExpression',
    (payload: { mode: 'expression' | 'script'; code: string }) => validateEGeniusExpression(payload)
  );
  registerChannel('genreMatrix:get', (options?: { search?: string; limit?: number }) =>
    getGenreMatrixData(options || {})
  );
  registerChannel('genreMatrix:rebuild', (options?: RebuildGenreMatrixOptions) => {
    const currentSettings = getSettings();
    const hasKey = Boolean(currentSettings.lastfmApiKey && currentSettings.lastfmApiKey.trim().length > 0);
    if (options && (options.useLastfm !== undefined || options.lastfmWeight !== undefined)) {
      saveSettings({
        genreMapUseLastfm: hasKey ? Boolean(options.useLastfm) : false,
        genreMapLastfmWeight:
          typeof options.lastfmWeight === 'number'
            ? Math.max(0, Math.min(100, Math.round(options.lastfmWeight)))
            : currentSettings.genreMapLastfmWeight ?? 20,
      });
    }
    return rebuildGenreMatrix({
      useLastfm: hasKey ? options?.useLastfm : false,
      lastfmWeight: options?.lastfmWeight,
      resetStuckMetadata: options?.resetStuckMetadata,
    });
  });
  registerChannel(
    'genreMatrix:getArtistSlice',
    (payload: {
      targetGenre: string;
      minThreshold?: number;
      artistFilter?: string;
      useLastfm?: boolean;
      lastfmWeight?: number;
      maxArtists?: number;
    }) => computeGenreArtistSlice(payload)
  );
  registerChannel(
    'genreMatrix:setCell',
    (payload: { genreX: string; genreY: string; similarity: number; isLocked: boolean }) =>
      setGenreMatrixCell(payload.genreX, payload.genreY, payload.similarity, payload.isLocked)
  );
  registerChannel('genreMatrix:resetCell', (payload: { genreX: string; genreY: string }) =>
    resetGenreMatrixCell(payload.genreX, payload.genreY)
  );
  registerChannel(
    'genreMatrix:testArtists',
    (payload: { targetGenre: string; artistQuery?: string; minScore?: number; limit?: number }) =>
      testArtistsAgainstGenre(payload.targetGenre, {
        artistQuery: payload.artistQuery,
        minScore: payload.minScore,
        limit: payload.limit,
      })
  );
  registerChannel('playlists:delete', (playlistId: number) => {
    assertPlaylistWriteAccess(playlistId);
    getDb().prepare('DELETE FROM playlists WHERE id = ?').run(playlistId);
    return { ok: true };
  });
  registerChannel('playlists:reorderTracks', (playlistId: number, trackIds: number[]) => {
    assertPlaylistWriteAccess(playlistId);
    const db = getDb();
    const del = db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ?');
    const ins = db.prepare(
      'INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?)'
    );
    const tx = db.transaction(() => {
      del.run(playlistId);
      trackIds.forEach((tid, idx) => {
        ins.run(playlistId, tid, idx + 1);
      });
    });
    tx();
    return { ok: true };
  });
  registerChannel('playlists:addTrack', (playlistId: number, trackId: number) => {
    assertPlaylistWriteAccess(playlistId);
    const db = getDb();
    const existingCount = (
      db
        .prepare('SELECT COUNT(*) as c FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?')
        .get(playlistId, trackId) as { c: number }
    ).c;
    const maxPos = (
      db
        .prepare('SELECT COALESCE(MAX(position), 0) as m FROM playlist_tracks WHERE playlist_id = ?')
        .get(playlistId) as { m: number }
    ).m;
    db.prepare(
      'INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?)'
    ).run(playlistId, trackId, maxPos + 1);
    return { ok: true, duplicate: existingCount > 0, count: existingCount + 1 };
  });
  registerChannel('playlists:removeTrack', (playlistId: number, trackId: number) => {
    assertPlaylistWriteAccess(playlistId);
    const db = getDb();
    const compactTx = db.transaction(() => {
      db.prepare(
        `DELETE FROM playlist_tracks
         WHERE id = (
           SELECT id FROM playlist_tracks
           WHERE playlist_id = ? AND track_id = ?
           ORDER BY position ASC, id ASC
           LIMIT 1
         )`
      ).run(playlistId, trackId);
      const remaining = db
        .prepare('SELECT id FROM playlist_tracks WHERE playlist_id = ? ORDER BY position ASC, id ASC')
        .all(playlistId) as { id: number }[];
      const updatePos = db.prepare('UPDATE playlist_tracks SET position = ? WHERE id = ?');
      remaining.forEach((row, idx) => {
        updatePos.run(idx + 1, row.id);
      });
    });
    compactTx();
    void reexportSyncedPlaylistM3u8(playlistId);
    return { ok: true };
  });
  registerChannel('playlists:getExclusions', (playlistId: number | string) =>
    getSmartPlaylistExclusions(playlistId)
  );
  registerChannel('playlists:ignoreTrack', (playlistId: number | string, trackId: number) =>
    ignoreTrackInSmartPlaylist(playlistId, trackId)
  );
  registerChannel('playlists:excludeTrackGlobally', (trackId: number) =>
    excludeTrackFromAllSmartPlaylists(trackId, true)
  );
  registerChannel(
    'playlists:restoreExclusion',
    (playlistId: number | string, trackId: number, scope: 'playlist' | 'global') =>
      restoreSmartPlaylistExclusion(playlistId, trackId, scope)
  );
  registerChannel('playlists:addVideo', (playlistId: number, videoId: number) => {
    assertPlaylistWriteAccess(playlistId);
    const coreDb = getCoreDb();
    const videoDb = getVideoDb();
    const pl = coreDb.prepare('SELECT * FROM playlists WHERE id = ?').get(playlistId) as
      | PlaylistRow
      | undefined;
    if (pl && pl.media_type === 'music') {
      coreDb.prepare("UPDATE playlists SET media_type = 'mixed' WHERE id = ?").run(playlistId);
    }
    const maxPos = (
      videoDb
        .prepare('SELECT COALESCE(MAX(position), 0) as m FROM playlist_videos WHERE playlist_id = ?')
        .get(playlistId) as { m: number }
    ).m;
    videoDb
      .prepare('INSERT OR IGNORE INTO playlist_videos (playlist_id, video_id, position) VALUES (?, ?, ?)')
      .run(playlistId, videoId, maxPos + 1);
    return { ok: true };
  });
  registerChannel('playlists:removeVideo', (playlistId: number, videoId: number) => {
    assertPlaylistWriteAccess(playlistId);
    getVideoDb()
      .prepare('DELETE FROM playlist_videos WHERE playlist_id = ? AND video_id = ?')
      .run(playlistId, videoId);
    return { ok: true };
  });
  registerChannel('playlists:addShow', (playlistId: number, showName: string) => {
    assertPlaylistWriteAccess(playlistId);
    const coreDb = getCoreDb();
    const videoDb = getVideoDb();
    coreDb
      .prepare("UPDATE playlists SET media_type = 'mixed' WHERE id = ? AND media_type = 'music'")
      .run(playlistId);
    const eps = videoDb
      .prepare(
        "SELECT id FROM videos WHERE type = 'tv' AND show_name = ? ORDER BY season ASC, episode ASC"
      )
      .all(showName) as { id: number }[];
    let maxPos = (
      videoDb
        .prepare('SELECT COALESCE(MAX(position), 0) as m FROM playlist_videos WHERE playlist_id = ?')
        .get(playlistId) as { m: number }
    ).m;
    const ins = videoDb.prepare(
      'INSERT OR IGNORE INTO playlist_videos (playlist_id, video_id, position) VALUES (?, ?, ?)'
    );
    const tx = videoDb.transaction(() => {
      for (const ep of eps) {
        maxPos++;
        ins.run(playlistId, ep.id, maxPos);
      }
    });
    tx();
    return { ok: true, added: eps.length };
  });
  registerChannel('playlists:getDistinctFieldValues', (field: SmartField, search?: string) =>
    getDistinctSmartFieldValues(field, search)
  );
  registerChannel('smartPlaylists:getSchema', () => introspectTrackSchema());
  registerChannel('smartPlaylists:getUserFieldPrefs', () =>
    getUserSmartPlaylistFieldPrefs(getCallerContext())
  );
  registerChannel('smartPlaylists:saveUserFieldPrefs', (visibleFields: string[] | null) =>
    saveUserSmartPlaylistFieldPrefs(visibleFields, getCallerContext())
  );
}
