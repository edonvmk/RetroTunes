import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { ArrQueueItem } from '../../types';
import { formatBytes, invokeRpc } from '../../bridge';
import { AquaBanner, AquaButton } from '../AquaPrimitives';

interface MyStoreRequestRow {
  id: number;
  media_type: string;
  title: string;
  subtitle?: string | null;
  foreign_id?: string | null;
  service: string;
  status?: string | null;
  approval_status?: string | null;
  rejection_reason?: string | null;
  reviewed_at?: string | null;
  created_at?: string | null;
  dismissed_by_requester?: number;
}

interface BadgeStyle {
  label: string;
  background: string;
  color: string;
  border: string;
}

function getMediaTypeLabel(service: string, mediaType?: string): string {
  const svc = (service || '').toLowerCase();
  const type = (mediaType || '').toLowerCase();

  if (svc === 'lidarr' || type === 'album' || type === 'music') return 'Music';
  if (svc === 'radarr' || type === 'movie') return 'Movie';
  if (svc === 'chaptarr' || type === 'book') return 'Book';
  if (svc === 'audiobookshelf' || type === 'audiobook') return 'Audiobook';
  if (svc === 'sonarr' || type === 'series' || type === 'tv') return 'TV';

  const raw = mediaType || service || 'Media';
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

function getRequestStatusMeta(
  row: MyStoreRequestRow
): BadgeStyle & { isRejected: boolean; detail: string | null } {
  const approval = (row.approval_status || '').toLowerCase();
  const status = (row.status || '').toLowerCase();

  if (approval === 'rejected' || status === 'rejected') {
    return {
      isRejected: true,
      label: 'Rejected',
      detail: null,
      background: 'linear-gradient(180deg, #fee2e2 0%, #fecaca 100%)',
      color: '#991b1b',
      border: '#fca5a5',
    };
  }

  if (
    approval === 'pending' ||
    status === 'pending' ||
    status === 'over_quota_pending' ||
    status === 'deferred_quota'
  ) {
    return {
      isRejected: false,
      label: 'Pending Approval',
      detail:
        status === 'over_quota_pending'
          ? 'Over quota'
          : status === 'deferred_quota'
          ? 'Next quota cycle'
          : null,
      background: 'linear-gradient(180deg, #fef9c3 0%, #fde68a 100%)',
      color: '#92400e',
      border: '#eab308',
    };
  }

  if (status === 'downloading') {
    return {
      isRejected: false,
      label: 'Downloading',
      detail: null,
      background: 'linear-gradient(180deg, #dbeafe 0%, #bfdbfe 100%)',
      color: '#1e40af',
      border: '#93c5fd',
    };
  }

  if (approval === 'approved' || status === 'requested') {
    return {
      isRejected: false,
      label: 'Approved',
      detail: null,
      background: 'linear-gradient(180deg, #dcfce7 0%, #bbf7d0 100%)',
      color: '#166534',
      border: '#86efac',
    };
  }

  return {
    isRejected: false,
    label: row.status || row.approval_status || 'Approved',
    detail: null,
    background: 'linear-gradient(180deg, #f8fafc 0%, #e2e8f0 100%)',
    color: '#334155',
    border: '#94a3b8',
  };
}

function formatRequestTimestamp(value?: string | null): { display: string; title: string } {
  if (!value) {
    return { display: '—', title: '' };
  }
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value.trim())
    ? `${value.trim().replace(' ', 'T')}Z`
    : value.trim();
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) {
    return { display: value, title: value };
  }
  return {
    display: parsed.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }),
    title: parsed.toLocaleString(),
  };
}

function isAccessDeniedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /permission denied|forbidden|unauthorized|storeRequest\s*<\s*1|\b401\b|\b403\b/i.test(msg);
}

/**
 * Displays the live Servarr download queue alongside the signed-in requester's
 * Store requests and approval decisions (`store:listMyRequests` /
 * `store:dismissRejection`), degrading gracefully when the caller lacks
 * `storeRequest >= 1`.
 */
