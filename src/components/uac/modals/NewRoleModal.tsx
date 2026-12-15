import React from 'react';
import { X } from 'lucide-react';

export interface NewRoleFormState {
  name: string;
  description: string;
  basePreset: 'roadie' | 'band' | 'manager';
  color: string;
}

interface NewRoleModalProps {
  form: NewRoleFormState;
  busy: boolean;
  onChange: React.Dispatch<React.SetStateAction<NewRoleFormState>>;
  onSubmit: (e: React.FormEvent) => void;
  onClose: () => void;
}

export const NewRoleModal: React.FC<NewRoleModalProps> = ({
  form,
  busy,
  onChange,
  onSubmit,
  onClose,
}) => {
  return (
    <div className="aqua-modal-backdrop" onClick={onClose}>
      <form
        className="aqua-window"
        style={{ width: 410 }}
        onClick={(e) => e.stopPropagation()}
        onSubmit={onSubmit}
      >
        <div className="aqua-window-titlebar">
          <span>Create Custom RBAC Role</span>
          <button type="button" className="aqua-btn" onClick={onClose}>
            <X size={12} />
          </button>
        </div>
        <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 9 }}>
          <label style={{ fontSize: 11.5 }}>
            <strong>Role Name</strong>
            <input
              required
              placeholder="e.g. DjBooth, SoundEngineer, GuestKids"
              value={form.name}
              onChange={(e) => onChange((f) => ({ ...f, name: e.target.value }))}
              style={{ width: '100%', padding: '4px 6px', marginTop: 2 }}
            />
          </label>
          <label style={{ fontSize: 11.5 }}>
            <strong>Description</strong>
            <input
              value={form.description}
              onChange={(e) => onChange((f) => ({ ...f, description: e.target.value }))}
              style={{ width: '100%', padding: '4px 6px', marginTop: 2 }}
            />
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <label style={{ fontSize: 11.5 }}>
              <strong>Starting Baseline</strong>
              <select
                value={form.basePreset}
                onChange={(e) =>
                  onChange((f) => ({ ...f, basePreset: e.target.value as 'roadie' | 'band' | 'manager' }))
                }
                style={{ width: '100%', padding: '4px 6px', marginTop: 2 }}
              >
                <option value="roadie">Roadie (Read-Only Listener)</option>
                <option value="band">Band (Requester & Contributor)</option>
                <option value="manager">Manager (Curator & Moderator)</option>
              </select>
            </label>
            <label style={{ fontSize: 11.5 }}>
              <strong>Badge Color</strong>
              <input
                type="color"
                value={form.color}
                onChange={(e) => onChange((f) => ({ ...f, color: e.target.value }))}
                style={{ width: '100%', height: 28, marginTop: 2 }}
              />
            </label>
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
            <button type="button" className="aqua-btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="aqua-btn primary" disabled={busy}>
              Create Role
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
