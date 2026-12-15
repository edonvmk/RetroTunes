import React from 'react';
import {
  Grid,
  HardDrive,
  Info,
  KeyRound,
  Server,
  Sliders,
  Terminal,
  Usb,
  User,
  X,
  CheckCircle2,
} from 'lucide-react';
import { PreferencesTabId } from '../../config/preferencesRegistry';
import { GenreMapTab } from '../GenreMapTab';
import { DirectoryPickerModal } from '../DirectoryPickerModal';
import { AquaButton } from '../AquaPrimitives';
import { PreferencesModalProps, usePrefsForm } from './usePrefsForm';
import { GeneralTab } from './GeneralTab';
import { AccountTab } from './AccountTab';
import { DevicesTab } from './DevicesTab';
import { LibraryCacheTab } from './LibraryCacheTab';
import { StoreApisTab } from './StoreApisTab';
import { ServerSystemTab } from './ServerSystemTab';

export type { PreferencesModalProps };

function renderTabIcon(id: PreferencesTabId): React.ReactNode {
  switch (id) {
    case 'general':
      return <Sliders size={18} />;
    case 'account':
      return <User size={18} />;
    case 'devices':
      return <Usb size={18} />;
    case 'libraryCache':
      return <HardDrive size={18} />;
    case 'genreMap':
      return <Grid size={18} />;
    case 'storeApis':
      return <KeyRound size={18} />;
    case 'serverSystem':
      return <Server size={18} />;
  }
}

/**
 * Registry-driven Snow Leopard Aqua Preferences modal including per-user Smart Playlist
 * filter/sort field visibility checkboxes under the General tab.
 * @calledBy src/App.tsx
 * @calls invokeRpc, invokeRemoteRpc, getVisiblePreferencesTabs
 */
export const PreferencesModal: React.FC<PreferencesModalProps> = (props) => {
  const prefs = usePrefsForm(props);
  const {
    tab,
    setTab,
    visibleTabs,
    dirPicker,
    setDirPicker,
    isRemoteClient,
    hasElectronBridge,
    canManageApiKeys,
    canManageServerSettings,
    statusBanner,
    saving,
    handleSave,
    updateField,
    updateServerHostField,
  } = prefs;

  const {
    onClose,
    onOpenDiagnostics,
    onOpenAbout,
    onRescanLibrary,
    onDevicesChanged,
    onOpenUac,
    onOpenStoreConfigurator,
    onProfileUpdated,
    onSignedOut,
    onRequestSignIn,
    onRequestServerSetup,
    onAuthChanged,
    authState,
    callerMe,
  } = props;

  return (
    <div className="aqua-modal-backdrop" onClick={onClose}>
      <div
        className="aqua-window"
        style={{ width: 900, maxWidth: '96vw' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="aqua-window-titlebar">
          <span>RetroTunes Preferences</span>
          <AquaButton onClick={onClose} style={{ padding: '1px 6px' }}>
            <X size={13} />
          </AquaButton>
        </div>

        {/* Single-Row Snow Leopard Icon Toolbar */}
        <div className="prefs-toolbar">
          {visibleTabs.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`prefs-tab-btn ${tab === item.id ? 'active' : ''}`}
              onClick={() => setTab(item.id)}
            >
              {renderTabIcon(item.id)}
              <span>{item.label}</span>
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="aqua-window-body">
          {tab === 'general' && (
            <GeneralTab
              prefs={prefs}
              callerMe={callerMe}
              onProfileUpdated={onProfileUpdated}
              onRequestSignIn={onRequestSignIn}
              onRequestServerSetup={onRequestServerSetup}
            />
          )}
          {tab === 'account' && (
            <AccountTab
              prefs={prefs}
              authState={authState}
              callerMe={callerMe}
              onAuthChanged={onAuthChanged}
              onProfileUpdated={onProfileUpdated}
              onSignedOut={onSignedOut}
              onRequestSignIn={onRequestSignIn}
              onRequestServerSetup={onRequestServerSetup}
            />
          )}
          {tab === 'devices' && (
            <DevicesTab prefs={prefs} onDevicesChanged={onDevicesChanged} />
          )}
          {tab === 'libraryCache' && (
            <LibraryCacheTab prefs={prefs} onRescanLibrary={onRescanLibrary} />
          )}
          {tab === 'genreMap' && <GenreMapTab />}
          {tab === 'storeApis' && canManageApiKeys && (
            <StoreApisTab prefs={prefs} onOpenStoreConfigurator={onOpenStoreConfigurator} />
          )}
          {tab === 'serverSystem' && canManageServerSettings && (
            <ServerSystemTab
              prefs={prefs}
              onRescanLibrary={onRescanLibrary}
              onOpenUac={onOpenUac}
            />
          )}
        </div>

        {/* Footer */}
        <div className="aqua-window-footer">
          <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
            {onOpenDiagnostics && (
              <AquaButton onClick={() => onOpenDiagnostics()}>
                <Terminal size={12} /> Live Logs &amp; Diagnostics
              </AquaButton>
            )}
            {onOpenAbout && (
              <AquaButton onClick={() => onOpenAbout()}>
                <Info size={12} /> About &amp; Credits
              </AquaButton>
            )}
          </div>

          <div style={{ flex: 1, fontSize: 11, color: '#15803d', fontWeight: 600, minWidth: 0, textAlign: 'center' }}>
            {statusBanner && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <CheckCircle2 size={13} /> {statusBanner}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
            <AquaButton onClick={onClose}>
              Cancel
            </AquaButton>
            <AquaButton variant="primary" onClick={handleSave} disabled={saving}>
              {saving ? 'Saving...' : 'Save Preferences'}
            </AquaButton>
          </div>
        </div>
      </div>
      {dirPicker && (
        <DirectoryPickerModal
          title={dirPicker.title}
          initialPath={dirPicker.initialPath}
          useRemoteRpc={isRemoteClient && dirPicker.target === 'serverHost' && hasElectronBridge}
          onClose={() => setDirPicker(null)}
          onSelect={(selectedPath) => {
            if (dirPicker.target === 'serverHost') {
              updateServerHostField(dirPicker.field, selectedPath as any);
            } else {
              updateField(dirPicker.field, selectedPath as any);
            }
            setDirPicker(null);
          }}
        />
      )}
    </div>
  );
};
