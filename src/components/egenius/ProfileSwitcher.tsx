import React from 'react';
import { Plus, Save, Trash2 } from 'lucide-react';
import { AquaButton } from '../AquaPrimitives';
import type { EGeniusProfileRecord } from '../../types';

export interface ProfileSwitcherProps {
  builtInProfiles: EGeniusProfileRecord[];
  userProfiles: EGeniusProfileRecord[];
  selectedProfileId?: number;
  selectedProfile: EGeniusProfileRecord | null;
  canApply: boolean;
  busy: boolean;
  onSelectProfile: (profile: EGeniusProfileRecord) => void;
  onNewProfile: () => void;
  onSaveProfile: () => void;
  onToggleSaveAs: () => void;
  onSetDefault: () => void;
  onDeleteProfile: () => void;
}

export const ProfileSwitcher: React.FC<ProfileSwitcherProps> = ({
  builtInProfiles,
  userProfiles,
  selectedProfileId,
  selectedProfile,
  canApply,
  busy,
  onSelectProfile,
  onNewProfile,
  onSaveProfile,
  onToggleSaveAs,
  onSetDefault,
  onDeleteProfile,
}) => {
  return (
    <div
      style={{
        width: 220,
        flexShrink: 0,
        background: 'linear-gradient(180deg, #dde3eb 0%, #cdd5e0 100%)',
        borderRight: '1px solid #9da6b4',
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
      }}
    >
      <div style={{ flex: 1, overflowY: 'auto', padding: '10px 0' }}>
        <div className="source-section-title" style={{ paddingLeft: 12 }}>
          BUILT-IN PRESETS
        </div>
        {builtInProfiles.map((prof) => {
          const active = selectedProfileId === prof.id;
          return (
            <div
              key={prof.id}
              className={`source-item ${active ? 'selected' : ''}`}
              style={{ paddingLeft: 14 }}
              onClick={() => onSelectProfile(prof)}
              title={prof.description}
            >
              <div className="source-item-left">
                <span className="source-item-label">{prof.name}</span>
              </div>
              <span className="source-badge" style={{ textTransform: 'uppercase', fontSize: 9 }}>
                {prof.tier}
              </span>
            </div>
          );
        })}

        <div
          className="source-section-title"
          style={{
            paddingLeft: 12,
            marginTop: 12,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            paddingRight: 10,
          }}
        >
          <span>MY PROFILES</span>
          <AquaButton
            type="button"
            style={{ padding: '1px 6px', fontSize: 10 }}
            onClick={onNewProfile}
          >
            <Plus size={10} /> New
          </AquaButton>
        </div>
        {userProfiles.length === 0 ? (
          <div style={{ padding: '6px 14px', fontSize: 11, color: '#475569', fontStyle: 'italic' }}>
            No saved personal profiles.
          </div>
        ) : (
          userProfiles.map((prof) => {
            const active = selectedProfileId === prof.id;
            return (
              <div
                key={prof.id}
                className={`source-item ${active ? 'selected' : ''}`}
                style={{ paddingLeft: 14 }}
                onClick={() => onSelectProfile(prof)}
                title={prof.description}
              >
                <div className="source-item-left">
                  <span className="source-item-label">{prof.name}</span>
                </div>
                <div style={{ display: 'flex', gap: 3, alignItems: 'center' }}>
                  {prof.isDefault && (
                    <span
                      className="source-badge"
                      style={{
                        fontSize: 9,
                        background: active ? 'rgba(255,255,255,0.9)' : '#dcfce7',
                        color: '#166534',
                      }}
                    >
                      Default
                    </span>
                  )}
                  <span className="source-badge" style={{ textTransform: 'uppercase', fontSize: 9 }}>
                    {prof.tier}
                  </span>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div
        style={{
          padding: 10,
          borderTop: '1px solid #9aa4b4',
          background: '#cbd3de',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
          <AquaButton
            type="button"
            disabled={!canApply || !selectedProfile || selectedProfile.isBuiltIn}
            onClick={onSaveProfile}
          >
            <Save size={11} /> Save
          </AquaButton>
          <AquaButton
            type="button"
            disabled={!canApply}
            onClick={onToggleSaveAs}
          >
            <Plus size={11} /> Save As...
          </AquaButton>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 5 }}>
          <AquaButton
            type="button"
            disabled={!canApply || !selectedProfile}
            onClick={onSetDefault}
          >
            Set as My Default
          </AquaButton>
          <AquaButton
            type="button"
            disabled={!selectedProfile || selectedProfile.isBuiltIn || busy}
            onClick={onDeleteProfile}
            title="Delete selected personal profile"
            style={{ color: '#b91c1c' }}
          >
            <Trash2 size={12} />
          </AquaButton>
        </div>
      </div>
    </div>
  );
};
