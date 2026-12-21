import React, { useEffect, useState } from 'react';
import { HardDrive, KeyRound, Lock, RefreshCw, Server, ShieldCheck, X } from 'lucide-react';
import type { RemoteAuthInfo } from '../types';
import {
  getConfiguredRemoteServerUrl,
  loginWithPassword,
  loginWithPin,
  normalizeServerUrl,
  probeRemoteServerAuth,
  resetPasswordWithCode,
  resetSharedEventSource,
  setConfiguredRemoteServerUrl,
  setupServerMasterAccount,
} from '../bridge';

interface ServerSetupModalProps {
  serverUrl?: string;
  onCompleted: () => void;
  onClose?: () => void;
}

export const ServerSetupModal: React.FC<ServerSetupModalProps> = ({
  serverUrl,
  onCompleted,
  onClose,
}) => {
  const [username, setUsername] = useState('admin');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [accessMode, setAccessMode] = useState<'local-accounts' | 'guest-lan'>('local-accounts');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!username.trim()) {
      setError('Username is required.');
      return;
    }
    if (password.length < 4) {
      setError('Password must be at least 4 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      const res = await setupServerMasterAccount(
        {
          username: username.trim(),
          displayName: displayName.trim() || username.trim(),
          email: email.trim(),
          password,
          accessMode,
          allowGuestRoadie: accessMode === 'guest-lan',
        },
        serverUrl
      );
      if (!res.ok) {
        setError(res.error || 'Server setup failed.');
        return;
      }
      onCompleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="aqua-modal-backdrop" style={{ zIndex: 10020 }}>
      <div className="aqua-window" style={{ width: 470, maxWidth: '94vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="aqua-window-titlebar">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <ShieldCheck size={14} /> Set Up Your RetroTunes Server
          </span>
          {onClose && (
            <button className="aqua-btn" onClick={onClose} style={{ padding: '1px 6px' }}>
              <X size={13} />
            </button>
          )}
        </div>
        <form onSubmit={handleSubmit} style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 11 }}>
          <div style={{ fontSize: 12, color: '#334155', lineHeight: 1.45 }}>
            Create the initial <strong>Label</strong> super-admin account for{' '}
            <code>{serverUrl || 'this server'}</code>.
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div>
              <label style={{ display: 'block', fontSize: 11, fontWeight: 700, marginBottom: 4 }}>
                Username *
              </label>
              <input
                className="aqua-input"
                style={{ width: '100%' }}
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 11, fontWeight: 700, marginBottom: 4 }}>
                Display Name
              </label>
              <input
                className="aqua-input"
                style={{ width: '100%' }}
                placeholder="Studio Owner"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </div>
          </div>

          <div>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 700, marginBottom: 4 }}>
              Email (Optional)
            </label>
            <input
              type="email"
              className="aqua-input"
              style={{ width: '100%' }}
              placeholder="owner@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div>
              <label style={{ display: 'block', fontSize: 11, fontWeight: 700, marginBottom: 4 }}>
                Password *
              </label>
              <input
                type="password"
                className="aqua-input"
                style={{ width: '100%' }}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 11, fontWeight: 700, marginBottom: 4 }}>
                Confirm Password *
              </label>
              <input
                type="password"
                className="aqua-input"
                style={{ width: '100%' }}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
            </div>
          </div>

          <div className="epod-capacity-card" style={{ padding: 10 }}>
            <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 6 }}>Default Household / LAN Access Policy:</div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 11.5, marginBottom: 5, cursor: 'pointer' }}>
              <input
                type="radio"
                name="rtunes-access-mode"
                checked={accessMode === 'local-accounts'}
                onChange={() => setAccessMode('local-accounts')}
              />
              <span>Require Login (Private multi-user accounts)</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 11.5, cursor: 'pointer' }}>
              <input
                type="radio"
                name="rtunes-access-mode"
                checked={accessMode === 'guest-lan'}
                onChange={() => setAccessMode('guest-lan')}
              />
              <span>Allow Guest LAN Roadie Playback (Read-only guests + admin login)</span>
            </label>
          </div>

          {error && <div style={{ fontSize: 11.5, color: '#b91c1c', fontWeight: 700 }}>{error}</div>}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
            {onClose && (
              <button type="button" className="aqua-btn" onClick={onClose}>
                Cancel
              </button>
            )}
            <button type="submit" className="aqua-btn primary" disabled={busy}>
              {busy ? 'Creating Label Account...' : 'Create Master Account & Enter'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface UnifiedAuthModalProps {
  serverUrl?: string;
  authInfo: RemoteAuthInfo | null;
  onAuthInfoChanged?: (info: RemoteAuthInfo, serverUrl?: string) => void;
  onSwitchToSetup?: (serverUrl?: string) => void;
  onUnlocked: () => void;
  onClose?: () => void;
  onContinueAsGuest?: () => void;
  dismissable?: boolean;
  embedded?: boolean;
  showUrlBar?: boolean;
}

type AuthModalMode = 'local-accounts' | 'local-pin';

function resolvePreferredAuthMode(info: RemoteAuthInfo | null): AuthModalMode {
  if (!info) return 'local-accounts';
  if (info.authMode === 'local-pin') return 'local-pin';
  return 'local-accounts';
}

function formatServerHostPort(raw?: string): string {
  const cleaned = normalizeServerUrl(raw);
  if (cleaned) {
    try {
      return new URL(cleaned).host;
    } catch {
      return cleaned;
    }
  }
  if (typeof window !== 'undefined' && window.location?.host && window.location.port !== '5173') {
    return window.location.host;
  }
  return '';
}

/**
 * Reusable Aqua authentication dialog supporting username/password login, reset-code recovery,
 * optional PIN unlock (when `authMode === 'local-pin'`), and optional guest continuation.
 * When `dismissable={false}` (or `onClose` is omitted), close/cancel controls and backdrop
 * dismissal are completely disabled so callers cannot escape to `Local Owner`.
 * @calledBy ModalHost.tsx, ServerSignInGate
 * @calls probeRemoteServerAuth, loginWithPassword, loginWithPin, resetPasswordWithCode
 */
export const UnifiedAuthModal: React.FC<UnifiedAuthModalProps> = ({
  serverUrl,
  authInfo,
  onAuthInfoChanged,
  onSwitchToSetup,
  onUnlocked,
  onClose,
  onContinueAsGuest,
  dismissable = true,
  embedded = false,
  showUrlBar: showUrlBarOverride,
}) => {
  const initialTargetUrl = normalizeServerUrl(serverUrl) || getConfiguredRemoteServerUrl();
  const [targetUrl, setTargetUrl] = useState(initialTargetUrl);
  const [localAuthInfo, setLocalAuthInfo] = useState<RemoteAuthInfo | null>(authInfo);
  const [mode, setMode] = useState<AuthModalMode>(() => resolvePreferredAuthMode(authInfo));
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [resetMode, setResetMode] = useState(false);
  const [resetCode, setResetCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLocalAuthInfo(authInfo);
    if (authInfo) {
      setMode(resolvePreferredAuthMode(authInfo));
    }
  }, [authInfo]);

  const effectiveTargetUrl = normalizeServerUrl(targetUrl) || normalizeServerUrl(serverUrl) || '';

  const runDetectServer = async (rawUrl?: string) => {
    const clean = normalizeServerUrl(rawUrl ?? targetUrl);
    if (!clean) {
      setProbeError('Enter a server URL (e.g. http://192.168.1.20:8000).');
      return;
    }
    setTargetUrl(clean);
    setProbing(true);
    setProbeError(null);
    try {
      const info = await probeRemoteServerAuth(clean);
      setConfiguredRemoteServerUrl(clean);
      resetSharedEventSource();
      setLocalAuthInfo(info);
      setMode(resolvePreferredAuthMode(info));
      onAuthInfoChanged?.(info, clean);
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : String(err));
    } finally {
      setProbing(false);
    }
  };

  useEffect(() => {
    if (initialTargetUrl) {
      void runDetectServer(initialTargetUrl);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const urlForAuth = effectiveTargetUrl || undefined;
      if (urlForAuth) setConfiguredRemoteServerUrl(urlForAuth);
      const res = await loginWithPassword(username.trim(), password, urlForAuth);
      if (!res.ok) {
        setError(res.error || 'Invalid username or password.');
        return;
      }
      onUnlocked();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const urlForAuth = effectiveTargetUrl || undefined;
      const res = await resetPasswordWithCode(
        { username: username.trim(), code: resetCode.trim(), newPassword },
        urlForAuth
      );
      if (!res.ok) {
        setError(res.error || 'Invalid or expired reset code.');
        return;
      }
      setResetMode(false);
      setResetCode('');
      setNewPassword('');
      setPassword('');
      setNotice('Password updated. Sign in with your new password.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const urlForAuth = effectiveTargetUrl || undefined;
      if (urlForAuth) setConfiguredRemoteServerUrl(urlForAuth);
      const res = await loginWithPin(pin, urlForAuth);
      if (!res.ok) {
        setError(res.error || 'Invalid PIN.');
        return;
      }
      onUnlocked();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const canDismiss = Boolean(onClose) && dismissable;
  const allowGuest = localAuthInfo?.allowGuestRoadie === true;
  const guestHandler = allowGuest ? onContinueAsGuest || (canDismiss ? onClose : undefined) : undefined;
  const showGuestButton = Boolean(guestHandler);
  const showCancelButton = !showGuestButton && canDismiss && Boolean(onClose);
  const showPinTab = localAuthInfo?.authMode === 'local-pin';
  const effectiveMode: AuthModalMode = showPinTab ? mode : 'local-accounts';
  const displayServerAddress = formatServerHostPort(effectiveTargetUrl || serverUrl);
  const isElectron = typeof window !== 'undefined' && Boolean(window.rtunesElectron?.invoke);
  const showUrlBar =
    showUrlBarOverride !== undefined
      ? showUrlBarOverride
      : isElectron;

  const windowCard = (
      <div className="aqua-window" style={{ width: 450, maxWidth: '94vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="aqua-window-titlebar">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Lock size={13} />{' '}
            {localAuthInfo?.serverName ? `Sign In — ${localAuthInfo.serverName}` : 'Sign In to RetroTunes Server'}
          </span>
          {canDismiss && onClose && (
            <button type="button" className="aqua-btn" onClick={onClose} style={{ padding: '1px 6px' }}>
              <X size={13} />
            </button>
          )}
        </div>

        {showUrlBar ? (
          <div
            style={{
              padding: '10px 18px 8px',
              borderBottom: '1px solid #d4dae3',
              background: '#f3f6fa',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Server size={13} color="#475569" />
              <input
                className="aqua-input"
                style={{ flex: 1, fontSize: 11.5 }}
                placeholder="http://192.168.1.20:8000"
                value={targetUrl}
                onChange={(e) => setTargetUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void runDetectServer();
                  }
                }}
              />
              <button
                type="button"
                className="aqua-btn"
                style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                disabled={probing}
                onClick={() => void runDetectServer()}
              >
                <RefreshCw size={11} /> {probing ? 'Probing...' : 'Detect'}
              </button>
            </div>
            {probeError && (
              <div style={{ fontSize: 11, color: '#b91c1c' }}>
                Could not probe server ({probeError}). Check host/port or sign in directly below.
              </div>
            )}
            {localAuthInfo?.needsSetup && (
              <div className="aqua-banner warn" style={{ padding: '6px 9px', fontSize: 11.5 }}>
                <span>Server has no master account yet.</span>
                {onSwitchToSetup && (
                  <button
                    type="button"
                    className="aqua-btn primary"
                    style={{ fontSize: 11, padding: '2px 8px' }}
                    onClick={() => onSwitchToSetup(effectiveTargetUrl || undefined)}
                  >
                    Create Master Account...
                  </button>
                )}
              </div>
            )}
          </div>
        ) : (
          (displayServerAddress || localAuthInfo?.needsSetup) && (
            <div
              style={{
                padding: '9px 18px',
                borderBottom: '1px solid #d4dae3',
                background: '#f3f6fa',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              {displayServerAddress && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: '#334155' }}>
                  <Server size={12} color="#475569" />
                  <span style={{ fontWeight: 600 }}>Server:</span>
                  <code style={{ fontWeight: 600, color: '#1e293b' }}>{displayServerAddress}</code>
                </div>
              )}
              {localAuthInfo?.needsSetup && (
                <div className="aqua-banner warn" style={{ padding: '6px 9px', fontSize: 11.5 }}>
                  <span>Server has no master account yet.</span>
                  {onSwitchToSetup && (
                    <button
                      type="button"
                      className="aqua-btn primary"
                      style={{ fontSize: 11, padding: '2px 8px' }}
                      onClick={() => onSwitchToSetup(effectiveTargetUrl || undefined)}
                    >
                      Create Master Account...
                    </button>
                  )}
                </div>
              )}
            </div>
          )
        )}

        {showPinTab && (
          <div style={{ display: 'flex', padding: '12px 18px 0' }}>
            <div className="segmented-group" style={{ display: 'flex', width: '100%' }}>
              <button
                type="button"
                className={`segmented-btn ${effectiveMode === 'local-accounts' ? 'active' : ''}`}
                style={{ flex: 1, fontSize: 11 }}
                onClick={() => {
                  setMode('local-accounts');
                  setError(null);
                }}
              >
                Account Sign-In
              </button>
              <button
                type="button"
                className={`segmented-btn ${effectiveMode === 'local-pin' ? 'active' : ''}`}
                style={{ flex: 1, fontSize: 11 }}
                onClick={() => {
                  setMode('local-pin');
                  setResetMode(false);
                  setError(null);
                }}
              >
                Access PIN
              </button>
            </div>
          </div>
        )}

        {effectiveMode === 'local-accounts' && !resetMode && (
          <form onSubmit={handlePasswordLogin} style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 11 }}>
            <div style={{ fontSize: 12, color: '#334155' }}>
              Sign in with your RetroTunes account credentials.
            </div>
            <input
              className="aqua-input"
              autoFocus
              placeholder="Username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
            <input
              type="password"
              className="aqua-input"
              placeholder="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            {notice && <div style={{ fontSize: 11.5, color: '#15803d', fontWeight: 600 }}>{notice}</div>}
            {error && <div style={{ fontSize: 11.5, color: '#b91c1c', fontWeight: 600 }}>{error}</div>}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                className="aqua-btn"
                style={{ fontSize: 11 }}
                onClick={() => {
                  setResetMode(true);
                  setError(null);
                }}
              >
                <KeyRound size={12} /> Have a Reset Code?
              </button>
              <div style={{ display: 'flex', gap: 8 }}>
                {showGuestButton && guestHandler && (
                  <button type="button" className="aqua-btn" onClick={guestHandler}>
                    Continue as Guest
                  </button>
                )}
                {showCancelButton && onClose && (
                  <button type="button" className="aqua-btn" onClick={onClose}>
                    Cancel
                  </button>
                )}
                <button type="submit" className="aqua-btn primary" disabled={busy || !username.trim() || !password}>
                  {busy ? 'Signing In...' : 'Sign In'}
                </button>
              </div>
            </div>
          </form>
        )}

        {effectiveMode === 'local-accounts' && resetMode && (
          <form onSubmit={handleResetSubmit} style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 11 }}>
            <div style={{ fontSize: 12, color: '#334155' }}>
              Enter your username, admin-issued reset code, and a new password.
            </div>
            <input
              className="aqua-input"
              placeholder="Username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
            <input
              className="aqua-input"
              placeholder="One-Time Reset Code"
              value={resetCode}
              onChange={(e) => setResetCode(e.target.value)}
            />
            <input
              type="password"
              className="aqua-input"
              placeholder="New Password (min 4 chars)"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
            {error && <div style={{ fontSize: 11.5, color: '#b91c1c', fontWeight: 600 }}>{error}</div>}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <button type="button" className="aqua-btn" onClick={() => setResetMode(false)}>
                Back to Sign In
              </button>
              <button
                type="submit"
                className="aqua-btn primary"
                disabled={busy || !username.trim() || !resetCode.trim() || newPassword.length < 4}
              >
                {busy ? 'Resetting...' : 'Reset Password'}
              </button>
            </div>
          </form>
        )}

        {effectiveMode === 'local-pin' && (
          <form onSubmit={handlePinSubmit} style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 11 }}>
            <div style={{ fontSize: 12, color: '#334155' }}>
              Enter the rTunes server access PIN to unlock API and media streaming access.
            </div>
            <input
              type="password"
              className="aqua-input"
              autoFocus
              placeholder="Enter PIN..."
              value={pin}
              onChange={(e) => setPin(e.target.value)}
            />
            {error && <div style={{ fontSize: 11.5, color: '#b91c1c', fontWeight: 600 }}>{error}</div>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              {showGuestButton && guestHandler && (
                <button type="button" className="aqua-btn" onClick={guestHandler}>
                  Continue as Guest
                </button>
              )}
              {showCancelButton && onClose && (
                <button type="button" className="aqua-btn" onClick={onClose}>
                  Cancel
                </button>
              )}
              <button type="submit" className="aqua-btn primary" disabled={busy || !pin.trim()}>
                {busy ? 'Unlocking...' : 'Unlock'}
              </button>
            </div>
          </form>
        )}
      </div>
  );

  if (embedded) {
    return windowCard;
  }

  return (
    <div
      className="aqua-modal-backdrop"
      style={{ zIndex: 10015 }}
      onClick={canDismiss ? onClose : undefined}
    >
      {windowCard}
    </div>
  );
};

