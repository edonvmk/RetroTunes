import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { RoleRecord } from '../../types';
import {
  POLICY_CARDS,
  PolicyCardDef,
  renderCardIcon,
  summarizeCardPermissions,
} from './types';

interface PolicyCardFlowProps {
  activeRole: RoleRecord;
  selectedCardIdx: number;
  onSelectCard: (idx: number) => void;
  activeCard: PolicyCardDef;
}

export const PolicyCardFlow: React.FC<PolicyCardFlowProps> = ({
  activeRole,
  selectedCardIdx,
  onSelectCard,
  activeCard,
}) => {
  return (
    <div className="coverflow-stage" style={{ height: 215, minHeight: 215, padding: '10px 20px 8px' }}>
      <div className="coverflow-3d-viewport" style={{ height: 145 }}>
        {POLICY_CARDS.map((card, idx) => {
          const offset = idx - selectedCardIdx;
          const absOff = Math.abs(offset);
          const translateX = offset * 135;
          const translateZ = offset === 0 ? 45 : -absOff * 65;
          const rotateY = offset === 0 ? 0 : offset < 0 ? 42 : -42;
          const zIndex = 40 - absOff;
          const summary = summarizeCardPermissions(card.id, activeRole.permissions);
          return (
            <div
              key={card.id}
              className="coverflow-card"
              onClick={() => onSelectCard(idx)}
              style={{
                width: 170,
                height: 126,
                padding: 10,
                flexDirection: 'column',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                background: card.accentGradient,
                transform: `translateX(${translateX}px) translateZ(${translateZ}px) rotateY(${rotateY}deg)`,
                opacity: absOff > 3 ? 0 : 1,
                zIndex,
                transition: 'transform 0.24s ease, opacity 0.24s ease',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
                {renderCardIcon(card.icon)}
                <div style={{ color: '#fff', fontWeight: 700, fontSize: 11.5, textShadow: '0 1px 2px rgba(0,0,0,0.45)' }}>
                  {card.title}
                </div>
              </div>
              <div style={{ width: '100%', fontSize: 9.5, color: 'rgba(255,255,255,0.92)', lineHeight: 1.35 }}>
                {summary.map((line, i) => (
                  <div
                    key={i}
                    style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                  >
                    {line}
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, zIndex: 25 }}>
        <button
          type="button"
          className="aqua-btn"
          disabled={selectedCardIdx <= 0}
          onClick={() => onSelectCard(Math.max(0, selectedCardIdx - 1))}
          style={{ padding: '2px 6px' }}
        >
          <ChevronLeft size={12} />
        </button>
        <div className="coverflow-caption" style={{ marginTop: 0, minWidth: 230 }}>
          <div className="coverflow-caption-title">{activeCard.title}</div>
          <div className="coverflow-caption-artist">{activeCard.subtitle}</div>
        </div>
        <button
          type="button"
          className="aqua-btn"
          disabled={selectedCardIdx >= POLICY_CARDS.length - 1}
          onClick={() => onSelectCard(Math.min(POLICY_CARDS.length - 1, selectedCardIdx + 1))}
          style={{ padding: '2px 6px' }}
        >
          <ChevronRight size={12} />
        </button>
      </div>

      <input
        type="range"
        min={0}
        max={POLICY_CARDS.length - 1}
        value={selectedCardIdx}
        onChange={(e) => onSelectCard(Number(e.target.value))}
        className="aqua-slider coverflow-scrollbar"
      />
    </div>
  );
};
