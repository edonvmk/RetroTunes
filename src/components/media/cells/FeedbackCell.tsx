import React from 'react';

interface FeedbackCellProps {
  trackId: number;
  isLovedValue: number;
  highlight: boolean;
  onRateTrack: (trackId: number, stars: number | null, loved?: 0 | 1 | -1 | undefined) => void;
}

export const FeedbackCell: React.FC<FeedbackCellProps> = React.memo(
  ({ trackId, isLovedValue, highlight, onRateTrack }) => {
    const isLoved = isLovedValue === 1;
    const isRowDisliked = isLovedValue === -1;

    return (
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
            onRateTrack(trackId, null, isLoved ? 0 : 1);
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
            onRateTrack(trackId, null, isRowDisliked ? 0 : -1);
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
    );
  }
);
