import React, { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Disc } from 'lucide-react';
import type { PlaylistRow, TrackRow, VideoRow } from '../types';
import { formatDuration, invokeRpc } from '../bridge';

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

const SONIC_TRAIT_NAMES = [
  'Energy',
  'Tempo',
  'Grit',
  'Brightness',
  'Low-End',
  'Dynamics',
  'Harmony',
  'Rhythm',
] as const;

function decodeSonicDnaTooltip(dna?: string, featuresJson?: string): string {
  const clean = (dna || '').trim().toUpperCase();
  if (clean.length !== 8) {
    return 'Sonic DNA pending analysis (rtunes-sonic)';
  }
  let bpmStr = '';
  let lufsStr = '';
  if (featuresJson) {
    try {
      const parsed = JSON.parse(featuresJson) as { bpm?: number; lufs?: number };
      if (Number.isFinite(parsed.bpm)) bpmStr = ` • ${Math.round(Number(parsed.bpm))} BPM`;
      if (Number.isFinite(parsed.lufs)) lufsStr = ` • ${Number(parsed.lufs).toFixed(1)} LUFS`;
    } catch {
      // ignore
    }
  }
  const traits = SONIC_TRAIT_NAMES.map((name, idx) => {
    const nib = parseInt(clean[idx], 16);
    const pct = Number.isFinite(nib) ? Math.round((nib / 15) * 100) : 50;
    return `${name}: ${pct}% (${clean[idx]})`;
  });
  return `Sonic DNA ${clean}${bpmStr}${lufsStr}\n${traits.join(' · ')}`;
}

export interface DistinctAlbumItem {
  album: string;
  artist: string;
  year: number | null;
  coverArtPath: string | null;
  tracks: TrackRow[];
}

/* ============================================================================
 * 1. COVER FLOW STAGE (O(1) visible slice + isolated animation RAF)
 * ============================================================================ */

interface CoverFlowStageProps {
  distinctAlbums: DistinctAlbumItem[];
  coverFlowIndex: number;
  onChangeIndex: React.Dispatch<React.SetStateAction<number>>;
  getArtworkUrl: (coverArtPath?: string | null) => string | null;
  onPlayTrack: (track: TrackRow) => void;
}

export const CoverFlowStage: React.FC<CoverFlowStageProps> = React.memo(
  ({ distinctAlbums, coverFlowIndex, onChangeIndex, getArtworkUrl, onPlayTrack }) => {
    const [coverFlowRenderPos, setCoverFlowRenderPos] = useState<number>(coverFlowIndex);
    const coverFlowRenderPosRef = useRef<number>(coverFlowIndex);
    const coverFlowRafRef = useRef<number | null>(null);
    const coverFlowWheelAccumRef = useRef<number>(0);

    useEffect(() => {
      if (coverFlowRafRef.current !== null) {
        cancelAnimationFrame(coverFlowRafRef.current);
        coverFlowRafRef.current = null;
      }

      const current = coverFlowRenderPosRef.current;
      const target = coverFlowIndex;
      const rawDelta = target - current;

      if (Math.abs(rawDelta) < 0.002) {
        coverFlowRenderPosRef.current = target;
        setCoverFlowRenderPos(target);
        return;
      }

      const startPos = Math.abs(rawDelta) > 20 ? target - Math.sign(rawDelta) * 18 : current;
      const travel = target - startPos;
      const durationMs = Math.min(540, Math.max(210, 175 + Math.abs(travel) * 20));
      const startTime = performance.now();

      const step = (now: number) => {
        const elapsed = now - startTime;
        const t = Math.min(1, elapsed / durationMs);
        const eased = 1 - Math.pow(1 - t, 3);
        const nextPos = startPos + travel * eased;
        coverFlowRenderPosRef.current = nextPos;
        setCoverFlowRenderPos(nextPos);
        if (t < 1) {
          coverFlowRafRef.current = requestAnimationFrame(step);
        } else {
          coverFlowRenderPosRef.current = target;
          setCoverFlowRenderPos(target);
          coverFlowRafRef.current = null;
        }
      };

      coverFlowRafRef.current = requestAnimationFrame(step);
      return () => {
        if (coverFlowRafRef.current !== null) {
          cancelAnimationFrame(coverFlowRafRef.current);
          coverFlowRafRef.current = null;
        }
      };
    }, [coverFlowIndex]);

    const visibleCards: React.ReactNode[] = [];
    if (distinctAlbums.length > 0) {
      const startIdx = Math.max(0, Math.floor(coverFlowRenderPos) - 7);
      const endIdx = Math.min(distinctAlbums.length - 1, Math.ceil(coverFlowRenderPos) + 7);
      for (let idx = startIdx; idx <= endIdx; idx++) {
        const alb = distinctAlbums[idx];
        const offset = idx - coverFlowRenderPos;
        const absOffset = Math.abs(offset);
        if (absOffset > 6.5) continue;
        const clamped = Math.max(-1, Math.min(1, offset));
        const translateX = offset * 56 + clamped * 52;
        const translateZ = 55 - Math.min(1, absOffset) * 145 - Math.max(0, absOffset - 1) * 18;
        const rotateY = -clamped * 58;
        const zIndex = Math.round(30 - absOffset * 2);
        const opacity = absOffset > 5 ? Math.max(0, 1 - (absOffset - 5) * 0.7) : 1;
        const artUrl = getArtworkUrl(alb.coverArtPath);

        visibleCards.push(
          <div
            key={`${alb.artist}-${alb.album}`}
            className="coverflow-card"
            style={{
              transform: `translate3d(${translateX.toFixed(2)}px, 0, ${translateZ.toFixed(2)}px) rotateY(${rotateY.toFixed(2)}deg)`,
              zIndex,
              opacity,
            }}
            onClick={() => onChangeIndex(idx)}
            onDoubleClick={() => {
              if (alb.tracks[0]) onPlayTrack(alb.tracks[0]);
            }}
          >
            {artUrl ? (
              <img src={artUrl} alt={alb.album} />
            ) : (
              <div
                className="cf-fallback"
                style={{
                  background: 'linear-gradient(135deg, #1e3a8a 0%, #0f172a 100%)',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: 10,
                  textAlign: 'center',
                  color: '#e2e8f0',
                }}
              >
                <Disc size={36} color="#93c5fd" />
                <span style={{ fontSize: 10, fontWeight: 700, marginTop: 6 }}>{alb.album}</span>
              </div>
            )}
          </div>
        );
      }
    }

    return (
      <div
        className="coverflow-stage"
        onWheel={(e) => {
          if (distinctAlbums.length === 0) return;
          const primaryDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
          if (Math.abs(primaryDelta) < 1) return;
          coverFlowWheelAccumRef.current += primaryDelta;
          const stepThreshold = 36;
          if (Math.abs(coverFlowWheelAccumRef.current) >= stepThreshold) {
            const steps = Math.trunc(coverFlowWheelAccumRef.current / stepThreshold);
            coverFlowWheelAccumRef.current -= steps * stepThreshold;
            onChangeIndex((i) => Math.max(0, Math.min(distinctAlbums.length - 1, i + steps)));
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') {
            onChangeIndex((i) => Math.max(0, i - 1));
          } else if (e.key === 'ArrowRight') {
            onChangeIndex((i) => Math.min(distinctAlbums.length - 1, i + 1));
          }
        }}
        tabIndex={0}
      >
        {distinctAlbums.length === 0 ? (
          <div
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#cbd5e1',
              gap: 8,
            }}
          >
            <Disc size={44} color="#60a5fa" />
            <div style={{ fontWeight: 700, fontSize: 13 }}>
              Cover Flow Ready — Library Currently Empty
            </div>
            <div style={{ fontSize: 11, color: '#94a3b8' }}>
              Click &quot;Scan Folder / Import Media...&quot; or configure your NFS/SMB Music Root in Preferences to populate Cover Flow.
            </div>
          </div>
        ) : (
          <>
            <div className="coverflow-3d-viewport">{visibleCards}</div>

            {distinctAlbums[coverFlowIndex] && (
              <div className="coverflow-caption">
                <div className="coverflow-caption-title">{distinctAlbums[coverFlowIndex].album}</div>
                <div className="coverflow-caption-artist">{distinctAlbums[coverFlowIndex].artist}</div>
              </div>
            )}

            <input
              type="range"
              className="aqua-slider coverflow-scrollbar"
              min={0}
              max={Math.max(0, distinctAlbums.length - 1)}
              value={coverFlowIndex}
              onChange={(e) => onChangeIndex(Number(e.target.value))}
            />
          </>
        )}
      </div>
    );
  }
);

