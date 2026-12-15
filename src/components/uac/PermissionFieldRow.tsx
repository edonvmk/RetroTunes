import React from 'react';
import { PermissionFieldDef } from './types';

interface PermissionFieldRowProps {
  field: PermissionFieldDef;
  currentValue: number;
  locked: boolean;
  busy?: boolean;
  onChangeValue: (val: number) => void;
  quotaCfg?: {
    draftValue: string;
    onDraftChange: (v: string) => void;
    numberDisabled?: boolean;
  };
  extraBadge?: React.ReactNode;
}

export const PermissionFieldRow: React.FC<PermissionFieldRowProps> = ({
  field,
  currentValue,
  locked,
  busy = false,
  onChangeValue,
  quotaCfg,
  extraBadge,
}) => {
  const isNumDisabled = locked || Boolean(quotaCfg?.numberDisabled);
  const numValue = quotaCfg?.draftValue ?? String(currentValue);

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        padding: '7px 10px',
        borderBottom: '1px solid #e2e7ef',
        background: '#ffffff',
      }}
    >
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 700, fontSize: 11.5, color: '#1f2937' }}>{field.label}</span>
          {extraBadge}
        </div>
        <div style={{ fontSize: 10.5, color: '#64748b' }}>{field.description}</div>
      </div>

      {field.kind === 'number' ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <input
            type="number"
            min={0}
            step={128}
            disabled={isNumDisabled}
            value={numValue}
            onChange={(e) => quotaCfg?.onDraftChange(e.target.value)}
            onBlur={() => {
              const parsed = Math.max(0, Math.round(Number(numValue) || 0));
              if (parsed !== currentValue) onChangeValue(parsed);
            }}
            style={{
              width: 84,
              padding: '3px 6px',
              fontSize: 11.5,
              borderRadius: 4,
              border: '1px solid #9ba4b2',
              background: isNumDisabled ? '#eef1f5' : '#ffffff',
            }}
          />
          <span style={{ fontSize: 11, color: '#475569' }}>{field.unit || 'MB'}</span>
        </div>
      ) : (
        <div className="segmented-group" style={{ flexShrink: 0 }}>
          {(field.options || []).map((opt) => {
            const isActive = Number(currentValue) === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                disabled={locked || busy}
                onClick={() => onChangeValue(opt.value)}
                className={`segmented-btn ${isActive ? 'active' : ''}`}
                style={{
                  padding: '3px 8px',
                  fontSize: 10.5,
                  opacity: locked ? 0.65 : 1,
                  cursor: locked ? 'not-allowed' : 'pointer',
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
