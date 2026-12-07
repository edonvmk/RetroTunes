/**
 * @fileoverview Reusable Aqua Server/Host Folder Picker Modal (`src/components/DirectoryPickerModal.tsx`).
 *
 * - Responsibility: Browse server/host directories via `fs:browseDirectory` in Web UI, Headless, and
 *   Remote Desktop Client modes where Electron's local `dialog:selectDirectory` is unavailable.
 * - Owned RPCs: `fs:browseDirectory`.
 */

import React, { useEffect, useState } from 'react';
import { Folder, ChevronUp, X } from 'lucide-react';
import { invokeRemoteRpc, invokeRpc } from '../bridge';
import { AquaBanner, AquaButton } from './AquaPrimitives';

export interface DirectoryPickerModalProps {
  title?: string;
  initialPath?: string;
  useRemoteRpc?: boolean;
  onSelect: (dirPath: string) => void;
  onClose: () => void;
}

interface BrowseResult {
  currentPath: string;
  parentPath: string | null;
  directories: Array<{ name: string; path: string }>;
}

/**
 * Renders an Aqua modal for navigating host/server directories and selecting a path.
 * @calledBy `PreferencesModal.tsx`, `StoreConfiguratorView.tsx`
 */
export const DirectoryPickerModal: React.FC<DirectoryPickerModalProps> = ({
  title = 'Select Folder',
  initialPath = '',
  useRemoteRpc = false,
  onSelect,
  onClose,
}) => {
  const [currentPath, setCurrentPath] = useState(initialPath);
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [directories, setDirectories] = useState<Array<{ name: string; path: string }>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDir = async (dir?: string) => {
    setLoading(true);
    setError(null);
    try {
      const call = useRemoteRpc ? invokeRemoteRpc : invokeRpc;
      const res = await call<BrowseResult>('fs:browseDirectory', dir || '');
      setCurrentPath(res.currentPath);
      setParentPath(res.parentPath);
      setDirectories(Array.isArray(res.directories) ? res.directories : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDir(initialPath);
  }, []);

  return (
    <div className="aqua-modal-backdrop" onClick={onClose} style={{ zIndex: 1200 }}>
      <div
        className="aqua-window"
        style={{ width: 520, maxWidth: '92vw', maxHeight: '78vh' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="aqua-window-titlebar">
          <span>{title}</span>
          <button type="button" className="aqua-btn sm" onClick={onClose}>
            <X size={12} />
          </button>
        </div>

        <div className="aqua-window-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <AquaButton
              size="sm"
              disabled={!parentPath || loading}
              onClick={() => parentPath && void loadDir(parentPath)}
              title="Parent directory"
            >
              <ChevronUp size={12} /> Up
            </AquaButton>
            <input
              className="aqua-input"
              style={{ flex: 1, fontFamily: 'var(--font-mono)', fontSize: 11 }}
              value={currentPath}
              onChange={(e) => setCurrentPath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void loadDir(currentPath);
              }}
            />
            <AquaButton size="sm" disabled={loading} onClick={() => void loadDir(currentPath)}>
              Go
            </AquaButton>
          </div>

          {error && <AquaBanner tone="danger">{error}</AquaBanner>}

          <div
            style={{
              height: 260,
              overflowY: 'auto',
              border: '1px solid #b4becd',
              borderRadius: 5,
              background: '#ffffff',
            }}
          >
            {loading ? (
              <div style={{ padding: 12, fontSize: 11.5, color: '#64748b' }}>Loading directories...</div>
            ) : directories.length === 0 ? (
              <div style={{ padding: 12, fontSize: 11.5, color: '#64748b', fontStyle: 'italic' }}>
                No subdirectories in {currentPath}.
              </div>
            ) : (
              directories.map((dir) => (
                <div
                  key={dir.path}
                  onClick={() => void loadDir(dir.path)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '6px 10px',
                    cursor: 'pointer',
                    borderBottom: '1px solid #f1f5f9',
                    fontSize: 12,
                  }}
                >
                  <Folder size={14} color="#2563eb" />
                  <span>{dir.name}</span>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="aqua-window-footer">
          <AquaButton onClick={onClose}>Cancel</AquaButton>
          <AquaButton
            variant="primary"
            disabled={!currentPath}
            onClick={() => {
              onSelect(currentPath);
              onClose();
            }}
          >
            Select This Folder
          </AquaButton>
        </div>
      </div>
    </div>
  );
};