/* ============================================================================
 * 2. VIRTUALIZED COLUMN PANE (Genre / Artist / Album)
 * ============================================================================ */

interface VirtualizedColumnPaneProps {
  title: string;
  items: string[];
  selectedValue: string;
  allLabel: string;
  onSelect: (value: string) => void;
}

const COLUMN_ITEM_HEIGHT = 20;
const COLUMN_OVERSCAN = 12;

export const VirtualizedColumnPane: React.FC<VirtualizedColumnPaneProps> = React.memo(
  ({ title, items, selectedValue, allLabel, onSelect }) => {
    const listRef = useRef<HTMLDivElement | null>(null);
    const [viewportHeight, setViewportHeight] = useState(127);
    const [range, setRange] = useState<{ start: number; end: number }>({
      start: 0,
      end: Math.min(items.length, 30),
    });

    const recomputeRange = useCallback(
      (scrollTop: number, height: number) => {
        const visibleCount = Math.ceil(height / COLUMN_ITEM_HEIGHT);
        const start = Math.max(0, Math.floor(scrollTop / COLUMN_ITEM_HEIGHT) - COLUMN_OVERSCAN);
        const end = Math.min(items.length, start + visibleCount + COLUMN_OVERSCAN * 2);
        setRange((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
      },
      [items.length]
    );

    useEffect(() => {
      const el = listRef.current;
      if (!el) return;
      const updateSize = () => {
        const h = el.clientHeight || 127;
        setViewportHeight(h);
        recomputeRange(el.scrollTop, h);
      };
      updateSize();
      const ro = new ResizeObserver(updateSize);
      ro.observe(el);
      return () => ro.disconnect();
    }, [recomputeRange]);

    useEffect(() => {
      const el = listRef.current;
      if (!el) return;
      const maxScroll = Math.max(0, items.length * COLUMN_ITEM_HEIGHT - viewportHeight);
      if (el.scrollTop > maxScroll) {
        el.scrollTop = 0;
      }
      recomputeRange(el.scrollTop, viewportHeight);
    }, [items.length, viewportHeight, recomputeRange]);

    const startIdx = Math.min(range.start, items.length);
    const endIdx = Math.min(range.end, items.length);
    const topPad = startIdx * COLUMN_ITEM_HEIGHT;
    const bottomPad = Math.max(0, (items.length - endIdx) * COLUMN_ITEM_HEIGHT);

    return (
      <div className="column-pane">
        <div className="column-pane-header">{title}</div>
        <div
          ref={listRef}
          className="column-pane-list"
          onScroll={(e) => recomputeRange(e.currentTarget.scrollTop, viewportHeight)}
        >
          <div style={{ paddingTop: topPad, paddingBottom: bottomPad }}>
            {items.slice(startIdx, endIdx).map((item) => (
              <div
                key={item}
                className={`column-pane-item ${selectedValue === item ? 'selected' : ''}`}
                onClick={() => onSelect(item)}
              >
                {item === 'All' ? allLabel : item}
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }
);

/* ============================================================================
 * 3. VIRTUALIZED ALBUM GRID (12,000+ albums at 60fps)
 * ============================================================================ */

interface VirtualizedAlbumGridProps {
  albums: DistinctAlbumItem[];
  getArtworkUrl: (coverArtPath?: string | null) => string | null;
  onClickAlbum: (alb: DistinctAlbumItem) => void;
  onPlayTrack: (track: TrackRow) => void;
}

const GRID_PADDING = 18;
const GRID_GAP = 18;
const GRID_MIN_CARD_W = 150;
const GRID_TEXT_H = 44;

export const VirtualizedAlbumGrid: React.FC<VirtualizedAlbumGridProps> = React.memo(
  ({ albums, getArtworkUrl, onClickAlbum, onPlayTrack }) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [layout, setLayout] = useState({ width: 960, height: 600 });
    const [rowRange, setRowRange] = useState({ startRow: 0, endRow: 10 });

    const innerWidth = Math.max(GRID_MIN_CARD_W, layout.width - GRID_PADDING * 2);
    const cols = Math.max(1, Math.floor((innerWidth + GRID_GAP) / (GRID_MIN_CARD_W + GRID_GAP)));
    const cardWidth = Math.max(120, (innerWidth - (cols - 1) * GRID_GAP) / cols);
    const rowHeight = Math.ceil(cardWidth) + GRID_TEXT_H + GRID_GAP;
    const totalRows = Math.ceil(albums.length / cols);

    const recomputeRows = useCallback(
      (scrollTop: number, height: number, curRowHeight: number, curTotalRows: number) => {
        const overscanRows = 2;
        const startRow = Math.max(0, Math.floor(scrollTop / curRowHeight) - overscanRows);
        const visibleRows = Math.ceil(height / curRowHeight);
        const endRow = Math.min(curTotalRows, startRow + visibleRows + overscanRows * 2);
        setRowRange((prev) =>
          prev.startRow === startRow && prev.endRow === endRow ? prev : { startRow, endRow }
        );
      },
      []
    );

    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      const update = () => {
        const w = el.clientWidth || 960;
        const h = el.clientHeight || 600;
        setLayout((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
      };
      update();
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }, []);

    useEffect(() => {
      const scrollTop = containerRef.current?.scrollTop || 0;
      recomputeRows(scrollTop, layout.height, rowHeight, totalRows);
    }, [layout.height, rowHeight, totalRows, recomputeRows]);

    const startRow = Math.min(rowRange.startRow, totalRows);
    const endRow = Math.min(rowRange.endRow, totalRows);
    const startIdx = startRow * cols;
    const endIdx = Math.min(albums.length, endRow * cols);
    const topPad = startRow * rowHeight;
    const bottomPad = Math.max(0, (totalRows - endRow) * rowHeight);

    return (
      <div
        ref={containerRef}
        onScroll={(e) =>
          recomputeRows(e.currentTarget.scrollTop, layout.height, rowHeight, totalRows)
        }
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: GRID_PADDING,
          background: '#1e2229',
          color: '#f8fafc',
        }}
      >
        {albums.length === 0 ? (
          <div style={{ textAlign: 'center', padding: 48, color: '#94a3b8' }}>
            No albums indexed yet. Use &quot;Scan Folder / Import Media...&quot; above to index your library.
          </div>
        ) : (
          <div
            style={{
              paddingTop: topPad,
              paddingBottom: bottomPad,
              display: 'grid',
              gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
              gap: GRID_GAP,
              alignContent: 'start',
            }}
          >
            {albums.slice(startIdx, endIdx).map((alb) => {
              const artUrl = getArtworkUrl(alb.coverArtPath);
              return (
                <div
                  key={`${alb.artist}-${alb.album}`}
                  style={{ cursor: 'pointer', textAlign: 'center', minWidth: 0 }}
                  onClick={() => onClickAlbum(alb)}
                  onDoubleClick={() => {
                    if (alb.tracks[0]) onPlayTrack(alb.tracks[0]);
                  }}
                >
                  <div
                    style={{
                      width: '100%',
                      aspectRatio: '1/1',
                      background: '#0f172a',
                      borderRadius: 4,
                      boxShadow: '0 6px 14px rgba(0,0,0,0.55)',
                      overflow: 'hidden',
                      marginBottom: 6,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    {artUrl ? (
                      <img
                        src={artUrl}
                        alt={alb.album}
                        loading="lazy"
                        style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                      />
                    ) : (
                      <Disc size={40} color="#64748b" />
                    )}
                  </div>
                  <div
                    style={{
                      fontWeight: 700,
                      fontSize: 11.5,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {alb.album}
                  </div>
                  <div
                    style={{
                      fontSize: 10.5,
                      color: '#94a3b8',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {alb.artist}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }
);

/* ============================================================================
 * 4. VIRTUALIZED TRACK TABLE (136,000+ rows at 60fps, fixed 22px row height)
 * ============================================================================ */

export interface VirtualizedTrackTableHandle {
  scrollToIndex: (index: number) => void;
}

interface TrackTableRowProps {
  track: TrackRow;
  idx: number;
  isEvenRow: boolean;
  isCurrent: boolean;
  isPlayingCurrent: boolean;
  isSelected: boolean;
  visibleCols: TableColumnConfig[];
  isManualPlaylist: boolean;
  isEGeniusPlaylist: boolean;
  playlistPos: number;
  isDragOver: boolean;
  isDragActive: boolean;
  editingPosValue: string | null;
  onRowClick: (e: React.MouseEvent, trackId: number) => void;
  onRowContextMenu: (e: React.MouseEvent, track: TrackRow) => void;
  onRowDoubleClick: (track: TrackRow) => void;
  onToggleCache: (track: TrackRow) => void;
  onRateTrack: (trackId: number, stars: number | null, loved?: -1 | 0 | 1) => void;
  onExplainTrack?: (track: TrackRow, rect: DOMRect) => void;
  onDragStartRow: (idx: number, track: TrackRow, e: React.DragEvent) => void;
  onDragEnterRow: (e: React.DragEvent) => void;
  onDragOverRow: (idx: number, e: React.DragEvent) => void;
  onDropRow: (idx: number, e: React.DragEvent) => void;
  onDragEndRow: () => void;
  onStartEditPos: (playlistIdx: number, playlistPos: number) => void;
  onChangeEditPos: (playlistIdx: number, value: string) => void;
  onCommitEditPos: () => void;
  onCancelEditPos: () => void;
  onRemoveFromPlaylist: (track: TrackRow) => void;
}

const TrackTableRow: React.FC<TrackTableRowProps> = React.memo(
  ({
    track,
    idx,
    isEvenRow,
    isCurrent,
    isPlayingCurrent,
    isSelected,
    visibleCols,
    isManualPlaylist,
    isEGeniusPlaylist,
    playlistPos,
    isDragOver,
    isDragActive,
    editingPosValue,
    onRowClick,
    onRowContextMenu,
    onRowDoubleClick,
    onToggleCache,
    onRateTrack,
    onExplainTrack,
    onDragStartRow,
    onDragEnterRow,
    onDragOverRow,
    onDropRow,
    onDragEndRow,
    onStartEditPos,
    onChangeEditPos,
    onCommitEditPos,
    onCancelEditPos,
    onRemoveFromPlaylist,
  }) => {
    const highlight = isCurrent || isSelected;
    const isDisliked = track.is_loved === -1;
    const rowClass = `${highlight ? 'active-row' : ''} ${isDisliked ? 'disliked-row' : ''} ${isEvenRow ? 'row-even' : 'row-odd'}`;
    const playlistIdx = playlistPos - 1;

    return (
      <tr
        data-track-id={track.id}
        className={rowClass}
        style={isDragOver ? { boxShadow: 'inset 0 2px 0 #2563eb' } : undefined}
        draggable
        onClick={(e) => onRowClick(e, track.id)}
        onContextMenu={(e) => onRowContextMenu(e, track)}
        onDragStart={(e) => onDragStartRow(idx, track, e)}
        onDragEnter={isDragActive ? onDragEnterRow : undefined}
        onDragOver={isDragActive ? (e) => onDragOverRow(idx, e) : undefined}
        onDrop={isDragActive ? (e) => onDropRow(idx, e) : undefined}
        onDragEnd={onDragEndRow}
        onDoubleClick={() => onRowDoubleClick(track)}
      >
        {visibleCols.map((col) => {
          switch (col.id) {
            case 'track_num': {
              const isEditingThis = editingPosValue !== null;
              return (
                <td
                  key={col.id}
                  title={isManualPlaylist ? 'Click to edit playlist position' : undefined}
                  style={{
                    textAlign: 'right',
                    color: highlight ? '#fff' : '#64748b',
                    cursor: isManualPlaylist ? 'pointer' : undefined,
                  }}
                  onClick={(e) => {
                    if (!isManualPlaylist) return;
                    e.stopPropagation();
                    onStartEditPos(playlistIdx, playlistPos);
                  }}
                >
                  {isEditingThis ? (
                    <input
                      type="text"
                      inputMode="numeric"
                      autoFocus
                      className="aqua-pos-input"
                      value={editingPosValue}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) =>
                        onChangeEditPos(playlistIdx, e.target.value.replace(/[^0-9]/g, ''))
                      }
                      onBlur={onCommitEditPos}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          onCommitEditPos();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          onCancelEditPos();
                        }
                      }}
                    />
                  ) : isPlayingCurrent ? (
                    <span
                      className="aqua-playing-speaker"
                      title="Now Playing"
                      style={{
                        filter: highlight
                          ? 'drop-shadow(0 1px 0 rgba(0,0,0,0.45))'
                          : 'drop-shadow(0 1px 0 rgba(255,255,255,0.8))',
                      }}
                    >
                      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-label="Playing">
                        <path
                          d="M2.5 6.2H5.2L9.2 2.8V13.2L5.2 9.8H2.5V6.2Z"
                          fill={highlight ? '#ffffff' : '#334155'}
                        />
                        <path
                          d="M11.2 5.3C12 6.1 12.4 7 12.4 8C12.4 9 12 9.9 11.2 10.7"
                          stroke={highlight ? '#dbeafe' : '#2563eb'}
                          strokeWidth="1.5"
                          strokeLinecap="round"
                        />
                        <path
                          d="M13 3.6C14.3 4.8 14.9 6.3 14.9 8C14.9 9.7 14.3 11.2 13 12.4"
                          stroke={highlight ? '#dbeafe' : '#2563eb'}
                          strokeWidth="1.5"
                          strokeLinecap="round"
                        />
                      </svg>
                    </span>
                  ) : isManualPlaylist ? (
                    playlistPos
                  ) : (
                    track.track_num || idx + 1
                  )}
                </td>
              );
            }
            case 'cache':
              return (
                <td key={col.id} style={{ textAlign: 'center' }}>
                  <input
                    type="checkbox"
                    checked={Boolean(track.keep_cached || track.local_cache_path)}
                    onChange={() => onToggleCache(track)}
                    title="Keep Cached Locally on SSD for instant ePod sync"
                  />
                </td>
              );
            case 'title':
              return (
                <td key={col.id} style={{ fontWeight: isCurrent ? 700 : 500 }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                    }}
                  >
                    <span
                      style={{
                        flex: 1,
                        minWidth: 0,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {track.title}
                    </span>
                    {isManualPlaylist && (
                      <button
                        type="button"
                        className="playlist-remove-hover-btn"
                        title="Remove from Playlist"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveFromPlaylist(track);
                        }}
                        style={{
                          border: 'none',
                          background: 'rgba(239,68,68,0.12)',
                          color: highlight ? '#fff' : '#dc2626',
                          borderRadius: 4,
                          padding: '0 5px',
                          fontSize: 12,
                          fontWeight: 700,
                          cursor: 'pointer',
                          lineHeight: 1.3,
                          flexShrink: 0,
                        }}
                      >
                        ×
                      </button>
                    )}
                  </div>
                </td>
              );
            case 'duration':
              return (
                <td key={col.id} style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                  {formatDuration(track.duration)}
                </td>
              );
            case 'artist':
              return <td key={col.id}>{track.artist}</td>;
            case 'album':
              return <td key={col.id}>{track.album}</td>;
            case 'genre':
              return <td key={col.id}>{track.genre}</td>;
            case 'year':
              return (
                <td key={col.id} style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                  {track.year || '—'}
                </td>
              );
            case 'rating':
              return (
                <td key={col.id}>
                  <div className="star-rating">
                    {[1, 2, 3, 4, 5].map((star) => (
                      <span
                        key={star}
                        onClick={(e) => {
                          e.stopPropagation();
                          const curRating = track.local_star_rating ?? 0;
                          const nextVal = curRating === star ? 0 : star;
                          onRateTrack(track.id, nextVal);
                        }}
                      >
                        {star <= (track.local_star_rating ?? 0) ? '★' : <span className="star-dot">•</span>}
                      </span>
                    ))}
                  </div>
                </td>
              );
            case 'loved': {
              const isLoved = track.is_loved === 1;
              const isRowDisliked = track.is_loved === -1;
              return (
                <td key={col.id} style={{ textAlign: 'center' }}>
                  <div
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 5,
                    }}
                  >
                    <span
                      style={{
                        cursor: 'pointer',
                        color: isLoved ? (highlight ? '#fecdd3' : '#e11d48') : highlight ? '#cbd5e1' : '#94a3b8',
                        fontSize: 13,
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onRateTrack(track.id, null, isLoved ? 0 : 1);
                      }}
                      title={isLoved ? 'Clear Loved (Neutral)' : 'Love Track & Push ListenBrainz Feedback'}
                    >
                      {isLoved ? '♥' : '♡'}
                    </span>
                    <button
                      type="button"
                      className={`dislike-hover-btn ${isRowDisliked ? 'active' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onRateTrack(track.id, null, isRowDisliked ? 0 : -1);
                      }}
                      title={
                        isRowDisliked
                          ? 'Clear Dislike (Neutral)'
                          : 'Dislike Track & Exclude from eGenius Radio'
                      }
                      style={{
                        border: 'none',
                        background: 'transparent',
                        padding: 0,
                        cursor: 'pointer',
                        fontSize: 11.5,
                        fontWeight: 700,
                        lineHeight: 1,
                        color: isRowDisliked
                          ? highlight
                            ? '#fecaca'
                            : '#dc2626'
                          : highlight
                          ? '#cbd5e1'
                          : '#94a3b8',
                      }}
                    >
                      ⊘
                    </button>
                  </div>
                </td>
              );
            }
            case 'lb_plays':
              return (
                <td key={col.id} style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                  {(track.global_listen_count || 0).toLocaleString()}
                </td>
              );
            case 'lastfm_plays':
              return (
                <td key={col.id} style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                  {(track.lastfm_plays || 0).toLocaleString()}
                </td>
              );
            case 'audiodb_plays':
              return (
                <td key={col.id} style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                  {(track.audiodb_plays || 0).toLocaleString()}
                </td>
              );
            case 'combined_global_plays': {
              const gTotal =
                track.combined_global_plays ??
                (track.global_listen_count || 0) +
                  (track.lastfm_plays || 0) +
                  (track.audiodb_plays || 0);
              return (
                <td key={col.id}>
                  <span
                    style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: 10.5,
                      fontWeight: 600,
                      padding: '1px 6px',
                      borderRadius: 9,
                      background: isCurrent ? 'rgba(255,255,255,0.22)' : '#e0f2fe',
                      color: isCurrent ? '#fff' : '#0369a1',
                    }}
                  >
                    {gTotal.toLocaleString()}
                  </span>
                </td>
              );
            }
            case 'rel_score': {
              const relScore = track.artist_relative_popularity_score ?? 0;
              return (
                <td key={col.id}>
                  <span
                    style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: 10.5,
                      fontWeight: 700,
                      padding: '1px 5px',
                      borderRadius: 4,
                      background:
                        relScore >= 65
                          ? isCurrent
                            ? 'rgba(255,255,255,0.25)'
                            : '#dcfce7'
                          : 'transparent',
                      color:
                        relScore >= 65 && !isCurrent
                          ? '#166534'
                          : 'inherit',
                    }}
                  >
                    {relScore.toFixed(1)}
                  </span>
                </td>
              );
            }
            case 'rarity_mult':
              return (
                <td key={col.id} style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                  {(track.artist_rarity_multiplier ?? 1.0).toFixed(2)}×
                </td>
              );
            case 'final_score':
              return (
                <td key={col.id} style={{ fontFamily: 'var(--font-mono)', fontSize: 11, fontWeight: 700 }}>
                  {(track.discovery_score ?? 0).toFixed(1)}
                </td>
              );
            case 'play_count':
              return (
                <td key={col.id} style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                  {track.play_count ?? 0}
                </td>
              );
            case 'sonic_dna': {
              const dna = (track.sonic_dna || '').trim().toUpperCase();
              const hasDna = dna.length === 8 && Boolean(track.sonic_analyzed_at);
              return (
                <td key={col.id}>
                  {hasDna ? (
                    <span
                      title={decodeSonicDnaTooltip(dna, track.sonic_features_json)}
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontSize: 10,
                        fontWeight: 700,
                        letterSpacing: 0.4,
                        padding: '1px 5px',
                        borderRadius: 4,
                        background: highlight ? 'rgba(255,255,255,0.22)' : '#e2e8f0',
                        color: highlight ? '#ffffff' : '#1e293b',
                        border: highlight ? '1px solid rgba(255,255,255,0.35)' : '1px solid #cbd5e1',
                      }}
                    >
                      {dna}
                    </span>
                  ) : (
                    <span
                      title="Sonic DNA pending bliss-rs (rtunes-sonic) analysis"
                      style={{
                        fontSize: 10,
                        fontStyle: 'italic',
                        color: highlight ? '#cbd5e1' : '#94a3b8',
                      }}
                    >
                      Pending
                    </span>
                  )}
                </td>
              );
            }
            case 'egenius_score': {
              const scoreVal = typeof track.egenius_score === 'number' && Number.isFinite(track.egenius_score)
                ? track.egenius_score
                : null;
              return (
                <td key={col.id}>
                  <button
                    type="button"
                    className="egenius-score-badge"
                    title={track.egenius_reason || 'Click to inspect full eGenius score breakdown'}
                    onClick={(e) => {
                      e.stopPropagation();
                      onExplainTrack?.(track, e.currentTarget.getBoundingClientRect());
                    }}
                    style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: 10.5,
                      fontWeight: 700,
                      padding: '1px 7px',
                      borderRadius: 9,
                      cursor: onExplainTrack ? 'pointer' : 'default',
                      border: highlight
                        ? '1px solid rgba(255,255,255,0.48)'
                        : scoreVal != null
                        ? '1px solid #93c5fd'
                        : '1px solid #cbd5e1',
                      background: highlight
                        ? 'rgba(255,255,255,0.22)'
                        : scoreVal != null
                        ? 'linear-gradient(to bottom, #f0f7ff, #dbeafe)'
                        : '#f1f5f9',
                      color: highlight ? '#ffffff' : scoreVal != null ? '#1e40af' : '#64748b',
                      boxShadow: highlight ? 'none' : 'inset 0 1px 0 rgba(255,255,255,0.85)',
                    }}
                  >
                    {scoreVal != null ? scoreVal.toFixed(2) : '—'}
                  </button>
                </td>
              );
            }
            case 'format':
              return (
                <td key={col.id} style={{ fontSize: 10.5 }}>
                  {track.format} {track.bitrate ? `${track.bitrate}k` : ''}
                </td>
              );
            default:
              return <td key={col.id} />;
          }
        })}
      </tr>
    );
  }
);

interface VirtualizedTrackTableProps {
  tracks: TrackRow[];
  visibleColumns: TableColumnConfig[];
  sortCol: keyof TrackRow;
  onSortHeader: (col: keyof TrackRow) => void;
  currentTrackId: number | null;
  isPlaying: boolean;
  selectedTrackIdSet: Set<number>;
  isPlaylistView: boolean;
  activePlaylist?: PlaylistRow;
  playlistTracksLength: number;
  playlistPositionMap: Map<number, number>;
  playlistVideos: VideoRow[];
  onReorderPlaylistTrack: (fromIdx: number, toIdx: number) => Promise<void>;
  onRemoveTrackFromPlaylist: (playlist: PlaylistRow, track: TrackRow) => Promise<void>;
  onSelectTracks: React.Dispatch<React.SetStateAction<number[]>>;
  onOpenTrackContextMenu: (e: React.MouseEvent, track: TrackRow, playlist?: PlaylistRow) => void;
  onPlayTrack: (track: TrackRow) => void;
  onToggleTrackCache: (track: TrackRow) => void;
  onRateTrack: (trackId: number, stars: number | null, loved?: -1 | 0 | 1) => void;
  onExplainTrack?: (track: TrackRow, rect: DOMRect) => void;
  onPlayVideo: (video: VideoRow) => void;
  onRemoveVideoFromPlaylist: (playlistId: number, videoId: number) => Promise<void>;
}

const TRACK_ROW_HEIGHT = 22;
const TRACK_OVERSCAN = 24;
const TRACK_STEP = 4;

export const VirtualizedTrackTable = React.memo(
  React.forwardRef<VirtualizedTrackTableHandle, VirtualizedTrackTableProps>(
    (
      {
        tracks,
        visibleColumns,
        sortCol,
        onSortHeader,
        currentTrackId,
        isPlaying,
        selectedTrackIdSet,
        isPlaylistView,
        activePlaylist,
        playlistTracksLength,
        playlistPositionMap,
        playlistVideos,
        onReorderPlaylistTrack,
        onRemoveTrackFromPlaylist,
        onSelectTracks,
        onOpenTrackContextMenu,
        onPlayTrack,
        onToggleTrackCache,
        onRateTrack,
        onExplainTrack,
        onPlayVideo,
        onRemoveVideoFromPlaylist,
      },
      ref
    ) => {
      const containerRef = useRef<HTMLDivElement | null>(null);
      const [viewportHeight, setViewportHeight] = useState(600);
      const [range, setRange] = useState({ start: 0, end: 80 });

      const [draggedPlaylistIdx, setDraggedPlaylistIdx] = useState<number | null>(null);
      const [dragOverPlaylistIdx, setDragOverPlaylistIdx] = useState<number | null>(null);
      const [editingPlaylistPos, setEditingPlaylistPos] = useState<{ idx: number; value: string } | null>(null);

      const isManualPlaylist = Boolean(isPlaylistView && activePlaylist && !activePlaylist.is_smart);
      const isEGeniusPlaylist = Boolean(isPlaylistView && activePlaylist?.egenius_seed_track_id);
      const isPlaylistKeyMode = isPlaylistView;

      const recomputeRange = useCallback(
        (scrollTop: number, height: number, count: number) => {
          const rawStart = Math.max(0, Math.floor(scrollTop / TRACK_ROW_HEIGHT) - TRACK_OVERSCAN);
          const snappedStart = Math.floor(rawStart / TRACK_STEP) * TRACK_STEP;
          const visibleRows = Math.ceil(height / TRACK_ROW_HEIGHT);
          const end = Math.min(count, snappedStart + visibleRows + TRACK_OVERSCAN * 2 + TRACK_STEP);
          setRange((prev) =>
            prev.start === snappedStart && prev.end === end ? prev : { start: snappedStart, end }
          );
        },
        []
      );

      useImperativeHandle(
        ref,
        () => ({
          scrollToIndex(index: number) {
            const el = containerRef.current;
            if (!el || index < 0) return;
            const targetTop = Math.max(
              0,
              index * TRACK_ROW_HEIGHT - Math.floor((el.clientHeight || viewportHeight) / 2)
            );
            el.scrollTop = targetTop;
            recomputeRange(targetTop, el.clientHeight || viewportHeight, tracks.length);
          },
        }),
        [recomputeRange, tracks.length, viewportHeight]
      );

      useEffect(() => {
        const el = containerRef.current;
        if (!el) return;
        const updateSize = () => {
          const h = el.clientHeight || 600;
          setViewportHeight(h);
          recomputeRange(el.scrollTop, h, tracks.length);
        };
        updateSize();
        const ro = new ResizeObserver(updateSize);
        ro.observe(el);
        return () => ro.disconnect();
      }, [recomputeRange, tracks.length]);

      useEffect(() => {
        const el = containerRef.current;
        if (!el) return;
        const maxScroll = Math.max(0, tracks.length * TRACK_ROW_HEIGHT - viewportHeight);
        if (el.scrollTop > maxScroll) {
          el.scrollTop = 0;
        }
        recomputeRange(el.scrollTop, viewportHeight, tracks.length);
      }, [tracks.length, viewportHeight, recomputeRange]);

      const handleRowClick = useCallback(
        (e: React.MouseEvent, trackId: number) => {
          if (e.ctrlKey || e.metaKey) {
            onSelectTracks((prev) =>
              prev.includes(trackId) ? prev.filter((id) => id !== trackId) : [...prev, trackId]
            );
          } else {
            onSelectTracks([trackId]);
          }
        },
        [onSelectTracks]
      );

      const handleRowContextMenu = useCallback(
        (e: React.MouseEvent, track: TrackRow) => {
          onOpenTrackContextMenu(e, track, activePlaylist);
        },
        [activePlaylist, onOpenTrackContextMenu]
      );

      const handleDragStartRow = useCallback(
        (idx: number, track: TrackRow, e: React.DragEvent) => {
          if (isManualPlaylist) {
            setDraggedPlaylistIdx(idx);
          }
          const payload = JSON.stringify({ kind: 'track', id: track.id, title: track.title });
          e.dataTransfer.effectAllowed = 'copyMove';
          e.dataTransfer.setData('text/plain', String(track.id));
          e.dataTransfer.setData('application/x-rtunes-media', payload);
          e.dataTransfer.setData('application/json', payload);
        },
        [isManualPlaylist]
      );

      const handleDragEnterRow = useCallback(
        (e: React.DragEvent) => {
          if (isManualPlaylist && draggedPlaylistIdx !== null) {
            e.preventDefault();
          }
        },
        [isManualPlaylist, draggedPlaylistIdx]
      );

      const handleDragOverRow = useCallback(
        (idx: number, e: React.DragEvent) => {
          if (isManualPlaylist && draggedPlaylistIdx !== null) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            setDragOverPlaylistIdx((prev) => (prev === idx ? prev : idx));
          }
        },
        [isManualPlaylist, draggedPlaylistIdx]
      );

      const handleDropRow = useCallback(
        (idx: number, e: React.DragEvent) => {
          if (isManualPlaylist && draggedPlaylistIdx !== null) {
            e.preventDefault();
            const from = draggedPlaylistIdx;
            setDraggedPlaylistIdx(null);
            setDragOverPlaylistIdx(null);
            void onReorderPlaylistTrack(from, idx);
          }
        },
        [isManualPlaylist, draggedPlaylistIdx, onReorderPlaylistTrack]
      );

      const handleDragEndRow = useCallback(() => {
        setDraggedPlaylistIdx(null);
        setDragOverPlaylistIdx(null);
      }, []);

      const handleStartEditPos = useCallback((playlistIdx: number, playlistPos: number) => {
        setEditingPlaylistPos({ idx: playlistIdx, value: String(playlistPos) });
      }, []);

      const handleChangeEditPos = useCallback((playlistIdx: number, value: string) => {
        setEditingPlaylistPos({ idx: playlistIdx, value });
      }, []);

      const handleCommitEditPos = useCallback(() => {
        setEditingPlaylistPos((cur) => {
          if (!cur) return null;
          const parsed = Number(cur.value);
          if (Number.isFinite(parsed)) {
            const targetIdx = Math.max(
              0,
              Math.min(Math.max(0, playlistTracksLength - 1), Math.round(parsed) - 1)
            );
            void onReorderPlaylistTrack(cur.idx, targetIdx);
          }
          return null;
        });
      }, [onReorderPlaylistTrack, playlistTracksLength]);

      const handleCancelEditPos = useCallback(() => {
        setEditingPlaylistPos(null);
      }, []);

      const handleRemoveRowFromPlaylist = useCallback(
        (track: TrackRow) => {
          if (!activePlaylist) return;
          void onRemoveTrackFromPlaylist(activePlaylist, track);
        },
        [activePlaylist, onRemoveTrackFromPlaylist]
      );

      const startIdx = Math.min(range.start, tracks.length);
      const endIdx = Math.min(range.end, tracks.length);
      const topPad = startIdx * TRACK_ROW_HEIGHT;
      const bottomPad = Math.max(0, (tracks.length - endIdx) * TRACK_ROW_HEIGHT);
      const colSpan = Math.max(1, visibleColumns.length);
      const isDragActive = isManualPlaylist && draggedPlaylistIdx !== null;

      return (
        <div
          ref={containerRef}
          className="rtunes-table-container"
          onScroll={(e) =>
            recomputeRange(e.currentTarget.scrollTop, viewportHeight, tracks.length)
          }
        >
          <table className="rtunes-table">
            <thead>
              <tr>
                {visibleColumns.map((col) => (
                  <th
                    key={col.id}
                    style={col.width ? { width: col.width } : undefined}
                    className={col.sortKey && sortCol === col.sortKey ? 'sorted' : ''}
                    onClick={() => {
                      if (col.sortKey) onSortHeader(col.sortKey);
                    }}
                    title={col.label}
                  >
                    {col.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tracks.length === 0 ? (
                <tr>
                  <td colSpan={colSpan} style={{ textAlign: 'center', padding: 36, color: '#64748b' }}>
                    No tracks in this view. Configure your NFS/SMB Music Root in Preferences or click{' '}
                    <strong>&quot;Import Music...&quot;</strong> above.
                  </td>
                </tr>
              ) : (
                <>
                  {topPad > 0 && (
                    <tr className="virtual-spacer-row" style={{ height: topPad }}>
                      <td colSpan={colSpan} />
                    </tr>
                  )}
                  {tracks.slice(startIdx, endIdx).map((track, localIdx) => {
                    const idx = startIdx + localIdx;
                    const playlistPos = playlistPositionMap.get(track.id) ?? idx + 1;
                    const playlistIdx = playlistPos - 1;
                    const isEditingThis =
                      isManualPlaylist && editingPlaylistPos?.idx === playlistIdx;
                    return (
                      <TrackTableRow
                        key={isPlaylistKeyMode ? `${track.id}-${idx}` : track.id}
                        track={track}
                        idx={idx}
                        isEvenRow={idx % 2 === 1}
                        isCurrent={currentTrackId === track.id}
                        isPlayingCurrent={currentTrackId === track.id && isPlaying}
                        isSelected={selectedTrackIdSet.has(track.id)}
                        visibleCols={visibleColumns}
                        isManualPlaylist={isManualPlaylist}
                        isEGeniusPlaylist={isEGeniusPlaylist}
                        playlistPos={playlistPos}
                        isDragOver={isDragActive && dragOverPlaylistIdx === idx}
                        isDragActive={isDragActive}
                        editingPosValue={isEditingThis ? editingPlaylistPos!.value : null}
                        onRowClick={handleRowClick}
                        onRowContextMenu={handleRowContextMenu}
                        onRowDoubleClick={onPlayTrack}
                        onToggleCache={onToggleTrackCache}
                        onRateTrack={onRateTrack}
                        onExplainTrack={onExplainTrack}
                        onDragStartRow={handleDragStartRow}
                        onDragEnterRow={handleDragEnterRow}
                        onDragOverRow={handleDragOverRow}
                        onDropRow={handleDropRow}
                        onDragEndRow={handleDragEndRow}
                        onStartEditPos={handleStartEditPos}
                        onChangeEditPos={handleChangeEditPos}
                        onCommitEditPos={handleCommitEditPos}
                        onCancelEditPos={handleCancelEditPos}
                        onRemoveFromPlaylist={handleRemoveRowFromPlaylist}
                      />
                    );
                  })}
                  {bottomPad > 0 && (
                    <tr className="virtual-spacer-row" style={{ height: bottomPad }}>
                      <td colSpan={colSpan} />
                    </tr>
                  )}
                </>
              )}
            </tbody>
          </table>

          {/* Mixed / Video Playlist Videos Section */}
          {isPlaylistView && playlistVideos.length > 0 && activePlaylist && (
            <div style={{ borderTop: '2px solid #94a3b8', background: '#f8fafc' }}>
              <div
                style={{
                  padding: '6px 12px',
                  background: 'linear-gradient(180deg, #e2e8f0 0%, #cbd5e1 100%)',
                  fontWeight: 700,
                  fontSize: 11.5,
                  color: '#1e293b',
                  borderBottom: '1px solid #94a3b8',
                }}
              >
                Movies &amp; TV Episodes in Playlist ({playlistVideos.length})
              </div>
              <table className="rtunes-table">
                <thead>
                  <tr>
                    <th style={{ width: 65 }}>Play</th>
                    <th style={{ width: 75 }}>Type</th>
                    <th>Title</th>
                    <th style={{ width: 160 }}>Show / Year</th>
                    <th style={{ width: 90 }}>Duration</th>
                    <th style={{ width: 70 }}>Remove</th>
                  </tr>
                </thead>
                <tbody>
                  {playlistVideos.map((v) => (
                    <tr
                      key={`plv-${v.id}`}
                      onDoubleClick={async () => {
                        onPlayVideo(v);
                        await invokeRpc('videos:markWatched', v.id, true);
                      }}
                    >
                      <td>
                        <button
                          className="aqua-btn primary"
                          style={{ padding: '1px 7px' }}
                          onClick={async () => {
                            onPlayVideo(v);
                            await invokeRpc('videos:markWatched', v.id, true);
                          }}
                        >
                          Play
                        </button>
                      </td>
                      <td style={{ textTransform: 'uppercase', fontSize: 10.5, fontWeight: 700 }}>
                        {v.type}
                      </td>
                      <td style={{ fontWeight: 600 }}>{v.title}</td>
                      <td>
                        {v.type === 'tv'
                          ? `${v.show_name || ''} ${
                              v.season === 0
                                ? '(Special)'
                                : v.season
                                ? `S${String(v.season).padStart(2, '0')}E${String(v.episode || 1).padStart(2, '0')}`
                                : ''
                            }`
                          : v.year || '—'}
                      </td>
                      <td style={{ fontFamily: 'var(--font-mono)' }}>{formatDuration(v.duration)}</td>
                      <td>
                        <button
                          className="aqua-btn"
                          style={{ padding: '1px 6px', color: '#b91c1c' }}
                          onClick={() => void onRemoveVideoFromPlaylist(activePlaylist.id, v.id)}
                        >
                          ✕
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      );
    }
  )
);