export interface ServerSignInGateProps {
  serverUrl?: string;
  authInfo: RemoteAuthInfo | null;
  onAuthInfoChanged?: (info: RemoteAuthInfo, serverUrl?: string) => void;
  onSwitchToSetup?: (serverUrl?: string) => void;
  onUnlocked: () => void;
  onContinueAsGuest?: () => void;
  allowChangeServerUrl?: boolean;
}

/**
 * Full-screen Snow Leopard Aqua brushed-metal sign-in gate for RBAC-protected RetroTunes servers.
 * Strictly non-dismissable (no close/cancel escape to `Local Owner`). Renders `Continue as Guest`
 * only when `authInfo?.allowGuestRoadie === true` and `onContinueAsGuest` is supplied, and reveals
 * the Access PIN tab only when `authInfo?.authMode === 'local-pin'`.
 * @calledBy App.tsx, ModalHost.tsx
 * @calls UnifiedAuthModal, formatServerHostPort
 */
export const ServerSignInGate: React.FC<ServerSignInGateProps> = ({
  serverUrl,
  authInfo,
  onAuthInfoChanged,
  onSwitchToSetup,
  onUnlocked,
  onContinueAsGuest,
  allowChangeServerUrl = false,
}) => {
  const displayAddress = formatServerHostPort(serverUrl || getConfiguredRemoteServerUrl());
  const allowGuest = authInfo?.allowGuestRoadie === true;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="RetroTunes Server Sign-In Required"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10030,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 16,
        padding: 20,
        background:
          'radial-gradient(ellipse at 50% 0%, rgba(255, 255, 255, 0.58) 0%, rgba(255, 255, 255, 0) 62%), linear-gradient(180deg, #dde2ea 0%, #c5ccd7 50%, #aeb7c4 100%)',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 6,
          textAlign: 'center',
        }}
      >
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            padding: '5px 14px',
            borderRadius: 999,
            background: 'linear-gradient(180deg, #f7f9fc 0%, #dfe5ef 100%)',
            border: '1px solid #8a94a3',
            boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.85), 0 1px 3px rgba(15, 23, 42, 0.16)',
            fontSize: 11.5,
            fontWeight: 700,
            color: '#253142',
          }}
        >
          <ShieldCheck size={14} color="#26549a" />
          <span>{authInfo?.serverName || 'RetroTunes Server'}</span>
          {displayAddress && (
            <code
              style={{
                fontWeight: 600,
                fontSize: 11,
                color: '#475569',
                borderLeft: '1px solid #b8c1ce',
                paddingLeft: 8,
              }}
            >
              {displayAddress}
            </code>
          )}
        </div>
        <div
          style={{
            fontSize: 11.5,
            color: '#334155',
            textShadow: '0 1px 0 rgba(255, 255, 255, 0.65)',
          }}
        >
          {allowGuest
            ? 'Sign in with your account or continue as a read-only Guest.'
            : 'Authentication is required to access this RetroTunes server.'}
        </div>
      </div>

      <UnifiedAuthModal
        serverUrl={serverUrl}
        authInfo={authInfo}
        onAuthInfoChanged={onAuthInfoChanged}
        onSwitchToSetup={onSwitchToSetup}
        onUnlocked={onUnlocked}
        onContinueAsGuest={allowGuest ? onContinueAsGuest : undefined}
        dismissable={false}
        embedded
        showUrlBar={allowChangeServerUrl}
      />
    </div>
  );
};

