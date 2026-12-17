import React from 'react';
import { AppProfile } from '../../types';
import { invokeRpc } from '../../bridge';
import {
  DEFAULT_EGENIUS_COLUMNS,
  DEFAULT_LIBRARY_COLUMNS,
  DEFAULT_PLAYLIST_COLUMNS,
  mergeTableColumnsProfile,
  TableColumnConfig,
} from '../VirtualizedMediaViews';
import { PrefsFormContext } from './usePrefsForm';


interface GeneralTabProps {
  prefs: PrefsFormContext;
  callerMe: any;
  onProfileUpdated: any;
  onRequestSignIn: any;
  onRequestServerSetup: any;
}

export const GeneralTab: React.FC<GeneralTabProps> = ({ prefs, callerMe, onProfileUpdated, onRequestSignIn, onRequestServerSetup }) => {
  const {
    form,
    setForm,
    setStatusBanner,
    runtimeInfo,
    columnEditorProfile,
    setColumnEditorProfile,
    smartSchemaFields,
    smartVisibleFields,
    setSmartVisibleFields,
    smartFieldsScope,
    smartFieldsDirty,
    setSmartFieldsDirty,
    smartFieldsSaving,
    smartFieldFilter,
    setSmartFieldFilter,
    effectiveAppMode,
    isServerRole,
    isClientRole,
    isDockerMode,
    isProfileLocked,
    updateField,
    feedbackRules,
    updateFeedbackRule,
    sanitizeFormForSave,
    persistSmartPlaylistFieldPrefs,
  } = prefs;


  return (
    <>
            <>
              {!isDockerMode && !isServerRole && (
                <div className="aqua-group-box">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                    <strong>Application Profile &amp; Source</strong>
                    {isProfileLocked ? (
                      <span className="aqua-dev-badge">
                        Locked by {runtimeInfo?.lockReason === 'docker' ? 'Docker Container' : 'CLI Flag'} ({effectiveAppMode})
                      </span>
                    ) : (
                      <span style={{ fontSize: 11, color: '#475569' }}>Desktop GUI Profile</span>
                    )}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: isClientRole ? '1fr 1fr' : '1fr', gap: 10 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
                        Application Profile:
                      </label>
                      <select
                        className="aqua-input"
                        style={{ width: '100%' }}
                        disabled={isProfileLocked}
                        value={effectiveAppMode}
                        onChange={(e) => updateField('appMode', e.target.value as AppProfile)}
                      >
                        {isProfileLocked ? (
                          <option value={effectiveAppMode}>
                            {effectiveAppMode === 'headless-client'
                              ? 'Headless Client (Local HTTP Client Web UI)'
                              : effectiveAppMode}
                          </option>
                        ) : (
                          <>
                            <option value="client">Client Mode (Standalone Player or Remote Client)</option>
                            <option value="headless-client">Headless Client Mode (Background Daemon + Web UI)</option>
                            <option value="desktop-server">Desktop Server Mode (GUI + LAN Server Host)</option>
                            <option value="headless-server">Headless Server Mode (Authoritative Server + Web UI)</option>
                          </>
                        )}
                      </select>
                    </div>
                    {isClientRole && (
                      <div>
                        <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
                          Library Source:
                        </label>
                        <select
                          className="aqua-input"
                          style={{ width: '100%' }}
                          value={form.clientSource || 'local'}
                          onChange={(e) => updateField('clientSource', e.target.value as 'local' | 'remote')}
                        >
                          <option value="local">Local Library (Direct Disk / Mounted NAS Shares)</option>
                          <option value="remote">Remote rTunes-Server (LAN / HTTPS Companion)</option>
                        </select>
                      </div>
                    )}
                  </div>

                  {effectiveAppMode === 'headless-client' && (
                    <div className="aqua-banner" style={{ marginTop: 10 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 600 }}>Default Browser on Launch:</span>
                        <select
                          className="aqua-input"
                          value={form.headlessAutoOpenBrowser ? 'auto-open' : 'do-not-open'}
                          onChange={(e) =>
                            updateField('headlessAutoOpenBrowser', e.target.value === 'auto-open')
                          }
                        >
                          <option value="do-not-open">Do Not Open Automatically</option>
                          <option value="auto-open">Auto-Open Default Web Browser</option>
                        </select>
                      </div>
                      <button
                        type="button"
                        className="aqua-btn primary"
                        onClick={async () => {
                          await invokeRpc('settings:save', sanitizeFormForSave(form));
                          const res = await invokeRpc<{ ok: boolean; url: string }>('system:openWebUi');
                          setStatusBanner(`Web UI active at ${res.url}`);
                        }}
                      >
                        Launch Web UI Now
                      </button>
                    </div>
                  )}
                </div>
              )}

              <div className="aqua-group-box" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div>
                  <strong style={{ display: 'block', marginBottom: 6 }}>UI &amp; Display Scaling</strong>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
                    Window Zoom / UI Scale (Desktop App):
                  </label>
                  <select
                    className="aqua-input"
                    style={{ width: '100%' }}
                    value={String(form.uiScale ?? 1)}
                    onChange={(e) => updateField('uiScale', Number(e.target.value))}
                  >
                    <option value="0.85">85% (Compact)</option>
                    <option value="1">100% (Default)</option>
                    <option value="1.15">115% (Comfortable)</option>
                    <option value="1.25">125% (Large)</option>
                    <option value="1.5">150% (Extra Large)</option>
                  </select>
                </div>

                <div>
                  <strong style={{ display: 'block', marginBottom: 6 }}>LCD Display Click Behavior</strong>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
                    When clicking the Artist name in the top LCD display:
                  </label>
                  <select
                    className="aqua-input"
                    style={{ width: '100%' }}
                    value={form.lcdArtistClickBehavior || 'jump'}
                    onChange={(e) =>
                      updateField('lcdArtistClickBehavior', e.target.value as 'jump' | 'filter')
                    }
                  >
                    <option value="jump">Jump to Artist&apos;s First Song in Library (Default)</option>
                    <option value="filter">Auto-Filter Library View to Artist</option>
                  </select>
                </div>
              </div>

              <div className="aqua-group-box">
                <strong style={{ display: 'block', marginBottom: 4 }}>Feedback &amp; Rating Rules</strong>
                <p style={{ margin: '0 0 10px', fontSize: 11, color: '#475569' }}>
                  Optional per-account coupling between 3-state feedback (♥ Loved / Neutral / ⊘ Disliked) and star ratings (synced with OpenSubsonic / Symfonium). All rules default to Off.
                </p>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                      When I Love a track, set star rating to:
                    </label>
                    <select
                      className="aqua-input"
                      style={{ width: '100%' }}
                      value={feedbackRules.autoStarOnLove == null ? '' : String(feedbackRules.autoStarOnLove)}
                      onChange={(e) =>
                        updateFeedbackRule('autoStarOnLove', e.target.value === '' ? null : Number(e.target.value))
                      }
                    >
                      <option value="">Off</option>
                      <option value="3.5">3.5★</option>
                      <option value="4">4.0★</option>
                      <option value="4.5">4.5★</option>
                      <option value="5">5.0★</option>
                    </select>
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                      When I Dislike a track, set star rating to:
                    </label>
                    <select
                      className="aqua-input"
                      style={{ width: '100%' }}
                      value={feedbackRules.autoStarOnDislike == null ? '' : String(feedbackRules.autoStarOnDislike)}
                      onChange={(e) =>
                        updateFeedbackRule('autoStarOnDislike', e.target.value === '' ? null : Number(e.target.value))
                      }
                    >
                      <option value="">Off</option>
                      <option value="1">1.0★</option>
                      <option value="1.5">1.5★</option>
                      <option value="2">2.0★</option>
                    </select>
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                      Auto-Love tracks rated at least:
                    </label>
                    <select
                      className="aqua-input"
                      style={{ width: '100%' }}
                      value={feedbackRules.autoLoveOnStarMin == null ? '' : String(feedbackRules.autoLoveOnStarMin)}
                      onChange={(e) =>
                        updateFeedbackRule('autoLoveOnStarMin', e.target.value === '' ? null : Number(e.target.value))
                      }
                    >
                      <option value="">Off</option>
                      <option value="4">4.0★</option>
                      <option value="4.5">4.5★</option>
                      <option value="5">5.0★</option>
                    </select>
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                      Auto-Dislike tracks rated at most:
                    </label>
                    <select
                      className="aqua-input"
                      style={{ width: '100%' }}
                      value={feedbackRules.autoDislikeOnStarMax == null ? '' : String(feedbackRules.autoDislikeOnStarMax)}
                      onChange={(e) =>
                        updateFeedbackRule('autoDislikeOnStarMax', e.target.value === '' ? null : Number(e.target.value))
                      }
                    >
                      <option value="">Off</option>
                      <option value="1">1.0★</option>
                      <option value="1.5">1.5★</option>
                      <option value="2">2.0★</option>
                    </select>
                  </div>
                </div>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    marginTop: 10,
                    fontSize: 11,
                    color: '#334155',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={Boolean(feedbackRules.overwriteExistingRating)}
                    onChange={(e) => updateFeedbackRule('overwriteExistingRating', e.target.checked)}
                  />
                  Overwrite existing star rating when Loving or Disliking an already-rated track
                </label>
              </div>

              {(() => {
                const profileKey =
                  columnEditorProfile === 'egenius'
                    ? 'egeniusPlaylistColumnsJson'
                    : columnEditorProfile === 'playlist'
                    ? 'playlistColumnsJson'
                    : 'tableColumnsJson';
                const defaults =
                  columnEditorProfile === 'egenius'
                    ? DEFAULT_EGENIUS_COLUMNS
                    : columnEditorProfile === 'playlist'
                    ? DEFAULT_PLAYLIST_COLUMNS
                    : DEFAULT_LIBRARY_COLUMNS;
                const cols: TableColumnConfig[] = mergeTableColumnsProfile(form[profileKey], defaults);
                const updateProfileCols = (nextCols: TableColumnConfig[]) => {
                  setForm((prev) => ({
                    ...prev,
                    [profileKey]: JSON.stringify(nextCols),
                  }));
                };
                return (
                  <div className="aqua-group-box">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
                      <div>
                        <strong>Default Table Columns</strong>
                        <div style={{ fontSize: 11, color: '#475569' }}>
                          Customize default visible columns independently for Library, Standard/Smart Playlists, and eGenius Playlists.
                        </div>
                      </div>
                      <button
                        type="button"
                        className="aqua-btn"
                        style={{ fontSize: 11, padding: '2px 8px' }}
                        onClick={() => updateProfileCols(defaults.map((c) => ({ ...c })))}
                      >
                        Reset Profile Defaults
                      </button>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                      <div className="segmented-group">
                        <button
                          type="button"
                          className={`segmented-btn ${columnEditorProfile === 'library' ? 'active' : ''}`}
                          onClick={() => setColumnEditorProfile('library')}
                        >
                          Library
                        </button>
                        <button
                          type="button"
                          className={`segmented-btn ${columnEditorProfile === 'playlist' ? 'active' : ''}`}
                          onClick={() => setColumnEditorProfile('playlist')}
                        >
                          Playlists
                        </button>
                        <button
                          type="button"
                          className={`segmented-btn ${columnEditorProfile === 'egenius' ? 'active' : ''}`}
                          onClick={() => setColumnEditorProfile('egenius')}
                        >
                          eGenius Playlists
                        </button>
                      </div>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(145px, 1fr))', gap: 6 }}>
                      {cols.map((col) => (
                        <label
                          key={col.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            fontSize: 11.5,
                            padding: '4px 8px',
                            background: '#ffffff',
                            border: '1px solid #cbd5e1',
                            borderRadius: 5,
                            cursor: 'pointer',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={col.visible}
                            onChange={(e) => {
                              const next = cols.map((c) =>
                                c.id === col.id ? { ...c, visible: e.target.checked } : c
                              );
                              updateProfileCols(next);
                            }}
                          />
                          <span style={{ fontWeight: 600, color: '#1e293b' }}>{col.label}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                );
              })()}

              <div className="aqua-group-box">
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 8,
                    marginBottom: 8,
                  }}
                >
                  <div>
                    <strong>Smart Playlist Filter &amp; Sort Fields</strong>
                    <div style={{ fontSize: 11, color: '#475569' }}>
                      Choose which introspected database fields appear in Smart Playlist Filter and Sort By dropdowns
                      {smartFieldsScope === 'user'
                        ? ' (saved per-user on server).'
                        : smartFieldsScope === 'local'
                        ? ' (saved locally on this host).'
                        : ' (using default field set).'}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <input
                      type="text"
                      className="aqua-input"
                      style={{ width: 150, fontSize: 11 }}
                      placeholder="Filter DB fields..."
                      value={smartFieldFilter}
                      onChange={(e) => setSmartFieldFilter(e.target.value)}
                    />
                    <button
                      type="button"
                      className="aqua-btn"
                      style={{ fontSize: 11, padding: '2px 8px' }}
                      disabled={callerMe?.isGuest || smartSchemaFields.length === 0}
                      onClick={() => {
                        setSmartVisibleFields(smartSchemaFields.map((f) => f.name));
                        setSmartFieldsDirty(true);
                      }}
                    >
                      Select All
                    </button>
                    <button
                      type="button"
                      className="aqua-btn"
                      style={{ fontSize: 11, padding: '2px 8px' }}
                      disabled={callerMe?.isGuest || smartFieldsSaving}
                      onClick={async () => {
                        const ok = await persistSmartPlaylistFieldPrefs(null);
                        if (ok) {
                          setStatusBanner('Reset Smart Playlist fields to defaults.');
                        }
                      }}
                    >
                      Reset Defaults
                    </button>
                    <button
                      type="button"
                      className="aqua-btn primary"
                      style={{ fontSize: 11, padding: '2px 8px' }}
                      disabled={callerMe?.isGuest || smartFieldsSaving || !smartFieldsDirty}
                      onClick={async () => {
                        const ok = await persistSmartPlaylistFieldPrefs(smartVisibleFields);
                        if (ok) {
                          setStatusBanner(
                            `Saved ${smartVisibleFields.length} visible Smart Playlist fields.`
                          );
                        }
                      }}
                    >
                      {smartFieldsSaving ? 'Saving...' : 'Save Fields'}
                    </button>
                  </div>
                </div>

                {callerMe?.isGuest && (
                  <div className="aqua-banner info" style={{ marginBottom: 8 }}>
                    Sign in to customize and persist your personal Smart Playlist field visibility preferences.
                  </div>
                )}

                {smartSchemaFields.length === 0 ? (
                  <div style={{ fontSize: 11, color: '#64748b' }}>
                    Loading track database schema...
                  </div>
                ) : (
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))',
                      gap: 6,
                      maxHeight: 220,
                      overflowY: 'auto',
                      padding: 2,
                    }}
                  >
                    {smartSchemaFields
                      .filter((f) => {
                        const q = smartFieldFilter.trim().toLowerCase();
                        if (!q) return true;
                        return (
                          f.label.toLowerCase().includes(q) ||
                          f.name.toLowerCase().includes(q) ||
                          f.dataType.toLowerCase().includes(q)
                        );
                      })
                      .map((field) => {
                        const checked = smartVisibleFields.includes(field.name);
                        return (
                          <label
                            key={field.name}
                            title={`Column: ${field.name} (${field.sqliteType} → ${field.dataType})`}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 6,
                              fontSize: 11,
                              padding: '4px 8px',
                              background: '#ffffff',
                              border: '1px solid #cbd5e1',
                              borderRadius: 5,
                              cursor: callerMe?.isGuest ? 'not-allowed' : 'pointer',
                              opacity: callerMe?.isGuest ? 0.65 : 1,
                            }}
                          >
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 6,
                                overflow: 'hidden',
                              }}
                            >
                              <input
                                type="checkbox"
                                disabled={Boolean(callerMe?.isGuest)}
                                checked={checked}
                                onChange={(e) => {
                                  const isChecked = e.target.checked;
                                  setSmartVisibleFields((prev) => {
                                    if (isChecked) {
                                      return prev.includes(field.name)
                                        ? prev
                                        : [...prev, field.name];
                                    }
                                    const next = prev.filter((n) => n !== field.name);
                                    return next.length > 0 ? next : prev;
                                  });
                                  setSmartFieldsDirty(true);
                                }}
                              />
                              <span
                                style={{
                                  fontWeight: 600,
                                  color: '#1e293b',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {field.label}
                              </span>
                            </span>
                            <span
                              style={{
                                fontSize: 9.5,
                                color: '#64748b',
                                fontFamily: 'var(--font-mono)',
                                flexShrink: 0,
                              }}
                            >
                              {field.dataType}
                            </span>
                          </label>
                        );
                      })}
                  </div>
                )}
              </div>
            </>
    </>
  );
};
