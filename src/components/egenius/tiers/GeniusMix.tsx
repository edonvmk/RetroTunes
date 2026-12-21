import React from 'react';
import { Sliders } from 'lucide-react';
import { AquaButton, AquaGroupBox, AquaSelect } from '../../AquaPrimitives';
import {
  ENGINE_SIMPLE_DESC,
  GENIUS_MIX_PRESETS,
  TRACK_COUNT_PRESETS,
  findMatchingMixPreset,
  type GeniusMixPresetId,
} from '../constants';
import type {
  BlissDistanceMetric,
  BlissPathMode,
  EGeniusBasicConfig,
  EGeniusEngine,
  ListenBrainzRadioMode,
} from '../../../types';

export interface GeniusMixProps {
  engine: EGeniusEngine;
  sonicEnabled: boolean;
  blissMode: BlissPathMode;
  blissMetric: BlissDistanceMetric;
  lbRadioMode: ListenBrainzRadioMode;
  basicCfg: EGeniusBasicConfig;
  limit: number;
  mixMode: 'hits' | 'balanced' | 'deep';
  limitSelectRef: React.RefObject<HTMLSelectElement | null>;
  onEngineChange: (engine: EGeniusEngine) => void;
  onBlissModeChange: (mode: BlissPathMode) => void;
  onBlissMetricChange: (metric: BlissDistanceMetric) => void;
  onLbRadioModeChange: (mode: ListenBrainzRadioMode) => void;
  onSelectPreset: (config: EGeniusBasicConfig) => void;
  onLimitChange: (limit: number) => void;
  onMixModeChange: (mode: 'hits' | 'balanced' | 'deep') => void;
  onPromoteToToneBoard: () => void;
}

