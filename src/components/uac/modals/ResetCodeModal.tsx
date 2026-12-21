import React from 'react';
import { X } from 'lucide-react';

interface ResetCodeModalProps {
  username: string;
  code: string;
  expiresAt: string | number;
  onClose: () => void;
}

/**
 * Formats an epoch timestamp (ms number or numeric string) or ISO date string
 * into a readable locale date/time string with a safe fallback.
 */
function formatExpiry(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') {
    return 'Unknown';
  }
  const asNum = typeof value === 'number' ? value : /^\d+$/.test(value.trim()) ? Number(value.trim()) : NaN;
  const date = Number.isFinite(asNum) ? new Date(asNum) : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return String(value);
  }
  return date.toLocaleString();
}

export const ResetCodeModal: React.FC<ResetCodeModalProps> = ({
  username,
  code,
  expiresAt,
  onClose,
}) => {
  return (
    <div className="aqua-modal-backdrop" onClick={onClose}>
      <div
        className="aqua-window"
        style={{ width: 390 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="aqua-window-titlebar">
          <span>One-Time Password Reset Code</span>
          <button type="button" className="aqua-btn" onClick={onClose}>
            <X size={12} />
          </button>
        </div>
        <div style={{ padding: 14 }}>
          <p style={{ fontSize: 12, margin: '0 0 8px 0' }}>
            Share this one-time reset code with <strong>@{username}</strong> so they can set a new password from the Sign-In dialog:
          </p>
          <div
            style={{
              fontFamily: 'monospace',
              fontSize: 18,
              fontWeight: 700,
              letterSpacing: 2,
              textAlign: 'center',
              padding: '10px 12px',
              background: '#edf3fe',
              border: '1px solid #9db8ea',
              borderRadius: 5,
              color: '#1e3a8a',
            }}
          >
            {code}
          </div>
          <div style={{ fontSize: 10.5, color: '#64748b', marginTop: 6 }}>
            Expires: {formatExpiry(expiresAt)}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
            <button type="button" className="aqua-btn primary" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
