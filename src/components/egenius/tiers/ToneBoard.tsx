import React from 'react';
import { Sliders } from 'lucide-react';
import { AquaButton, AquaGroupBox } from '../../AquaPrimitives';
import type { EGeniusBasicConfig, EGeniusEngine } from '../../../types';

export interface ToneBoardProps {
  engine: EGeniusEngine;
  basicCfg: EGeniusBasicConfig;
  onChange: (updater: (prev: EGeniusBasicConfig) => EGeniusBasicConfig) => void;
  onPromoteToStudioConsole: () => void;
}

export const ToneBoard: React.FC<ToneBoardProps> = ({
  engine,
  basicCfg,
  onChange,
  onPromoteToStudioConsole,
}) => {
  const sliders =
    engine === 'bliss_acoustic'
      ? ([
          ['sonicSimilarity', '8D Acoustic Similarity (bliss-rs)', 'Energy, tempo, timbre, grit & brightness'],
          ['genreCohesion', 'Genre Guardrail', 'Prevents extreme genre whiplash during acoustic walks'],
          ['eraProximity', 'Era Proximity', 'Release year closeness to seed'],
          ['personalTaste', 'Personal Taste Affinity', 'Owned ♥ / ⊘ & user rating resonance'],
        ] as const)
      : engine === 'listenbrainz_radio'
      ? ([
          ['sceneDiscovery', 'LB Radio Similarity Weight', 'Adheres closely to /1/lb-radio/ community scores'],
          ['genreCohesion', 'Subgenre Cohesion', 'Tightens Asymmetric Cosine tag intersection'],
          ['popularityBias', 'Mainstream vs Deep Cuts', 'Balances top plays vs deeper album cuts'],
          ['sonicSimilarity', 'Sonic DNA Tiebreaker', 'Orders Radio hits using local acoustic vectors'],
          ['personalTaste', 'Personal Taste Affinity', 'Boosts owned ♥ & highly rated artists'],
        ] as const)
      : ([
          ['sonicSimilarity', 'Sonic Similarity', '8D bliss-rs acoustic match & BPM coherence'],
          ['genreCohesion', 'Genre Matrix', 'Subgenre Asymmetric Cosine adjacency tightness'],
          ['sceneDiscovery', 'Scene / Artist Graph', 'ListenBrainz & MusicBrainz Hop-1/Hop-2 bridges'],
          ['popularityBias', 'Deep-Cut Rarity Bias', 'Higher values boost popular tracks; lower favors rarities'],
          ['eraProximity', 'Era Proximity', 'Release-year closeness to the seed track'],
          ['personalTaste', 'Personal Taste', 'User ♥ / ⊘ feedback, ratings & replay history'],
        ] as const);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <AquaGroupBox
        style={{ padding: 12, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px 16px' }}
      >
        {sliders.map(([key, label, hint]) => (
          <div key={key} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 11.5, fontWeight: 700, color: '#1e293b' }}>{label}</span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, fontWeight: 700, color: '#1d4ed8' }}>
                {basicCfg[key]}%
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={basicCfg[key]}
              onChange={(e) =>
                onChange((prev) => ({ ...prev, [key]: Number(e.target.value) }))
              }
            />
            <span style={{ fontSize: 10, color: '#64748b' }}>{hint}</span>
          </div>
        ))}
      </AquaGroupBox>
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <AquaButton type="button" onClick={onPromoteToStudioConsole}>
          <Sliders size={11} /> Promote to Studio Console &rarr;
        </AquaButton>
      </div>
    </div>
  );
};
