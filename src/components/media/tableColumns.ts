import type { TrackRow } from '../../types';

export interface TableColumnConfig {
  id:
    | 'track_num'
    | 'cache'
    | 'title'
    | 'duration'
    | 'artist'
    | 'album'
    | 'genre'
    | 'year'
    | 'rating'
    | 'loved'
    | 'lb_plays'
    | 'lastfm_plays'
    | 'audiodb_plays'
    | 'combined_global_plays'
    | 'rel_score'
    | 'rarity_mult'
    | 'final_score'
    | 'play_count'
    | 'sonic_dna'
    | 'egenius_score'
    | 'format';
  label: string;
  visible: boolean;
  width?: number;
  sortKey?: keyof TrackRow;
}

export const DEFAULT_LIBRARY_COLUMNS: TableColumnConfig[] = [
  { id: 'track_num', label: '#', visible: true, width: 52, sortKey: 'track_num' },
  { id: 'cache', label: 'Cache', visible: true, width: 52 },
  { id: 'title', label: 'Name', visible: true, sortKey: 'title' },
  { id: 'egenius_score', label: 'eGenius Score', visible: false, width: 96, sortKey: 'egenius_score' },
  { id: 'duration', label: 'Time', visible: true, width: 58, sortKey: 'duration' },
  { id: 'artist', label: 'Artist', visible: true, sortKey: 'artist' },
  { id: 'album', label: 'Album', visible: true, sortKey: 'album' },
  { id: 'genre', label: 'Genre', visible: true, width: 95, sortKey: 'genre' },
  { id: 'year', label: 'Year', visible: false, width: 58, sortKey: 'year' },
  { id: 'rating', label: 'Rating', visible: true, width: 85, sortKey: 'local_star_rating' },
  { id: 'loved', label: '♥ / ⊘', visible: true, width: 58, sortKey: 'is_loved' },
  { id: 'lb_plays', label: 'LB Plays', visible: false, width: 82, sortKey: 'global_listen_count' },
  { id: 'lastfm_plays', label: 'LastFM Plays', visible: false, width: 92, sortKey: 'lastfm_plays' },
  { id: 'audiodb_plays', label: 'AudioDB Plays', visible: false, width: 96, sortKey: 'audiodb_plays' },
  { id: 'combined_global_plays', label: 'Global Plays', visible: true, width: 96, sortKey: 'combined_global_plays' },
  { id: 'rel_score', label: 'Rel. Score', visible: true, width: 82, sortKey: 'artist_relative_popularity_score' },
  { id: 'rarity_mult', label: 'Rarity Mult.', visible: true, width: 86, sortKey: 'artist_rarity_multiplier' },
  { id: 'final_score', label: 'Final Score', visible: true, width: 86, sortKey: 'discovery_score' },
  { id: 'play_count', label: 'User Plays', visible: false, width: 80, sortKey: 'play_count' },
  { id: 'sonic_dna', label: 'Sonic DNA', visible: false, width: 92, sortKey: 'sonic_dna' },
  { id: 'format', label: 'Format', visible: true, width: 82, sortKey: 'bitrate' },
];

const PLAYLIST_VISIBLE_IDS = new Set<TableColumnConfig['id']>([
  'track_num',
  'title',
  'duration',
  'artist',
  'album',
  'genre',
  'rating',
  'loved',
  'play_count',
]);

export const DEFAULT_PLAYLIST_COLUMNS: TableColumnConfig[] = DEFAULT_LIBRARY_COLUMNS.map((col) => ({
  ...col,
  visible: PLAYLIST_VISIBLE_IDS.has(col.id),
}));

export const DEFAULT_EGENIUS_COLUMNS: TableColumnConfig[] = DEFAULT_LIBRARY_COLUMNS.map((col) => ({
  ...col,
  visible: PLAYLIST_VISIBLE_IDS.has(col.id) || col.id === 'egenius_score',
}));

export function mergeTableColumnsProfile(
  rawJson: string | undefined,
  defaults: TableColumnConfig[]
): TableColumnConfig[] {
  if (!rawJson) return defaults.map((c) => ({ ...c }));
  try {
    const parsed = JSON.parse(rawJson) as TableColumnConfig[];
    if (Array.isArray(parsed) && parsed.length > 0) {
      const existingIds = new Set(parsed.map((c) => c.id));
      const missing = defaults.filter((dc) => !existingIds.has(dc.id)).map((c) => ({ ...c }));
      return [...parsed, ...missing];
    }
  } catch {
    // ignore malformed column profile
  }
  return defaults.map((c) => ({ ...c }));
}
