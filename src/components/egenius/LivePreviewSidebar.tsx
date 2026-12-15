import React from 'react';
import { RefreshCw, Sparkles } from 'lucide-react';
import { AquaButton, AquaSelect } from '../AquaPrimitives';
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
          <AquaSelect
            style={{ width: '100%', fontSize: 10.5, padding: '2px 6px' }}
            value={previewSeedId}
            onChange={(e) => onSelectSeedId(Number(e.target.value))}
          >
            {libraryTracks.slice(0, 60).map((t) => (
              <option key={t.id} value={t.id}>
                Seed: {t.title} — {t.artist}
              </option>
            ))}
          </AquaSelect>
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
