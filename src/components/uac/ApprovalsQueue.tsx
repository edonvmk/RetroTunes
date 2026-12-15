import React, { useEffect, useMemo, useState } from 'react';
import { Check, Disc, Upload, XCircle } from 'lucide-react';
import { invokeRpc } from '../../bridge';
import { AquaBanner, AquaButton, AquaGroupBox } from '../AquaPrimitives';
import {
  PendingApprovalsPayload,
  PendingStoreRequestRow,
  PendingUploadRow,
} from '../../types';
import { parseStagedFiles } from './types';

export interface ApprovalsQueueProps {
  variant?: 'standalone' | 'embedded';
  onCountChanged?: (count: number) => void;
  // Props for 'embedded' mode (inside UacWorkspaceView)
  approvals?: PendingApprovalsPayload;
  busy?: boolean;
  onRefreshData?: () => Promise<void>;
  onStatusBanner?: (banner: { ok: boolean; text: string }) => void;
  onBusyChange?: (busyKey: string | null) => void;
}

export const ApprovalsQueue: React.FC<ApprovalsQueueProps> = ({
  variant = 'embedded',
  onCountChanged,
  approvals,
  busy = false,
  onRefreshData,
  onStatusBanner,
  onBusyChange,
}) => {
  // Standalone state (for StoreApprovalsView)
  const [standaloneRequests, setStandaloneRequests] = useState<any[]>([]);
  const [standaloneReasons, setStandaloneReasons] = useState<Record<number, string>>({});
  const [standaloneBanner, setStandaloneBanner] = useState<string | null>(null);
  const [standaloneBusyId, setStandaloneBusyId] = useState<number | null>(null);

  // Embedded state (for UacWorkspaceView)
  const [approvalFilter, setApprovalFilter] = useState<'all' | 'uploads' | 'store'>('all');
  const [selectedApproval, setSelectedApproval] = useState<{
    kind: 'upload' | 'store';
    id: number;
  } | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');

  const loadStandalonePending = async () => {
    try {
      const res = await invokeRpc<{ storeRequests?: any[] }>('uac:listPendingApprovals');
      const list = Array.isArray(res?.storeRequests) ? res.storeRequests : [];
      setStandaloneRequests(list);
      onCountChanged?.(list.length);
    } catch (err) {
      setStandaloneBanner(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    if (variant === 'standalone') {
      void loadStandalonePending();
    }
  }, [variant]);

  const visibleUploads = useMemo(() => {
    if (!approvals) return [];
    return approvalFilter === 'store' ? [] : approvals.uploads;
  }, [approvals, approvalFilter]);

  const visibleStoreReqs = useMemo(() => {
    if (!approvals) return [];
    return approvalFilter === 'uploads' ? [] : approvals.storeRequests;
  }, [approvals, approvalFilter]);

  const activeApprovalItem = useMemo<
    | { kind: 'upload'; item: PendingUploadRow }
    | { kind: 'store'; item: PendingStoreRequestRow }
    | null
  >(() => {
    if (selectedApproval) {
      if (selectedApproval.kind === 'upload') {
        const found = visibleUploads.find((u) => u.id === selectedApproval.id);
        if (found) return { kind: 'upload', item: found };
      } else {
        const found = visibleStoreReqs.find((s) => s.id === selectedApproval.id);
        if (found) return { kind: 'store', item: found };
      }
    }
    if (visibleUploads.length > 0) return { kind: 'upload', item: visibleUploads[0] };
    if (visibleStoreReqs.length > 0) return { kind: 'store', item: visibleStoreReqs[0] };
    return null;
  }, [selectedApproval, visibleUploads, visibleStoreReqs]);

  const handleApproveReject = async (action: 'approve' | 'reject') => {
    if (!activeApprovalItem) return;
    onBusyChange?.(`approval:${activeApprovalItem.kind}:${activeApprovalItem.item.id}`);
    try {
      if (action === 'approve') {
        await invokeRpc(
          'uac:approvePendingItem',
          activeApprovalItem.kind,
          activeApprovalItem.item.id
        );
        onStatusBanner?.({
          ok: true,
          text: `Approved ${activeApprovalItem.kind === 'upload' ? 'upload' : 'Store request'} "${activeApprovalItem.item.title}".`,
        });
      } else {
        await invokeRpc(
          'uac:rejectPendingItem',
          activeApprovalItem.kind,
          activeApprovalItem.item.id,
          rejectionReason.trim()
        );
        onStatusBanner?.({
          ok: true,
          text: `Rejected "${activeApprovalItem.item.title}".`,
        });
      }
      setRejectionReason('');
      await onRefreshData?.();
    } catch (err) {
      onStatusBanner?.({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      onBusyChange?.(null);
    }
  };

  if (variant === 'standalone') {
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
          <strong style={{ fontSize: 12.5 }}>Store Approvals Queue ({standaloneRequests.length})</strong>
          <AquaButton size="sm" onClick={() => void loadStandalonePending()}>
            Refresh
          </AquaButton>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
          {standaloneBanner && <AquaBanner tone="info">{standaloneBanner}</AquaBanner>}
          {standaloneRequests.length === 0 ? (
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
                {standaloneRequests.map((req) => (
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
                        value={standaloneReasons[req.id] || ''}
                        onChange={(e) => setStandaloneReasons((prev) => ({ ...prev, [req.id]: e.target.value }))}
                      />
                    </td>
                    <td style={{ display: 'flex', gap: 6 }}>
                      <AquaButton
                        variant="primary"
                        size="sm"
                        disabled={standaloneBusyId === req.id}
                        onClick={async () => {
                          setStandaloneBusyId(req.id);
                          try {
                            await invokeRpc('uac:approvePendingItem', 'store', req.id);
                            setStandaloneBanner(`Approved "${req.title}".`);
                            await loadStandalonePending();
                          } catch (err) {
                            setStandaloneBanner(err instanceof Error ? err.message : String(err));
                          } finally {
                            setStandaloneBusyId(null);
                          }
                        }}
                      >
                        Approve &amp; Send
                      </AquaButton>
                      <AquaButton
                        size="sm"
                        disabled={standaloneBusyId === req.id}
                        onClick={async () => {
                          setStandaloneBusyId(req.id);
                          try {
                            await invokeRpc('uac:rejectPendingItem', 'store', req.id, standaloneReasons[req.id] || '');
                            setStandaloneBanner(`Rejected "${req.title}".`);
                            await loadStandalonePending();
                          } catch (err) {
                            setStandaloneBanner(err instanceof Error ? err.message : String(err));
                          } finally {
                            setStandaloneBusyId(null);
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
  }

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '6px 12px',
          background: '#f5f7fa',
          borderBottom: '1px solid #c3cbd7',
        }}
      >
        <div className="segmented-group">
          <button
            type="button"
            className={`segmented-btn ${approvalFilter === 'all' ? 'active' : ''}`}
            onClick={() => setApprovalFilter('all')}
          >
            All ({visibleUploads.length + visibleStoreReqs.length})
          </button>
          <button
            type="button"
            className={`segmented-btn ${approvalFilter === 'uploads' ? 'active' : ''}`}
            onClick={() => setApprovalFilter('uploads')}
          >
            Uploads ({approvals?.uploads.length ?? 0})
          </button>
          <button
            type="button"
            className={`segmented-btn ${approvalFilter === 'store' ? 'active' : ''}`}
            onClick={() => setApprovalFilter('store')}
          >
            Store Requests ({approvals?.storeRequests.length ?? 0})
          </button>
        </div>
        <span style={{ fontSize: 11, color: '#475569' }}>
          Review staged uploads & *arr queue requests before committing to storage
        </span>
      </div>

      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'grid',
          gridTemplateColumns: '1.2fr 1fr',
          background: '#ffffff',
        }}
      >
        {/* Left Queue Table */}
        <div className="rtunes-table-container" style={{ borderRight: '1px solid #b8c0cc' }}>
          <table className="rtunes-table">
            <thead>
              <tr>
                <th style={{ width: 92 }}>Type</th>
                <th>Title / Release</th>
                <th style={{ width: 110 }}>Requester</th>
                <th style={{ width: 90 }}>Details</th>
              </tr>
            </thead>
            <tbody>
              {visibleUploads.map((up) => {
                const isSel =
                  activeApprovalItem?.kind === 'upload' && activeApprovalItem.item.id === up.id;
                return (
                  <tr
                    key={`upload-${up.id}`}
                    className={isSel ? 'active-row' : undefined}
                    onClick={() => setSelectedApproval({ kind: 'upload', id: up.id })}
                    style={{ cursor: 'pointer' }}
                  >
                    <td>Upload · {up.media_type}</td>
                    <td>{up.title}</td>
                    <td>@{up.requested_by_username}</td>
                    <td>{up.file_count} file(s)</td>
                  </tr>
                );
              })}
              {visibleStoreReqs.map((sr) => {
                const isSel =
                  activeApprovalItem?.kind === 'store' && activeApprovalItem.item.id === sr.id;
                return (
                  <tr
                    key={`store-${sr.id}`}
                    className={isSel ? 'active-row' : undefined}
                    onClick={() => setSelectedApproval({ kind: 'store', id: sr.id })}
                    style={{ cursor: 'pointer' }}
                  >
                    <td>Store · {sr.service}</td>
                    <td>{sr.title}</td>
                    <td>@{sr.requested_by_username}</td>
                    <td>{sr.media_type}</td>
                  </tr>
                );
              })}
              {visibleUploads.length === 0 && visibleStoreReqs.length === 0 && (
                <tr>
                  <td colSpan={4} style={{ textAlign: 'center', padding: 28, color: '#64748b' }}>
                    All caught up — no pending uploads or Store requests awaiting approval.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Right Preview & Action Card */}
        <div style={{ padding: 14, overflowY: 'auto', background: '#eef2f7' }}>
          {activeApprovalItem ? (
            <div className="epod-capacity-card" style={{ background: '#ffffff' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                {activeApprovalItem.kind === 'upload' ? (
                  <Upload size={18} color="#26549a" />
                ) : (
                  <Disc size={18} color="#26549a" />
                )}
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13, color: '#1e293b' }}>
                    {activeApprovalItem.item.title}
                  </div>
                  <div style={{ fontSize: 11, color: '#64748b' }}>
                    Requested by @{activeApprovalItem.item.requested_by_username}
                  </div>
                </div>
              </div>

              {activeApprovalItem.kind === 'upload' ? (
                (() => {
                  const details = parseStagedFiles(activeApprovalItem.item);
                  return (
                    <div style={{ fontSize: 11.5, color: '#334155', lineHeight: 1.55 }}>
                      <div>
                        <strong>Media Type:</strong> {activeApprovalItem.item.media_type}
                      </div>
                      <div>
                        <strong>Target Folder:</strong>{' '}
                        <code>{activeApprovalItem.item.destination_path}</code>
                      </div>
                      <div>
                        <strong>Staged Files ({activeApprovalItem.item.file_count}):</strong>
                      </div>
                      <div
                        style={{
                          maxHeight: 130,
                          overflowY: 'auto',
                          background: '#f8fafc',
                          border: '1px solid #cbd5e1',
                          borderRadius: 4,
                          padding: 6,
                          marginTop: 4,
                          fontFamily: 'monospace',
                          fontSize: 10.5,
                        }}
                      >
                        {details.formattedPaths.length > 0
                          ? details.formattedPaths.map((p, idx) => <div key={idx}>{p}</div>)
                          : activeApprovalItem.item.destination_path}
                      </div>
                    </div>
                  );
                })()
              ) : (
                <div style={{ fontSize: 11.5, color: '#334155', lineHeight: 1.55 }}>
                  <div>
                    <strong>Subtitle / Artist:</strong> {activeApprovalItem.item.subtitle || '—'}
                  </div>
                  <div>
                    <strong>Target *arr Service:</strong>{' '}
                    <span style={{ textTransform: 'uppercase', fontWeight: 700 }}>
                      {activeApprovalItem.item.service}
                    </span>
                  </div>
                  <div>
                    <strong>Media Type:</strong> {activeApprovalItem.item.media_type}
                  </div>
                  <div>
                    <strong>Foreign ID:</strong>{' '}
                    <code>{activeApprovalItem.item.foreign_id || '—'}</code>
                  </div>
                </div>
              )}

              <div style={{ marginTop: 12 }}>
                <label
                  style={{
                    display: 'block',
                    fontSize: 11,
                    fontWeight: 700,
                    color: '#334155',
                    marginBottom: 4,
                  }}
                >
                  Rejection Reason (optional)
                </label>
                <input
                  type="text"
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  placeholder="e.g. Duplicate release or wrong bitrate..."
                  style={{
                    width: '100%',
                    padding: '5px 8px',
                    fontSize: 11.5,
                    border: '1px solid #9ba4b2',
                    borderRadius: 4,
                  }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
                <button
                  type="button"
                  className="aqua-btn"
                  disabled={busy}
                  style={{ color: '#991b1b' }}
                  onClick={() => void handleApproveReject('reject')}
                >
                  <XCircle size={12} /> Reject
                </button>
                <button
                  type="button"
                  className="aqua-btn primary"
                  disabled={busy}
                  onClick={() => void handleApproveReject('approve')}
                >
                  <Check size={12} />{' '}
                  {activeApprovalItem.kind === 'upload'
                    ? 'Approve & Commit Files'
                    : 'Approve & Send to *arr'}
                </button>
              </div>
            </div>
          ) : (
            <div style={{ fontSize: 12, color: '#64748b', textAlign: 'center', marginTop: 40 }}>
              Select a pending item on the left to inspect its details.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
