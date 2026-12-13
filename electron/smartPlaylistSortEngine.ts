import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { getCoreDb, getUsersDb, TrackRow } from './db';
import { CallerContext, ForbiddenError, getCallerContext } from './auth/callerContext';
import { getSettings, saveSettings } from './settings';
import { logger } from './logger';

export const MAX_RANDOM_SEED_LENGTH = 64;

export type SmartFieldDataType = 'integer' | 'real' | 'text' | 'date' | 'boolean';

export type SmartOperator =
  | 'is'
  | 'is_not'
  | 'contains'
  | 'not_contains'
  | 'starts_with'
  | 'ends_with'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'between'
  | 'in_last'
  | 'not_in_last'
  | 'in_list'
  | 'not_in_list'
  | 'is_empty'
  | 'not_empty';

export interface SmartSortRule {
  field: string;
  direction: 'asc' | 'desc';
}

export interface SmartFieldSchema {
  name: string;
  label: string;
  sqliteType: string;
  dataType: SmartFieldDataType;
  operators: SmartOperator[];
  filterable: boolean;
  sortable: boolean;
  defaultVisible: boolean;
  isVirtual?: boolean;
  uiHint?: 'rating' | 'scene' | 'duration' | 'bytes' | 'bitrate';
  hasSuggestions?: boolean;
  unit?: string;
}

export interface SmartPlaylistSchemaResponse {
  fields: SmartFieldSchema[];
  defaultVisibleFields: string[];
  maxRandomSeedLength: number;
}

export interface UserSmartPlaylistFieldPrefs {
  visibleFields: string[];
  isCustom: boolean;
  scope: 'user' | 'local' | 'default';
}

