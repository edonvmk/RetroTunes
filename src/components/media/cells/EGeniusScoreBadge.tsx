import React from 'react';
import type { TrackRow } from '../../../types';

interface EGeniusScoreBadgeProps {
  track: TrackRow;
  highlight: boolean;
  onExplainTrack?: (track: TrackRow, anchorRect: DOMRect) => void;
}

export const EGeniusScoreBadge: React.FC<EGeniusScoreBadgeProps> = React.memo(
  ({ track, highlight, onExplainTrack }) => {
    const scoreVal =
      typeof track.egenius_score === 'number' && Number.isFinite(track.egenius_score)
        ? track.egenius_score
        : null;

    return (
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
    );
  }
);
