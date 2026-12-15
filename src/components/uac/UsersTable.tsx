import React from 'react';
import { Columns } from 'lucide-react';
import { invokeRpc } from '../../bridge';
import { AquaSelect } from '../AquaPrimitives';
import { RoleRecord, UserRecord } from '../../types';
import { ALL_USER_COLUMNS, AllUserColKey } from './types';

interface UsersTableProps {
  filteredUsers: UserRecord[];
  selectedUser: UserRecord | null;
  onSelectUser: (userId: number) => void;
  roles: RoleRecord[];
  canManageUac: boolean;
  queryLower: string;
  guestRoleId: number | null;
  guestRoleName: string;
  guestRoadieEnabled: boolean;
  wanGuestRoadieEnabled: boolean;
  onGuestRoleChange: (id: number | null, name: string) => void;
  onGuestRoadieEnabledChange: (enabled: boolean) => void;
  onWanGuestRoadieEnabledChange: (enabled: boolean) => void;
  visibleUserCols: Set<AllUserColKey>;
  onToggleUserCol: (col: AllUserColKey) => void;
  showColPicker: boolean;
  onToggleColPicker: () => void;
  onStatusBanner: (banner: { ok: boolean; text: string }) => void;
  onOpenContextMenu?: (
    e: React.MouseEvent,
    kind: 'uac_user' | 'uac_role_member',
    user: UserRecord,
    roleId?: number
  ) => void;
}