interface PragmaColumnRow {
  cid: number;
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

interface ColumnDisplayMeta {
  label: string;
  defaultVisible?: boolean;
  uiHint?: SmartFieldSchema['uiHint'];
  hasSuggestions?: boolean;
  unit?: string;
  dataTypeOverride?: SmartFieldDataType;
}

/**
 * Optional friendly-label and UI-hint enrichment for known `tracks` columns.
 * Available columns are NEVER hardcoded here — every column is dynamically discovered
 * from SQLite via `PRAGMA table_info(tracks)`.
 */
const COLUMN_DISPLAY_META: Record<string, ColumnDisplayMeta> = {
  id: { label: 'Track ID', defaultVisible: false },
  track_uid: { label: 'Track UID', defaultVisible: false },
  sync_rev: { label: 'Sync Revision', defaultVisible: false },
  title: { label: 'Name', defaultVisible: true, hasSuggestions: true },
  artist: { label: 'Artist', defaultVisible: true, hasSuggestions: true },
  album: { label: 'Album', defaultVisible: true, hasSuggestions: true },
  album_artist: { label: 'Album Artist', defaultVisible: true, hasSuggestions: true },
  genre: { label: 'Genre', defaultVisible: true, hasSuggestions: true },
  format: { label: 'Kind', defaultVisible: true, hasSuggestions: true },
  year: { label: 'Year', defaultVisible: true, hasSuggestions: true },
  local_star_rating: { label: 'Rating', defaultVisible: true, uiHint: 'rating' },
  is_loved: { label: 'Loved', defaultVisible: true, dataTypeOverride: 'boolean' },
  play_count: { label: 'User Plays', defaultVisible: true },
  global_listen_count: { label: 'LB Plays', defaultVisible: true },
  lb_unique_listeners: { label: 'LB Listeners', defaultVisible: false },
  lastfm_plays: { label: 'LastFM Plays', defaultVisible: true },
  audiodb_plays: { label: 'AudioDB Plays', defaultVisible: true },
  audiodb_listeners: { label: 'AudioDB Listeners', defaultVisible: false },
  combined_global_plays: { label: 'Global Plays', defaultVisible: true },
  artist_top_track_plays: { label: 'Artist Top Track Plays', defaultVisible: false },
  artist_total_plays: { label: 'Artist Total Plays', defaultVisible: false },
  artist_median_listen_count: { label: 'Artist Median Plays', defaultVisible: true },
  artist_relative_popularity_score: { label: 'Rel. Score (0-100)', defaultVisible: true },
  artist_rarity_multiplier: { label: 'Rarity Mult. (0.1-10x)', defaultVisible: true },
  discovery_score: { label: 'Final Score (0-1000)', defaultVisible: true },
  duration: { label: 'Time', defaultVisible: true, uiHint: 'duration', unit: 'sec' },
  bitrate: { label: 'Bit Rate', defaultVisible: true, uiHint: 'bitrate', unit: 'kbps' },
  track_num: { label: 'Track Number', defaultVisible: true },
  disc_num: { label: 'Disc Number', defaultVisible: true },
  file_size: { label: 'Size', defaultVisible: true, uiHint: 'bytes', unit: 'bytes' },
  date_added: { label: 'Date Added', defaultVisible: true, dataTypeOverride: 'date' },
  last_played: { label: 'Last Played', defaultVisible: true, dataTypeOverride: 'date' },
  keep_cached: { label: 'Downloaded', defaultVisible: true, dataTypeOverride: 'boolean' },
  remote_nfs_path: { label: 'Location', defaultVisible: true },
  alternate_paths: { label: 'Alternate Paths', defaultVisible: false },
  local_cache_path: { label: 'Local Cache Path', defaultVisible: false },
  cover_art_path: { label: 'Cover Art Path', defaultVisible: false },
  lrc_path: { label: 'Lyrics Path', defaultVisible: false },
  sonic_dna: { label: 'Sonic DNA', defaultVisible: true, hasSuggestions: true },
  sonic_zorder: { label: 'Sonic Z-Order', defaultVisible: false },
  sonic_features_json: { label: 'Sonic Features JSON', defaultVisible: false },
  csls_r_k: { label: 'Sonic CSLS Hubness', defaultVisible: false },
  sonic_analyzed_at: { label: 'Sonic Analyzed At', defaultVisible: false, dataTypeOverride: 'date' },
  popularity_updated_at: { label: 'Popularity Updated Epoch', defaultVisible: false },
  metadata_loaded: { label: 'Metadata Loaded', defaultVisible: false, dataTypeOverride: 'boolean' },
  exclude_from_smart_playlists: {
    label: 'Excluded From Smart Playlists',
    defaultVisible: false,
    dataTypeOverride: 'boolean',
  },
  mbid_recording: { label: 'MusicBrainz Recording ID', defaultVisible: false },
  mbid_artist: { label: 'MusicBrainz Artist ID', defaultVisible: false },
  mbid_release: { label: 'MusicBrainz Release ID', defaultVisible: false },
  mbid_release_group: { label: 'MusicBrainz Release Group ID', defaultVisible: false },
  isrc: { label: 'ISRC', defaultVisible: false },
  lastfm_id: { label: 'Last.fm ID', defaultVisible: false },
  deezer_id: { label: 'Deezer ID', defaultVisible: false },
  theaudiodb_id: { label: 'TheAudioDB ID', defaultVisible: false },
  lidarr_id: { label: 'Lidarr ID', defaultVisible: false },
};

const TEXT_OPERATORS: SmartOperator[] = [
  'contains',
  'not_contains',
  'is',
  'is_not',
  'starts_with',
  'ends_with',
  'in_list',
  'not_in_list',
  'is_empty',
  'not_empty',
];

const NUMERIC_OPERATORS: SmartOperator[] = [
  'is',
  'is_not',
  'gt',
  'lt',
  'gte',
  'lte',
  'between',
  'in_list',
  'not_in_list',
  'is_empty',
  'not_empty',
];

const BOOLEAN_OPERATORS: SmartOperator[] = ['is', 'is_not'];

const DATE_OPERATORS: SmartOperator[] = [
  'in_last',
  'not_in_last',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'is_empty',
  'not_empty',
];

const SCENE_OPERATORS: SmartOperator[] = ['gte', 'lte', 'gt', 'lt', 'between'];

const VIRTUAL_SMART_FIELDS: SmartFieldSchema[] = [
  {
    name: 'artist_scene_affinity',
    label: 'Artist Scene [Subgenre]',
    sqliteType: 'VIRTUAL',
    dataType: 'real',
    operators: SCENE_OPERATORS,
    filterable: true,
    sortable: false,
    defaultVisible: true,
    isVirtual: true,
    uiHint: 'scene',
    hasSuggestions: true,
  },
  {
    name: 'has_lyrics',
    label: 'Has Lyrics',
    sqliteType: 'VIRTUAL',
    dataType: 'boolean',
    operators: BOOLEAN_OPERATORS,
    filterable: true,
    sortable: true,
    defaultVisible: true,
    isVirtual: true,
  },
  {
    name: 'has_artwork',
    label: 'Has Artwork',
    sqliteType: 'VIRTUAL',
    dataType: 'boolean',
    operators: BOOLEAN_OPERATORS,
    filterable: true,
    sortable: true,
    defaultVisible: true,
    isVirtual: true,
  },
  {
    name: 'is_unplayed',
    label: 'Never Played',
    sqliteType: 'VIRTUAL',
    dataType: 'boolean',
    operators: BOOLEAN_OPERATORS,
    filterable: true,
    sortable: true,
    defaultVisible: true,
    isVirtual: true,
  },
  {
    name: 'is_hd_audio',
    label: 'Lossless / Hi-Res',
    sqliteType: 'VIRTUAL',
    dataType: 'boolean',
    operators: BOOLEAN_OPERATORS,
    filterable: true,
    sortable: true,
    defaultVisible: true,
    isVirtual: true,
  },
];

const SAFE_SQL_IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

const naturalCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});

