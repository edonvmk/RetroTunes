import React from 'react';
import { invokeRpc } from '../../bridge';
import { PrefsFormContext } from './usePrefsForm';


interface DevicesTabProps {
  prefs: PrefsFormContext;
  onDevicesChanged: any;
}

export const DevicesTab: React.FC<DevicesTabProps> = ({ prefs, onDevicesChanged }) => {
  const {
    devicesSubTab,
    setDevicesSubTab,
    registeredDevices,
    setRegisteredDevices,
    form,
    setStatusBanner,
    autoOpenOnMtp,
    setAutoOpenOnMtp,
    isClientRole,
    isRemoteClient,
    updateField,
  } = prefs;


  return (
    <>
            <>
              <div className="prefs-subtabs">
                <div className="segmented-group">
                  <button
                    type="button"
                    className={`segmented-btn ${devicesSubTab === 'connectedPlayers' ? 'active' : ''}`}
                    onClick={() => setDevicesSubTab('connectedPlayers')}
                  >
                    Connected Players
                  </button>
                  <button
                    type="button"
                    className={`segmented-btn ${devicesSubTab === 'syncVideo' ? 'active' : ''}`}
                    onClick={() => setDevicesSubTab('syncVideo')}
                  >
                    Sync &amp; ePod Video
                  </button>
                </div>
              </div>

              {devicesSubTab === 'connectedPlayers' && (
                <>
                  <div className="aqua-group-box">
                    <strong style={{ display: 'block', marginBottom: 8 }}>
                      Portable Player Discovery &amp; Sidebar Behavior
                    </strong>
                    <p style={{ margin: '0 0 10px', fontSize: 11.5, color: '#475569', lineHeight: 1.45 }}>
                      RetroTunes detects classic MTP players, UMS/Rockbox flash players, and future{' '}
                      <code>.rtunes-device.json</code> hardware presets (such as Y2 Reborn). Disconnected players stay hidden from the sidebar unless enabled below.
                    </p>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, fontWeight: 600, cursor: 'pointer', marginBottom: 8 }}>
                      <input
                        type="checkbox"
                        checked={Boolean(form.showOfflineDevices)}
                        onChange={(e) => updateField('showOfflineDevices', e.target.checked)}
                      />
                      <span>Keep disconnected portable devices visible in sidebar</span>
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, fontWeight: 600, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={autoOpenOnMtp}
                        onChange={async (e) => {
                          const next = e.target.checked;
                          const res = await invokeRpc<{ ok: boolean; message: string }>(
                            'devices:setAutoOpenOnMtp',
                            next
                          );
                          if (res.ok) setAutoOpenOnMtp(next);
                          setStatusBanner(res.message);
                        }}
                      />
                      <span>Auto-open RetroTunes when an MTP device connects (Windows AutoPlay)</span>
                    </label>
                  </div>

                  <div className="aqua-group-box">
                    <strong style={{ display: 'block', marginBottom: 8 }}>
                      Known &amp; Registered Players ({registeredDevices.length})
                    </strong>
                    <p style={{ margin: '0 0 10px', fontSize: 11.5, color: '#475569' }}>
                      Forgetting a player removes its saved sync rules and scrobble delta state from SQLite (media already copied to the device is untouched).
                    </p>
                    {registeredDevices.length === 0 ? (
                      <div style={{ fontSize: 11.5, color: '#64748b', fontStyle: 'italic' }}>
                        No registered portable players found yet. Plug in an ePod / MTP / UMS device to provision it.
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {registeredDevices.map((dev) => (
                          <div
                            key={dev.uuid}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '8px 10px',
                              borderRadius: 6,
                              border: '1px solid #cbd5e1',
                              background: '#ffffff',
                            }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontWeight: 700, fontSize: 12, color: '#0f172a' }}>
                                {dev.name}{' '}
                                <span style={{ fontWeight: 600, fontSize: 10.5, color: '#64748b' }}>
                                  ({(dev.transport_mode || dev.profile?.transportMode || 'ums').toUpperCase()})
                                </span>
                              </div>
                              <div style={{ fontSize: 10.5, color: '#64748b', fontFamily: 'var(--font-mono)' }}>
                                UUID: {dev.uuid}
                                {dev.mtp_serial || dev.profile?.mtpSerial
                                  ? ` • Serial: ${dev.mtp_serial || dev.profile?.mtpSerial}`
                                  : ''}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="aqua-btn"
                              style={{ color: '#b91c1c', borderColor: '#fca5a5' }}
                              onClick={async () => {
                                if (
                                  !window.confirm(
                                    `Forget "${dev.name}" (${dev.uuid}) from RetroTunes?`
                                  )
                                ) {
                                  return;
                                }
                                const res = await invokeRpc<{ ok: boolean; message: string }>(
                                  'devices:delete',
                                  dev.uuid
                                );
                                if (res.ok) {
                                  const next = await invokeRpc<any[]>('devices:list');
                                  setRegisteredDevices(next);
                                  onDevicesChanged?.();
                                }
                                setStatusBanner(res.message);
                              }}
                            >
                              Delete / Forget
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}

              {devicesSubTab === 'syncVideo' && (
                <div className="aqua-group-box">
                  <strong style={{ display: 'block', marginBottom: 8 }}>
                    ePod Video Sync &amp; Local Client Transcoding
                  </strong>
                  {isClientRole && (
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, fontWeight: 600, cursor: 'pointer', marginBottom: 12 }}>
                      <input
                        type="checkbox"
                        checked={Boolean(form.enableClientLocalTranscoding)}
                        onChange={(e) =>
                          updateField('enableClientLocalTranscoding', e.target.checked)
                        }
                      />
                      <span>
                        Enable Client Local Video Transcoding (Sync 360p ePod MP4 directly on this computer)
                      </span>
                    </label>
                  )}
                  <label style={{ display: 'block', fontSize: 11.5, fontWeight: 600, marginBottom: 4 }}>
                    360p ePod Video Hardware Acceleration Engine:
                  </label>
                  <select
                    className="aqua-input"
                    style={{ width: '100%' }}
                    disabled={isRemoteClient && !form.enableClientLocalTranscoding}
                    value={form.hardwareAccelMode}
                    onChange={(e) => updateField('hardwareAccelMode', e.target.value as any)}
                  >
                    <option value="auto">Auto-Detect (VideoToolbox / NVENC / QSV / VA-API)</option>
                    <option value="vt_h264">macOS ARM64 VideoToolbox (h264_videotoolbox)</option>
                    <option value="nvenc">NVIDIA NVENC (h264_nvenc)</option>
                    <option value="qsv">Intel QuickSync (h264_qsv)</option>
                    <option value="vaapi">Linux VA-API Hardware Encoder (h264_vaapi)</option>
                    <option value="software">Software CPU x264 (libx264)</option>
                  </select>
                  <p style={{ fontSize: 11, color: '#475569', marginTop: 8, marginBottom: 0 }}>
                    Target ePod Video Profile: Max 480×360 (4:3), 30fps cap, H.264 Main Profile, AAC 128kbps Stereo, <code>+faststart</code> MP4 atom.
                  </p>
                </div>
              )}
            </>
    </>
  );
};
