/**
 * @fileoverview Native iTunes 9 Aqua Store Approvals Queue (`src/components/StoreApprovalsView.tsx`).
 *
 * - Responsibility: Dedicated moderation queue for `Manager` (`approveStore >= 1`) and `Label` accounts
 *   to approve/promote or reject staged Store requests without requiring `manageApiKeys` or `manageUac`.
 * - Owned RPCs: `uac:listPendingApprovals`, `uac:approvePendingItem`, `uac:rejectPendingItem`.
 */

import React, { useEffect, useState } from 'react';
import { invokeRpc } from '../bridge';
import { AquaBanner, AquaButton, AquaGroupBox } from './AquaPrimitives';

interface StoreApprovalsViewProps {
  onCountChanged?: (count: number) => void;
}

export const StoreApprovalsView: React.FC<StoreApprovalsViewProps> = ({ onCountChanged }) => {
  const [requests, setRequests] = useState<any[]>([]);
  const [reasons, setReasons] = useState<Record<number, string>>({});
  const [banner, setBanner] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const loadPending = async () => {
    try {
      const res = await invokeRpc<{ storeRequests?: any[] }>('uac:listPendingApprovals');
      const list = Array.isArray(res?.storeRequests) ? res.storeRequests : [];
      setRequests(list);
      onCountChanged?.(list.length);
    } catch (err) {
      setBanner(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void loadPending();
  }, []);

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <div
        style={{
          height: 36,
          padding: '0 14px',
          background: 'linear-gradient(180deg, #f3f5f9 0%, #d8dfe9 100%)',
          borderBottom: '1px solid #9aa4b4',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <strong style={{ fontSize: 12.5 }}>Store Approvals Queue ({requests.length})</strong>
        <AquaButton size="sm" onClick={() => void loadPending()}>
          Refresh
        </AquaButton>
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
        {banner && <AquaBanner tone="info">{banner}</AquaBanner>}
        {requests.length === 0 ? (
          <AquaGroupBox>
            <div style={{ fontSize: 12, color: '#64748b' }}>No pending Store requests awaiting approval.</div>
          </AquaGroupBox>
        ) : (
          <table className="rtunes-table" style={{ width: '100%' }}>
            <thead>
              <tr>
                <th>Title</th>
                <th>Requester</th>
                <th>Service</th>
                <th>Rejection Reason (Optional)</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {requests.map((req) => (
                <tr key={req.id}>
                  <td>
                    <strong>{req.title}</strong>
                    {req.subtitle && <div style={{ fontSize: 10.5, color: '#64748b' }}>{req.subtitle}</div>}
                  </td>
                  <td>@{req.requested_by_username || 'user'}</td>
                  <td>
                    <code>{req.service}</code>
                  </td>
                  <td>
                    <input
                      className="aqua-input"
                      style={{ width: '100%' }}
                      placeholder="Reason if rejecting..."
                      value={reasons[req.id] || ''}
                      onChange={(e) => setReasons((prev) => ({ ...prev, [req.id]: e.target.value }))}
                    />
                  </td>
                  <td style={{ display: 'flex', gap: 6 }}>
                    <AquaButton
                      variant="primary"
                      size="sm"
                      disabled={busyId === req.id}
                      onClick={async () => {
                        setBusyId(req.id);
                        try {
                          await invokeRpc('uac:approvePendingItem', 'store', req.id);
                          setBanner(`Approved "${req.title}".`);
                          await loadPending();
                        } catch (err) {
                          setBanner(err instanceof Error ? err.message : String(err));
                        } finally {
                          setBusyId(null);
                        }
                      }}
                    >
                      Approve &amp; Send
                    </AquaButton>
                    <AquaButton
                      size="sm"
                      disabled={busyId === req.id}
                      onClick={async () => {
                        setBusyId(req.id);
                        try {
                          await invokeRpc('uac:rejectPendingItem', 'store', req.id, reasons[req.id] || '');
                          setBanner(`Rejected "${req.title}".`);
                          await loadPending();
                        } catch (err) {
                          setBanner(err instanceof Error ? err.message : String(err));
                        } finally {
                          setBusyId(null);
                        }
                      }}
                    >
                      Reject
                    </AquaButton>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