function formatColumnLabel(colName: string): string {
  const known = COLUMN_DISPLAY_META[colName];
  if (known?.label) return known.label;
  return colName
    .split('_')
    .filter(Boolean)
    .map((part) => {
      const upper = part.toUpperCase();
      if (['ID', 'UID', 'URL', 'URI', 'MBID', 'ISRC', 'NFS', 'LRC', 'DNA', 'CSLS', 'BPM', 'LB'].includes(upper)) {
        return upper;
      }
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(' ');
}

/**
 * Classifies a SQLite column from `PRAGMA table_info(tracks)` into a canonical logical data type.
 * @calledBy introspectTrackSchema
 * @calls none
 */
export function classifySqliteColumnType(colName: string, rawSqliteType: string): SmartFieldDataType {
  const known = COLUMN_DISPLAY_META[colName];
  if (known?.dataTypeOverride) return known.dataTypeOverride;

  const upperType = (rawSqliteType || '').toUpperCase();
  const lowerName = colName.toLowerCase();

  if (upperType.includes('BOOL')) {
    return 'boolean';
  }
  if (
    upperType.includes('DATE') ||
    upperType.includes('TIME') ||
    ((upperType === '' || upperType.includes('TEXT') || upperType.includes('CHAR')) &&
      (lowerName === 'date_added' ||
        lowerName === 'last_played' ||
        lowerName.endsWith('_at') ||
        lowerName.endsWith('_date') ||
        lowerName.startsWith('date_')))
  ) {
    return 'date';
  }
  if (upperType.includes('INT')) {
    if (
      lowerName.startsWith('is_') ||
      lowerName.startsWith('has_') ||
      lowerName.startsWith('keep_') ||
      lowerName.startsWith('exclude_') ||
      lowerName.endsWith('_loaded') ||
      lowerName.endsWith('_enabled')
    ) {
      return 'boolean';
    }
    return 'integer';
  }
  if (
    upperType.includes('REAL') ||
    upperType.includes('FLOA') ||
    upperType.includes('DOUB') ||
    upperType.includes('NUM') ||
    upperType.includes('DEC')
  ) {
    return 'real';
  }
  return 'text';
}

/**
 * Returns the supported logical filter operators for a given Smart Playlist field data type.
 * @calledBy introspectTrackSchema
 * @calls none
 */
export function getOperatorsForDataType(
  dataType: SmartFieldDataType,
  uiHint?: SmartFieldSchema['uiHint']
): SmartOperator[] {
  if (uiHint === 'scene') return SCENE_OPERATORS;
  switch (dataType) {
    case 'boolean':
      return BOOLEAN_OPERATORS;
    case 'date':
      return DATE_OPERATORS;
    case 'integer':
    case 'real':
      return NUMERIC_OPERATORS;
    case 'text':
    default:
      return TEXT_OPERATORS;
  }
}

function inferDefaultVisibility(colName: string, dataType: SmartFieldDataType): boolean {
  const known = COLUMN_DISPLAY_META[colName];
  if (known && typeof known.defaultVisible === 'boolean') {
    return known.defaultVisible;
  }
  const lower = colName.toLowerCase();
  if (
    lower === 'id' ||
    lower.endsWith('_json') ||
    lower.endsWith('_uid') ||
    lower.endsWith('_id') ||
    lower.startsWith('mbid_') ||
    lower.endsWith('_path')
  ) {
    return false;
  }
  return dataType === 'text' || dataType === 'integer' || dataType === 'real' || dataType === 'date' || dataType === 'boolean';
}

/**
 * Dynamically introspects the `tracks` SQLite table via `PRAGMA table_info(tracks)` and classifies
 * every column by its SQLite/logical data type, plus computed virtual Smart Playlist fields.
 * @calledBy electron/smartPlaylists.ts, electron/rpcHandlers.ts, getUserSmartPlaylistFieldPrefs, saveUserSmartPlaylistFieldPrefs
 * @calls getCoreDb, classifySqliteColumnType, getOperatorsForDataType
 */
export function introspectTrackSchema(dbOverride?: Database.Database): SmartPlaylistSchemaResponse {
  const db = dbOverride || getCoreDb();
  const pragmaRows = db.prepare("PRAGMA table_info('tracks')").all() as PragmaColumnRow[];

  const fields: SmartFieldSchema[] = [];
  const seenNames = new Set<string>();

  for (const col of pragmaRows) {
    if (!col?.name || !SAFE_SQL_IDENT_RE.test(col.name)) continue;
    seenNames.add(col.name);
    const meta = COLUMN_DISPLAY_META[col.name];
    const dataType = classifySqliteColumnType(col.name, col.type || '');
    const operators = getOperatorsForDataType(dataType, meta?.uiHint);
    const defaultVisible = inferDefaultVisibility(col.name, dataType);
    const hasSuggestions =
      meta?.hasSuggestions !== undefined
        ? meta.hasSuggestions
        : dataType === 'text' && !col.name.endsWith('_path') && !col.name.endsWith('_json');

    fields.push({
      name: col.name,
      label: formatColumnLabel(col.name),
      sqliteType: (col.type || 'TEXT').toUpperCase(),
      dataType,
      operators,
      filterable: true,
      sortable: true,
      defaultVisible,
      isVirtual: false,
      ...(meta?.uiHint ? { uiHint: meta.uiHint } : {}),
      ...(hasSuggestions ? { hasSuggestions: true } : {}),
      ...(meta?.unit ? { unit: meta.unit } : {}),
    });
  }

  for (const vf of VIRTUAL_SMART_FIELDS) {
    if (!seenNames.has(vf.name)) {
      fields.push({ ...vf });
      seenNames.add(vf.name);
    }
  }

  const defaultVisibleFields = fields.filter((f) => f.defaultVisible).map((f) => f.name);

  return {
    fields,
    defaultVisibleFields,
    maxRandomSeedLength: MAX_RANDOM_SEED_LENGTH,
  };
}

/**
 * Returns a lookup map keyed by field name built dynamically from `introspectTrackSchema`.
 * @calledBy electron/smartPlaylists.ts
 * @calls introspectTrackSchema
 */
export function getTrackSchemaMap(dbOverride?: Database.Database): Map<string, SmartFieldSchema> {
  const schema = introspectTrackSchema(dbOverride);
  return new Map(schema.fields.map((f) => [f.name, f]));
}

/**
 * Resolves a validated Smart Playlist field name into a safe SQL expression against `tracks`.
 * Returns `null` if the field does not exist in the live introspected schema.
 * @calledBy electron/smartPlaylists.ts, buildSqlOrderByFromRules
 * @calls none
 */
export function resolveTrackColumnSqlExpr(
  fieldName: string,
  schemaMap: Map<string, SmartFieldSchema>,
  callerUserId: number | null
): string | null {
  const spec = schemaMap.get(fieldName);
  if (!spec) return null;

  if (spec.isVirtual) {
    switch (fieldName) {
      case 'has_lyrics':
        return "(CASE WHEN tracks.lrc_path IS NOT NULL AND tracks.lrc_path != '' THEN 1 ELSE 0 END)";
      case 'has_artwork':
        return "(CASE WHEN tracks.cover_art_path IS NOT NULL AND tracks.cover_art_path != '' THEN 1 ELSE 0 END)";
      case 'is_unplayed':
        return '(CASE WHEN COALESCE(tracks.play_count, 0) = 0 THEN 1 ELSE 0 END)';
      case 'is_hd_audio':
        return "(CASE WHEN LOWER(COALESCE(tracks.format, '')) IN ('flac','alac','wav','aiff','dsf') OR COALESCE(tracks.bitrate, 0) >= 900 THEN 1 ELSE 0 END)";
      default:
        return null;
    }
  }

  if (!SAFE_SQL_IDENT_RE.test(fieldName)) return null;

  if (fieldName === 'last_played' && callerUserId !== null && Number.isFinite(callerUserId)) {
    return `COALESCE((SELECT uts.last_played_at FROM user_track_state uts WHERE uts.track_uid = tracks.track_uid AND uts.user_id = ${Math.floor(callerUserId)}), tracks.last_played)`;
  }

  return `tracks."${fieldName}"`;
}

/**
 * Normalizes and clamps a random seed string to at most 64 characters.
 * @calledBy applySeededRandomSort, electron/smartPlaylists.ts
 * @calls none
 */
export function normalizeRandomSeed(rawSeed?: string | null): string {
  if (typeof rawSeed !== 'string') return '';
  return rawSeed.slice(0, MAX_RANDOM_SEED_LENGTH);
}

/**
 * Filters and normalizes multi-rule Sort By specifications against the live introspected schema.
 * @calledBy electron/smartPlaylists.ts, buildSqlOrderByFromRules, applySmartSortRules
 * @calls none
 */
export function sanitizeSortRules(
  sortRules: SmartSortRule[] | undefined,
  schemaMap: Map<string, SmartFieldSchema>
): SmartSortRule[] {
  if (!Array.isArray(sortRules)) return [];
  const out: SmartSortRule[] = [];
  for (const rule of sortRules) {
    if (!rule || typeof rule.field !== 'string') continue;
    const spec = schemaMap.get(rule.field);
    if (!spec || !spec.sortable) continue;
    const direction: 'asc' | 'desc' = rule.direction === 'desc' ? 'desc' : 'asc';
    out.push({ field: spec.name, direction });
  }
  return out;
}

/**
 * Builds a typed SQL `ORDER BY` clause for multi-rule Sort By specifications (used for
 * compiled SQL display and baseline SQLite ordering).
 * @calledBy electron/smartPlaylists.ts
 * @calls sanitizeSortRules, resolveTrackColumnSqlExpr
 */
export function buildSqlOrderByFromRules(
  sortRules: SmartSortRule[],
  schemaMap: Map<string, SmartFieldSchema>,
  callerUserId: number | null
): string {
  const clean = sanitizeSortRules(sortRules, schemaMap);
  if (clean.length === 0) {
    return 'tracks.id ASC';
  }
  const parts: string[] = [];
  for (const rule of clean) {
    const spec = schemaMap.get(rule.field);
    const expr = resolveTrackColumnSqlExpr(rule.field, schemaMap, callerUserId);
    if (!spec || !expr) continue;
    const dir = rule.direction === 'desc' ? 'DESC' : 'ASC';
    if (spec.dataType === 'date') {
      parts.push(`CASE WHEN ${expr} IS NULL OR TRIM(CAST(${expr} AS TEXT)) = '' THEN 1 ELSE 0 END ASC`);
      parts.push(`datetime(${expr}) ${dir}`);
    } else if (spec.dataType === 'integer' || spec.dataType === 'real' || spec.dataType === 'boolean') {
      parts.push(`CASE WHEN ${expr} IS NULL THEN 1 ELSE 0 END ASC`);
      parts.push(`CAST(${expr} AS REAL) ${dir}`);
    } else {
      parts.push(`CASE WHEN ${expr} IS NULL OR TRIM(CAST(${expr} AS TEXT)) = '' THEN 1 ELSE 0 END ASC`);
      parts.push(`${expr} COLLATE NOCASE ${dir}`);
    }
  }
  parts.push('tracks.id ASC');
  return parts.join(', ');
}

function readTrackFieldValue(track: TrackRow, fieldName: string): unknown {
  switch (fieldName) {
    case 'has_lyrics':
      return track.lrc_path && String(track.lrc_path).trim() !== '' ? 1 : 0;
    case 'has_artwork':
      return track.cover_art_path && String(track.cover_art_path).trim() !== '' ? 1 : 0;
    case 'is_unplayed':
      return (Number(track.play_count) || 0) === 0 ? 1 : 0;
    case 'is_hd_audio': {
      const fmt = String(track.format || '').toLowerCase();
      return ['flac', 'alac', 'wav', 'aiff', 'dsf'].includes(fmt) || (Number(track.bitrate) || 0) >= 900
        ? 1
        : 0;
    }
    default:
      return (track as unknown as Record<string, unknown>)[fieldName];
  }
}

function parseDateMs(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 1e12 ? raw : raw * 1000;
  }
  const s = String(raw).trim();
  if (!s) return null;
  // Normalize SQLite `YYYY-MM-DD HH:MM:SS` UTC timestamps
  const isoCandidate = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(s)
    ? `${s.replace(' ', 'T')}Z`
    : s;
  const parsed = Date.parse(isoCandidate);
  return Number.isFinite(parsed) ? parsed : null;
}

function compareFieldValues(
  aVal: unknown,
  bVal: unknown,
  dataType: SmartFieldDataType,
  direction: 'asc' | 'desc'
): number {
  const dirMult = direction === 'desc' ? -1 : 1;

  if (dataType === 'date') {
    const aMs = parseDateMs(aVal);
    const bMs = parseDateMs(bVal);
    if (aMs === null && bMs === null) return 0;
    if (aMs === null) return 1; // NULL/empty always last
    if (bMs === null) return -1;
    return (aMs - bMs) * dirMult;
  }

  if (dataType === 'integer' || dataType === 'real' || dataType === 'boolean') {
    const aMissing = aVal === null || aVal === undefined || aVal === '';
    const bMissing = bVal === null || bVal === undefined || bVal === '';
    if (aMissing && bMissing) return 0;
    if (aMissing) return 1;
    if (bMissing) return -1;
    const aNum = Number(aVal);
    const bNum = Number(bVal);
    const aNaN = !Number.isFinite(aNum);
    const bNaN = !Number.isFinite(bNum);
    if (aNaN && bNaN) return 0;
    if (aNaN) return 1;
    if (bNaN) return -1;
    if (aNum === bNum) return 0;
    return (aNum - bNum) * dirMult;
  }

  // Natural case-insensitive text sorting
  const aStr = aVal === null || aVal === undefined ? '' : String(aVal).trim();
  const bStr = bVal === null || bVal === undefined ? '' : String(bVal).trim();
  if (!aStr && !bStr) return 0;
  if (!aStr) return 1; // Empty text always last
  if (!bStr) return -1;
  return naturalCollator.compare(aStr, bStr) * dirMult;
}

/**
 * Applies chained multi-rule typed & natural sorting across an array of tracks.
 * Supports arbitrary chains of `sortRules` over any introspected `tracks` column.
 * @calledBy electron/smartPlaylists.ts
 * @calls sanitizeSortRules, readTrackFieldValue, compareFieldValues
 */
export function applySmartSortRules(
  rows: TrackRow[],
  sortRules: SmartSortRule[],
  schemaMap: Map<string, SmartFieldSchema>
): TrackRow[] {
  const clean = sanitizeSortRules(sortRules, schemaMap);
  if (clean.length === 0 || rows.length <= 1) return rows;

  const start = Date.now();
  const sorted = [...rows];
  sorted.sort((a, b) => {
    for (const rule of clean) {
      const spec = schemaMap.get(rule.field);
      if (!spec) continue;
      const cmp = compareFieldValues(
        readTrackFieldValue(a, rule.field),
        readTrackFieldValue(b, rule.field),
        spec.dataType,
        rule.direction
      );
      if (cmp !== 0) return cmp;
    }
    return (a.id || 0) - (b.id || 0);
  });

  logger.debug(
    'PLAYBACK',
    `Applied ${clean.length} chained Smart Playlist sort rule(s) to ${sorted.length} tracks`,
    { sortRules: clean, trackCount: sorted.length },
    Date.now() - start,
    'smart_playlist'
  );
  return sorted;
}

function murmurMix32(h: number): number {
  let x = h | 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return x >>> 0;
}

function hashTrackKeyWithSeed(k0: number, k1: number, trackKey: string): [number, number] {
  let h1 = k0 >>> 0;
  let h2 = k1 >>> 0;
  for (let i = 0; i < trackKey.length; i++) {
    const ch = trackKey.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x9e3779b1) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i * 31), 0x85ebca6b) >>> 0;
    h1 = ((h1 << 13) | (h1 >>> 19)) >>> 0;
    h2 = ((h2 << 15) | (h2 >>> 17)) >>> 0;
  }
  return [murmurMix32(h1 ^ trackKey.length), murmurMix32(h2 ^ (trackKey.length * 0x27d4eb2d))];
}

