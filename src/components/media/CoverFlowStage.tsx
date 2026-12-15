import React, { useEffect, useRef, useState } from 'react';
import { Disc } from 'lucide-react';
import type { TrackRow } from '../../types';

export interface DistinctAlbumItem {
  album: string;
  artist: string;
  year: number | null;
  coverArtPath: string | null;
  tracks: TrackRow[];
}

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
