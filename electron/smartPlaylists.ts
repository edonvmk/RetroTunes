import path from 'path';
import { getCoreDb, getLibraryRevision, getVideoDb, PlaylistRow, TrackRow, VideoRow } from './db';
import { getCallerContext } from './auth/callerContext';
import { logger } from './logger';
import { getMatchingArtistsForSceneFilter, listAllMatrixGenres } from './egenius/genreMatrix';
import { matchRawGenresForTokens, parseGenres } from './genreParser';
import {
  applySeededRandomSort,
  applySmartSortRules,
  buildSqlOrderByFromRules,
  getTrackSchemaMap,
  getUserSmartPlaylistFieldPrefs,
  introspectTrackSchema,
  MAX_RANDOM_SEED_LENGTH,
  normalizeRandomSeed,
  resolveTrackColumnSqlExpr,
  sanitizeSortRules,
  saveUserSmartPlaylistFieldPrefs,
  SmartFieldDataType,
  SmartFieldSchema,
  SmartOperator,
  SmartPlaylistSchemaResponse,
  SmartSortRule,
  UserSmartPlaylistFieldPrefs,
} from './smartPlaylistSortEngine';

export {
  applySeededRandomSort,
  applySmartSortRules,
  getUserSmartPlaylistFieldPrefs,
  introspectTrackSchema,
  MAX_RANDOM_SEED_LENGTH,
  normalizeRandomSeed,
  saveUserSmartPlaylistFieldPrefs,
};
export type {
  SmartFieldDataType,
  SmartFieldSchema,
  SmartOperator,
  SmartPlaylistSchemaResponse,
  SmartSortRule,
  UserSmartPlaylistFieldPrefs,
};

let smartExclusionRev = 0;
const smartCountCache = new Map<number, { key: string; count: number }>();

export type SmartField = string;

export type RegenerateInterval =
  | 'live'
  | 'minutely'
  | 'hourly'
  | 'daily'
  | 'weekly'
  | 'monthly'
  | 'yearly'
  | 'manual';

export interface SmartRule {
  id: string;
  type: 'rule';
  field: SmartField;
  operator: SmartOperator;
  value: string | number;
  valueTo?: string | number;
  sceneGenre?: string;
}

export interface SmartRuleGroup {
  id?: string;
  type?: 'group';
  match: 'ALL' | 'ANY';
  conditions: (SmartRule | SmartRuleGroup)[];
  sortRules?: SmartSortRule[];
  useSeededRandom?: boolean;
  randomSeed?: string;
  maxPerArtist?: number | null;
  maxPerAlbum?: number | null;
  avoidBackToBackArtist?: boolean;
  regenerateInterval?: RegenerateInterval;
}

/**
 * Returns distinct autocomplete suggestions for any dynamically introspected `tracks` column
 * or the virtual `artist_scene_affinity` genre matrix field.
 *
 * Returns all matching parsed genres sorted A–Z for `genre` and `artist_scene_affinity`
 * (no arbitrary 200/500 cap); non-genre columns remain SQL-bounded (`LIMIT 200`/`500`).
 *
 * @param field - Track schema column name or `'artist_scene_affinity'`.
 * @param search - Optional case-insensitive substring filter.
 * @returns Sorted list of distinct suggestion strings.
 * @calledBy electron/rpc/egenius.ts
 * @calls listAllMatrixGenres, getCoreDb, getTrackSchemaMap, parseGenres
 */