/**
 * Produces a deterministic, reproducible randomized ordering of tracks for a given seed
 * (up to 64 characters). Identical seeds always yield identical track ordering across runs.
 * @calledBy electron/smartPlaylists.ts
 * @calls normalizeRandomSeed, hashTrackKeyWithSeed
 */
export function applySeededRandomSort(rows: TrackRow[], rawSeed?: string | null): TrackRow[] {
  if (rows.length <= 1) return rows;
  const start = Date.now();
  const seed = normalizeRandomSeed(rawSeed);
  const digest = crypto.createHash('sha256').update(`rtunes-smart-seed:v1:${seed}`).digest();
  const k0 = digest.readUInt32BE(0);
  const k1 = digest.readUInt32BE(4);

  const keyed = rows.map((track) => {
    const stableKey =
      (track.track_uid && track.track_uid.trim()) ||
      (track.remote_nfs_path && track.remote_nfs_path.trim()) ||
      String(track.id);
    const [h1, h2] = hashTrackKeyWithSeed(k0, k1, stableKey);
    return { track, h1, h2 };
  });

  keyed.sort((a, b) => {
    if (a.h1 !== b.h1) return a.h1 < b.h1 ? -1 : 1;
    if (a.h2 !== b.h2) return a.h2 < b.h2 ? -1 : 1;
    return (a.track.id || 0) - (b.track.id || 0);
  });

  const sorted = keyed.map((k) => k.track);
  logger.debug(
    'PLAYBACK',
    `Applied deterministic Seeded Random Sort to ${sorted.length} tracks`,
    { seedLength: seed.length, trackCount: sorted.length },
    Date.now() - start,
    'smart_playlist'
  );
  return sorted;
}

