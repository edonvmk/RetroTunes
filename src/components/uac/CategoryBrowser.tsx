import React from 'react';
import { RoleRecord } from '../../types';
import { PermissionFieldRow } from './PermissionFieldRow';
import {
  POLICY_CARDS,
  PermissionFieldDef,
  PermissionKey,
  PolicyCardDef,
} from './types';

interface CategoryBrowserProps {
  mode: 'coverflow-list' | 'columns';
  activeRole: RoleRecord;
  activeCard: PolicyCardDef;
  activeCardFields: PermissionFieldDef[];
  selectedCardIdx: number;
  onSelectCard: (idx: number) => void;
  canManageUac: boolean;
  busy: boolean;
  roleQuotaDraft: string;
  onRoleQuotaDraftChange: (val: string) => void;
  onUpdateRolePermission: (role: RoleRecord, key: PermissionKey, value: number) => Promise<void>;
}

export const CategoryBrowser: React.FC<CategoryBrowserProps> = ({
  mode,
  activeRole,
  activeCard,
  activeCardFields,
  selectedCardIdx,
  onSelectCard,
  canManageUac,
  busy,
  roleQuotaDraft,
  onRoleQuotaDraftChange,
  onUpdateRolePermission,
}) => {
  const renderRows = () =>
    activeCardFields.map((field) => (
      <PermissionFieldRow
        key={field.key}
        field={field}
        currentValue={Number(activeRole.permissions[field.key] ?? 0)}
        locked={activeRole.isSuperAdmin || !canManageUac}
        busy={busy}
        onChangeValue={(val) => void onUpdateRolePermission(activeRole, field.key, val)}
        quotaCfg={{
          draftValue: roleQuotaDraft,
          onDraftChange: onRoleQuotaDraftChange,
          numberDisabled: activeRole.permissions.localCacheTier !== 1,
        }}
      />
    ));

  if (mode === 'coverflow-list') {
    return (
      <div style={{ maxHeight: 225, overflowY: 'auto', background: '#ffffff' }}>
        {renderRows()}
      </div>
    );
  }

  return (
    <div
      className="column-browser"
      style={{
        height: 295,
        minHeight: 295,
        gridTemplateColumns: '220px 1fr',
      }}
    >
      <div className="column-pane">
        <div className="column-pane-header">Permission Category</div>
        <div className="column-pane-list">
          {POLICY_CARDS.map((card, idx) => (
            <div
              key={card.id}
              className={`column-pane-item ${idx === selectedCardIdx ? 'selected' : ''}`}
              onClick={() => onSelectCard(idx)}
            >
              {card.title}
            </div>
          ))}
        </div>
      </div>
      <div className="column-pane" style={{ borderRight: 'none' }}>
        <div className="column-pane-header">{activeCard.title} — Permissions</div>
        <div className="column-pane-list">{renderRows()}</div>
      </div>
    </div>
  );
};
