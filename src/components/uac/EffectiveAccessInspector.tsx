import React from 'react';
import { KeyRound, Lock, Trash2 } from 'lucide-react';
import { invokeRpc } from '../../bridge';
import { CallerMeResponse, RoleRecord, UserRecord } from '../../types';
import { PermissionFieldRow } from './PermissionFieldRow';
import {
  PERMISSION_FIELDS,
  PermissionKey,
  describePermissionOrigin,
} from './types';

interface EffectiveAccessInspectorProps {
  selectedUser: UserRecord;
  roles: RoleRecord[];
  callerMe: CallerMeResponse;
  canManageUac: boolean;
  busy: boolean;
  userQuotaDraft: string;
  onUserQuotaDraftChange: (val: string) => void;
  onToggleUserStatus: (user: UserRecord) => Promise<void>;
  onToggleUserRole: (user: UserRecord, roleId: number, checked: boolean) => Promise<void>;
  onGenerateResetCode: (user: UserRecord) => Promise<void>;
  onDeleteUser: (user: UserRecord) => Promise<void>;
  onSetUserOverride: (user: UserRecord, key: PermissionKey, value: number | null) => Promise<void>;
  onStatusBanner: (banner: { ok: boolean; text: string }) => void;
}

export const EffectiveAccessInspector: React.FC<EffectiveAccessInspectorProps> = ({
  selectedUser,
  roles,
  callerMe,
  canManageUac,
  busy,
  userQuotaDraft,
  onUserQuotaDraftChange,
  onToggleUserStatus,
  onToggleUserRole,
  onGenerateResetCode,
  onDeleteUser,
  onSetUserOverride,
  onStatusBanner,
}) => {
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: '320px 1fr',
        borderBottom: '1px solid #9da6b4',
        background: '#f7f9fc',
        maxHeight: 330,
        minHeight: 270,
      }}
    >
      {/* User Identity & Role Assignment Pane */}
      <div
        style={{
          borderRight: '1px solid #b8c0cc',
          padding: '10px 12px',
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 700, color: '#1e293b' }}>
              {selectedUser.displayName}
            </div>
            <div style={{ fontSize: 11, color: '#475569' }}>
              @{selectedUser.username} · Local
            </div>
          </div>
          <button
            type="button"
            className="aqua-btn"
            disabled={!canManageUac || busy}
            onClick={() => void onToggleUserStatus(selectedUser)}
            style={{
              color: selectedUser.status === 'active' ? '#15803d' : '#b91c1c',
              fontWeight: 700,
            }}
          >
            {selectedUser.status === 'active' ? 'Active' : 'Suspended'}
          </button>
        </div>

        <div style={{ fontSize: 11, color: '#334155' }}>
          <div>
            <strong>Email:</strong> {selectedUser.email || '—'}
          </div>
          <div>
            <strong>Phone:</strong> {selectedUser.phone || '—'}
          </div>
        </div>

        <div style={{ borderTop: '1px solid #dce2ec', paddingTop: 6 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#334155', marginBottom: 4 }}>
            Assigned Roles (Highest Access Wins)
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {roles.map((r) => {
              const hasRole = selectedUser.roles.some((ur) => ur.id === r.id);
              return (
                <label
                  key={r.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 11.5,
                    cursor: canManageUac ? 'pointer' : 'default',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={hasRole}
                    disabled={!canManageUac || busy}
                    onChange={(e) => void onToggleUserRole(selectedUser, r.id, e.target.checked)}
                  />
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: '50%',
                      background: r.color || '#5a8dee',
                    }}
                  />
                  <span style={{ fontWeight: hasRole ? 700 : 400 }}>{r.name}</span>
                </label>
              );
            })}
          </div>
        </div>

        {canManageUac && (
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 6,
              borderTop: '1px solid #dce2ec',
              paddingTop: 8,
              marginTop: 'auto',
            }}
          >
            <button
              type="button"
              className="aqua-btn"
              onClick={() => void onGenerateResetCode(selectedUser)}
            >
              <KeyRound size={11} /> Generate Reset Code
            </button>
            <button
              type="button"
              className="aqua-btn"
              onClick={async () => {
                try {
                  const res = await invokeRpc<{ sessionsRevoked: number; keysRevoked: number }>(
                    'uac:revokeUserSessions',
                    selectedUser.id
                  );
                  onStatusBanner({
                    ok: true,
                    text: `Revoked ${res.sessionsRevoked} session(s) and ${res.keysRevoked} API key(s) for @${selectedUser.username}.`,
                  });
                } catch (err) {
                  onStatusBanner({ ok: false, text: err instanceof Error ? err.message : String(err) });
                }
              }}
            >
              Revoke Sessions
            </button>
            {selectedUser.id !== callerMe.user?.id && (
              <button
                type="button"
                className="aqua-btn"
                style={{ color: '#991b1b' }}
                onClick={() => void onDeleteUser(selectedUser)}
              >
                <Trash2 size={11} /> Delete User
              </button>
            )}
          </div>
        )}
      </div>

      {/* Direct Overrides + Effective Sources Grid */}
      <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        <div className="column-pane-header" style={{ justifyContent: 'space-between' }}>
          <span>
            Effective Permissions & Direct Overrides — @{selectedUser.username}
          </span>
          {selectedUser.roles.some((r) => r.isSuperAdmin) && (
            <span style={{ color: '#92400e', fontSize: 10 }}>
              <Lock size={10} /> Full Label Super-Admin Access
            </span>
          )}
        </div>
        <div style={{ flex: 1, overflowY: 'auto', background: '#ffffff' }}>
          {PERMISSION_FIELDS.map((field) => {
            const origin = describePermissionOrigin(field.key, selectedUser);
            const isLocked =
              !canManageUac || selectedUser.roles.some((r) => r.isSuperAdmin);
            return (
              <PermissionFieldRow
                key={field.key}
                field={field}
                currentValue={origin.effectiveVal}
                locked={isLocked}
                busy={busy}
                onChangeValue={(val) => void onSetUserOverride(selectedUser, field.key, val)}
                quotaCfg={{
                  draftValue: userQuotaDraft,
                  onDraftChange: onUserQuotaDraftChange,
                  numberDisabled: selectedUser.effectivePermissions.localCacheTier !== 1,
                }}
                extraBadge={
                  <>
                    <span
                      style={{
                        fontSize: 9.5,
                        fontWeight: 700,
                        padding: '1px 6px',
                        borderRadius: 9,
                        background: origin.isOverride ? '#dbeafe' : '#e2e8f0',
                        color: origin.isOverride ? '#1e40af' : '#334155',
                      }}
                    >
                      {origin.label}
                    </span>
                    {origin.isOverride && !isLocked && (
                      <button
                        type="button"
                        className="aqua-btn"
                        style={{ padding: '0px 5px', fontSize: 9.5 }}
                        onClick={() => void onSetUserOverride(selectedUser, field.key, null)}
                      >
                        Clear Override
                      </button>
                    )}
                  </>
                }
              />
            );
          })}
        </div>
      </div>
    </div>
  );
};
