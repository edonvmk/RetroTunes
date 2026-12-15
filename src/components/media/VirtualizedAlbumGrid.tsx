import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Disc } from 'lucide-react';
import type { TrackRow } from '../../types';
import type { DistinctAlbumItem } from './CoverFlowStage';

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