/**
 * Reads the calling user's visible Smart Playlist field preferences.
 * Authenticated server users read from `users.sqlite -> user_smart_playlist_prefs`;
 * standalone local owners read from `AppSettings.smartPlaylistVisibleFields`.
 * @calledBy electron/rpcHandlers.ts
 * @calls introspectTrackSchema, getCallerContext, getUsersDb, getSettings
 */
export function getUserSmartPlaylistFieldPrefs(
  callerOverride?: CallerContext
): UserSmartPlaylistFieldPrefs {
  const caller = callerOverride || getCallerContext();
  const schema = introspectTrackSchema();
  const validFieldNames = new Set(schema.fields.map((f) => f.name));

  if (caller.userId !== null && caller.userId > 0) {
    try {
      const usersDb = getUsersDb();
      const row = usersDb
        .prepare('SELECT visible_fields_json FROM user_smart_playlist_prefs WHERE user_id = ?')
        .get(caller.userId) as { visible_fields_json?: string } | undefined;
      if (row?.visible_fields_json) {
        const parsed = JSON.parse(row.visible_fields_json);
        if (Array.isArray(parsed)) {
          const valid = Array.from(
            new Set(parsed.filter((f): f is string => typeof f === 'string' && validFieldNames.has(f)))
          );
          if (valid.length > 0) {
            return { visibleFields: valid, isCustom: true, scope: 'user' };
          }
        }
      }
    } catch (err) {
      logger.warn(
        'PLAYBACK',
        'Failed reading per-user Smart Playlist field prefs; using schema defaults',
        { userId: caller.userId, error: String(err) },
        undefined,
        'smart_playlist'
      );
    }
    return {
      visibleFields: schema.defaultVisibleFields,
      isCustom: false,
      scope: 'default',
    };
  }

  if (caller.authSource === 'local-owner') {
    const localSaved = getSettings().smartPlaylistVisibleFields;
    if (Array.isArray(localSaved) && localSaved.length > 0) {
      const valid = Array.from(
        new Set(localSaved.filter((f): f is string => typeof f === 'string' && validFieldNames.has(f)))
      );
      if (valid.length > 0) {
        return { visibleFields: valid, isCustom: true, scope: 'local' };
      }
    }
  }

  return {
    visibleFields: schema.defaultVisibleFields,
    isCustom: false,
    scope: 'default',
  };
}