export const UsersTable: React.FC<UsersTableProps> = ({
  filteredUsers,
  selectedUser,
  onSelectUser,
  roles,
  canManageUac,
  queryLower,
  guestRoleId,
  guestRoleName,
  guestRoadieEnabled,
  wanGuestRoadieEnabled,
  onGuestRoleChange,
  onGuestRoadieEnabledChange,
  onWanGuestRoadieEnabledChange,
  visibleUserCols,
  onToggleUserCol,
  showColPicker,
  onToggleColPicker,
  onStatusBanner,
  onOpenContextMenu,
}) => {
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '5px 12px',
          background: 'linear-gradient(180deg, #f3f5f8 0%, #dde2ea 100%)',
          borderBottom: '1px solid #a8b1be',
          position: 'relative',
        }}
      >
        <span style={{ fontWeight: 700, fontSize: 11.5, color: '#2b3340' }}>
          Users Directory ({filteredUsers.length}) · Drag a user row onto a Role in the sidebar to assign
        </span>
        <div style={{ position: 'relative' }}>
          <button
            type="button"
            className="aqua-btn"
            onClick={onToggleColPicker}
          >
            <Columns size={11} /> Columns
          </button>
          {showColPicker && (
            <div
              className="aqua-window"
              style={{
                position: 'absolute',
                right: 0,
                top: '100%',
                marginTop: 4,
                zIndex: 40,
                width: 175,
                padding: 8,
              }}
            >
              <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 4 }}>Visible Columns</div>
              {ALL_USER_COLUMNS.map((c) => (
                <label
                  key={c.key}
                  style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, padding: '2px 0' }}
                >
                  <input
                    type="checkbox"
                    checked={visibleUserCols.has(c.key)}
                    onChange={() => onToggleUserCol(c.key)}
                  />
                  {c.label}
                </label>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="rtunes-table-container">
        <table className="rtunes-table">
          <thead>
            <tr>
              {ALL_USER_COLUMNS.filter((c) => visibleUserCols.has(c.key)).map((c) => (
                <th key={c.key} style={{ width: c.width }}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(!queryLower ||
              '@guest anonymous system lan wan'.includes(queryLower) ||
              guestRoleName.toLowerCase().includes(queryLower)) && (
              <tr
                key="__guest__"
                style={{ background: '#f8fafc', cursor: 'default' }}
              >
                {visibleUserCols.has('username') && (
                  <td>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span>@guest</span>
                      <span
                        style={{
                          fontSize: 9.5,
                          fontWeight: 700,
                          padding: '1px 6px',
                          borderRadius: 999,
                          background: '#e2e8f0',
                          color: '#334155',
                          border: '1px solid #cbd5e1',
                        }}
                      >
                        System
                      </span>
                    </div>
                  </td>
                )}
                {visibleUserCols.has('displayName') && (
                  <td>Anonymous Guest (Passwordless)</td>
                )}
                {visibleUserCols.has('roles') && (
                  <td onClick={(e) => e.stopPropagation()}>
                    <AquaSelect
                      aria-label="Guest Assigned Role"
                      disabled={!canManageUac}
                      value={String(
                        roles.find((r) => r.id === guestRoleId)?.id ||
                          roles.find((r) => r.name.toLowerCase() === guestRoleName.toLowerCase())?.id ||
                          roles[0]?.id ||
                          ''
                      )}
                      onChange={async (e) => {
                        const nextRoleId = Number(e.target.value);
                        const chosen = roles.find((r) => r.id === nextRoleId);
                        if (!chosen) return;
                        const prevId = guestRoleId;
                        const prevName = guestRoleName;
                        onGuestRoleChange(chosen.id, chosen.name);
                        try {
                          await invokeRpc('settings:save', {
                            guestRoleId: chosen.id,
                            guestRoleName: chosen.name,
                          });
                          onStatusBanner({
                            ok: true,
                            text: `@guest role updated to "${chosen.name}".`,
                          });
                        } catch (err) {
                          onGuestRoleChange(prevId, prevName);
                          onStatusBanner({
                            ok: false,
                            text: err instanceof Error ? err.message : String(err),
                          });
                        }
                      }}
                      style={{ minWidth: 118, height: 22, fontSize: 11 }}
                    >
                      {roles.map((r) => (
                        <option key={r.id} value={String(r.id)}>
                          {r.name}
                        </option>
                      ))}
                    </AquaSelect>
                  </td>
                )}
                {visibleUserCols.has('status') && (
                  <td onClick={(e) => e.stopPropagation()}>
                    <label
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        fontWeight: 700,
                        cursor: canManageUac ? 'pointer' : 'not-allowed',
                        color: guestRoadieEnabled ? '#15803d' : '#64748b',
                      }}
                    >
                      <input
                        type="checkbox"
                        aria-label="Enable @guest Access"
                        disabled={!canManageUac}
                        checked={guestRoadieEnabled}
                        onChange={async (e) => {
                          const next = e.target.checked;
                          onGuestRoadieEnabledChange(next);
                          try {
                            await invokeRpc('settings:save', { allowGuestRoadie: next });
                            onStatusBanner({
                              ok: true,
                              text: next
                                ? `@guest access enabled using "${guestRoleName}" permissions.`
                                : '@guest access disabled.',
                            });
                          } catch (err) {
                            onGuestRoadieEnabledChange(!next);
                            onStatusBanner({
                              ok: false,
                              text: err instanceof Error ? err.message : String(err),
                            });
                          }
                        }}
                      />
                      {guestRoadieEnabled ? 'Enabled' : 'Disabled'}
                    </label>
                  </td>
                )}
                {visibleUserCols.has('authSource') && (
                  <td onClick={(e) => e.stopPropagation()}>
                    <AquaSelect
                      aria-label="Guest Network Scope"
                      disabled={!canManageUac || !guestRoadieEnabled}
                      value={wanGuestRoadieEnabled ? 'wan' : 'lan'}
                      onChange={async (e) => {
                        const nextWan = e.target.value === 'wan';
                        onWanGuestRoadieEnabledChange(nextWan);
                        try {
                          await invokeRpc('settings:save', { allowWanGuestRoadie: nextWan });
                          onStatusBanner({
                            ok: true,
                            text: nextWan
                              ? '@guest network scope set to LAN + WAN.'
                              : '@guest network scope restricted to LAN / Private / Tailscale.',
                          });
                        } catch (err) {
                          onWanGuestRoadieEnabledChange(!nextWan);
                          onStatusBanner({
                            ok: false,
                            text: err instanceof Error ? err.message : String(err),
                          });
                        }
                      }}
                      style={{ minWidth: 112, height: 22, fontSize: 11 }}
                    >
                      <option value="lan">LAN Only</option>
                      <option value="wan">LAN + WAN</option>
                    </AquaSelect>
                  </td>
                )}
                {visibleUserCols.has('email') && <td>—</td>}
                {visibleUserCols.has('listenbrainz') && <td>—</td>}
                {visibleUserCols.has('lastSeen') && <td>Passwordless</td>}
              </tr>
            )}
            {filteredUsers.map((u) => {
              const isSelected = selectedUser?.id === u.id;
              return (
                <tr
                  key={u.id}
                  className={isSelected ? 'active-row' : undefined}
                  draggable={canManageUac}
                  onDragStart={(e) => {
                    e.dataTransfer.setData('application/x-rtunes-uac-user', String(u.id));
                  }}
                  onClick={() => onSelectUser(u.id)}
                  onContextMenu={(e) => onOpenContextMenu?.(e, 'uac_user', u)}
                  style={{ cursor: 'pointer' }}
                >
                  {visibleUserCols.has('username') && <td>@{u.username}</td>}
                  {visibleUserCols.has('displayName') && <td>{u.displayName}</td>}
                  {visibleUserCols.has('roles') && (
                    <td>{u.roles.map((r) => r.name).join(', ') || 'Roadie'}</td>
                  )}
                  {visibleUserCols.has('status') && (
                    <td style={{ fontWeight: 700, color: u.status === 'active' ? undefined : '#fca5a5' }}>
                      {u.status === 'active' ? 'Active' : 'Suspended'}
                    </td>
                  )}
                  {visibleUserCols.has('authSource') && (
                    <td>Local</td>
                  )}
                  {visibleUserCols.has('email') && <td>{u.email || '—'}</td>}
                  {visibleUserCols.has('listenbrainz') && (
                    <td>{u.listenbrainzUsername || (u.hasListenbrainzToken ? 'Configured' : '—')}</td>
                  )}
                  {visibleUserCols.has('lastSeen') && <td>{u.lastSeenAt || 'Never'}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