export function getDistinctSmartFieldValues(field: SmartField, search = ''): string[] {
  if (field === 'artist_scene_affinity') {
    const q = search.trim().toLowerCase();
    const all = listAllMatrixGenres();
    const matched = q ? all.filter((g) => g.toLowerCase().includes(q)) : all;
    return matched.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  }
  const db = getCoreDb();
  const schemaMap = getTrackSchemaMap(db);
  const spec = schemaMap.get(field);
  if (!spec || spec.isVirtual) return [];
  const colIdent = `"${spec.name}"`;
  const q = search.trim();
  if (field === 'genre') {
    try {
      const rows = (
        q
          ? db
              .prepare(
                `SELECT DISTINCT genre as val FROM tracks
                 WHERE genre IS NOT NULL AND TRIM(genre) != ''
                   AND genre LIKE ? COLLATE NOCASE`
              )
              .all(`%${q}%`)
          : db
              .prepare(
                `SELECT DISTINCT genre as val FROM tracks
                 WHERE genre IS NOT NULL AND TRIM(genre) != ''`
              )
              .all()
      ) as { val: string }[];
      const seen = new Map<string, string>();
      const needle = q.toLowerCase();
      for (const r of rows) {
        for (const token of parseGenres(r.val)) {
          const key = token.toLowerCase();
          if (needle && !key.includes(needle)) continue;
          if (!seen.has(key)) seen.set(key, token);
        }
      }
      return Array.from(seen.values()).sort((a, b) =>
        a.localeCompare(b, undefined, { sensitivity: 'base' })
      );
    } catch (err) {
      logger.warn(
        'PLAYBACK',
        `Failed fetching distinct Smart Playlist values for field "genre"`,
        { field, error: String(err) },
        undefined,
        'smart_playlist'
      );
      return [];
    }
  }
  try {
    if (q) {
      const rows = db
        .prepare(
          `SELECT DISTINCT CAST(${colIdent} AS TEXT) as val FROM tracks
           WHERE ${colIdent} IS NOT NULL AND CAST(${colIdent} AS TEXT) != ''
             AND CAST(${colIdent} AS TEXT) LIKE ? COLLATE NOCASE
           ORDER BY val COLLATE NOCASE ASC
           LIMIT 200`
        )
        .all(`%${q}%`) as { val: string }[];
      return rows.map((r) => r.val).filter(Boolean);
    }
    const rows = db
      .prepare(
        `SELECT DISTINCT CAST(${colIdent} AS TEXT) as val FROM tracks
         WHERE ${colIdent} IS NOT NULL AND CAST(${colIdent} AS TEXT) != ''
         ORDER BY val COLLATE NOCASE ASC
         LIMIT 500`
      )
      .all() as { val: string }[];
    return rows.map((r) => r.val).filter(Boolean);
  } catch (err) {
    logger.warn(
      'PLAYBACK',
      `Failed fetching distinct Smart Playlist values for field "${field}"`,
      { field, error: String(err) },
      undefined,
      'smart_playlist'
    );
    return [];
  }
}

function parseBooleanRuleValue(raw: unknown): number {
  if (typeof raw === 'boolean') return raw ? 1 : 0;
  if (typeof raw === 'number') {
    if (raw < 0) return -1;
    return raw > 0 ? 1 : 0;
  }
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === '-1') return -1;
  if (s === '1' || s === 'true' || s === 'yes' || s === 'on') return 1;
  return 0;
}

