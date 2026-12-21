import React, { useEffect, useMemo, useState } from 'react';
import {
  Columns,
  Layers,
  Lock,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { invokeRpc } from '../../bridge';
import {
  CallerMeResponse,
  PendingApprovalsPayload,
  RoleRecord,
  UserRecord,
} from '../../types';
import {
  AllUserColKey,
  PERMISSION_FIELDS,
  POLICY_CARDS,
  PermissionKey,
  UacExternalModalTrigger,
  UacViewSelection,
} from './types';
import { PolicyCardFlow } from './PolicyCardFlow';
import { CategoryBrowser } from './CategoryBrowser';
import { RoleMembersTable } from './RoleMembersTable';
import { EffectiveAccessInspector } from './EffectiveAccessInspector';
import { UsersTable } from './UsersTable';
import { ApprovalsQueue } from './ApprovalsQueue';
import { NewUserFormState, NewUserModal } from './modals/NewUserModal';
import { NewRoleFormState, NewRoleModal } from './modals/NewRoleModal';
import { ResetCodeModal } from './modals/ResetCodeModal';

export type { UacViewSelection, UacExternalModalTrigger } from './types';

interface UacWorkspaceViewProps {
  selection: UacViewSelection;
  roles: RoleRecord[];
  users: UserRecord[];
  approvals: PendingApprovalsPayload;
  callerMe: CallerMeResponse;
  isRemoteSession?: boolean;
  searchQuery?: string;
  onSelectView: (next: UacViewSelection) => void;
  onRefreshData: () => Promise<void>;
  onOpenContextMenu?: (
    e: React.MouseEvent,
    kind: 'uac_user' | 'uac_role_member',
    user: UserRecord,
    roleId?: number
  ) => void;
  externalTrigger?: UacExternalModalTrigger | null;
  onConsumeTrigger?: () => void;
}

/**
 * Multi-user UAC workspace (role policy cards/browser, effective access inspector, approvals queue).
 * Consumes `externalTrigger` via `onConsumeTrigger` so remounting All Users never replays stale modals.
 * @calledBy src/components/shell/MainStage.tsx
 * @calls invokeRpc, PolicyCardFlow, CategoryBrowser, UsersTable, ApprovalsQueue
 */
export const UacWorkspaceView: React.FC<UacWorkspaceViewProps> = ({
  selection,
  roles,
  users,
  approvals,
  callerMe,
  isRemoteSession = false,
  searchQuery = '',
  onSelectView,
  onRefreshData,
  onOpenContextMenu,
  externalTrigger,
  onConsumeTrigger,
}) => {
  const canManageUac =
    callerMe.isSuperAdmin ||
    (callerMe.permissions.manageUac >= 1 &&
      (!isRemoteSession || callerMe.permissions.viewRemoteRbac >= 1));

  const [roleViewMode, setRoleViewMode] = useState<'coverflow' | 'browser'>('coverflow');
  const [selectedCardIdx, setSelectedCardIdx] = useState<number>(0);
  const [roleQuotaDraft, setRoleQuotaDraft] = useState<string>('2048');
  const [userQuotaDraft, setUserQuotaDraft] = useState<string>('2048');
  const [statusBanner, setStatusBanner] = useState<{ ok: boolean; text: string } | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [addMemberUserId, setAddMemberUserId] = useState<string>('');
  const [guestRoadieEnabled, setGuestRoadieEnabled] = useState<boolean>(false);
  const [wanGuestRoadieEnabled, setWanGuestRoadieEnabled] = useState<boolean>(false);
  const [guestRoleId, setGuestRoleId] = useState<number | null>(null);
  const [guestRoleName, setGuestRoleName] = useState<string>('Roadie');

  useEffect(() => {
    void invokeRpc<{
      allowGuestRoadie?: boolean;
      allowWanGuestRoadie?: boolean;
      guestRoleId?: number | null;
      guestRoleName?: string;
    }>('settings:get')
      .then((cfg) => {
        if (!cfg) return;
        setGuestRoadieEnabled(Boolean(cfg.allowGuestRoadie));
        setWanGuestRoadieEnabled(Boolean(cfg.allowWanGuestRoadie));
        setGuestRoleId(cfg.guestRoleId ?? null);
        setGuestRoleName(cfg.guestRoleName || 'Roadie');
      })
      .catch(() => {});
  }, []);

  // All Users state
  const [selectedUserId, setSelectedUserId] = useState<number | null>(null);
  const [visibleUserCols, setVisibleUserCols] = useState<Set<AllUserColKey>>(
    () => new Set(['username', 'displayName', 'roles', 'status', 'authSource', 'lastSeen'])
  );
  const [showColPicker, setShowColPicker] = useState(false);

  // Modals
  const [showNewUserModal, setShowNewUserModal] = useState(false);
  const [newUserForm, setNewUserForm] = useState<NewUserFormState>({
    username: '',
    displayName: '',
    email: '',
    password: '',
    roleId: '',
  });

  const [showNewRoleModal, setShowNewRoleModal] = useState(false);
  const [newRoleForm, setNewRoleForm] = useState<NewRoleFormState>({
    name: '',
    description: '',
    color: '#5a8dee',
    basePreset: 'roadie',
  });

  const [resetCodeModal, setResetCodeModal] = useState<{
    username: string;
    code: string;
    expiresAt: string;
  } | null>(null);

  const activeRole = useMemo(() => {
    if (selection.kind !== 'uac_role') return roles[0] || null;
    return roles.find((r) => r.id === selection.roleId) || roles[0] || null;
  }, [selection, roles]);

  useEffect(() => {
    if (activeRole) {
      setRoleQuotaDraft(String(activeRole.permissions.localCacheLimitMb ?? 0));
    }
  }, [activeRole?.id, activeRole?.permissions.localCacheLimitMb]);

  useEffect(() => {
    if (users.length === 0) {
      setSelectedUserId(null);
      return;
    }
    if (!selectedUserId || !users.some((u) => u.id === selectedUserId)) {
      setSelectedUserId(users[0].id);
    }
  }, [users, selectedUserId]);

  useEffect(() => {
    if (!externalTrigger) return;
    if (externalTrigger.kind === 'new_user') {
      setShowNewUserModal(true);
    } else if (externalTrigger.kind === 'new_role') {
      setShowNewRoleModal(true);
    } else if (externalTrigger.kind === 'inspect_user' && externalTrigger.userId) {
      onSelectView({ kind: 'uac_all_users' });
      setSelectedUserId(externalTrigger.userId);
    } else if (externalTrigger.kind === 'reset_code' && externalTrigger.userId) {
      const targetUser = users.find((u) => u.id === externalTrigger.userId);
      if (targetUser) {
        void handleGenerateResetCode(targetUser);
      }
    }
    onConsumeTrigger?.();
  }, [externalTrigger]);

  const queryLower = searchQuery.trim().toLowerCase();

  const filteredUsers = useMemo(() => {
    if (!queryLower) return users;
    return users.filter(
      (u) =>
        u.username.toLowerCase().includes(queryLower) ||
        u.displayName.toLowerCase().includes(queryLower) ||
        u.email.toLowerCase().includes(queryLower) ||
        u.roles.some((r) => r.name.toLowerCase().includes(queryLower))
    );
  }, [users, queryLower]);

  const roleMembers = useMemo(() => {
    if (!activeRole) return [];
    return filteredUsers.filter((u) => u.roles.some((r) => r.id === activeRole.id));
  }, [filteredUsers, activeRole]);

  const nonRoleMembers = useMemo(() => {
    if (!activeRole) return [];
    return users.filter((u) => !u.roles.some((r) => r.id === activeRole.id));
  }, [users, activeRole]);

  const selectedUser = useMemo(
    () => users.find((u) => u.id === selectedUserId) || users[0] || null,
    [users, selectedUserId]
  );

  useEffect(() => {
    if (selectedUser) {
      setUserQuotaDraft(String(selectedUser.effectivePermissions.localCacheLimitMb ?? 0));
    }
  }, [selectedUser?.id, selectedUser?.effectivePermissions.localCacheLimitMb]);

  const totalPendingCount = approvals.uploads.length + approvals.storeRequests.length;

  const activeCard = POLICY_CARDS[selectedCardIdx] || POLICY_CARDS[0];
  const activeCardFields = useMemo(
    () => PERMISSION_FIELDS.filter((f) => f.category === activeCard.id),
    [activeCard.id]
  );

  const flashBanner = (ok: boolean, text: string) => {
    setStatusBanner({ ok, text });
  };

  const handleUpdateRolePermission = async (role: RoleRecord, key: PermissionKey, value: number) => {
    if (role.isSuperAdmin || !canManageUac) return;
    setBusyKey(`role-perm-${key}`);
    try {
      await invokeRpc('uac:updateRole', role.id, {
        permissions: { [key]: value },
      });
      await onRefreshData();
      flashBanner(true, `Updated "${role.name}" (${key} -> ${value}).`);
    } catch (err) {
      flashBanner(false, err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteRole = async (role: RoleRecord) => {
    if (role.isSystem) return;
    setBusyKey(`del-role-${role.id}`);
    try {
      await invokeRpc('uac:deleteRole', role.id);
      await onRefreshData();
      onSelectView({ kind: 'uac_all_users' });
      flashBanner(true, `Deleted role "${role.name}".`);
    } catch (err) {
      flashBanner(false, err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddUserToActiveRole = async () => {
    if (!activeRole || !addMemberUserId) return;
    const uid = Number(addMemberUserId);
    const target = users.find((u) => u.id === uid);
    if (!target) return;
    setBusyKey('add-member');
    try {
      const nextRoleIds = Array.from(new Set([...target.roles.map((r) => r.id), activeRole.id]));
      await invokeRpc('uac:setUserRoles', uid, nextRoleIds);
      setAddMemberUserId('');
      await onRefreshData();
      flashBanner(true, `Added ${target.username} to ${activeRole.name}.`);
    } catch (err) {
      flashBanner(false, err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleRemoveUserFromRole = async (user: UserRecord, roleId: number) => {
    setBusyKey(`rm-member-${user.id}`);
    try {
      const nextRoleIds = user.roles.filter((r) => r.id !== roleId).map((r) => r.id);
      await invokeRpc('uac:setUserRoles', user.id, nextRoleIds);
      await onRefreshData();
      flashBanner(true, `Removed ${user.username} from role.`);
    } catch (err) {
      flashBanner(false, err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleUserRole = async (user: UserRecord, roleId: number, checked: boolean) => {
    setBusyKey(`user-role-${user.id}-${roleId}`);
    try {
      const currentIds = user.roles.map((r) => r.id);
      const nextIds = checked
        ? Array.from(new Set([...currentIds, roleId]))
        : currentIds.filter((id) => id !== roleId);
      await invokeRpc('uac:setUserRoles', user.id, nextIds);
      await onRefreshData();
      flashBanner(true, `Updated roles for ${user.username}.`);
    } catch (err) {
      flashBanner(false, err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleUserStatus = async (user: UserRecord) => {
    const nextStatus = user.status === 'active' ? 'suspended' : 'active';
    setBusyKey(`user-status-${user.id}`);
    try {
      await invokeRpc('uac:updateUser', user.id, { status: nextStatus });
      await onRefreshData();
      flashBanner(true, `${user.username} is now ${nextStatus}.`);
    } catch (err) {
      flashBanner(false, err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleSetUserOverride = async (user: UserRecord, key: PermissionKey, value: number | null) => {
    if (!canManageUac || user.roles.some((r) => r.isSuperAdmin)) return;
    setBusyKey(`user-ovr-${key}`);
    try {
      const nextOverrides: Record<string, number> = { ...(user.overrides || {}) };
      if (value === null) {
        delete nextOverrides[key];
      } else {
        nextOverrides[key] = value;
      }
      await invokeRpc(
        'uac:setUserOverrides',
        user.id,
        Object.keys(nextOverrides).length > 0 ? nextOverrides : null
      );
      await onRefreshData();
      flashBanner(
        true,
        value === null ? `Cleared override for ${key}.` : `Saved override ${key} -> ${value}.`
      );
    } catch (err) {
      flashBanner(false, err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleGenerateResetCode = async (user: UserRecord) => {
    setBusyKey(`reset-${user.id}`);
    try {
      const res = await invokeRpc<{ ok: boolean; code: string; expiresAt: string }>(
        'uac:generateResetCode',
        user.id
      );
      setResetCodeModal({
        username: user.username,
        code: res.code,
        expiresAt: res.expiresAt,
      });
    } catch (err) {
      flashBanner(false, err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteUser = async (user: UserRecord) => {
    setBusyKey(`del-user-${user.id}`);
    try {
      await invokeRpc('uac:deleteUser', user.id);
      await onRefreshData();
      flashBanner(true, `Deleted user "${user.username}".`);
    } catch (err) {
      flashBanner(false, err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateUserSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyKey('create-user');
    try {
      const roleIds = newUserForm.roleId ? [Number(newUserForm.roleId)] : [];
      const created = await invokeRpc<UserRecord>('uac:createUser', {
        username: newUserForm.username.trim(),
        displayName: newUserForm.displayName.trim() || newUserForm.username.trim(),
        email: newUserForm.email.trim(),
        phone: '',
        password: newUserForm.password,
        roleIds,
      });
      setShowNewUserModal(false);
      setNewUserForm({ username: '', displayName: '', email: '', password: '', roleId: '' });
      await onRefreshData();
      onSelectView({ kind: 'uac_all_users' });
      setSelectedUserId(created.id);
      flashBanner(true, `Created user "${created.username}".`);
    } catch (err) {
      flashBanner(false, err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateRoleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyKey('create-role');
    try {
      const baseRole = roles.find((r) => r.name.toLowerCase() === newRoleForm.basePreset);
      const created = await invokeRpc<RoleRecord>('uac:createRole', {
        name: newRoleForm.name.trim(),
        description: newRoleForm.description.trim(),
        color: newRoleForm.color,
        permissions: baseRole?.permissions,
      });
      setShowNewRoleModal(false);
      setNewRoleForm({ name: '', description: '', color: '#5a8dee', basePreset: 'roadie' });
      await onRefreshData();
      onSelectView({ kind: 'uac_role', roleId: created.id });
      flashBanner(true, `Created custom role "${created.name}".`);
    } catch (err) {
      flashBanner(false, err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleUserCol = (col: AllUserColKey) => {
    setVisibleUserCols((prev) => {
      const next = new Set(prev);
      if (next.has(col)) {
        if (next.size > 1) next.delete(col);
      } else {
        next.add(col);
      }
      return next;
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, background: '#eef1f5' }}>
      {/* Brushed-Metal Header Bar matching Music Library */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '6px 12px',
          background: 'linear-gradient(180deg, #e7eaef 0%, #cfd5de 100%)',
          borderBottom: '1px solid #96a0ae',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Shield size={16} color="#26549a" />
          <div>
            <div style={{ fontSize: 12.5, fontWeight: 700, color: '#1e242d' }}>
              {selection.kind === 'uac_role' && activeRole
                ? `Role Policy — ${activeRole.name}`
                : selection.kind === 'uac_approvals'
                  ? 'Pending Approvals Queue'
                  : 'All Users & Effective Access'}
            </div>
            <div style={{ fontSize: 10.5, color: '#4c5563' }}>
              {selection.kind === 'uac_role' && activeRole
                ? activeRole.description || 'Scaled RBAC Role Policy'
                : selection.kind === 'uac_approvals'
                  ? `${totalPendingCount} awaiting Label / Moderator review`
                  : `${users.length + 1} local, SSO & system account(s) · Highest Access Wins`}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {selection.kind === 'uac_role' && (
            <div className="segmented-group">
              <button
                type="button"
                className={`segmented-btn ${roleViewMode === 'coverflow' ? 'active' : ''}`}
                onClick={() => setRoleViewMode('coverflow')}
                title="3D Policy Card Flow"
              >
                <Layers size={11} /> Card Flow
              </button>
              <button
                type="button"
                className={`segmented-btn ${roleViewMode === 'browser' ? 'active' : ''}`}
                onClick={() => setRoleViewMode('browser')}
                title="Classic Category Column Browser"
              >
                <Columns size={11} /> Category Browser
              </button>
            </div>
          )}

          {canManageUac && (
            <>
              <button
                type="button"
                className="aqua-btn"
                onClick={() => setShowNewRoleModal(true)}
              >
                <Plus size={12} /> New Role...
              </button>
              <button
                type="button"
                className="aqua-btn primary"
                onClick={() => setShowNewUserModal(true)}
              >
                <UserPlus size={12} /> New User...
              </button>
            </>
          )}

          <button
            type="button"
            className="aqua-btn"
            onClick={() => void onRefreshData()}
            title="Refresh users, roles, and pending queue"
          >
            <RefreshCw size={12} />
          </button>
        </div>
      </div>

      {statusBanner && (
        <div
          style={{
            padding: '5px 12px',
            fontSize: 11,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            background: statusBanner.ok ? '#ecfdf5' : '#fef2f2',
            borderBottom: `1px solid ${statusBanner.ok ? '#86efac' : '#fca5a5'}`,
            color: statusBanner.ok ? '#166534' : '#991b1b',
          }}
        >
          <span>{statusBanner.text}</span>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'inherit' }}
          >
            <X size={12} />
          </button>
        </div>
      )}

      {/* VIEW 1: ROLE POLICY + MEMBERS */}
      {selection.kind === 'uac_role' && activeRole && (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          {(activeRole.isSuperAdmin || (!activeRole.isSystem && canManageUac)) && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'flex-end',
                padding: '4px 12px',
                background: '#f5f7fa',
                borderBottom: '1px solid #c3cbd7',
                gap: 8,
              }}
            >
              {activeRole.isSuperAdmin ? (
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    color: '#92400e',
                    background: '#fef3c7',
                    border: '1px solid #fcd34d',
                    borderRadius: 10,
                    padding: '2px 8px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                  }}
                >
                  <Lock size={11} /> Locked Super-Admin Policy
                </span>
              ) : (
                !activeRole.isSystem &&
                canManageUac && (
                  <button
                    type="button"
                    className="aqua-btn"
                    onClick={() => void handleDeleteRole(activeRole)}
                    style={{ color: '#991b1b' }}
                  >
                    <Trash2 size={11} /> Delete Role
                  </button>
                )
              )}
            </div>
          )}

          {/* Card Flow Stage */}
          {roleViewMode === 'coverflow' ? (
            <div style={{ display: 'flex', flexDirection: 'column', borderBottom: '1px solid #9da6b4' }}>
              <PolicyCardFlow
                activeRole={activeRole}
                selectedCardIdx={selectedCardIdx}
                onSelectCard={setSelectedCardIdx}
                activeCard={activeCard}
              />
              <CategoryBrowser
                mode="coverflow-list"
                activeRole={activeRole}
                activeCard={activeCard}
                activeCardFields={activeCardFields}
                selectedCardIdx={selectedCardIdx}
                onSelectCard={setSelectedCardIdx}
                canManageUac={canManageUac}
                busy={busyKey !== null}
                roleQuotaDraft={roleQuotaDraft}
                onRoleQuotaDraftChange={setRoleQuotaDraft}
                onUpdateRolePermission={handleUpdateRolePermission}
              />
            </div>
          ) : (
            <CategoryBrowser
              mode="columns"
              activeRole={activeRole}
              activeCard={activeCard}
              activeCardFields={activeCardFields}
              selectedCardIdx={selectedCardIdx}
              onSelectCard={setSelectedCardIdx}
              canManageUac={canManageUac}
              busy={busyKey !== null}
              roleQuotaDraft={roleQuotaDraft}
              onRoleQuotaDraftChange={setRoleQuotaDraft}
              onUpdateRolePermission={handleUpdateRolePermission}
            />
          )}

          <RoleMembersTable
            activeRole={activeRole}
            roleMembers={roleMembers}
            nonRoleMembers={nonRoleMembers}
            canManageUac={canManageUac}
            busy={busyKey !== null}
            addMemberUserId={addMemberUserId}
            onAddMemberUserIdChange={setAddMemberUserId}
            onAddUserToActiveRole={handleAddUserToActiveRole}
            onRemoveUserFromRole={handleRemoveUserFromRole}
            onInspectUser={(userId) => {
              setSelectedUserId(userId);
              onSelectView({ kind: 'uac_all_users' });
            }}
            onOpenContextMenu={onOpenContextMenu}
          />
        </div>
      )}

      {/* VIEW 2: ALL USERS & EFFECTIVE ACCESS INSPECTOR */}
      {selection.kind === 'uac_all_users' && (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          {selectedUser && (
            <EffectiveAccessInspector
              selectedUser={selectedUser}
              roles={roles}
              callerMe={callerMe}
              canManageUac={canManageUac}
              busy={busyKey !== null}
              userQuotaDraft={userQuotaDraft}
              onUserQuotaDraftChange={setUserQuotaDraft}
              onToggleUserStatus={handleToggleUserStatus}
              onToggleUserRole={handleToggleUserRole}
              onGenerateResetCode={handleGenerateResetCode}
              onDeleteUser={handleDeleteUser}
              onSetUserOverride={handleSetUserOverride}
              onStatusBanner={setStatusBanner}
            />
          )}

          <UsersTable
            filteredUsers={filteredUsers}
            selectedUser={selectedUser}
            onSelectUser={setSelectedUserId}
            roles={roles}
            canManageUac={canManageUac}
            queryLower={queryLower}
            guestRoleId={guestRoleId}
            guestRoleName={guestRoleName}
            guestRoadieEnabled={guestRoadieEnabled}
            wanGuestRoadieEnabled={wanGuestRoadieEnabled}
            onGuestRoleChange={(id, name) => {
              setGuestRoleId(id);
              setGuestRoleName(name);
            }}
            onGuestRoadieEnabledChange={setGuestRoadieEnabled}
            onWanGuestRoadieEnabledChange={setWanGuestRoadieEnabled}
            visibleUserCols={visibleUserCols}
            onToggleUserCol={handleToggleUserCol}
            showColPicker={showColPicker}
            onToggleColPicker={() => setShowColPicker((s) => !s)}
            onStatusBanner={setStatusBanner}
            onOpenContextMenu={onOpenContextMenu}
          />
        </div>
      )}

      {/* VIEW 3: PENDING APPROVALS QUEUE */}
      {selection.kind === 'uac_approvals' && (
        <ApprovalsQueue
          variant="embedded"
          approvals={approvals}
          busy={busyKey !== null}
          onRefreshData={onRefreshData}
          onStatusBanner={setStatusBanner}
          onBusyChange={setBusyKey}
        />
      )}

      {/* MODALS */}
      {showNewUserModal && (
        <NewUserModal
          form={newUserForm}
          roles={roles}
          busy={busyKey === 'create-user'}
          onChange={setNewUserForm}
          onSubmit={handleCreateUserSubmit}
          onClose={() => setShowNewUserModal(false)}
        />
      )}

      {showNewRoleModal && (
        <NewRoleModal
          form={newRoleForm}
          busy={busyKey === 'create-role'}
          onChange={setNewRoleForm}
          onSubmit={handleCreateRoleSubmit}
          onClose={() => setShowNewRoleModal(false)}
        />
      )}

      {resetCodeModal && (
        <ResetCodeModal
          username={resetCodeModal.username}
          code={resetCodeModal.code}
          expiresAt={resetCodeModal.expiresAt}
          onClose={() => setResetCodeModal(null)}
        />
      )}
    </div>
  );
};
