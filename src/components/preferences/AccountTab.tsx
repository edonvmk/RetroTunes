import React from 'react';
import {
  Activity,
  KeyRound,
  RefreshCw,
} from 'lucide-react';
import {
  UserApiKeyRecord,
} from '../../types';
import {
  getConfiguredRemoteServerUrl,
  getStoredAuthToken,
  invokeRpc,
  loginWithPin,
  logoutServerSession,
  normalizeServerUrl,
} from '../../bridge';
import { PrefsFormContext } from './usePrefsForm';


interface AccountTabProps {
  prefs: PrefsFormContext;
  authState: any;
  callerMe: any;
  onAuthChanged: any;
  onProfileUpdated: any;
  onSignedOut: any;
  onRequestSignIn: any;
  onRequestServerSetup: any;
}

export const AccountTab: React.FC<AccountTabProps> = ({ prefs, authState, callerMe, onAuthChanged, onProfileUpdated, onSignedOut, onRequestSignIn, onRequestServerSetup }) => {
  const {
    isServerContext,
    onClose,
    form,
    setStatusBanner,
    credentialStoreLabel,
    remoteSyncBusy,
    remoteProbe,
    remotePinInput,
    setRemotePinInput,
    remotePinStatus,
    setRemotePinStatus,
    profileDisplayName,
    setProfileDisplayName,
    profileEmail,
    setProfileEmail,
    profilePhone,
    setProfilePhone,
    myListenbrainzToken,
    setMyListenbrainzToken,
    myListenbrainzUsername,
    setMyListenbrainzUsername,
    hasSavedPersonalLbToken,
    setHasSavedPersonalLbToken,
    testingPersonalLb,
    setTestingPersonalLb,
    personalLbTestResult,
    setPersonalLbTestResult,
    scrobbleQueueStats,
    syncingScrobbles,
    setSyncingScrobbles,
    curPassword,
    setCurPassword,
    newPassword,
    setNewPassword,
    confirmPassword,
    setConfirmPassword,
    profileBusy,
    setProfileBusy,
    apiKeys,
    apiKeyLabel,
    setApiKeyLabel,
    apiKeyScopes,
    setApiKeyScopes,
    mintedApiKeyToken,
    setMintedApiKeyToken,
    apiKeyBusy,
    setApiKeyBusy,
    isRemoteClient,
    perms,
    loadScrobbleQueueStats,
    invokeForAccountScope,
    loadMyApiKeys,
    updateField,
    handleProbeRemoteServer,
    handleTriggerRemoteSync,
  } = prefs;


  return (
    <>
            <>
              {isRemoteClient && (
                <div className="aqua-group-box">
                  <strong style={{ display: 'block', marginBottom: 8 }}>
                    Remote rTunes-Server Connection
                  </strong>
                  <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                    <input
                      className="aqua-input"
                      style={{ flex: 1 }}
                      placeholder="http://192.168.1.20:3000 or https://rtunes.yourdomain.com"
                      value={form.dockerServerUrl || ''}
                      onChange={(e) => updateField('dockerServerUrl', e.target.value)}
                    />
                    <button
                      type="button"
                      className="aqua-btn primary"
                      disabled={remoteProbe.loading}
                      onClick={() => void handleProbeRemoteServer()}
                    >
                      {remoteProbe.loading ? 'Detecting...' : 'Detect Server'}
                    </button>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <button
                      type="button"
                      className="aqua-btn"
                      disabled={remoteSyncBusy}
                      onClick={() => void handleTriggerRemoteSync(false)}
                    >
                      {remoteSyncBusy ? 'Syncing...' : 'Sync Library Now'}
                    </button>
                    <button
                      type="button"
                      className="aqua-btn"
                      disabled={remoteSyncBusy}
                      onClick={() => void handleTriggerRemoteSync(true)}
                    >
                      Force Full Re-Sync
                    </button>
                    {remoteProbe.info?.needsSetup && onRequestServerSetup && (
                      <button
                        type="button"
                        className="aqua-btn primary"
                        onClick={() =>
                          onRequestServerSetup(normalizeServerUrl(form.dockerServerUrl) || undefined)
                        }
                      >
                        Create Master Account...
                      </button>
                    )}
                    {onRequestSignIn && (
                      <button
                        type="button"
                        className="aqua-btn primary"
                        onClick={() =>
                          onRequestSignIn(
                            normalizeServerUrl(form.dockerServerUrl) ||
                              getConfiguredRemoteServerUrl() ||
                              undefined,
                            remoteProbe.info
                          )
                        }
                      >
                        {callerMe && !callerMe.isGuest && callerMe.authSource !== 'local-owner'
                          ? 'Switch Account...'
                          : 'Sign In with Account...'}
                      </button>
                    )}
                  </div>
                  {remoteProbe.error && (
                    <div className="aqua-banner danger" style={{ marginTop: 8 }}>
                      Probe error: {remoteProbe.error}
                    </div>
                  )}
                  {remoteProbe.info && (
                    <div className="aqua-banner info" style={{ marginTop: 8 }}>
                      <span>
                        Detected: <strong>{remoteProbe.info.serverName}</strong> ({remoteProbe.info.appMode}) •{' '}
                        {remoteProbe.info.needsSetup
                          ? 'Needs initial master setup'
                          : !remoteProbe.info.authGateEnabled || remoteProbe.info.authMode === 'standalone'
                          ? 'Open access'
                          : remoteProbe.info.authMode}
                      </span>
                    </div>
                  )}
                  {remoteProbe.info?.authGateEnabled && remoteProbe.info.authMode === 'local-pin' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
                      <input
                        type="password"
                        className="aqua-input"
                        style={{ flex: 1 }}
                        placeholder="Enter server access PIN..."
                        value={remotePinInput}
                        onChange={(e) => setRemotePinInput(e.target.value)}
                      />
                      <button
                        type="button"
                        className="aqua-btn primary"
                        onClick={async () => {
                          setRemotePinStatus(null);
                          const res = await loginWithPin(
                            remotePinInput,
                            normalizeServerUrl(form.dockerServerUrl)
                          );
                          if (!res.ok || !res.token) {
                            setRemotePinStatus(res.error || 'PIN unlock failed.');
                            return;
                          }
                          setRemotePinInput('');
                          setRemotePinStatus('PIN verified — bearer token stored.');
                          onProfileUpdated?.();
                        }}
                      >
                        Unlock
                      </button>
                    </div>
                  )}
                  {remotePinStatus && (
                    <div style={{ fontSize: 11, color: '#15803d', fontWeight: 600, marginTop: 6 }}>
                      {remotePinStatus}
                    </div>
                  )}
                </div>
              )}

              <div className="aqua-group-box">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong>{isServerContext ? 'My Account & Profile' : 'Personal Scrobbling (Local Library)'}</strong>
                    {isServerContext && (callerMe?.roles || []).map((r: any) => (
                      <span key={r} className="aqua-dev-badge">
                        {r}
                      </span>
                    ))}
                  </div>
                  {isServerContext && callerMe?.authSource !== 'local-owner' && (
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      {onRequestSignIn && (
                        <button
                          type="button"
                          className={`aqua-btn ${callerMe?.isGuest ? 'primary' : ''}`}
                          onClick={() => {
                            const url =
                              normalizeServerUrl(form.dockerServerUrl) ||
                              getConfiguredRemoteServerUrl() ||
                              undefined;
                            onRequestSignIn(url, remoteProbe.info);
                          }}
                        >
                          {callerMe?.isGuest ? 'Sign In...' : 'Switch Account...'}
                        </button>
                      )}
                      {(!callerMe?.isGuest || Boolean(getStoredAuthToken())) && (
                        <button
                          type="button"
                          className="aqua-btn"
                          style={{ color: '#991b1b' }}
                          onClick={async () => {
                            await logoutServerSession(
                              normalizeServerUrl(form.dockerServerUrl) || undefined
                            );
                            onSignedOut?.();
                            onClose();
                          }}
                        >
                          Sign Out
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {callerMe?.user ? (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10, marginBottom: 12 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                        Display Name (@{callerMe.username}):
                      </label>
                      <input
                        className="aqua-input"
                        style={{ width: '100%' }}
                        value={profileDisplayName}
                        onChange={(e) => setProfileDisplayName(e.target.value)}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                        Email:
                      </label>
                      <input
                        type="email"
                        className="aqua-input"
                        style={{ width: '100%' }}
                        value={profileEmail}
                        onChange={(e) => setProfileEmail(e.target.value)}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                        Phone:
                      </label>
                      <input
                        className="aqua-input"
                        style={{ width: '100%' }}
                        value={profilePhone}
                        onChange={(e) => setProfilePhone(e.target.value)}
                      />
                    </div>
                  </div>
                ) : isServerContext ? (
                  <div style={{ fontSize: 11.5, color: '#475569', marginBottom: 10 }}>
                    Signed in as <strong>{callerMe?.displayName || 'Guest'}</strong> ({callerMe?.authSource || 'guest'}).
                  </div>
                ) : (
                  <div style={{ fontSize: 11.5, color: '#475569', marginBottom: 10 }}>
                    Running in account-free Standalone Local Library mode.
                  </div>
                )}

                {/* Per-User ListenBrainz Credentials */}
                <div style={{ paddingTop: 10, borderTop: '1px solid #d5dce6', marginBottom: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <strong style={{ fontSize: 12 }}>
                      ListenBrainz (Personal Scrobbling &amp; Two-Way Loved Feedback)
                    </strong>
                    <button
                      type="button"
                      className="aqua-btn"
                      disabled={testingPersonalLb}
                      onClick={async () => {
                        setTestingPersonalLb(true);
                        try {
                          const res = await invokeRpc<{
                            ok: boolean;
                            username?: string;
                            message: string;
                            latencyMs: number;
                          }>('uac:testMyListenBrainzToken', myListenbrainzToken);
                          setPersonalLbTestResult({
                            ok: Boolean(res.ok),
                            message: res.message,
                            latencyMs: res.latencyMs || 0,
                          });
                          if (res.ok && res.username) setMyListenbrainzUsername(res.username);
                        } catch (err) {
                          setPersonalLbTestResult({
                            ok: false,
                            message: err instanceof Error ? err.message : String(err),
                            latencyMs: 0,
                          });
                        } finally {
                          setTestingPersonalLb(false);
                        }
                      }}
                    >
                      <Activity size={13} /> {testingPersonalLb ? 'Testing...' : 'Test Token'}
                    </button>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 10 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                        Personal User Token (Saved {callerMe?.user ? 'to your profile' : `in ${credentialStoreLabel}`}):
                      </label>
                      <input
                        type="password"
                        className="aqua-input"
                        style={{ width: '100%' }}
                        placeholder={
                          hasSavedPersonalLbToken
                            ? 'Personal token saved — enter a new UUID to replace'
                            : 'UUID Token from listenbrainz.org/settings'
                        }
                        value={myListenbrainzToken}
                        onChange={(e) => setMyListenbrainzToken(e.target.value)}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                        Username:
                      </label>
                      <input
                        className="aqua-input"
                        style={{ width: '100%' }}
                        value={myListenbrainzUsername}
                        onChange={(e) => setMyListenbrainzUsername(e.target.value)}
                      />
                    </div>
                  </div>
                  {personalLbTestResult ? (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 11,
                        color: personalLbTestResult.ok ? '#15803d' : '#b91c1c',
                        marginTop: 4,
                      }}
                    >
                      <span className={`status-dot ${personalLbTestResult.ok ? 'green' : 'red'}`} />
                      <span>
                        {personalLbTestResult.message} ({personalLbTestResult.latencyMs}ms)
                      </span>
                    </div>
                  ) : (
                    <span style={{ fontSize: 11, color: '#64748b', display: 'inline-flex', alignItems: 'center', gap: 5, marginTop: 4 }}>
                      <span className={`status-dot ${hasSavedPersonalLbToken ? 'green' : 'gray'}`} />{' '}
                      {hasSavedPersonalLbToken ? 'Personal token stored (encrypted at rest)' : 'Untested'}
                    </span>
                  )}

                  <div className="aqua-banner" style={{ marginTop: 10 }}>
                    <div style={{ fontSize: 11 }}>
                      <strong>Local Play History &amp; Scrobble Queue:</strong>{' '}
                      <span style={{ fontWeight: 700, color: scrobbleQueueStats.pendingCount > 0 ? '#1d4ed8' : '#15803d' }}>
                        {scrobbleQueueStats.pendingCount}
                      </span>{' '}
                      pending • <strong>{scrobbleQueueStats.totalLogged}</strong> logged
                    </div>
                    <button
                      type="button"
                      className="aqua-btn"
                      disabled={
                        syncingScrobbles ||
                        scrobbleQueueStats.pendingCount <= 0 ||
                        (!hasSavedPersonalLbToken && !myListenbrainzToken.trim())
                      }
                      onClick={async () => {
                        setSyncingScrobbles(true);
                        try {
                          if (myListenbrainzToken.trim()) {
                            await invokeRpc('uac:updateMyProfile', {
                              listenbrainzToken: myListenbrainzToken.trim(),
                              listenbrainzUsername: myListenbrainzUsername.trim(),
                            });
                            setHasSavedPersonalLbToken(true);
                            setMyListenbrainzToken('');
                          }
                          const res = await invokeRpc<{
                            ok: boolean;
                            submitted: number;
                            remaining: number;
                            errors: string[];
                          }>('uac:syncPendingScrobbles');
                          await loadScrobbleQueueStats();
                          setStatusBanner(
                            res.ok
                              ? `Synced ${res.submitted} queued plays to ListenBrainz (${res.remaining} remaining).`
                              : `Submitted ${res.submitted} plays (${res.remaining} remaining): ${res.errors.join('; ')}`
                          );
                        } catch (err) {
                          setStatusBanner(err instanceof Error ? err.message : String(err));
                        } finally {
                          setSyncingScrobbles(false);
                        }
                      }}
                    >
                      <RefreshCw size={12} /> {syncingScrobbles ? 'Syncing...' : 'Sync Queued Plays'}
                    </button>
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: callerMe?.user ? 10 : 0 }}>
                  <button
                    type="button"
                    className="aqua-btn primary"
                    disabled={profileBusy}
                    onClick={async () => {
                      setProfileBusy(true);
                      try {
                        await invokeRpc('uac:updateMyProfile', {
                          ...(callerMe?.user
                            ? {
                                displayName: profileDisplayName.trim(),
                                email: profileEmail.trim(),
                                phone: profilePhone.trim(),
                              }
                            : {}),
                          listenbrainzUsername: myListenbrainzUsername.trim(),
                          ...(myListenbrainzToken.trim()
                            ? { listenbrainzToken: myListenbrainzToken.trim() }
                            : {}),
                        });
                        if (myListenbrainzToken.trim()) {
                          setHasSavedPersonalLbToken(true);
                          setMyListenbrainzToken('');
                        }
                        await loadScrobbleQueueStats();
                        onProfileUpdated?.();
                        setStatusBanner('Saved your account profile and personal ListenBrainz settings.');
                      } catch (err) {
                        setStatusBanner(err instanceof Error ? err.message : String(err));
                      } finally {
                        setProfileBusy(false);
                      }
                    }}
                  >
                    Save Profile &amp; ListenBrainz
                  </button>
                </div>

                {callerMe?.user && (
                  <div style={{ paddingTop: 10, borderTop: '1px solid #d5dce6' }}>
                      <div>
                        <strong style={{ display: 'block', fontSize: 12, marginBottom: 8 }}>Change Password</strong>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr auto', gap: 8, alignItems: 'end' }}>
                          <div>
                            <label style={{ display: 'block', fontSize: 10.5, fontWeight: 600, marginBottom: 2 }}>
                              Current Password
                            </label>
                            <input
                              type="password"
                              className="aqua-input"
                              style={{ width: '100%' }}
                              value={curPassword}
                              onChange={(e) => setCurPassword(e.target.value)}
                            />
                          </div>
                          <div>
                            <label style={{ display: 'block', fontSize: 10.5, fontWeight: 600, marginBottom: 2 }}>
                              New Password
                            </label>
                            <input
                              type="password"
                              className="aqua-input"
                              style={{ width: '100%' }}
                              value={newPassword}
                              onChange={(e) => setNewPassword(e.target.value)}
                            />
                          </div>
                          <div>
                            <label style={{ display: 'block', fontSize: 10.5, fontWeight: 600, marginBottom: 2 }}>
                              Confirm New
                            </label>
                            <input
                              type="password"
                              className="aqua-input"
                              style={{ width: '100%' }}
                              value={confirmPassword}
                              onChange={(e) => setConfirmPassword(e.target.value)}
                            />
                          </div>
                          <button
                            type="button"
                            className="aqua-btn"
                            disabled={profileBusy || !curPassword || newPassword.length < 4}
                            onClick={async () => {
                              if (newPassword !== confirmPassword) {
                                setStatusBanner('New passwords do not match.');
                                return;
                              }
                              setProfileBusy(true);
                              try {
                                await invokeRpc('uac:changeMyPassword', curPassword, newPassword);
                                setCurPassword('');
                                setNewPassword('');
                                setConfirmPassword('');
                                setStatusBanner('Password updated successfully.');
                              } catch (err) {
                                setStatusBanner(err instanceof Error ? err.message : String(err));
                              } finally {
                                setProfileBusy(false);
                              }
                            }}
                          >
                            Update Password
                          </button>
                        </div>
                      </div>
                  </div>
                )}
              </div>

              {(isServerContext || isRemoteClient) && !callerMe?.isGuest && (
                <div className="aqua-group-box">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <KeyRound size={13} />
                      <strong>Connected App API Keys (OpenSubsonic / Mobile Clients)</strong>
                    </div>
                    <button
                      type="button"
                      className="aqua-btn"
                      style={{ fontSize: 10.5, padding: '2px 8px' }}
                      onClick={() => void loadMyApiKeys()}
                    >
                      <RefreshCw size={11} /> Refresh
                    </button>
                  </div>
                  <p style={{ fontSize: 11, color: '#475569', margin: '0 0 8px' }}>
                    Mint scoped <code>rtk_live_...</code> keys for Symfonium, Feishin, Tempo, or custom scripts. Keys inherit your live RBAC permissions and are shown only once at creation.
                  </p>

                  {mintedApiKeyToken && (
                    <div className="aqua-banner info" style={{ marginBottom: 10, flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
                      <div style={{ fontSize: 11, fontWeight: 700 }}>
                        Copy your new API key now — it will not be shown again:
                      </div>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <code style={{ flex: 1, fontSize: 11, padding: '4px 8px', background: '#fff', border: '1px solid #94a3b8', borderRadius: 4, userSelect: 'all', overflowX: 'auto' }}>
                          {mintedApiKeyToken}
                        </code>
                        <button
                          type="button"
                          className="aqua-btn primary"
                          onClick={() => {
                            void navigator.clipboard?.writeText(mintedApiKeyToken);
                            setStatusBanner('Copied new App API key to clipboard.');
                          }}
                        >
                          Copy
                        </button>
                        <button
                          type="button"
                          className="aqua-btn"
                          onClick={() => setMintedApiKeyToken(null)}
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  )}

                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap' }}>
                    <input
                      className="aqua-input"
                      style={{ flex: '1 1 180px' }}
                      placeholder="Client name (e.g., Symfonium Phone, Feishin)"
                      value={apiKeyLabel}
                      onChange={(e) => setApiKeyLabel(e.target.value)}
                    />
                    <button
                      type="button"
                      className="aqua-btn primary"
                      disabled={apiKeyBusy || !apiKeyLabel.trim()}
                      onClick={async () => {
                        setApiKeyBusy(true);
                        try {
                          const res = await invokeForAccountScope<{ key: UserApiKeyRecord; plaintextToken: string }>(
                            'apikeys:createMine',
                            { label: apiKeyLabel.trim(), scopes: apiKeyScopes }
                          );
                          setMintedApiKeyToken(res.plaintextToken);
                          setApiKeyLabel('');
                          await loadMyApiKeys();
                          setStatusBanner(`Created API key "${res.key.label}".`);
                        } catch (err) {
                          setStatusBanner(err instanceof Error ? err.message : String(err));
                        } finally {
                          setApiKeyBusy(false);
                        }
                      }}
                    >
                      Mint API Key
                    </button>
                  </div>

                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 10, fontSize: 10.5 }}>
                    {(['music:read', 'music:stream', 'music:scrobble', 'opensubsonic', 'playlists:write'] as const).map((scope) => {
                      const checked = apiKeyScopes.includes(scope);
                      const disabled = scope === 'playlists:write' && perms.playlists < 1;
                      return (
                        <label key={scope} style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.5 : 1 }}>
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={disabled}
                            onChange={(e) => {
                              setApiKeyScopes((prev) =>
                                e.target.checked ? Array.from(new Set([...prev, scope])) : prev.filter((s) => s !== scope)
                              );
                            }}
                          />
                          <code>{scope}</code>
                        </label>
                      );
                    })}
                  </div>

                  {apiKeys.length === 0 ? (
                    <div style={{ fontSize: 11, color: '#64748b', fontStyle: 'italic' }}>
                      No App API keys minted yet.
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {apiKeys.map((k) => (
                        <div
                          key={k.id}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 8,
                            padding: '5px 8px',
                            borderRadius: 4,
                            background: k.revokedAt ? '#f1f5f9' : 'rgba(255,255,255,0.75)',
                            border: '1px solid #cbd5e1',
                            fontSize: 11,
                            opacity: k.revokedAt ? 0.65 : 1,
                          }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <strong>{k.label}</strong>{' '}
                            <code style={{ fontSize: 10, color: '#475569' }}>{k.keyPrefix}…</code>{' '}
                            <span style={{ fontSize: 10, color: '#64748b' }}>
                              [{k.scopes.join(', ')}] •{' '}
                              {k.revokedAt
                                ? 'Revoked'
                                : k.lastUsedAt
                                ? `Last used ${new Date(k.lastUsedAt).toLocaleString()}`
                                : 'Never used'}
                            </span>
                          </div>
                          {!k.revokedAt && (
                            <button
                              type="button"
                              className="aqua-btn"
                              style={{ padding: '2px 8px', fontSize: 10, color: '#b91c1c', borderColor: '#fca5a5' }}
                              onClick={async () => {
                                try {
                                  await invokeForAccountScope('apikeys:revokeMine', k.id);
                                  await loadMyApiKeys();
                                  setStatusBanner(`Revoked API key "${k.label}".`);
                                } catch (err) {
                                  setStatusBanner(err instanceof Error ? err.message : String(err));
                                }
                              }}
                            >
                              Revoke
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
    </>
  );
};
