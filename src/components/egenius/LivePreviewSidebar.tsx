import React, { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Search, Sparkles, X } from 'lucide-react';
import { AquaButton } from '../AquaPrimitives';
import type { EGeniusPreviewResult, TrackRow } from '../../types';

export interface LivePreviewSidebarProps {
  seedTrack?: TrackRow | null;
  libraryTracks?: TrackRow[];
  previewSeedId?: number;
  previewSeedTrack: TrackRow | null;
  previewLoading: boolean;
  previewError: string | null;
  previewData: EGeniusPreviewResult | null;
  previewScoreMap: Map<number, number>;
  previewReasonMap: Map<number, string>;
  rankDeltas: Map<number, number | 'NEW'>;
  onRefreshPreview: () => void;
  onSelectSeedId: (id: number) => void;
}

export const LivePreviewSidebar: React.FC<LivePreviewSidebarProps> = ({
  seedTrack,
  libraryTracks,
  previewSeedId,
  previewSeedTrack,
  previewLoading,
  previewError,
  previewData,
  previewScoreMap,
  previewReasonMap,
  rankDeltas,
  onRefreshPreview,
  onSelectSeedId,
}) => {
  const [seedQuery, setSeedQuery] = useState<string>(
    previewSeedTrack ? `${previewSeedTrack.title} — ${previewSeedTrack.artist}` : ''
  );
  const [seedMenuOpen, setSeedMenuOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState<number>(-1);
  const seedBoxRef = useRef<HTMLDivElement | null>(null);
  const seedInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!seedMenuOpen) {
      setSeedQuery(previewSeedTrack ? `${previewSeedTrack.title} — ${previewSeedTrack.artist}` : '');
    }
  }, [previewSeedTrack?.id, seedMenuOpen]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (seedBoxRef.current && !seedBoxRef.current.contains(e.target as Node)) {
        setSeedMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const { seedMatches, hasMoreSeedMatches } = useMemo(() => {
    if (!libraryTracks || libraryTracks.length === 0) {
      return { seedMatches: [] as TrackRow[], hasMoreSeedMatches: false };
    }
    const q = seedQuery.trim().toLowerCase();
    const activeLabel = previewSeedTrack
      ? `${previewSeedTrack.title} — ${previewSeedTrack.artist}`.toLowerCase()
      : '';
    if (!q || q === activeLabel) {
      return {
        seedMatches: libraryTracks.slice(0, 25),
        hasMoreSeedMatches: libraryTracks.length > 25,
      };
    }
    const out: TrackRow[] = [];
    let hasMore = false;
    for (let i = 0; i < libraryTracks.length; i++) {
      const t = libraryTracks[i];
      if (
        (t.title && t.title.toLowerCase().includes(q)) ||
        (t.artist && t.artist.toLowerCase().includes(q)) ||
        (t.album && t.album.toLowerCase().includes(q))
      ) {
        if (out.length < 25) {
          out.push(t);
        } else {
          hasMore = true;
          break;
        }
      }
    }
    return { seedMatches: out, hasMoreSeedMatches: hasMore };
  }, [libraryTracks, seedQuery, previewSeedTrack]);

  useEffect(() => {
    setHighlightedIdx(seedMenuOpen && seedMatches.length > 0 ? 0 : -1);
  }, [seedMenuOpen, seedQuery, seedMatches.length]);

  const commitSeedTrack = (t: TrackRow) => {
    onSelectSeedId(t.id);
    setSeedQuery(`${t.title} — ${t.artist}`);
    setSeedMenuOpen(false);
    setHighlightedIdx(-1);
  };

  return (
    <div
      style={{
        width: 315,
        flexShrink: 0,
        background: '#eef2f7',
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
      }}
    >
      <div
        style={{
          padding: '9px 12px',
          borderBottom: '1px solid #c2cad6',
          background: 'linear-gradient(180deg, #e7ecf3 0%, #d8e0eb 100%)',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 11.5, fontWeight: 700, color: '#1e293b', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Sparkles size={12} color="#1d4ed8" /> Genius Preview (Top 20)
          </span>
          <AquaButton
            type="button"
            style={{ padding: '1px 7px', fontSize: 10.5 }}
            disabled={previewLoading || !previewSeedTrack}
            onClick={onRefreshPreview}
            title="Recompute live preview"
          >
            <RefreshCw size={10} /> Refresh
          </AquaButton>
        </div>
        {!seedTrack && libraryTracks && libraryTracks.length > 0 ? (
          <div ref={seedBoxRef} style={{ position: 'relative' }}>
            <Search
              size={11}
              color="#64748b"
              style={{ position: 'absolute', left: 7, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }}
            />
            <input
              ref={seedInputRef}
              type="text"
              className="aqua-input"
              role="combobox"
              aria-expanded={seedMenuOpen}
              aria-autocomplete="list"
              style={{ width: '100%', fontSize: 10.5, padding: '3px 22px 3px 22px' }}
              placeholder="Search seed track..."
              value={seedQuery}
              onFocus={(e) => {
                e.currentTarget.select();
                setSeedMenuOpen(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setSeedMenuOpen(false);
                  setHighlightedIdx(-1);
                  setSeedQuery(
                    previewSeedTrack ? `${previewSeedTrack.title} — ${previewSeedTrack.artist}` : ''
                  );
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  if (!seedMenuOpen) {
                    setSeedMenuOpen(true);
                    setHighlightedIdx(seedMatches.length > 0 ? 0 : -1);
                  } else if (seedMatches.length > 0) {
                    setHighlightedIdx((prev) => (prev + 1) % seedMatches.length);
                  }
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  if (seedMatches.length > 0) {
                    setSeedMenuOpen(true);
                    setHighlightedIdx((prev) => (prev <= 0 ? seedMatches.length - 1 : prev - 1));
                  }
                } else if (e.key === 'Enter' && seedMenuOpen && seedMatches.length > 0) {
                  e.preventDefault();
                  const chosen = seedMatches[Math.max(0, highlightedIdx)] ?? seedMatches[0];
                  commitSeedTrack(chosen);
                }
              }}
              onChange={(e) => {
                setSeedQuery(e.target.value);
                setSeedMenuOpen(true);
              }}
            />
            {seedQuery && (
              <button
                type="button"
                title="Clear search"
                aria-label="Clear search"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setSeedQuery('');
                  setSeedMenuOpen(true);
                  setHighlightedIdx(0);
                  seedInputRef.current?.focus();
                }}
                style={{
                  position: 'absolute',
                  right: 5,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  border: 'none',
                  background: 'transparent',
                  padding: 0,
                  cursor: 'pointer',
                  color: '#64748b',
                  display: 'flex',
                }}
              >
                <X size={11} />
              </button>
            )}
            {seedMenuOpen && (
              <div
                role="listbox"
                style={{
                  position: 'absolute',
                  left: 0,
                  right: 0,
                  top: 'calc(100% + 2px)',
                  zIndex: 40,
                  maxHeight: 220,
                  overflowY: 'auto',
                  background: '#ffffff',
                  border: '1px solid #94a3b8',
                  borderRadius: 5,
                  boxShadow: '0 6px 18px rgba(15, 23, 42, 0.18)',
                }}
              >
                {seedMatches.length === 0 ? (
                  <div style={{ padding: '8px 10px', fontSize: 10.5, color: '#64748b', fontStyle: 'italic' }}>
                    No matching tracks found.
                  </div>
                ) : (
                  <>
                    {seedMatches.map((t, idx) => {
                      const isSelected = t.id === previewSeedId;
                      const isHighlighted = idx === highlightedIdx;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onMouseDown={(e) => e.preventDefault()}
                          onMouseEnter={() => setHighlightedIdx(idx)}
                          onClick={() => commitSeedTrack(t)}
                          style={{
                            display: 'block',
                            width: '100%',
                            textAlign: 'left',
                            border: 'none',
                            borderBottom: '1px solid #eef2f7',
                            background: isHighlighted
                              ? '#2f72d5'
                              : isSelected
                              ? '#dbeafe'
                              : 'transparent',
                            color: isHighlighted ? '#ffffff' : isSelected ? '#1e3a8a' : '#0f172a',
                            padding: '5px 8px',
                            cursor: 'pointer',
                            fontSize: 10.5,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          <strong>{t.title}</strong>{' '}
                          <span style={{ color: isHighlighted ? 'rgba(255,255,255,0.82)' : '#64748b' }}>
                            — {t.artist}
                          </span>
                        </button>
                      );
                    })}
                    {hasMoreSeedMatches && (
                      <div
                        style={{
                          padding: '4px 8px',
                          fontSize: 10,
                          color: '#64748b',
                          background: '#f8fafc',
                          fontStyle: 'italic',
                        }}
                      >
                        Showing first 25 — keep typing to narrow.
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        ) : previewSeedTrack ? (
          <div
            style={{
              fontSize: 10.5,
              color: '#475569',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            Seed: <strong>{previewSeedTrack.title}</strong> ({previewSeedTrack.artist})
          </div>
        ) : null}
      </div>

      {previewError && (
        <div
          style={{
            margin: '8px 10px 0',
            padding: '6px 8px',
            borderRadius: 5,
            background: '#fef2f2',
            border: '1px solid #fca5a5',
            color: '#991b1b',
            fontSize: 10.5,
            fontFamily: 'var(--font-mono)',
          }}
        >
          {previewError}
        </div>
      )}

      <div style={{ flex: 1, overflowY: 'auto', padding: '6px 8px' }}>
        {!previewSeedTrack ? (
          <div style={{ padding: 12, fontSize: 11, color: '#64748b', fontStyle: 'italic' }}>
            Select a seed track to preview engine matches.
          </div>
        ) : previewLoading && !previewData ? (
          <div style={{ padding: 12, fontSize: 11, color: '#475569' }}>
            Auditioning top candidates...
          </div>
        ) : previewData && previewData.tracks.length === 0 ? (
          <div style={{ padding: 12, fontSize: 11, color: '#64748b' }}>
            No candidates matched current filter/engine rules.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {(previewData?.tracks || []).map((tr, idx) => {
              const isSeed = tr.id === previewSeedTrack.id;
              const score = isSeed ? 1.0 : previewScoreMap.get(tr.id);
              const delta = rankDeltas.get(tr.id);
              const reasonText = isSeed
                ? 'Seed track'
                : previewReasonMap.get(tr.id) || tr.genre || '';
              return (
                <div
                  key={tr.id}
                  title={reasonText}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '5px 7px',
                    borderRadius: 5,
                    background: idx % 2 === 0 ? '#ffffff' : '#edf3fe',
                    border: isSeed ? '1px solid #60a5fa' : '1px solid #dbe2ec',
                  }}
                >
                  <span
                    style={{
                      width: 18,
                      fontSize: 10,
                      fontFamily: 'var(--font-mono)',
                      color: '#64748b',
                      textAlign: 'right',
                      flexShrink: 0,
                    }}
                  >
                    {idx + 1}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        color: '#0f172a',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {tr.title}
                    </div>
                    <div
                      style={{
                        fontSize: 10,
                        color: '#475569',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {tr.artist}
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2, flexShrink: 0 }}>
                    <span
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontSize: 10,
                        fontWeight: 700,
                        color: '#1e40af',
                        background: '#dbeafe',
                        padding: '0 5px',
                        borderRadius: 8,
                      }}
                    >
                      {score != null ? score.toFixed(2) : '—'}
                    </span>
                    {delta !== undefined && delta !== 0 && (
                      <span
                        style={{
                          fontSize: 9,
                          fontWeight: 700,
                          padding: '0 4px',
                          borderRadius: 6,
                          background:
                            delta === 'NEW'
                              ? '#fef3c7'
                              : delta > 0
                              ? '#dcfce7'
                              : '#fee2e2',
                          color:
                            delta === 'NEW'
                              ? '#92400e'
                              : delta > 0
                              ? '#166534'
                              : '#991b1b',
                        }}
                      >
                        {delta === 'NEW' ? 'NEW' : delta > 0 ? `▲ +${delta}` : `▼ ${delta}`}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {previewData && (
        <div
          style={{
            padding: '5px 10px',
            borderTop: '1px solid #cbd2dd',
            fontSize: 10,
            color: '#475569',
            display: 'flex',
            justifyContent: 'space-between',
          }}
        >
          <span>{previewLoading ? 'Updating...' : `${previewData.tracks.length} preview tracks`}</span>
          <span>{previewData.elapsedMs}ms</span>
        </div>
      )}
    </div>
  );
};
