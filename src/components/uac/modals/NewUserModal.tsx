import React from 'react';
import { X } from 'lucide-react';
import { RoleRecord } from '../../../types';

export interface NewUserFormState {
  username: string;
  displayName: string;
  password: string;
  email: string;
  roleId: string;
}

interface NewUserModalProps {
  form: NewUserFormState;
  roles: RoleRecord[];
  busy: boolean;
  onChange: React.Dispatch<React.SetStateAction<NewUserFormState>>;
  onSubmit: (e: React.FormEvent) => void;
  onClose: () => void;
}

export const NewUserModal: React.FC<NewUserModalProps> = ({
  form,
  roles,
  busy,
  onChange,
  onSubmit,
  onClose,
}) => {
  return (
    <div className="aqua-modal-backdrop" onClick={onClose}>
      <form
        className="aqua-window"
        style={{ width: 420 }}
        onClick={(e) => e.stopPropagation()}
        onSubmit={onSubmit}
      >
        <div className="aqua-window-titlebar">
          <span>Create New Server User</span>
          <button type="button" className="aqua-btn" onClick={onClose}>
            <X size={12} />
          </button>
        </div>
        <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 9 }}>
          <label style={{ fontSize: 11.5 }}>
            <strong>Username</strong>
            <input
              required
              value={form.username}
              onChange={(e) => onChange((f) => ({ ...f, username: e.target.value }))}
              style={{ width: '100%', padding: '4px 6px', marginTop: 2 }}
            />
          </label>
          <label style={{ fontSize: 11.5 }}>
            <strong>Display Name</strong>
            <input
              value={form.displayName}
              onChange={(e) => onChange((f) => ({ ...f, displayName: e.target.value }))}
              style={{ width: '100%', padding: '4px 6px', marginTop: 2 }}
            />
          </label>
          <label style={{ fontSize: 11.5 }}>
            <strong>Password (min 4 chars)</strong>
            <input
              type="password"
              required
              minLength={4}
              value={form.password}
              onChange={(e) => onChange((f) => ({ ...f, password: e.target.value }))}
              style={{ width: '100%', padding: '4px 6px', marginTop: 2 }}
            />
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <label style={{ fontSize: 11.5 }}>
              <strong>Email</strong>
              <input
                type="email"
                value={form.email}
                onChange={(e) => onChange((f) => ({ ...f, email: e.target.value }))}
                style={{ width: '100%', padding: '4px 6px', marginTop: 2 }}
              />
            </label>
            <label style={{ fontSize: 11.5 }}>
              <strong>Initial Role</strong>
              <select
                value={form.roleId}
                onChange={(e) => onChange((f) => ({ ...f, roleId: e.target.value }))}
                style={{ width: '100%', padding: '4px 6px', marginTop: 2 }}
              >
                <option value="">Default (Roadie)</option>
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
            <button type="button" className="aqua-btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="aqua-btn primary" disabled={busy}>
              Create User
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
