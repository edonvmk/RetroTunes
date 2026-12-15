import React from 'react';
import type { EGeniusFormulaConfig } from '../../../types';

export interface StudioConsoleProps {
  formulaCfg: EGeniusFormulaConfig;
  filterInputRef: React.RefObject<HTMLInputElement | null>;
  scoreTextareaRef: React.RefObject<HTMLTextAreaElement | null>;
  onFocusField: (field: 'filter' | 'score') => void;
  onChange: (updater: (prev: EGeniusFormulaConfig) => EGeniusFormulaConfig) => void;
}

export const StudioConsole: React.FC<StudioConsoleProps> = ({
  formulaCfg,
  filterInputRef,
  scoreTextareaRef,
  onFocusField,
  onChange,
}) => {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div>
        <label style={{ display: 'block', fontSize: 11, fontWeight: 700, marginBottom: 3 }}>
          Boolean Candidate Filter Expression (optional):
        </label>
        <input
          ref={filterInputRef}
          type="text"
          className="aqua-input"
          style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
          value={formulaCfg.filter || ''}
          onFocus={() => onFocusField('filter')}
          onChange={(e) => onChange((p) => ({ ...p, filter: e.target.value }))}
        />
      </div>
      <div>
        <label style={{ display: 'block', fontSize: 11, fontWeight: 700, marginBottom: 3 }}>
          Candidate Ranking Formula Expression:
        </label>
        <textarea
          ref={scoreTextareaRef}
          className="aqua-input"
          rows={4}
          style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: 11.5, resize: 'vertical' }}
          value={formulaCfg.score}
          onFocus={() => onFocusField('score')}
          onChange={(e) => onChange((p) => ({ ...p, score: e.target.value }))}
        />
      </div>
      <div style={{ display: 'flex', gap: 14 }}>
        <label style={{ fontSize: 11, fontWeight: 600 }}>
          Min Artist Gap:{' '}
          <input
            type="number"
            min={0}
            max={25}
            className="aqua-input"
            style={{ width: 58 }}
            value={formulaCfg.minArtistGap ?? 8}
            onChange={(e) =>
              onChange((p) => ({ ...p, minArtistGap: Number(e.target.value) || 0 }))
            }
          />
        </label>
        <label style={{ fontSize: 11, fontWeight: 600 }}>
          Max Per Album:{' '}
          <input
            type="number"
            min={1}
            max={10}
            className="aqua-input"
            style={{ width: 58 }}
            value={formulaCfg.maxPerAlbum ?? 1}
            onChange={(e) =>
              onChange((p) => ({
                ...p,
                maxPerAlbum: Math.max(1, Number(e.target.value) || 1),
              }))
            }
          />
        </label>
      </div>
    </div>
  );
};
