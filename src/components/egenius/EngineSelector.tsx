import React from 'react';
import { AquaGroupBox, AquaSelect } from '../AquaPrimitives';
import type {
  BlissDistanceMetric,
  BlissPathMode,
  EGeniusEngine,
  ListenBrainzRadioMode,
} from '../../types';
import { ENGINE_META } from './constants';

export interface EngineSelectorProps {
  engine: EGeniusEngine;
  sonicEnabled: boolean;
  onEngineChange: (engine: EGeniusEngine) => void;
}

export const EngineSelector: React.FC<EngineSelectorProps> = ({
  engine,
  sonicEnabled,
  onEngineChange,
}) => {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <span style={{ fontSize: 11, fontWeight: 700, color: '#334155' }}>Engine:</span>
      <AquaSelect
        style={{ fontSize: 11.5, padding: '3px 8px', fontWeight: 600 }}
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
    </div>
  );
};

export interface EngineOptionsBannerProps {
  engine: EGeniusEngine;
  blissMode: BlissPathMode;
  blissMetric: BlissDistanceMetric;
  lbRadioMode: ListenBrainzRadioMode;
  onBlissModeChange: (mode: BlissPathMode) => void;
  onBlissMetricChange: (metric: BlissDistanceMetric) => void;
  onLbRadioModeChange: (mode: ListenBrainzRadioMode) => void;
}

export const EngineOptionsBanner: React.FC<EngineOptionsBannerProps> = ({
  engine,
  blissMode,
  blissMetric,
  lbRadioMode,
  onBlissModeChange,
  onBlissMetricChange,
  onLbRadioModeChange,
}) => {
  return (
    <AquaGroupBox
      style={{
        marginBottom: 10,
        padding: '8px 12px',
        background: '#ffffff',
        borderColor: '#cbd5e1',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#0f172a' }}>
            {ENGINE_META[engine].name}
          </div>
          <div style={{ fontSize: 11, color: '#475569' }}>{ENGINE_META[engine].desc}</div>
        </div>
        {engine === 'bliss_acoustic' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <label style={{ fontSize: 11, fontWeight: 600 }}>
              Path:
              <AquaSelect
                style={{ marginLeft: 5, fontSize: 11, padding: '2px 6px' }}
                value={blissMode}
                onChange={(e) => onBlissModeChange(e.target.value as BlissPathMode)}
              >
                <option value="seed_anchored">Seed-Anchored</option>
                <option value="chained_path">Chained DJ Path (A→B→C)</option>
              </AquaSelect>
            </label>
            <label style={{ fontSize: 11, fontWeight: 600 }}>
              Metric:
              <AquaSelect
                style={{ marginLeft: 5, fontSize: 11, padding: '2px 6px' }}
                value={blissMetric}
                onChange={(e) => onBlissMetricChange(e.target.value as BlissDistanceMetric)}
              >
                <option value="cosine">Cosine (Timbre/CSLS)</option>
                <option value="euclidean">Euclidean 8D</option>
              </AquaSelect>
            </label>
          </div>
        )}
        {engine === 'listenbrainz_radio' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 11, fontWeight: 600 }}>LB Discovery Mode:</span>
            <div className="segmented-group">
              {(['easy', 'medium', 'hard'] as ListenBrainzRadioMode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`segmented-btn ${lbRadioMode === m ? 'active' : ''}`}
                  onClick={() => onLbRadioModeChange(m)}
                  style={{ textTransform: 'capitalize' }}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </AquaGroupBox>
  );
};