interface ClientOnboardingModalProps {
  onSelectLocal: () => Promise<void>;
  onSelectRemote: (serverUrl: string, info: RemoteAuthInfo) => Promise<void>;
  onDismiss: () => void;
}

export const ClientOnboardingModal: React.FC<ClientOnboardingModalProps> = ({
  onSelectLocal,
  onSelectRemote,
  onDismiss,
}) => {
  const [step, setStep] = useState<'choice' | 'remote'>('choice');
  const [serverUrl, setServerUrl] = useState(() => getConfiguredRemoteServerUrl());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConnectRemote = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = normalizeServerUrl(serverUrl);
    if (!clean) {
      setError('Enter your rTunes-Server URL.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const info = await probeRemoteServerAuth(clean);
      setConfiguredRemoteServerUrl(clean);
      resetSharedEventSource();
      await onSelectRemote(clean, info);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="aqua-modal-backdrop" style={{ zIndex: 10010 }}>
      <div className="aqua-window" style={{ width: 540, maxWidth: '94vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="aqua-window-titlebar">
          <span>Welcome to RetroTunes (rTunes)</span>
          <button className="aqua-btn" onClick={onDismiss} style={{ padding: '1px 6px' }}>
            <X size={13} />
          </button>
        </div>
        <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {step === 'choice' ? (
            <>
              <div style={{ fontSize: 12.5, color: '#1e293b', lineHeight: 1.5 }}>
                Choose how this RetroTunes desktop client should source your media library:
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <button
                  type="button"
                  className="epod-capacity-card"
                  style={{
                    textAlign: 'left',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    padding: 14,
                  }}
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await onSelectLocal();
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 13 }}>
                    <HardDrive size={18} color="#2563eb" />
                    <span>Standalone Local Library</span>
                  </div>
                  <div style={{ fontSize: 11.5, color: '#475569', lineHeight: 1.45 }}>
                    Index local folders or mounted NFS/SMB NAS shares directly and sync USB/MTP ePods.
                  </div>
                </button>

                <button
                  type="button"
                  className="epod-capacity-card"
                  style={{
                    textAlign: 'left',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    padding: 14,
                  }}
                  onClick={() => setStep('remote')}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 13 }}>
                    <Server size={18} color="#16a34a" />
                    <span>Connect to an rTunes Server</span>
                  </div>
                  <div style={{ fontSize: 11.5, color: '#475569', lineHeight: 1.45 }}>
                    Stream &amp; delta-sync your household music/video library from Docker or a host PC.
                  </div>
                </button>
              </div>
            </>
          ) : (
            <form onSubmit={handleConnectRemote} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ fontSize: 12, color: '#334155' }}>
                Enter the URL of your RetroTunes Server to detect authentication and link this client:
              </div>
              <input
                className="aqua-input"
                autoFocus
                placeholder="http://192.168.1.20:8000 or https://rtunes.yourdomain.com"
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
              />
              {error && <div style={{ fontSize: 11.5, color: '#b91c1c', fontWeight: 600 }}>{error}</div>}
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <button type="button" className="aqua-btn" onClick={() => setStep('choice')}>
                  Back
                </button>
                <button type="submit" className="aqua-btn primary" disabled={busy}>
                  {busy ? 'Connecting...' : 'Connect & Detect Server'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