export const DownloadsQueueView: React.FC<{
  queue: ArrQueueItem[];
  onRefresh: () => void;
}> = ({ queue, onRefresh }) => {
  const [myRequests, setMyRequests] = useState<MyStoreRequestRow[]>([]);
  const [requestsLoading, setRequestsLoading] = useState(false);
  const [requestsRestricted, setRequestsRestricted] = useState(false);
  const [requestsError, setRequestsError] = useState<string | null>(null);
  const [dismissingId, setDismissingId] = useState<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadMyRequests = useCallback(async () => {
    if (mountedRef.current) {
      setRequestsLoading(true);
      setRequestsError(null);
    }
    try {
      const rows = await invokeRpc<MyStoreRequestRow[]>('store:listMyRequests');
      if (!mountedRef.current) return;
      setMyRequests(Array.isArray(rows) ? rows : []);
      setRequestsRestricted(false);
    } catch (err) {
      if (!mountedRef.current) return;
      setMyRequests([]);
      if (isAccessDeniedError(err)) {
        setRequestsRestricted(true);
      } else {
        setRequestsRestricted(false);
        setRequestsError(err instanceof Error ? err.message : 'Unable to load Store requests.');
      }
    } finally {
      if (mountedRef.current) {
        setRequestsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadMyRequests();
  }, [loadMyRequests]);

  const handleRefreshAll = () => {
    onRefresh();
    void loadMyRequests();
  };

  const handleDismiss = async (requestId: number) => {
    setDismissingId(requestId);
    setRequestsError(null);
    try {
      await invokeRpc('store:dismissRejection', requestId);
      await loadMyRequests();
    } catch (err) {
      if (mountedRef.current) {
        setRequestsError(err instanceof Error ? err.message : 'Unable to dismiss request.');
      }
    } finally {
      if (mountedRef.current) {
        setDismissingId(null);
      }
    }
  };

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', background: '#ffffff', overflow: 'hidden' }}>
      <div
        style={{
          height: 36,
          flexShrink: 0,
          padding: '0 16px',
          background: 'linear-gradient(180deg, #f3f5f9 0%, #d8dfe9 100%)',
          borderBottom: '1px solid #9aa4b4',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <strong>Active Downloads</strong>
        <AquaButton onClick={handleRefreshAll}>
          <RefreshCw size={12} /> Refresh
        </AquaButton>
      </div>

      <div
        className="rtunes-table-container"
        style={{
          flex: queue.length === 0 ? '0 0 auto' : '1 1 45%',
          minHeight: queue.length === 0 ? 'auto' : 140,
        }}
      >
        <table className="rtunes-table">
          <thead>
            <tr>
              <th style={{ width: 90 }}>Type</th>
              <th>Title</th>
              <th style={{ width: 110 }}>Status</th>
              <th style={{ width: 200 }}>Progress</th>
              <th style={{ width: 120 }}>Remaining</th>
              <th style={{ width: 100 }}>Time Left</th>
              <th style={{ width: 110 }}>Format</th>
            </tr>
          </thead>
          <tbody>
            {queue.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ textAlign: 'center', padding: 32, color: '#64748b' }}>
                  No active downloads.
                </td>
              </tr>
            ) : (
              queue.map((item) => {
                const typeLabel = getMediaTypeLabel(item.service);
                const rawPct = Number(item.progressPercent);
                const clampedPct = Number.isFinite(rawPct)
                  ? Math.max(0, Math.min(100, rawPct))
                  : 0;
                const displayPct = Math.round(clampedPct);
                return (
                  <tr key={item.id}>
                    <td>
                      <span className="aqua-dev-badge">{typeLabel}</span>
                    </td>
                    <td style={{ fontWeight: 600 }}>{item.title}</td>
                    <td>{item.status}</td>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingRight: 4 }}>
                        <div className="aqua-progress-track" style={{ flex: 1, minWidth: 68 }}>
                          <div
                            className="aqua-progress-fill"
                            style={{ width: `${clampedPct}%` }}
                          />
                        </div>
                        <span
                          style={{
                            fontSize: 10.5,
                            fontFamily: 'var(--font-mono)',
                            fontVariantNumeric: 'tabular-nums',
                            minWidth: 42,
                            textAlign: 'right',
                            flexShrink: 0,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {displayPct}%
                        </span>
                      </div>
                    </td>
                    <td>
                      {formatBytes(item.sizeLeftBytes)} / {formatBytes(item.sizeBytes)}
                    </td>
                    <td style={{ fontFamily: 'var(--font-mono)' }}>{item.timeleft}</td>
                    <td>{item.quality}</td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div
        style={{
          height: 32,
          flexShrink: 0,
          padding: '0 16px',
          background: 'linear-gradient(180deg, #f3f5f9 0%, #d8dfe9 100%)',
          borderTop: '1px solid #9aa4b4',
          borderBottom: '1px solid #9aa4b4',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <strong style={{ fontSize: 12 }}>
          My Requests &amp; Decisions
          {!requestsRestricted && myRequests.length > 0 ? ` (${myRequests.length})` : ''}
        </strong>
        {requestsLoading && (
          <span style={{ fontSize: 10.5, color: '#475569' }}>Updating…</span>
        )}
      </div>

      {requestsError && (
        <div style={{ padding: '8px 16px 0', background: '#ffffff', flexShrink: 0 }}>
          <AquaBanner tone="warn">{requestsError}</AquaBanner>
        </div>
      )}

      <div
        className="rtunes-table-container"
        style={{ flex: '1 1 55%', minHeight: 160 }}
      >
        <table className="rtunes-table">
          <thead>
            <tr>
              <th style={{ width: 108, cursor: 'default' }}>Type</th>
              <th style={{ cursor: 'default' }}>Title</th>
              <th style={{ width: 136, cursor: 'default' }}>Status</th>
              <th style={{ width: 145, cursor: 'default' }}>Requested</th>
              <th style={{ width: 88, textAlign: 'right', cursor: 'default' }}>Action</th>
            </tr>
          </thead>
          <tbody>
            {requestsRestricted ? (
              <tr>
                <td colSpan={5} style={{ textAlign: 'center', padding: 28, color: '#64748b' }}>
                  Store request history is unavailable for your account role.
                </td>
              </tr>
            ) : myRequests.length === 0 ? (
              <tr>
                <td colSpan={5} style={{ textAlign: 'center', padding: 28, color: '#64748b' }}>
                  {requestsLoading ? 'Loading your requests…' : 'No Store requests yet.'}
                </td>
              </tr>
            ) : (
              myRequests.map((item) => {
                const typeLabel = getMediaTypeLabel(item.service, item.media_type);
                const statusMeta = getRequestStatusMeta(item);
                const timestamp = formatRequestTimestamp(item.created_at);
                const reasonText = (item.rejection_reason || '').trim();
                const typeDetail =
                  item.media_type && item.service && item.media_type.toLowerCase() !== item.service.toLowerCase()
                    ? `${item.media_type} · ${item.service}`
                    : item.service || item.media_type;

                return (
                  <tr key={item.id}>
                    <td style={{ verticalAlign: 'middle', padding: '5px 7px' }} title={typeDetail}>
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
                        <span className="aqua-dev-badge">{typeLabel}</span>
                        <span
                          style={{
                            fontSize: 9.5,
                            color: '#64748b',
                            lineHeight: 1.2,
                            maxWidth: '100%',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {item.service || item.media_type}
                        </span>
                      </div>
                    </td>
                    <td
                      style={{
                        whiteSpace: 'normal',
                        verticalAlign: 'middle',
                        padding: '5px 7px',
                        lineHeight: 1.35,
                      }}
                    >
                      <div style={{ fontWeight: 600, color: '#1e293b' }}>{item.title}</div>
                      {item.subtitle && (
                        <div style={{ fontSize: 10.5, color: '#64748b' }}>{item.subtitle}</div>
                      )}
                      {reasonText && (
                        <AquaBanner
                          tone={statusMeta.isRejected ? 'danger' : 'warn'}
                          style={{
                            marginTop: 4,
                            padding: '3px 7px',
                            fontSize: 10.5,
                            justifyContent: 'flex-start',
                            gap: 4,
                          }}
                        >
                          <span>
                            <strong>Reason:</strong> {reasonText}
                          </span>
                        </AquaBanner>
                      )}
                    </td>
                    <td style={{ verticalAlign: 'middle', padding: '5px 7px' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
                        <span
                          title={statusMeta.detail || statusMeta.label}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            padding: '1px 7px',
                            borderRadius: 999,
                            fontSize: 10,
                            fontWeight: 700,
                            background: statusMeta.background,
                            color: statusMeta.color,
                            border: `1px solid ${statusMeta.border}`,
                            boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.75)',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {statusMeta.label}
                        </span>
                        {statusMeta.detail && (
                          <span style={{ fontSize: 9.5, color: '#64748b' }}>{statusMeta.detail}</span>
                        )}
                      </div>
                    </td>
                    <td
                      title={timestamp.title}
                      style={{
                        verticalAlign: 'middle',
                        fontSize: 10.5,
                        color: '#475569',
                        fontFamily: 'var(--font-mono)',
                      }}
                    >
                      {timestamp.display}
                    </td>
                    <td style={{ verticalAlign: 'middle', textAlign: 'right', padding: '5px 7px' }}>
                      {statusMeta.isRejected ? (
                        <AquaButton
                          size="sm"
                          disabled={dismissingId === item.id}
                          onClick={() => void handleDismiss(item.id)}
                        >
                          {dismissingId === item.id ? 'Dismissing…' : 'Dismiss'}
                        </AquaButton>
                      ) : (
                        <span style={{ color: '#94a3b8' }}>—</span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
