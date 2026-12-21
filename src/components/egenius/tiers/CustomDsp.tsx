import React from 'react';
import { Play } from 'lucide-react';
import { AquaButton, AquaSelect } from '../../AquaPrimitives';
import type { CustomDspMode } from '../constants';
import type { EGeniusFormulaConfig, EGeniusScriptConfig } from '../../../types';

export interface CustomDspProps {
  dspMode: CustomDspMode;
  formulaCfg: EGeniusFormulaConfig;
  scriptCfg: EGeniusScriptConfig;
  filterInputRef: React.RefObject<HTMLInputElement | null>;
  scoreTextareaRef: React.RefObject<HTMLTextAreaElement | null>;
  scriptTextareaRef: React.RefObject<HTMLTextAreaElement | null>;
  previewLoading: boolean;
  onModeChange: (mode: CustomDspMode) => void;
  onFocusField: (field: 'filter' | 'score' | 'script') => void;
  onRunPreview: () => void;
  onFormulaChange: (updater: (prev: EGeniusFormulaConfig) => EGeniusFormulaConfig) => void;
  onScriptChange: (updater: (prev: EGeniusScriptConfig) => EGeniusScriptConfig) => void;
}

export const CustomDsp: React.FC<CustomDspProps> = ({
  dspMode,
  formulaCfg,
  scriptCfg,
  filterInputRef,
  scoreTextareaRef,
  scriptTextareaRef,
  previewLoading,
  onModeChange,
  onFocusField,
  onRunPreview,
  onFormulaChange,
  onScriptChange,
}) => {
  const handlePreviewShortcut = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      onRunPreview();
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <label
            htmlFor="egenius-dsp-mode"
            style={{ fontSize: 11, fontWeight: 700, color: '#1e293b' }}
          >
            Coding Mode:
          </label>
          <AquaSelect
            id="egenius-dsp-mode"
            style={{ fontSize: 11, padding: '2px 7px', fontWeight: 600 }}
            value={dspMode}
            onChange={(e) => onModeChange(e.target.value as CustomDspMode)}
          >
            <option value="formula">Formula Expression (Filter + Ranking AST)</option>
            <option value="script">Custom DSP Script (Sandboxed JS-like)</option>
          </AquaSelect>
        </div>

        <AquaButton
          type="button"
          variant="primary"
          style={{ padding: '2px 8px', fontSize: 11 }}
          disabled={previewLoading}
          onClick={onRunPreview}
        >
          <Play size={10} /> Refresh Preview
        </AquaButton>
      </div>

      {dspMode === 'formula' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 700, marginBottom: 3 }}>
              Boolean Candidate Filter Expression (optional; press Ctrl+Enter to update preview):
            </label>
            <input
              ref={filterInputRef}
              type="text"
              className="aqua-input"
              style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
              value={formulaCfg.filter || ''}
              onFocus={() => onFocusField('filter')}
              onKeyDown={handlePreviewShortcut}
              onChange={(e) => onFormulaChange((p) => ({ ...p, filter: e.target.value }))}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 700, marginBottom: 3 }}>
              Candidate Ranking Formula Expression:
            </label>
            <textarea
              ref={scoreTextareaRef}
              className="aqua-input"
              rows={5}
              style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: 11.5, resize: 'vertical' }}
              value={formulaCfg.score}
              onFocus={() => onFocusField('score')}
              onKeyDown={handlePreviewShortcut}
              onChange={(e) => onFormulaChange((p) => ({ ...p, score: e.target.value }))}
            />
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
            <label style={{ fontSize: 11, fontWeight: 600 }}>
              Min Artist Gap:{' '}
              <input
                type="number"
                min={0}
                max={25}
                className="aqua-input"
                style={{ width: 56 }}
                value={formulaCfg.minArtistGap ?? 8}
                onChange={(e) =>
                  onFormulaChange((p) => ({
                    ...p,
                    minArtistGap: Math.max(0, Number(e.target.value) || 0),
                  }))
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
                style={{ width: 56 }}
                value={formulaCfg.maxPerAlbum ?? 1}
                onChange={(e) =>
                  onFormulaChange((p) => ({
                    ...p,
                    maxPerAlbum: Math.max(1, Number(e.target.value) || 1),
                  }))
                }
              />
            </label>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <label style={{ fontSize: 11, fontWeight: 700 }}>
            Sandboxed Custom DSP Script (score &le; 0 excludes; press Ctrl+Enter to update preview):
          </label>
          <textarea
            ref={scriptTextareaRef}
            className="aqua-input"
            rows={7}
            style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: 11.5, resize: 'vertical' }}
            value={scriptCfg.code}
            onFocus={() => onFocusField('script')}
            onKeyDown={handlePreviewShortcut}
            onChange={(e) => onScriptChange((p) => ({ ...p, code: e.target.value }))}
          />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 600, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={Boolean(scriptCfg.includeDisliked)}
                onChange={(e) =>
                  onScriptChange((p) => ({ ...p, includeDisliked: e.target.checked }))
                }
              />
              <span>Pass Disliked (<code>user.loved == -1</code>) tracks to script</span>
            </label>
            <div style={{ display: 'flex', gap: 10 }}>
              <label style={{ fontSize: 11, fontWeight: 600 }}>
                Min Gap:{' '}
                <input
                  type="number"
                  min={0}
                  max={25}
                  className="aqua-input"
                  style={{ width: 56 }}
                  value={scriptCfg.minArtistGap ?? 8}
                  onChange={(e) =>
                    onScriptChange((p) => ({
                      ...p,
                      minArtistGap: Math.max(0, Number(e.target.value) || 0),
                    }))
                  }
                />
              </label>
              <label style={{ fontSize: 11, fontWeight: 600 }}>
                Max/Album:{' '}
                <input
                  type="number"
                  min={1}
                  max={10}
                  className="aqua-input"
                  style={{ width: 56 }}
                  value={scriptCfg.maxPerAlbum ?? 1}
                  onChange={(e) =>
                    onScriptChange((p) => ({
                      ...p,
                      maxPerAlbum: Math.max(1, Number(e.target.value) || 1),
                    }))
                  }
                />
              </label>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