export const GeniusMix: React.FC<GeniusMixProps> = ({
  engine,
  sonicEnabled,
  blissMode,
  blissMetric,
  lbRadioMode,
  basicCfg,
  limit,
  mixMode,
  limitSelectRef,
  onEngineChange,
  onBlissModeChange,
  onBlissMetricChange,
  onLbRadioModeChange,
  onSelectPreset,
  onLimitChange,
  onMixModeChange,
  onPromoteToToneBoard,
}) => {
  const activePresetId = findMatchingMixPreset(basicCfg);
  const activePreset = GENIUS_MIX_PRESETS.find((p) => p.id === activePresetId) || null;
  const isPresetLimit = (TRACK_COUNT_PRESETS as readonly number[]).includes(limit);

  const handlePresetChange = (value: string) => {
    if (value === 'custom') return;
    const found = GENIUS_MIX_PRESETS.find((p) => p.id === (value as GeniusMixPresetId));
    if (found) {
      onSelectPreset({ ...found.config });
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <AquaGroupBox style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div>
          <div style={{ fontSize: 12.5, fontWeight: 700, color: '#0f172a' }}>
            Quick Mix Setup
          </div>
          <div style={{ fontSize: 11, color: '#475569', marginTop: 2 }}>
            Choose a mix style, engine, track count, and mix depth to generate a playlist effortlessly.
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px 16px' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 11.5, fontWeight: 700, color: '#1e293b' }}>Mix Style</span>
            <AquaSelect
              style={{ width: '100%', fontSize: 11.5, padding: '4px 8px' }}
              value={activePresetId}
              onChange={(e) => handlePresetChange(e.target.value)}
            >
              {activePresetId === 'custom' && (
                <option value="custom">Custom (from Tone Board)</option>
              )}
              {GENIUS_MIX_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label}
                </option>
              ))}
            </AquaSelect>
            <span style={{ fontSize: 10.5, color: '#64748b' }}>
              {activePreset
                ? activePreset.desc
                : 'Using custom slider values saved in Tone Board.'}
            </span>
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 11.5, fontWeight: 700, color: '#1e293b' }}>Engine</span>
            <AquaSelect
              style={{ width: '100%', fontSize: 11.5, padding: '4px 8px' }}
              value={engine}
              onChange={(e) => onEngineChange(e.target.value as EGeniusEngine)}
            >
              <option value="rtunes_hybrid">rTunes Hybrid (Default)</option>
              <option
                value="bliss_acoustic"
                disabled={!sonicEnabled}
                title={sonicEnabled ? undefined : 'Sonic DNA is disabled in Preferences'}
              >
                bliss-rs Pure Acoustic{!sonicEnabled ? ' (Sonic DNA Disabled)' : ''}
              </option>
              <option value="listenbrainz_radio">ListenBrainz Radio</option>
            </AquaSelect>
            <span style={{ fontSize: 10.5, color: '#64748b' }}>
              {ENGINE_SIMPLE_DESC[engine]}
            </span>
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 11.5, fontWeight: 700, color: '#1e293b' }}>Tracks</span>
            <select
              ref={limitSelectRef}
              className="aqua-select"
              style={{ width: '100%', fontSize: 11.5, padding: '4px 8px' }}
              value={limit}
              onChange={(e) => onLimitChange(Number(e.target.value))}
            >
              {!isPresetLimit && (
                <option value={limit}>{limit} tracks (Saved)</option>
              )}
              {TRACK_COUNT_PRESETS.map((n) => (
                <option key={n} value={n}>
                  {n} tracks
                </option>
              ))}
            </select>
            <span style={{ fontSize: 10.5, color: '#64748b' }}>
              Total number of songs to include in the generated mix.
            </span>
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 11.5, fontWeight: 700, color: '#1e293b' }}>Mix Depth</span>
            <AquaSelect
              style={{ width: '100%', fontSize: 11.5, padding: '4px 8px' }}
              value={mixMode}
              onChange={(e) => onMixModeChange(e.target.value as 'hits' | 'balanced' | 'deep')}
            >
              <option value="hits">Hits (Popular favorites)</option>
              <option value="balanced">Balanced (Hits &amp; deep cuts)</option>
              <option value="deep">Deep Cuts (Hidden gems)</option>
            </AquaSelect>
            <span style={{ fontSize: 10.5, color: '#64748b' }}>
              Controls how familiar or adventurous the song selection feels.
            </span>
          </label>
        </div>

        {engine === 'bliss_acoustic' && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: '10px 16px',
              paddingTop: 12,
              borderTop: '1px solid #cbd5e1',
            }}
          >
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11.5, fontWeight: 700, color: '#1e293b' }}>Sequencing Style</span>
              <AquaSelect
                style={{ width: '100%', fontSize: 11.5, padding: '4px 8px' }}
                value={blissMode}
                onChange={(e) => onBlissModeChange(e.target.value as BlissPathMode)}
              >
                <option value="seed_anchored">Stay Close to Seed Track</option>
                <option value="chained_path">Flow Song-to-Song (Chained DJ Path)</option>
              </AquaSelect>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11.5, fontWeight: 700, color: '#1e293b' }}>Matching Style</span>
              <AquaSelect
                style={{ width: '100%', fontSize: 11.5, padding: '4px 8px' }}
                value={blissMetric}
                onChange={(e) => onBlissMetricChange(e.target.value as BlissDistanceMetric)}
              >
                <option value="cosine">Timbre &amp; Feel (Cosine)</option>
                <option value="euclidean">Close Acoustic Match (Euclidean)</option>
              </AquaSelect>
            </label>
          </div>
        )}

        {engine === 'listenbrainz_radio' && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: '10px 16px',
              paddingTop: 12,
              borderTop: '1px solid #cbd5e1',
            }}
          >
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11.5, fontWeight: 700, color: '#1e293b' }}>Discovery Breadth</span>
              <AquaSelect
                style={{ width: '100%', fontSize: 11.5, padding: '4px 8px' }}
                value={lbRadioMode}
                onChange={(e) => onLbRadioModeChange(e.target.value as ListenBrainzRadioMode)}
              >
                <option value="easy">Easy (Closest artists)</option>
                <option value="medium">Medium (Balanced discovery)</option>
                <option value="hard">Hard (Adventurous &amp; exploratory)</option>
              </AquaSelect>
            </label>
          </div>
        )}
      </AquaGroupBox>

      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <AquaButton type="button" onClick={onPromoteToToneBoard}>
          <Sliders size={11} /> Customize in Tone Board &rarr;
        </AquaButton>
      </div>
    </div>
  );
};
