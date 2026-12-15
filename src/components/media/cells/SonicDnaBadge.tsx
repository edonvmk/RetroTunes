import React from 'react';

const SONIC_TRAIT_NAMES = [
  'Energy',
  'Tempo',
  'Grit',
  'Brightness',
  'Low-End',
  'Dynamics',
  'Harmony',
  'Rhythm',
] as const;

function decodeSonicDnaTooltip(dna?: string, featuresJson?: string): string {
  const clean = (dna || '').trim().toUpperCase();
  if (clean.length !== 8) {
    return 'Sonic DNA pending analysis (rtunes-sonic)';
  }
  let bpmStr = '';
  let lufsStr = '';
  if (featuresJson) {
    try {
      const parsed = JSON.parse(featuresJson) as { bpm?: number; lufs?: number };
      if (Number.isFinite(parsed.bpm)) bpmStr = ` • ${Math.round(Number(parsed.bpm))} BPM`;
      if (Number.isFinite(parsed.lufs)) lufsStr = ` • ${Number(parsed.lufs).toFixed(1)} LUFS`;
    } catch {
      // ignore
    }
  }
  const traits = SONIC_TRAIT_NAMES.map((name, idx) => {
    const nib = parseInt(clean[idx], 16);
    const pct = Number.isFinite(nib) ? Math.round((nib / 15) * 100) : 50;
    return `${name}: ${pct}% (${clean[idx]})`;
  });
  return `Sonic DNA ${clean}${bpmStr}${lufsStr}\n${traits.join(' · ')}`;
}

interface SonicDnaBadgeProps {
  sonicDna?: string | null;
  sonicAnalyzedAt?: string | number | null;
  sonicFeaturesJson?: string | null;
  highlight: boolean;
}

export const SonicDnaBadge: React.FC<SonicDnaBadgeProps> = React.memo(
  ({ sonicDna, sonicAnalyzedAt, sonicFeaturesJson, highlight }) => {
    const dna = (sonicDna || '').trim().toUpperCase();
    const hasDna = dna.length === 8 && Boolean(sonicAnalyzedAt);

    if (!hasDna) {
      return (
        <span
          title="Sonic DNA pending bliss-rs (rtunes-sonic) analysis"
          style={{
            fontSize: 10,
            fontStyle: 'italic',
            color: highlight ? '#cbd5e1' : '#94a3b8',
          }}
        >
          Pending
        </span>
      );
    }

    return (
      <span
        title={decodeSonicDnaTooltip(dna, sonicFeaturesJson || undefined)}
        style={{
          fontFamily: 'var(--font-mono)',
          fontSize: 10,
          fontWeight: 700,
          letterSpacing: 0.4,
          padding: '1px 5px',
          borderRadius: 4,
          background: highlight ? 'rgba(255,255,255,0.22)' : '#e2e8f0',
          color: highlight ? '#ffffff' : '#1e293b',
          border: highlight ? '1px solid rgba(255,255,255,0.35)' : '1px solid #cbd5e1',
        }}
      >
        {dna}
      </span>
    );
  }
);