/**
 * Persists the calling user's Smart Playlist visible filter/sort fields.
 * Authenticated server users persist to `users.sqlite -> user_smart_playlist_prefs`;
 * standalone local owners persist to `AppSettings.smartPlaylistVisibleFields`.
 * Passing `null` resets the user's preference back to dynamic schema defaults.
 * @calledBy electron/rpcHandlers.ts
 * @calls introspectTrackSchema, getCallerContext, getUsersDb, saveSettings
 */
export function saveUserSmartPlaylistFieldPrefs(
  visibleFields: string[] | null,
  callerOverride?: CallerContext
): UserSmartPlaylistFieldPrefs {
  const caller = callerOverride || getCallerContext();
  if (caller.isGuest) {
    throw new ForbiddenError('Sign in to save personal Smart Playlist field preferences.');
  }

  const schema = introspectTrackSchema();
  const validFieldNames = new Set(schema.fields.map((f) => f.name));
  const cleaned =
    visibleFields === null
      ? null
      : Array.from(
          new Set(
            (Array.isArray(visibleFields) ? visibleFields : []).filter(
              (f): f is string => typeof f === 'string' && validFieldNames.has(f)
            )
          )
        );

  if (caller.userId !== null && caller.userId > 0) {
    const usersDb = getUsersDb();
    if (cleaned === null || cleaned.length === 0) {
      usersDb.prepare('DELETE FROM user_smart_playlist_prefs WHERE user_id = ?').run(caller.userId);
      logger.info(
        'PLAYBACK',
        `Reset Smart Playlist field visibility preferences to defaults for user ${caller.username}`,
        { userId: caller.userId, scope: 'user' },
        undefined,
        'smart_playlist'
      );
      return {
        visibleFields: schema.defaultVisibleFields,
        isCustom: false,
        scope: 'default',
      };
    }

    usersDb
      .prepare(
        `INSERT INTO user_smart_playlist_prefs (user_id, visible_fields_json, updated_at)
         VALUES (?, ?, datetime('now'))
         ON CONFLICT(user_id) DO UPDATE SET
           visible_fields_json = excluded.visible_fields_json,
           updated_at = datetime('now')`
      )
      .run(caller.userId, JSON.stringify(cleaned));

    logger.info(
      'PLAYBACK',
      `Saved ${cleaned.length} Smart Playlist visible fields for user ${caller.username}`,
      { userId: caller.userId, fieldCount: cleaned.length, scope: 'user' },
      undefined,
      'smart_playlist'
    );
    return {
      visibleFields: cleaned,
      isCustom: true,
      scope: 'user',
    };
  }

  // Standalone / local-owner fallback persisted in local settings
  if (cleaned === null || cleaned.length === 0) {
    saveSettings({ smartPlaylistVisibleFields: null as unknown as string[] });
    logger.info(
      'PLAYBACK',
      'Reset local standalone Smart Playlist field visibility preferences to defaults',
      { scope: 'local' },
      undefined,
      'smart_playlist'
    );
    return {
      visibleFields: schema.defaultVisibleFields,
      isCustom: false,
      scope: 'default',
    };
  }

  saveSettings({ smartPlaylistVisibleFields: cleaned });
  logger.info(
    'PLAYBACK',
    `Saved ${cleaned.length} standalone Smart Playlist visible fields`,
    { fieldCount: cleaned.length, scope: 'local' },
    undefined,
    'smart_playlist'
  );
  return {
    visibleFields: cleaned,
    isCustom: true,
    scope: 'local',
  };
}
