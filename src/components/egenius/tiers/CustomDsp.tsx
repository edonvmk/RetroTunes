import React from 'react';
import { Play } from 'lucide-react';
import { AquaButton } from '../../AquaPrimitives';
import type { EGeniusScriptConfig } from '../../../types';

export interface CustomDspProps {
  scriptCfg: EGeniusScriptConfig;
  scriptTextareaRef: React.RefObject<HTMLTextAreaElement | null>;
  previewLoading: boolean;
  onFocusField: () => void;
  onRunPreview: () => void;
  onChange: (updater: (prev: EGeniusScriptConfig) => EGeniusScriptConfig) => void;
}

export const CustomDsp: React.FC<CustomDspProps> = ({
  scriptCfg,
  scriptTextareaRef,
  previewLoading,
  onFocusField,
  onRunPreview,
  onChange,
}) => {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <label style={{ fontSize: 11, fontWeight: 700 }}>
          Sandboxed Custom DSP Script (score &le; 0 excludes; press Ctrl+Enter to update preview):
        </label>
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
      <textarea
        ref={scriptTextareaRef}
        className="aqua-input"
        rows={7}
        style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: 11.5, resize: 'vertical' }}
        value={scriptCfg.code}
        onFocus={onFocusField}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            onRunPreview();
          }
        }}
        onChange={(e) => onChange((p) => ({ ...p, code: e.target.value }))}
      />
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 600, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={Boolean(scriptCfg.includeDisliked)}
            onChange={(e) =>
              onChange((p) => ({ ...p, includeDisliked: e.target.checked }))
            }
          />
          <span>Pass Disliked (`user.loved == -1`) tracks to script</span>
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
                onChange((p) => ({ ...p, minArtistGap: Number(e.target.value) || 0 }))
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
                onChange((p) => ({
                  ...p,
                  maxPerAlbum: Math.max(1, Number(e.target.value) || 1),
                }))
              }
            />
          </label>
        </div>
      </div>
    </div>
  );
};
