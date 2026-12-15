import React from 'react';
import { Plus } from 'lucide-react';
import { RoleRecord, UserRecord } from '../../types';

interface RoleMembersTableProps {
  activeRole: RoleRecord;
  roleMembers: UserRecord[];
  nonRoleMembers: UserRecord[];
  canManageUac: boolean;
  busy: boolean;
  addMemberUserId: string;
  onAddMemberUserIdChange: (val: string) => void;
  onAddUserToActiveRole: () => Promise<void>;
  onRemoveUserFromRole: (user: UserRecord, roleId: number) => Promise<void>;
  onInspectUser: (userId: number) => void;
  onOpenContextMenu?: (
    e: React.MouseEvent,
    kind: 'uac_user' | 'uac_role_member',
    user: UserRecord,
    roleId?: number
  ) => void;
}

export const RoleMembersTable: React.FC<RoleMembersTableProps> = ({
  activeRole,
  roleMembers,
  nonRoleMembers,
  canManageUac,
  busy,
  addMemberUserId,
  onAddMemberUserIdChange,
  onAddUserToActiveRole,
  onRemoveUserFromRole,
  onInspectUser,
  onOpenContextMenu,
}) => {
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '6px 12px',
          background: 'linear-gradient(180deg, #f3f5f8 0%, #dde2ea 100%)',
          borderBottom: '1px solid #a8b1be',
        }}
      >
        <span style={{ fontWeight: 700, fontSize: 11.5, color: '#2b3340' }}>
          Members in "{activeRole.name}" ({roleMembers.length})
        </span>
        {canManageUac && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <select
              value={addMemberUserId}
              onChange={(e) => onAddMemberUserIdChange(e.target.value)}
              style={{
                fontSize: 11,
                padding: '2px 6px',
                borderRadius: 4,
                border: '1px solid #8b95a4',
                background: '#ffffff',
              }}
            >
              <option value="">Select user to add...</option>
              {nonRoleMembers.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.displayName} (@{u.username})
                </option>
              ))}
            </select>
            <button
              type="button"
              className="aqua-btn primary"
              disabled={!addMemberUserId || busy}
              onClick={() => void onAddUserToActiveRole()}
            >
              <Plus size={11} /> Add User to Role
            </button>
          </div>
        )}
      </div>

      <div className="rtunes-table-container">
        <table className="rtunes-table">
          <thead>
            <tr>
              <th style={{ width: 150 }}>Username</th>
              <th style={{ width: 180 }}>Display Name</th>
              <th style={{ width: 190 }}>Email</th>
              <th style={{ width: 95 }}>Status</th>
              <th style={{ width: 120 }}>Auth Source</th>
              <th style={{ width: 145 }}>Last Seen</th>
              <th style={{ width: 115 }}>Action</th>
            </tr>
          </thead>
          <tbody>
            {roleMembers.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ textAlign: 'center', padding: 18, color: '#64748b' }}>
                  No users assigned to "{activeRole.name}" yet. Drag any user here or use "Add User to Role".
                </td>
              </tr>
            ) : (
              roleMembers.map((u) => (
                <tr
                  key={u.id}
                  draggable={canManageUac}
                  onDragStart={(e) => {
                    e.dataTransfer.setData('application/x-rtunes-uac-user', String(u.id));
                  }}
                  onContextMenu={(e) => onOpenContextMenu?.(e, 'uac_role_member', u, activeRole.id)}
                >
                  <td>@{u.username}</td>
                  <td>{u.displayName}</td>
                  <td>{u.email || '—'}</td>
                  <td>
                    <span
                      style={{
                        color: u.status === 'active' ? '#15803d' : '#b91c1c',
                        fontWeight: 700,
                      }}
                    >
                      {u.status === 'active' ? 'Active' : 'Suspended'}
                    </span>
                  </td>
                  <td>Local Account</td>
                  <td>{u.lastSeenAt || 'Never'}</td>
                  <td>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button
                        type="button"
                        className="aqua-btn"
                        style={{ padding: '1px 6px', fontSize: 10 }}
                        onClick={() => onInspectUser(u.id)}
                      >
                        Inspect
                      </button>
                      {canManageUac && (
                        <button
                          type="button"
                          className="aqua-btn"
                          style={{ padding: '1px 6px', fontSize: 10, color: '#991b1b' }}
                          onClick={() => void onRemoveUserFromRole(u, activeRole.id)}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
