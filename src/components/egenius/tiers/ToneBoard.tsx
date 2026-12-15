import React from 'react';
import { Code2 } from 'lucide-react';
import { AquaButton, AquaGroupBox, AquaSelect } from '../../AquaPrimitives';
import type { EGeniusAdvancedConfig } from '../../../types';

export interface ToneBoardProps {
  advCfg: EGeniusAdvancedConfig;
  onChange: (updater: (prev: EGeniusAdvancedConfig) => EGeniusAdvancedConfig) => void;
  onExportToFormula: () => void;
  onExportToScript: () => void;
}

export const ToneBoard: React.FC<ToneBoardProps> = ({
  advCfg,
  onChange,
  onExportToFormula,
  onExportToScript,
}) => {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <AquaGroupBox style={{ padding: 12 }}>
        <div style={{ fontSize: 11.5, fontWeight: 700, marginBottom: 8 }}>
          Multi-Signal Engine Weights &amp; Distance Math
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
          {(
            [
              ['wSonic', 'Sonic'],
              ['wGenre', 'Genre'],
              ['wScene', 'Scene'],
              ['wPopularity', 'Popularity'],
              ['wEra', 'Era'],
              ['wTaste', 'User Taste'],
              ['wVariant', 'Variant'],
              ['alpha', 'Asym Alpha'],
            ] as const
          ).map(([key, label]) => (
            <div key={key}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, fontWeight: 600 }}>
                <span>{label}</span>
                <span style={{ fontFamily: 'var(--font-mono)' }}>{Number(advCfg[key]).toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={advCfg[key]}
                onChange={(e) =>
                  onChange((p) => ({ ...p, [key]: Number(e.target.value) }))
                }
                style={{ width: '100%' }}
              />
            </div>
          ))}
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, 1fr)',
            gap: 8,
            marginTop: 10,
            paddingTop: 10,
            borderTop: '1px solid #e2e8f0',
          }}
        >
          <label style={{ fontSize: 11, fontWeight: 600 }}>
            Genre Metric
            <AquaSelect
              style={{ width: '100%', marginTop: 3 }}
              value={advCfg.genreMode}
              onChange={(e) =>
                onChange((p) => ({
                  ...p,
                  genreMode: e.target.value as 'raw' | 'pmi' | 'asym_cosine',
                }))
              }
            >
              <option value="asym_cosine">Asymmetric Cosine</option>
              <option value="pmi">PMI Co-occurrence</option>
              <option value="raw">Raw Weighted Jaccard</option>
            </AquaSelect>
          </label>
          <label style={{ fontSize: 11, fontWeight: 600 }}>
            Popularity Scaling
            <AquaSelect
              style={{ width: '100%', marginTop: 3 }}
              value={advCfg.popMode}
              onChange={(e) =>
                onChange((p) => ({ ...p, popMode: e.target.value as 'linear' | 'log_ratio' }))
              }
            >
              <option value="log_ratio">Sublinear Log Ratio</option>
              <option value="linear">Relative Linear</option>
            </AquaSelect>
          </label>
          <label style={{ fontSize: 11, fontWeight: 600 }}>
            Vector Normalization
            <AquaSelect
              style={{ width: '100%', marginTop: 3 }}
              value={advCfg.normalization}
              onChange={(e) =>
                onChange((p) => ({
                  ...p,
                  normalization: e.target.value as 'relative' | 'absolute',
                }))
              }
            >
              <option value="relative">Z-Score (Library Relative)</option>
              <option value="absolute">Raw Cosine Vector</option>
            </AquaSelect>
          </label>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, marginTop: 10, alignItems: 'center' }}>
          <label style={{ fontSize: 11, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <input
              type="checkbox"
              checked={advCfg.useCsls}
              onChange={(e) => onChange((p) => ({ ...p, useCsls: e.target.checked }))}
            />
            CSLS Hubness Debiasing
          </label>
          <label style={{ fontSize: 11, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <input
              type="checkbox"
              checked={advCfg.excludeLive}
              onChange={(e) => onChange((p) => ({ ...p, excludeLive: e.target.checked }))}
            />
            Exclude Live Versions
          </label>
          <label style={{ fontSize: 11, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <input
              type="checkbox"
              checked={advCfg.excludeInstrumental}
              onChange={(e) =>
                onChange((p) => ({ ...p, excludeInstrumental: e.target.checked }))
              }
            />
            Exclude Instrumentals
          </label>
          <label style={{ fontSize: 11, fontWeight: 600 }}>
            Min Artist Gap:
            <input
              type="number"
              min={0}
              max={25}
              className="aqua-input"
              style={{ width: 54, marginLeft: 5 }}
              value={advCfg.minArtistGap}
              onChange={(e) =>
                onChange((p) => ({ ...p, minArtistGap: Math.max(0, Number(e.target.value) || 0) }))
              }
            />
          </label>
          <label style={{ fontSize: 11, fontWeight: 600 }}>
            Max/Album:
            <input
              type="number"
              min={1}
              max={10}
              className="aqua-input"
              style={{ width: 54, marginLeft: 5 }}
              value={advCfg.maxPerAlbum}
              onChange={(e) =>
                onChange((p) => ({ ...p, maxPerAlbum: Math.max(1, Number(e.target.value) || 1) }))
              }
            />
          </label>
        </div>
      </AquaGroupBox>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <AquaButton type="button" onClick={onExportToFormula}>
          <Code2 size={11} /> Export to Studio Console &rarr;
        </AquaButton>
        <AquaButton type="button" onClick={onExportToScript}>
          <Code2 size={11} /> Export to Custom DSP &rarr;
        </AquaButton>
      </div>
    </div>
  );
};
