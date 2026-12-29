import React from 'react';
import { X } from 'lucide-react';
import { AquaButton } from '../../AquaPrimitives';

interface ResetCodeModalProps {
  username: string;
  code: string;
  expiresAt: string | number;
  onClose: () => void;
}

interface FormattedExpiry {
  label: string;
  relative: string | null;
  expired: boolean;
  fullTitle?: string;
}

/**
 * Parses an ISO-8601 string, SQLite UTC datetime, or numeric epoch timestamp
 * (ms or seconds) into a `Date`, returning `null` if invalid.
 *
 * @param value - Raw expiry timestamp from `uac:generateResetCode`.
 * @returns Parsed `Date` instance, or `null` when missing/unparseable.
 */
function parseExpiryDate(value: string | number | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    const ms = value < 1e11 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  const trimmed = value.trim();
  if (!trimmed) return null;

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num <= 0) return null;
    const ms = num < 1e11 ? num * 1000 : num;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  // Normalize SQLite UTC format ("YYYY-MM-DD HH:MM:SS") to ISO-8601 UTC.
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}Z`
    : trimmed;
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Formats a reset code expiration timestamp into a human-readable local date/time
 * (`dateStyle: 'medium', timeStyle: 'short'`) plus a compact relative remaining hint.
 * Never leaks raw ISO-8601 or numeric epoch strings.
 *
 * @param value - ISO-8601 string or epoch ms/s timestamp.
 * @returns Structured formatted label, relative hint, and expiration flag.
 * @calledBy ResetCodeModal
 * @calls parseExpiryDate
 */
function formatExpiry(value: string | number | null | undefined): FormattedExpiry {
  const date = parseExpiryDate(value);
  if (!date) {
    return { label: 'Unknown', relative: null, expired: false };
  }

  let label: string;
  try {
    label = date.toLocaleString(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  } catch {
    label = date.toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }

  const diffMs = date.getTime() - Date.now();
  let relative: string;
  let expired = false;
  if (diffMs <= 0) {
    relative = 'Expired';
    expired = true;
  } else if (diffMs < 60_000) {
    relative = '< 1 min';
  } else if (diffMs < 3_600_000) {
    relative = `~${Math.max(1, Math.round(diffMs / 60_000))} min`;
  } else if (diffMs < 86_400_000) {
    const totalMins = Math.round(diffMs / 60_000);
    const hrs = Math.floor(totalMins / 60);
    const remMins = totalMins % 60;
    relative = remMins >= 5 ? `~${hrs}h ${remMins}m` : `~${hrs} hr`;
  } else {
    const days = Math.round(diffMs / 86_400_000);
    relative = `~${days} ${days === 1 ? 'day' : 'days'}`;
  }

  return {
    label,
    relative,
    expired,
    fullTitle: date.toLocaleString(),
  };
}

/**
 * Snow Leopard Aqua modal displaying a generated one-time password reset code
 * and its human-readable local expiration time.
 *
 * @calledBy UacWorkspaceView
 * @calls formatExpiry, AquaButton
 */
export const ResetCodeModal: React.FC<ResetCodeModalProps> = ({
  username,
  code,
  expiresAt,
  onClose,
}) => {
  const expiry = formatExpiry(expiresAt);

  return (
    <div className="aqua-modal-backdrop" onClick={onClose}>
      <div
        className="aqua-window"
        style={{ width: 390 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="aqua-window-titlebar">
          <span>One-Time Password Reset Code</span>
          <AquaButton onClick={onClose} style={{ padding: '1px 6px' }} aria-label="Close">
            <X size={12} />
          </AquaButton>
        </div>
        <div style={{ padding: 14 }}>
          <p style={{ fontSize: 12, margin: '0 0 8px 0', color: '#1e293b' }}>
            Share this one-time reset code with <strong>@{username}</strong> so they can set a new password from the Sign-In dialog:
          </p>
          <div
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: 18,
              fontWeight: 700,
              letterSpacing: 2,
              textAlign: 'center',
              padding: '10px 12px',
              background: '#edf3fe',
              border: '1px solid #9db8ea',
              borderRadius: 5,
              color: '#1e3a8a',
              userSelect: 'all',
            }}
          >
            {code}
          </div>
          <div
            style={{
              fontSize: 11,
              color: expiry.expired ? '#b91c1c' : '#475569',
              marginTop: 8,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
            title={expiry.fullTitle}
          >
            <span>
              <strong>Expires:</strong> {expiry.label}
            </span>
            {expiry.relative && (
              <span
                style={{
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: expiry.expired ? '#b91c1c' : '#334155',
                  whiteSpace: 'nowrap',
                }}
              >
                ({expiry.relative})
              </span>
            )}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
            <AquaButton variant="primary" onClick={onClose}>
              Done
            </AquaButton>
          </div>
        </div>
      </div>
    </div>
  );
};
