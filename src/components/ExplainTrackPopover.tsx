import React from 'react';
import { X } from 'lucide-react';
import type { TrackExplanation, TrackRow } from '../types';

export interface ExplainPopoverState {
  track: TrackRow;
  x: number;
  y: number;
  loading: boolean;
  explanation: TrackExplanation | null;
  error?: string;
}

export const EGeniusAtomIcon: React.FC<{ selected?: boolean; size?: number }> = ({
  selected = false,
  size = 14,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    style={{ flexShrink: 0 }}
    aria-hidden="true"
  >
    <ellipse
      cx="12"
      cy="12"
      rx="9.5"
      ry="4.2"
      transform="rotate(30 12 12)"
      stroke={selected ? '#ffffff' : '#2563eb'}
      strokeWidth="1.7"
    />
    <ellipse
      cx="12"
      cy="12"
      rx="9.5"
      ry="4.2"
      transform="rotate(-30 12 12)"
      stroke={selected ? '#dbeafe' : '#0284c7'}
      strokeWidth="1.7"
    />
    <ellipse
      cx="12"
      cy="12"
      rx="9.5"
      ry="4.2"
      transform="rotate(90 12 12)"
      stroke={selected ? '#bfdbfe' : '#38bdf8'}
      strokeWidth="1.5"
    />
    <circle cx="12" cy="12" r="2.2" fill={selected ? '#ffffff' : '#1d4ed8'} />
  </svg>
);

export interface ExplainTrackPopoverProps {
  explainPopover: ExplainPopoverState | null;
  onClose: () => void;
}

export const ExplainTrackPopover: React.FC<ExplainTrackPopoverProps> = ({
  explainPopover,
  onClose,
}) => {
  if (!explainPopover) return null;

  return (
    <div
      className="aqua-window"
      onClick={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        top: Math.max(16, Math.min(explainPopover.y, window.innerHeight - 360)),
        left: Math.max(16, Math.min(explainPopover.x, window.innerWidth - 380)),
        width: 360,
        maxWidth: '94vw',
        zIndex: 9995,
      }}
    >
      <div className="aqua-window-titlebar">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <EGeniusAtomIcon size={13} /> Why This Track?
        </span>
        <button
          type="button"
          className="aqua-btn"
          style={{ padding: '1px 6px' }}
          onClick={onClose}
        >
          <X size={12} />
        </button>
      </div>
      <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 11.5 }}>
        <div>
          <div style={{ fontWeight: 700, color: '#0f172a' }}>{explainPopover.track.title}</div>
          <div style={{ fontSize: 11, color: '#475569' }}>
            {explainPopover.track.artist} • {explainPopover.track.album}
          </div>
        </div>

        {explainPopover.loading ? (
          <div style={{ padding: 14, textAlign: 'center', color: '#475569' }}>
            Computing eGenius signal breakdown...
          </div>
        ) : explainPopover.explanation ? (
          <>
            <div style={{ fontSize: 10.5, color: '#334155', background: '#f8fafc', padding: '5px 8px', borderRadius: 4, border: '1px solid #cbd5e1' }}>
              <strong>Seed:</strong> {explainPopover.explanation.seedTrack.title} (
              {explainPopover.explanation.seedTrack.artist})
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span
                style={{
                  fontSize: 10.5,
                  fontWeight: 700,
                  padding: '1px 7px',
                  borderRadius: 9,
                  background: '#dbeafe',
                  color: '#1e40af',
                }}
              >
                Score {explainPopover.explanation.breakdown.compositeScore.toFixed(2)}
              </span>
              <span
                style={{
                  fontSize: 10.5,
                  fontWeight: 700,
                  padding: '1px 7px',
                  borderRadius: 9,
                  background: '#dcfce7',
                  color: '#166534',
                }}
              >
                {explainPopover.explanation.seedTrack.id === explainPopover.explanation.candidateTrack.id
                  ? 'Seed'
                  : explainPopover.explanation.breakdown.hopLevel === 1
                  ? 'Hop 1 Direct'
                  : explainPopover.explanation.breakdown.hopLevel === 2
                  ? 'Hop 2 Bridge'
                  : 'Local Match'}
              </span>
              <span
                style={{
                  fontSize: 10.5,
                  fontWeight: 600,
                  padding: '1px 7px',
                  borderRadius: 9,
                  background: '#e2e8f0',
                  color: '#334155',
                }}
              >
                {explainPopover.explanation.breakdown.variantType}
              </span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {(
                [
                  ['Sonic', explainPopover.explanation.breakdown.contributions.sonic, '#2563eb'],
                  ['Genre', explainPopover.explanation.breakdown.contributions.genre, '#7c3aed'],
                  ['Scene', explainPopover.explanation.breakdown.contributions.scene, '#0284c7'],
                  ['Popularity/Rarity', explainPopover.explanation.breakdown.contributions.popularity, '#d97706'],
                  ['Era', explainPopover.explanation.breakdown.contributions.era, '#0d9488'],
                  ['User Taste', explainPopover.explanation.breakdown.contributions.taste, '#e11d48'],
                ] as const
              ).map(([lbl, rawVal, barColor]) => {
                const pct = Math.max(0, Math.min(100, Math.round((rawVal || 0) * 100)));
                return (
                  <div key={lbl}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, marginBottom: 2 }}>
                      <span style={{ fontWeight: 600, color: '#334155' }}>{lbl}</span>
                      <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, color: '#0f172a' }}>
                        {pct}%
                      </span>
                    </div>
                    <div
                      style={{
                        height: 6,
                        borderRadius: 4,
                        background: '#dce3ee',
                        border: '1px solid #b8c2d1',
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          width: `${pct}%`,
                          height: '100%',
                          background: barColor,
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            {explainPopover.explanation.breakdown.reasons.length > 0 && (
              <ul style={{ margin: '2px 0 0', paddingLeft: 16, fontSize: 10.5, color: '#334155', display: 'flex', flexDirection: 'column', gap: 2 }}>
                {explainPopover.explanation.breakdown.reasons.map((r: string, idx: number) => (
                  <li key={idx}>{r}</li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <div style={{ padding: 10, color: '#b91c1c', fontSize: 11 }}>
            {explainPopover.error || 'No score breakdown available for this track.'}
          </div>
        )}
      </div>
    </div>
  );
};
