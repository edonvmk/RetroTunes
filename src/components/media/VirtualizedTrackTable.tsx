import React, { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { PlaylistRow, TrackRow, VideoRow } from '../../types';
import { formatDuration, invokeRpc } from '../../bridge';
import { formatGenresDisplay } from '../../utils/genreParser';
import type { TableColumnConfig } from './tableColumns';
import { SonicDnaBadge } from './cells/SonicDnaBadge';
import { EGeniusScoreBadge } from './cells/EGeniusScoreBadge';
import { FeedbackCell } from './cells/FeedbackCell';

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
                        aria-label="Remove from Playlist"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveFromPlaylist(track);
                        }}
                      >
                        <svg width="9" height="9" viewBox="0 0 10 10" aria-hidden="true">
                          <path
                            d="M1.5 1.5 L8.5 8.5 M8.5 1.5 L1.5 8.5"
                            stroke="currentColor"
                            strokeWidth="1.6"
                            strokeLinecap="round"
                            fill="none"
                          />
                        </svg>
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
              return <td key={col.id}>{formatGenresDisplay(track.genre)}</td>;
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
              return (
                <td key={col.id} style={{ textAlign: 'center' }}>
                  <FeedbackCell
                    trackId={track.id}
                    isLovedValue={track.is_loved}
                    highlight={highlight}
                    onRateTrack={onRateTrack}
                  />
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
              return (
                <td key={col.id}>
                  <SonicDnaBadge
                    sonicDna={track.sonic_dna}
                    sonicAnalyzedAt={track.sonic_analyzed_at}
                    sonicFeaturesJson={track.sonic_features_json}
                    highlight={highlight}
                  />
                </td>
              );
            }
            case 'egenius_score': {
              return (
                <td key={col.id}>
                  <EGeniusScoreBadge
                    track={track}
                    highlight={highlight}
                    onExplainTrack={onExplainTrack}
                  />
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
                          ×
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