function compileCondition(
  node: SmartRule | SmartRuleGroup,
  params: unknown[],
  schemaMap: Map<string, SmartFieldSchema>,
  callerUserId: number | null
): string {
  if ('conditions' in node && Array.isArray(node.conditions)) {
    if (node.conditions.length === 0) return '1=1';
    const joiner = node.match === 'ANY' ? ' OR ' : ' AND ';
    const parts = node.conditions
      .map((child) => compileCondition(child, params, schemaMap, callerUserId))
      .filter(Boolean);
    if (parts.length === 0) return '1=1';
    return `(${parts.join(joiner)})`;
  }

  const rule = node as SmartRule;
  const spec = schemaMap.get(rule.field);
  if (!spec || !spec.filterable) {
    logger.debug(
      'PLAYBACK',
      `Skipping Smart Playlist rule referencing unknown field "${String(rule.field)}"`,
      { field: rule.field },
      undefined,
      'smart_playlist'
    );
    return '1=1';
  }

  if (rule.field === 'artist_scene_affinity') {
    let targetGenre = (rule.sceneGenre || '').trim();
    let numericThreshold = Number(rule.value ?? 0.55);
    if (!targetGenre && typeof rule.value === 'string' && rule.value.includes(':')) {
      const [gPart, vPart] = rule.value.split(':');
      targetGenre = gPart.trim();
      numericThreshold = Number(vPart ?? 0.55);
    }
    if (!targetGenre) targetGenre = 'emo';
    if (!Number.isFinite(numericThreshold)) numericThreshold = 0.55;
    const numericHi = rule.valueTo !== undefined ? Number(rule.valueTo) : undefined;
    const { matchedArtistsLower, isNegated } = getMatchingArtistsForSceneFilter(
      targetGenre,
      rule.operator,
      numericThreshold,
      Number.isFinite(numericHi) ? numericHi : undefined
    );
    if (matchedArtistsLower.length === 0) {
      return isNegated ? '1=1' : '1=0';
    }
    const placeholders = matchedArtistsLower.map(() => '?').join(',');
    for (const a of matchedArtistsLower) params.push(a);
    return isNegated ? `LOWER(TRIM(artist)) NOT IN (${placeholders})` : `LOWER(TRIM(artist)) IN (${placeholders})`;
  }

  const col = resolveTrackColumnSqlExpr(rule.field, schemaMap, callerUserId);
  if (!col) return '1=1';

  const dataType = spec.dataType;

  if (dataType === 'boolean') {
    const boolVal = parseBooleanRuleValue(rule.value);
    if (rule.operator === 'is_not') {
      params.push(boolVal);
      return `COALESCE(${col}, 0) != ?`;
    }
    params.push(boolVal);
    return `COALESCE(${col}, 0) = ?`;
  }

  if (dataType === 'date') {
    if (rule.operator === 'in_last') {
      const days = Math.max(1, Number(rule.value || 30));
      params.push(`-${days} days`);
      return `(${col} IS NOT NULL AND TRIM(${col}) != '' AND datetime(${col}) >= datetime('now', ?))`;
    }
    if (rule.operator === 'not_in_last') {
      const days = Math.max(1, Number(rule.value || 30));
      params.push(`-${days} days`);
      return `(${col} IS NULL OR TRIM(${col}) = '' OR datetime(${col}) < datetime('now', ?))`;
    }
    if (rule.operator === 'gt') {
      params.push(String(rule.value || '1970-01-01'));
      return `(${col} IS NOT NULL AND TRIM(${col}) != '' AND date(${col}) > date(?))`;
    }
    if (rule.operator === 'gte') {
      params.push(String(rule.value || '1970-01-01'));
      return `(${col} IS NOT NULL AND TRIM(${col}) != '' AND date(${col}) >= date(?))`;
    }
    if (rule.operator === 'lt') {
      params.push(String(rule.value || '2099-01-01'));
      return `(${col} IS NOT NULL AND TRIM(${col}) != '' AND date(${col}) < date(?))`;
    }
    if (rule.operator === 'lte') {
      params.push(String(rule.value || '2099-01-01'));
      return `(${col} IS NOT NULL AND TRIM(${col}) != '' AND date(${col}) <= date(?))`;
    }
    if (rule.operator === 'between') {
      params.push(String(rule.value || '1970-01-01'), String(rule.valueTo || '2099-01-01'));
      return `(${col} IS NOT NULL AND TRIM(${col}) != '' AND date(${col}) >= date(?) AND date(${col}) <= date(?))`;
    }
    if (rule.operator === 'is') {
      params.push(String(rule.value || '1970-01-01'));
      return `(${col} IS NOT NULL AND date(${col}) = date(?))`;
    }
    if (rule.operator === 'is_not') {
      params.push(String(rule.value || '1970-01-01'));
      return `(${col} IS NULL OR date(${col}) != date(?))`;
    }
    if (rule.operator === 'is_empty') {
      return `(${col} IS NULL OR TRIM(CAST(${col} AS TEXT)) = '')`;
    }
    if (rule.operator === 'not_empty') {
      return `(${col} IS NOT NULL AND TRIM(CAST(${col} AS TEXT)) != '')`;
    }
  }

  const isNumeric = dataType === 'integer' || dataType === 'real';
  const val = isNumeric ? Number(rule.value || 0) : String(rule.value ?? '');

  if (rule.field === 'genre') {
    const db = getCoreDb();
    const resolveMatchedRaw = (targets: string[]): string[] => {
      const cleanTargets = targets.map((t) => String(t || '').trim()).filter(Boolean);
      if (cleanTargets.length === 0) return [];
      const rows = db
        .prepare(`SELECT DISTINCT genre FROM tracks WHERE genre IS NOT NULL AND TRIM(genre) != ''`)
        .all() as { genre: string }[];
      return matchRawGenresForTokens(
        rows.map((r) => r.genre),
        cleanTargets
      );
    };

    if (rule.operator === 'is' || rule.operator === 'is_not') {
      const matched = resolveMatchedRaw([String(val)]);
      if (matched.length === 0) {
        return rule.operator === 'is' ? '1=0' : '1=1';
      }
      params.push(JSON.stringify(matched));
      return rule.operator === 'is'
        ? `${col} IN (SELECT value FROM json_each(?))`
        : `(${col} IS NULL OR ${col} NOT IN (SELECT value FROM json_each(?)))`;
    }

    if (rule.operator === 'in_list' || rule.operator === 'not_in_list') {
      const items = String(rule.value ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (items.length === 0) return '1=1';
      const matched = resolveMatchedRaw(items);
      if (matched.length === 0) {
        return rule.operator === 'in_list' ? '1=0' : '1=1';
      }
      params.push(JSON.stringify(matched));
      return rule.operator === 'in_list'
        ? `${col} IN (SELECT value FROM json_each(?))`
        : `(${col} IS NULL OR ${col} NOT IN (SELECT value FROM json_each(?)))`;
    }
  }

  switch (rule.operator) {
    case 'is':
      if (!isNumeric) {
        params.push(val);
        return `LOWER(COALESCE(${col}, '')) = LOWER(?)`;
      }
      params.push(val);
      return `${col} = ?`;

    case 'is_not':
      if (!isNumeric) {
        params.push(val);
        return `LOWER(COALESCE(${col}, '')) != LOWER(?)`;
      }
      params.push(val);
      return `(${col} IS NULL OR ${col} != ?)`;

    case 'contains':
      params.push(`%${val}%`);
      return `COALESCE(CAST(${col} AS TEXT), '') LIKE ? COLLATE NOCASE`;

    case 'not_contains':
      params.push(`%${val}%`);
      return `COALESCE(CAST(${col} AS TEXT), '') NOT LIKE ? COLLATE NOCASE`;

    case 'starts_with':
      params.push(`${val}%`);
      return `COALESCE(CAST(${col} AS TEXT), '') LIKE ? COLLATE NOCASE`;

    case 'ends_with':
      params.push(`%${val}`);
      return `COALESCE(CAST(${col} AS TEXT), '') LIKE ? COLLATE NOCASE`;

    case 'gt':
      params.push(val);
      return isNumeric ? `${col} > ?` : `${col} > ? COLLATE NOCASE`;

    case 'gte':
      params.push(val);
      return isNumeric ? `${col} >= ?` : `${col} >= ? COLLATE NOCASE`;

    case 'lt':
      params.push(val);
      return isNumeric ? `${col} < ?` : `${col} < ? COLLATE NOCASE`;

    case 'lte':
      params.push(val);
      return isNumeric ? `${col} <= ?` : `${col} <= ? COLLATE NOCASE`;

    case 'between': {
      const val2 = isNumeric ? Number(rule.valueTo ?? val) : String(rule.valueTo ?? val);
      params.push(val, val2);
      return isNumeric
        ? `(${col} >= ? AND ${col} <= ?)`
        : `(${col} >= ? COLLATE NOCASE AND ${col} <= ? COLLATE NOCASE)`;
    }

    case 'is_empty':
      return `(${col} IS NULL OR TRIM(CAST(${col} AS TEXT)) = '')`;

    case 'not_empty':
      return `(${col} IS NOT NULL AND TRIM(CAST(${col} AS TEXT)) != '')`;

    case 'in_list':
    case 'not_in_list': {
      const items = String(rule.value ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (items.length === 0) return '1=1';
      const placeholders = items.map(() => '?').join(',');
      if (isNumeric) {
        for (const it of items) params.push(Number(it) || 0);
        return rule.operator === 'in_list' ? `${col} IN (${placeholders})` : `${col} NOT IN (${placeholders})`;
      }
      for (const it of items) params.push(it.toLowerCase());
      return rule.operator === 'in_list'
        ? `LOWER(COALESCE(${col}, '')) IN (${placeholders})`
        : `LOWER(COALESCE(${col}, '')) NOT IN (${placeholders})`;
    }

    default:
      return '1=1';
  }
}

function getOrderByClause(selectionMethod: string): string {
  switch (selectionMethod) {
    case 'random':
      return 'RANDOM()';
    case 'random_weighted':
      return '((COALESCE(local_star_rating, 2.5) + COALESCE(is_loved, 0) * 2.0 + COALESCE(discovery_score, 50.0) / 100.0) * (ABS(RANDOM()) % 1000 + 1)) DESC';
    case 'least_played':
      return 'COALESCE(play_count, 0) ASC, RANDOM()';
    case 'least_recently_played':
      return "COALESCE(last_played, '1970-01-01') ASC, RANDOM()";
    case 'most_recently_played':
      return "COALESCE(last_played, '1970-01-01') DESC";
    case 'deep_cuts':
      return 'COALESCE(combined_global_plays, 0) ASC, COALESCE(artist_relative_popularity_score, 0) DESC, RANDOM()';
    case 'discovery_desc':
      return 'COALESCE(discovery_score, 0) DESC, artist_relative_popularity_score DESC';
    case 'popularity_desc':
      return 'artist_relative_popularity_score DESC, combined_global_plays DESC';
    case 'rating_desc':
      return 'local_star_rating DESC, is_loved DESC, artist_relative_popularity_score DESC';
    case 'most_played':
      return 'play_count DESC, local_star_rating DESC';
    case 'recently_added':
      return 'date_added DESC, id DESC';
    case 'oldest_added':
      return 'date_added ASC, id ASC';
    case 'year_desc':
      return 'COALESCE(year, 0) DESC, artist COLLATE NOCASE ASC';
    case 'year_asc':
      return 'COALESCE(year, 9999) ASC, artist COLLATE NOCASE ASC';
    case 'seeded_random':
      return 'id ASC';
    case 'artist_asc':
    default:
      return 'artist COLLATE NOCASE ASC, album COLLATE NOCASE ASC, disc_num ASC, track_num ASC';
  }
}

function applyDiversityConstraints(rows: TrackRow[], rulesGroup: SmartRuleGroup): TrackRow[] {
  const maxPerArtist =
    rulesGroup.maxPerArtist && rulesGroup.maxPerArtist > 0 ? Math.floor(rulesGroup.maxPerArtist) : 0;
  const maxPerAlbum =
    rulesGroup.maxPerAlbum && rulesGroup.maxPerAlbum > 0 ? Math.floor(rulesGroup.maxPerAlbum) : 0;
  const avoidBackToBack = Boolean(rulesGroup.avoidBackToBackArtist);

  let filtered = rows;
  if (maxPerArtist > 0 || maxPerAlbum > 0) {
    const artistCounts = new Map<string, number>();
    const albumCounts = new Map<string, number>();
    const kept: TrackRow[] = [];
    for (const t of rows) {
      const aKey = (t.artist || 'Unknown').trim().toLowerCase();
      const albKey = `${aKey}::${(t.album || 'Unknown').trim().toLowerCase()}`;
      if (maxPerArtist > 0 && (artistCounts.get(aKey) || 0) >= maxPerArtist) continue;
      if (maxPerAlbum > 0 && (albumCounts.get(albKey) || 0) >= maxPerAlbum) continue;
      artistCounts.set(aKey, (artistCounts.get(aKey) || 0) + 1);
      albumCounts.set(albKey, (albumCounts.get(albKey) || 0) + 1);
      kept.push(t);
    }
    filtered = kept;
  }

  if (!avoidBackToBack || filtered.length <= 2) {
    return filtered;
  }

  // Greedy non-adjacent artist interleaver
  const remaining = [...filtered];
  const result: TrackRow[] = [];
  let lastArtist = '';
  while (remaining.length > 0) {
    let pickIdx = remaining.findIndex((t) => (t.artist || '').trim().toLowerCase() !== lastArtist);
    if (pickIdx === -1) pickIdx = 0;
    const [picked] = remaining.splice(pickIdx, 1);
    result.push(picked);
    lastArtist = (picked.artist || '').trim().toLowerCase();
  }
  return result;
}

/**
 * Evaluates a Smart Playlist rule tree against the live dynamically introspected `tracks` schema,
 * applying multi-rule chained natural/typed sorting or deterministic Seeded Random Sort,
 * diversity limits, and item/size/duration caps.
 * @calledBy electron/rpcHandlers.ts, regenerateSmartPlaylist, getPlaylistTracks, electron/ai/llamaService.ts
 * @calls getCoreDb, getTrackSchemaMap, compileCondition, sanitizeSortRules, buildSqlOrderByFromRules, applySmartSortRules, applySeededRandomSort
 */
export function evaluateSmartPlaylist(
  rulesGroup: SmartRuleGroup,
  limitType = 'tracks',
  limitValue: number | null = null,
  selectionMethod = 'popularity_desc',
  smartPlaylistId?: number | string | null
): { tracks: TrackRow[]; compiledSql: string } {
  const start = Date.now();
  const db = getCoreDb();
  const schemaMap = getTrackSchemaMap(db);
  const callerUserId = getCallerContext().userId;
  const params: unknown[] = [];
  const whereClause = compileCondition(rulesGroup, params, schemaMap, callerUserId);

  const isSeededRandom =
    Boolean(rulesGroup.useSeededRandom) || selectionMethod === 'seeded_random';
  const cleanSortRules = sanitizeSortRules(rulesGroup.sortRules, schemaMap);
  const hasCustomSortRules = !isSeededRandom && cleanSortRules.length > 0;

  const orderBy = isSeededRandom
    ? 'tracks.id ASC'
    : hasCustomSortRules
    ? buildSqlOrderByFromRules(cleanSortRules, schemaMap, callerUserId)
    : getOrderByClause(selectionMethod);

  let exclusionClause = 'COALESCE(exclude_from_smart_playlists, 0) = 0';
  if (smartPlaylistId !== undefined && smartPlaylistId !== null) {
    exclusionClause += ' AND id NOT IN (SELECT track_id FROM smart_playlist_exclusions WHERE smart_playlist_id = ?)';
    params.push(String(smartPlaylistId));
  }

  const hasDiversity =
    (rulesGroup.maxPerArtist && rulesGroup.maxPerArtist > 0) ||
    (rulesGroup.maxPerAlbum && rulesGroup.maxPerAlbum > 0) ||
    Boolean(rulesGroup.avoidBackToBackArtist);

  // When using deterministic Seeded Random or multi-rule natural/typed sort,
  // sort the full matched set before applying diversity and limits.
  const deferLimitToMemory = isSeededRandom || hasCustomSortRules || hasDiversity;

  let sql = `SELECT * FROM tracks WHERE (${whereClause}) AND ${exclusionClause} ORDER BY ${orderBy}`;
  if (limitType === 'tracks' && limitValue && limitValue > 0 && !deferLimitToMemory) {
    sql += ` LIMIT ${Math.floor(limitValue)}`;
  }

  let rows = db.prepare(sql).all(...params) as TrackRow[];

  if (isSeededRandom) {
    rows = applySeededRandomSort(rows, normalizeRandomSeed(rulesGroup.randomSeed));
  } else if (hasCustomSortRules) {
    rows = applySmartSortRules(rows, cleanSortRules, schemaMap);
  }

  if (hasDiversity) {
    rows = applyDiversityConstraints(rows, rulesGroup);
  }

  if (limitType === 'tracks' && limitValue && limitValue > 0 && deferLimitToMemory) {
    rows = rows.slice(0, Math.floor(limitValue));
  }

  // Apply cumulative size or duration constraints if selected
  if (limitValue && limitValue > 0 && limitType !== 'tracks') {
    const constrained: TrackRow[] = [];
    let runningTotal = 0;

    const maxBytes =
      limitType === 'size_gb'
        ? limitValue * 1024 * 1024 * 1024
        : limitType === 'size_mb'
        ? limitValue * 1024 * 1024
        : 0;
    const maxSeconds =
      limitType === 'duration_hours'
        ? limitValue * 3600
        : limitType === 'duration_mins'
        ? limitValue * 60
        : 0;

    for (const track of rows) {
      if (maxBytes > 0) {
        if (runningTotal + (track.file_size || 0) > maxBytes && constrained.length > 0) break;
        runningTotal += track.file_size || 0;
        constrained.push(track);
      } else if (maxSeconds > 0) {
        if (runningTotal + (track.duration || 0) > maxSeconds && constrained.length > 0) break;
        runningTotal += track.duration || 0;
        constrained.push(track);
      }
    }
    rows = constrained;
  }

  const sortSummary = isSeededRandom
    ? `seeded_random(len=${normalizeRandomSeed(rulesGroup.randomSeed).length})`
    : hasCustomSortRules
    ? cleanSortRules.map((r) => `${r.field}:${r.direction}`).join(',')
    : selectionMethod;

  logger.debug(
    'PLAYBACK',
    `Evaluated Smart Playlist query (${rows.length} tracks matched, sort=${sortSummary})`,
    { sql, params, limitType, limitValue, selectionMethod, sortMode: sortSummary },
    Date.now() - start,
    'smart_playlist'
  );

  return { tracks: rows, compiledSql: sql };
}

function getIntervalMs(interval?: RegenerateInterval): number | null {
  switch (interval) {
    case 'minutely':
      return 60 * 1000;
    case 'hourly':
      return 60 * 60 * 1000;
    case 'daily':
      return 24 * 60 * 60 * 1000;
    case 'weekly':
      return 7 * 24 * 60 * 60 * 1000;
    case 'monthly':
      return 30 * 24 * 60 * 60 * 1000;
    case 'yearly':
      return 365 * 24 * 60 * 60 * 1000;
    default:
      return null;
  }
}

/**
 * Re-evaluates and caches track IDs for a scheduled/manual Smart Playlist.
 * @calledBy electron/rpcHandlers.ts, getPlaylistTracks
 * @calls getCoreDb, evaluateSmartPlaylist
 */
export function regenerateSmartPlaylist(playlistId: number): TrackRow[] {
  const db = getCoreDb();
  const playlist = db.prepare('SELECT * FROM playlists WHERE id = ?').get(playlistId) as
    | PlaylistRow
    | undefined;
  if (!playlist || !playlist.is_smart || !playlist.smart_rules_json) return [];
  try {
    const rules = JSON.parse(playlist.smart_rules_json) as SmartRuleGroup;
    const limitVal = playlist.limit_value ?? playlist.track_limit ?? null;
    const tracks = evaluateSmartPlaylist(
      rules,
      playlist.limit_type || 'tracks',
      limitVal,
      playlist.selection_method || 'popularity_desc',
      playlist.id
    ).tracks;
    db.prepare(
      "UPDATE playlists SET cached_track_ids_json = ?, last_regenerated_at = datetime('now') WHERE id = ?"
    ).run(JSON.stringify(tracks.map((t) => t.id)), playlist.id);
    return tracks;
  } catch (err) {
    logger.error(
      'PLAYBACK',
      `Failed to regenerate smart playlist ${playlistId}`,
      err,
      undefined,
      'smart_playlist'
    );
    return [];
  }
}

/**
 * Returns ordered tracks for either a Smart Playlist (live or interval-cached) or a standard/eGenius playlist.
 * @calledBy electron/rpcHandlers.ts, electron/deviceSync.ts, getPlaylistTrackCountFast
 * @calls getCoreDb, evaluateSmartPlaylist, regenerateSmartPlaylist
 */
export function getPlaylistTracks(playlistId: number): TrackRow[] {
  const db = getCoreDb();
  const playlist = db.prepare('SELECT * FROM playlists WHERE id = ?').get(playlistId) as
    | PlaylistRow
    | undefined;
  if (!playlist) return [];

  if (playlist.is_smart && playlist.smart_rules_json) {
    try {
      const rules = JSON.parse(playlist.smart_rules_json) as SmartRuleGroup;
      const interval = rules.regenerateInterval || 'live';

      if (interval !== 'live') {
        const intervalMs = getIntervalMs(interval);
        const lastMs = playlist.last_regenerated_at
          ? Date.parse(playlist.last_regenerated_at.replace(' ', 'T') + 'Z')
          : 0;
        const isExpired =
          !playlist.cached_track_ids_json ||
          !lastMs ||
          (intervalMs !== null && Date.now() - lastMs >= intervalMs);

        if (!isExpired && playlist.cached_track_ids_json) {
          const cachedIds = JSON.parse(playlist.cached_track_ids_json) as number[];
          if (Array.isArray(cachedIds) && cachedIds.length > 0) {
            const placeholders = cachedIds.map(() => '?').join(',');
            const rows = db
              .prepare(`SELECT * FROM tracks WHERE id IN (${placeholders})`)
              .all(...cachedIds) as TrackRow[];
            const byId = new Map(rows.map((r) => [r.id, r]));
            const ordered = cachedIds.map((id) => byId.get(id)).filter(Boolean) as TrackRow[];
            if (ordered.length > 0) return ordered;
          }
        }
        return regenerateSmartPlaylist(playlist.id);
      }

      const limitVal = playlist.limit_value ?? playlist.track_limit ?? null;
      return evaluateSmartPlaylist(
        rules,
        playlist.limit_type || 'tracks',
        limitVal,
        playlist.selection_method || 'popularity_desc',
        playlist.id
      ).tracks;
    } catch (err) {
      logger.error(
        'PLAYBACK',
        `Invalid smart_rules_json for playlist ${playlist.name}`,
        err,
        undefined,
        'smart_playlist'
      );
      return [];
    }
  }

  return db
    .prepare(
      `SELECT t.*, pt.egenius_score, pt.egenius_reason, pt.egenius_breakdown_json
       FROM playlist_tracks pt
       JOIN tracks t ON t.id = pt.track_id
       WHERE pt.playlist_id = ?
       ORDER BY pt.position ASC`
    )
    .all(playlistId) as TrackRow[];
}

export function getPlaylistVideos(playlistId: number): VideoRow[] {
  const db = getVideoDb();
  try {
    return db
      .prepare(
        `SELECT v.*
         FROM playlist_videos pv
         JOIN videos v ON v.id = pv.video_id
         WHERE pv.playlist_id = ?
         ORDER BY pv.position ASC`
      )
      .all(playlistId) as VideoRow[];
  } catch {
    return [];
  }
}

export function getPlaylistTrackCountFast(playlist: PlaylistRow): number {
  const db = getCoreDb();
  if (!playlist.is_smart) {
    const row = db
      .prepare('SELECT COUNT(*) AS c FROM playlist_tracks WHERE playlist_id = ?')
      .get(playlist.id) as { c: number } | undefined;
    return row?.c || 0;
  }

  const cacheKey = `${getLibraryRevision()}:${smartExclusionRev}:${playlist.smart_rules_json || ''}:${playlist.limit_type || ''}:${playlist.limit_value ?? playlist.track_limit ?? ''}:${playlist.selection_method || ''}:${playlist.last_regenerated_at || ''}`;
  const cached = smartCountCache.get(playlist.id);
  if (cached && cached.key === cacheKey) {
    return cached.count;
  }

  const count = getPlaylistTracks(playlist.id).length;
  smartCountCache.set(playlist.id, { key: cacheKey, count });
  return count;
}

export function getPlaylistVideoCountFast(playlistId: number): number {
  const db = getVideoDb();
  try {
    const row = db
      .prepare('SELECT COUNT(*) AS c FROM playlist_videos WHERE playlist_id = ?')
      .get(playlistId) as { c: number } | undefined;
    return row?.c || 0;
  } catch {
    return 0;
  }
}

/**
 * Generates standard relative-path .m3u8 content for ePod sync (Section 5 & Section 6).
 */
export function generateRelativeM3u8(
  tracks: TrackRow[],
  deviceAudioFileMap: Map<number, string>,
  playlistDirOnDevice: string
): string {
  const lines: string[] = ['#EXTM3U'];
  for (const track of tracks) {
    const targetAudioPath = deviceAudioFileMap.get(track.id);
    if (!targetAudioPath) continue;
    const relPath = path.relative(playlistDirOnDevice, targetAudioPath).split(path.sep).join('/');
    const dur = Math.round(track.duration || 0);
    lines.push(`#EXTINF:${dur},${track.artist} - ${track.title}`);
    lines.push(relPath);
  }
  return lines.join('\n') + '\n';
}

export interface SmartPlaylistExcludedItem {
  track: TrackRow;
  scope: 'playlist' | 'global';
}

export function ignoreTrackInSmartPlaylist(
  smartPlaylistId: number | string,
  trackId: number
): { ok: boolean } {
  const db = getCoreDb();
  db.prepare(
    'INSERT OR IGNORE INTO smart_playlist_exclusions (smart_playlist_id, track_id) VALUES (?, ?)'
  ).run(String(smartPlaylistId), trackId);
  smartExclusionRev++;
  return { ok: true };
}

export function excludeTrackFromAllSmartPlaylists(
  trackId: number,
  excluded = true
): { ok: boolean } {
  const db = getCoreDb();
  db.prepare('UPDATE tracks SET exclude_from_smart_playlists = ? WHERE id = ?').run(
    excluded ? 1 : 0,
    trackId
  );
  smartExclusionRev++;
  return { ok: true };
}

export function getSmartPlaylistExclusions(
  smartPlaylistId: number | string
): SmartPlaylistExcludedItem[] {
  const db = getCoreDb();
  const perPlaylist = db
    .prepare(
      `SELECT t.* FROM smart_playlist_exclusions spe
       JOIN tracks t ON t.id = spe.track_id
       WHERE spe.smart_playlist_id = ?
       ORDER BY t.artist COLLATE NOCASE ASC, t.title COLLATE NOCASE ASC`
    )
    .all(String(smartPlaylistId)) as TrackRow[];

  const globalExcluded = db
    .prepare(
      `SELECT * FROM tracks
       WHERE COALESCE(exclude_from_smart_playlists, 0) = 1
       ORDER BY artist COLLATE NOCASE ASC, title COLLATE NOCASE ASC`
    )
    .all() as TrackRow[];

  const results: SmartPlaylistExcludedItem[] = [];
  const seenGlobal = new Set<number>();
  for (const t of globalExcluded) {
    seenGlobal.add(t.id);
    results.push({ track: t, scope: 'global' });
  }
  for (const t of perPlaylist) {
    if (!seenGlobal.has(t.id)) {
      results.push({ track: t, scope: 'playlist' });
    }
  }
  return results;
}

export function restoreSmartPlaylistExclusion(
  smartPlaylistId: number | string,
  trackId: number,
  scope: 'playlist' | 'global'
): { ok: boolean } {
  const db = getCoreDb();
  if (scope === 'global') {
    db.prepare('UPDATE tracks SET exclude_from_smart_playlists = 0 WHERE id = ?').run(trackId);
  } else {
    db.prepare(
      'DELETE FROM smart_playlist_exclusions WHERE smart_playlist_id = ? AND track_id = ?'
    ).run(String(smartPlaylistId), trackId);
  }
  smartExclusionRev++;
  return { ok: true };
}
