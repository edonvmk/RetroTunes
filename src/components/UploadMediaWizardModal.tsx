import React, { useEffect, useRef, useState } from 'react';
import {
  Upload,
  Search,
  FolderCheck,
  CheckCircle2,
  X,
  FilePlus,
  RefreshCw,
} from 'lucide-react';
import {
  getConfiguredRemoteServerUrl,
  getRpcBaseUrl,
  getStoredAuthToken,
  invokeRemoteRpc,
  invokeRpc,
  subscribeEvent,
} from '../bridge';

interface UploadStageProgress {
  currentFile: string;
  fileIndex: number;
  totalFiles: number;
  percent: number;
}

type UploadMediaType =
  | 'music'
  | 'movie'
  | 'tv'
  | 'music_video'
  | 'book'
  | 'audiobook'
  | 'photo';

interface UploadMetadataMatch {
  id: string;
  title: string;
  subtitle: string;
  year?: number;
  artistOrAuthor?: string;
  albumOrShow?: string;
  season?: number;
  episode?: number;
  coverUrl?: string;
  foreignId?: string;
}

interface UploadPreviewPlan {
  mediaType: UploadMediaType;
  targetRootDir: string;
  namingSchemeSummary: string;
  items: {
    sourcePath: string;
    destinationPath: string;
    formattedRelativePath: string;
  }[];
}

interface UploadMediaWizardModalProps {
  approvalRequired?: boolean;
  onClose: () => void;
  onUploaded: () => void;
}

export const UploadMediaWizardModal: React.FC<UploadMediaWizardModalProps> = ({
  approvalRequired = false,
  onClose,
  onUploaded,
}) => {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [mediaType, setMediaType] = useState<UploadMediaType>('music');
  const [filePaths, setFilePaths] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [matches, setMatches] = useState<UploadMetadataMatch[]>([]);
  const [selectedMatch, setSelectedMatch] = useState<UploadMetadataMatch | null>(null);
  const [seasonNum, setSeasonNum] = useState(1);
  const [episodeStart, setEpisodeStart] = useState(1);
  const [previewPlan, setPreviewPlan] = useState<UploadPreviewPlan | null>(null);
  const [executing, setExecuting] = useState(false);
  const [resultSummary, setResultSummary] = useState<{
    ok: boolean;
    queuedForApproval?: boolean;
    approvalId?: number;
    copiedCount: number;
    arrTriggered: boolean;
    arrMessage: string;
  } | null>(null);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [uploadPercent, setUploadPercent] = useState(0);
  const [stagingProgress, setStagingProgress] = useState<UploadStageProgress | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [stepError, setStepError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const hasElectronBridge = typeof window !== 'undefined' && Boolean(window.rtunesElectron?.invoke);
  const remoteServerUrl = getConfiguredRemoteServerUrl();
  const isBrowserMode = !hasElectronBridge;
  const isDesktopRemoteMode = hasElectronBridge && Boolean(remoteServerUrl);
  const isRemoteUploadMode = isBrowserMode || isDesktopRemoteMode;

  /**
   * Routes upload wizard RPC calls to the remote server when operating in Web UI
   * or Desktop Remote Client mode, and to local Electron IPC in standalone/server mode.
   * @param channel Upload RPC channel (`upload:searchMetadata`, `upload:previewPlan`, `upload:execute`).
   * @param args Channel arguments forwarded to the RPC handler.
   * @returns Resolved RPC payload.
   * @calledBy handleSearchMetadata, handleBuildPreview, handleExecuteUpload
   * @calls invokeRemoteRpc, invokeRpc
   */
  const invokeUploadRpc = <T,>(channel: string, ...args: unknown[]): Promise<T> =>
    isRemoteUploadMode ? invokeRemoteRpc<T>(channel, ...args) : invokeRpc<T>(channel, ...args);

  useEffect(() => {
    if (!isDesktopRemoteMode) return;
    return subscribeEvent<UploadStageProgress>('upload:stageProgress', (payload) => {
      if (!payload || typeof payload !== 'object') return;
      const pct = Math.max(0, Math.min(100, Math.round(Number(payload.percent) || 0)));
      setStagingProgress({
        currentFile: String(payload.currentFile || ''),
        fileIndex: Number(payload.fileIndex) || 1,
        totalFiles: Number(payload.totalFiles) || 1,
        percent: pct,
      });
      setUploadPercent(pct);
    });
  }, [isDesktopRemoteMode]);

  const applySelectedPaths = (selected: string[]) => {
    if (!selected || selected.length === 0) return;
    setFilePaths(selected);
    if (!searchQuery) {
      const firstBase = selected[0].split(/[\\/]/).pop() || '';
      const guess = firstBase.replace(/\.[^/.]+$/, '').replace(/[._-]+/g, ' ');
      setSearchQuery(guess);
    }
  };

  /**
   * Opens file selection appropriate for the active client mode:
   * browser file input in Web UI, local file picker + streaming main-process staging
   * (`upload:stageLocalFilesToRemote`) in Desktop Remote Client mode, or direct local
   * selection in standalone/desktop-server mode.
   * @returns Promise<void>
   * @calledBy UploadMediaWizardModal Step 1 button
   * @calls invokeRpc
   */
  const handleSelectFiles = async () => {
    setUploadError(null);
    setStepError(null);
    if (isBrowserMode) {
      fileInputRef.current?.click();
      return;
    }
    const selected = await invokeRpc<string[]>('dialog:selectFiles', 'Select Media Files to Upload');
    if (!Array.isArray(selected) || selected.length === 0) return;

    if (!isDesktopRemoteMode) {
      applySelectedPaths(selected);
      return;
    }

    // Desktop Remote Client: stream local files through Electron main process to remote /api/upload-files
    // so multi-GB files never buffer in renderer RAM and remote upload:execute receives server staging paths.
    setUploadingFiles(true);
    setUploadPercent(0);
    setStagingProgress({
      currentFile: selected[0].split(/[\\/]/).pop() || selected[0],
      fileIndex: 1,
      totalFiles: selected.length,
      percent: 0,
    });
    try {
      const staged = await invokeRpc<{
        ok: boolean;
        filePaths: string[];
        error?: string;
      }>('upload:stageLocalFilesToRemote', selected);
      if (!staged?.ok || !Array.isArray(staged.filePaths) || staged.filePaths.length === 0) {
        setUploadError(staged?.error || 'Failed to stage local files on the remote server.');
        return;
      }
      applySelectedPaths(staged.filePaths);
      setUploadPercent(100);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadingFiles(false);
      setStagingProgress(null);
    }
  };

  /**
   * Streams browser-selected files to `/api/upload-files` with credentials enabled
   * so HttpOnly session cookies authenticate cleanly alongside optional Bearer tokens.
   * @param files Selected browser FileList.
   * @returns void
   * @calledBy Step 1 file input & drop zone
   * @calls getRpcBaseUrl, getStoredAuthToken
   */
  const handleBrowserFileUpload = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploadingFiles(true);
    setUploadPercent(0);
    setStagingProgress(null);
    setUploadError(null);
    setStepError(null);

    const formData = new FormData();
    Array.from(files).forEach((file) => formData.append('files', file, file.name));

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${getRpcBaseUrl()}/api/upload-files`);
    xhr.withCredentials = true;
    const token = getStoredAuthToken();
    if (token) {
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    }
    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && evt.total > 0) {
        setUploadPercent(Math.round((evt.loaded / evt.total) * 100));
      }
    };
    xhr.onload = () => {
      setUploadingFiles(false);
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const parsed = JSON.parse(xhr.responseText) as { ok?: boolean; filePaths?: string[]; error?: string };
          if (parsed.ok === false || !Array.isArray(parsed.filePaths) || parsed.filePaths.length === 0) {
            setUploadError(parsed.error || 'Server did not return staged file paths.');
            return;
          }
          applySelectedPaths(parsed.filePaths);
          setUploadPercent(100);
        } catch {
          setUploadError('Invalid upload response from server.');
        }
      } else {
        let serverMsg = '';
        try {
          const parsed = JSON.parse(xhr.responseText) as { error?: string };
          serverMsg = parsed?.error || '';
        } catch {
          // ignore non-JSON error body
        }
        setUploadError(serverMsg ? `Upload failed (HTTP ${xhr.status}): ${serverMsg}` : `Upload failed (HTTP ${xhr.status}).`);
      }
    };
    xhr.onerror = () => {
      setUploadingFiles(false);
      setUploadError('Network error while uploading files to server.');
    };
    xhr.send(formData);
  };

  const handleSearchMetadata = async () => {
    if (!searchQuery.trim()) return;
    setSearching(true);
    setStepError(null);
    try {
      const list = await invokeUploadRpc<UploadMetadataMatch[]>(
        'upload:searchMetadata',
        mediaType,
        searchQuery.trim()
      );
      setMatches(list);
      if (list.length > 0) {
        setSelectedMatch(list[0]);
      } else {
        setSelectedMatch({
          id: 'manual',
          title: searchQuery.trim(),
          subtitle: 'Custom / Manual Release Match',
          artistOrAuthor: searchQuery.trim(),
          albumOrShow: searchQuery.trim(),
        });
      }
    } catch (err) {
      setStepError(err instanceof Error ? err.message : String(err));
    } finally {
      setSearching(false);
    }
  };

  const handleBuildPreview = async () => {
    setStepError(null);
    const matchToUse: UploadMetadataMatch = selectedMatch || {
      id: 'manual',
      title: searchQuery.trim() || 'Uploaded Media',
      subtitle: 'Manual Entry',
      artistOrAuthor: searchQuery.trim() || 'Unknown Artist',
      albumOrShow: searchQuery.trim() || 'Uploaded Media',
    };
    setSelectedMatch(matchToUse);
    try {
      const plan = await invokeUploadRpc<UploadPreviewPlan>('upload:previewPlan', {
        mediaType,
        filePaths,
        match: matchToUse,
        season: seasonNum,
        episodeStart,
      });
      setPreviewPlan(plan);
      setStep(3);
    } catch (err) {
      setStepError(err instanceof Error ? err.message : String(err));
    }
  };

  /**
   * Executes Step 4 upload commit (or approval staging) on the active target host
   * and surfaces server/mount/missing-file errors cleanly in Step 3 instead of hanging.
   * @returns Promise<void>
   * @calledBy UploadMediaWizardModal Step 3 execute button
   * @calls invokeUploadRpc, onUploaded
   */
  const handleExecuteUpload = async () => {
    if (!previewPlan || !selectedMatch) return;
    setExecuting(true);
    setStepError(null);
    try {
      const res = await invokeUploadRpc<{
        ok: boolean;
        queuedForApproval?: boolean;
        approvalId?: number;
        copiedCount: number;
        arrTriggered: boolean;
        arrMessage: string;
        error?: string;
      }>('upload:execute', {
        plan: previewPlan,
        match: selectedMatch,
        season: seasonNum,
        episodeStart,
      });
      if (!res?.ok) {
        throw new Error(res?.error || res?.arrMessage || 'Upload failed on server.');
      }
      if (!res.queuedForApproval && res.copiedCount <= 0) {
        throw new Error('Server reported 0 files copied. Check staged files and destination share mounts.');
      }
      setResultSummary(res);
      setStep(4);
      onUploaded();
    } catch (err) {
      setStepError(err instanceof Error ? err.message : String(err));
    } finally {
      setExecuting(false);
    }
  };

  return (
    <div className="aqua-modal-backdrop" onClick={onClose}>
      <div
        className="aqua-window"
        style={{ width: 720, maxWidth: '94vw' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="aqua-window-titlebar">
          <span>Smart Media Upload Wizard & *arr Auto-Import</span>
          <button className="aqua-btn" onClick={onClose} style={{ padding: '1px 6px' }}>
            <X size={13} />
          </button>
        </div>

        {/* Stepper Header */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-around',
            padding: '10px 16px',
            background: 'linear-gradient(180deg, #eef1f6 0%, #cfd6e2 100%)',
            borderBottom: '1px solid #919baa',
            fontSize: 11.5,
            fontWeight: 700,
          }}
        >
          <span style={{ color: step === 1 ? '#1d4ed8' : '#475569' }}>1. Media Type & Files</span>
          <span style={{ color: step === 2 ? '#1d4ed8' : '#475569' }}>2. *arr / Metadata Match</span>
          <span style={{ color: step === 3 ? '#1d4ed8' : '#475569' }}>3. Naming & Folder Preview</span>
          <span style={{ color: step === 4 ? '#15803d' : '#475569' }}>4. Transfer & *arr Check-Off</span>
        </div>

        <div style={{ padding: 20, maxHeight: '64vh', overflowY: 'auto' }}>
          {step === 1 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="epod-capacity-card">
                <label style={{ display: 'block', fontWeight: 700, marginBottom: 8 }}>
                  Select Target Media Type:
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                  {[
                    { id: 'music', label: 'Music (Lidarr)' },
                    { id: 'movie', label: 'Movie (Radarr)' },
                    { id: 'tv', label: 'TV Show (Sonarr)' },
                    { id: 'music_video', label: 'Music Video' },
                    { id: 'book', label: 'Book (Chaptarr)' },
                    { id: 'audiobook', label: 'Audiobook (ABS)' },
                    { id: 'photo', label: 'Photos (Immich)' },
                  ].map((t) => (
                    <button
                      key={t.id}
                      className={`aqua-btn ${mediaType === t.id ? 'primary' : ''}`}
                      onClick={() => setMediaType(t.id as UploadMediaType)}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              <div
                className="epod-capacity-card"
                onDragOver={(e) => {
                  if (isBrowserMode) e.preventDefault();
                }}
                onDrop={(e) => {
                  if (!isBrowserMode) return;
                  e.preventDefault();
                  handleBrowserFileUpload(e.dataTransfer.files);
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <strong>
                    {isRemoteUploadMode
                      ? `Staged Server Media Files (${filePaths.length})`
                      : `Selected Local Source Files (${filePaths.length})`}
                  </strong>
                  <button
                    className="aqua-btn primary"
                    disabled={uploadingFiles}
                    onClick={handleSelectFiles}
                  >
                    <FilePlus size={13} />{' '}
                    {uploadingFiles
                      ? stagingProgress
                        ? `Staging ${stagingProgress.fileIndex}/${stagingProgress.totalFiles} (${uploadPercent}%)...`
                        : `Uploading (${uploadPercent}%)...`
                      : isBrowserMode
                      ? 'Choose Files to Upload...'
                      : isDesktopRemoteMode
                      ? 'Select & Upload Local Files...'
                      : 'Browse Local Files...'}
                  </button>
                </div>
                {isBrowserMode && (
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept="audio/*,video/*,image/*,.epub,.pdf,.cbz,.m4b,.mkv,.flac,.m4a,.mp3"
                    style={{ display: 'none' }}
                    onChange={(e) => handleBrowserFileUpload(e.target.files)}
                  />
                )}
                {uploadingFiles && (
                  <div style={{ marginBottom: 8 }}>
                    {stagingProgress && (
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          fontSize: 11,
                          color: '#334155',
                          marginBottom: 4,
                        }}
                      >
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            maxWidth: '78%',
                          }}
                          title={stagingProgress.currentFile}
                        >
                          Streaming {stagingProgress.fileIndex} of {stagingProgress.totalFiles}:{' '}
                          <strong>{stagingProgress.currentFile}</strong>
                        </span>
                        <span>{uploadPercent}%</span>
                      </div>
                    )}
                    <div
                      style={{
                        height: 8,
                        background: '#e2e8f0',
                        borderRadius: 4,
                        overflow: 'hidden',
                        border: '1px solid #cbd5e1',
                      }}
                    >
                      <div
                        style={{
                          width: `${uploadPercent}%`,
                          height: '100%',
                          background: 'linear-gradient(180deg, #56a8ff 0%, #1d6fe2 100%)',
                          transition: 'width 120ms linear',
                        }}
                      />
                    </div>
                  </div>
                )}
                {uploadError && (
                  <div className="aqua-banner danger" style={{ marginBottom: 8, fontSize: 11.5 }}>
                    <span>{uploadError}</span>
                  </div>
                )}
                {filePaths.length === 0 ? (
                  <div style={{ padding: 18, textAlign: 'center', color: '#64748b', fontSize: 11.5 }}>
                    {isBrowserMode
                      ? 'Drop audio, video, book, or photo files here, or click “Choose Files to Upload...” to stage them on the rTunes server.'
                      : isDesktopRemoteMode
                      ? 'Click “Select & Upload Local Files...” to stream files from this computer to the remote rTunes server staging area.'
                      : 'Click “Browse Local Files...” to select audio tracks, movies, episodes, books, or photos.'}
                  </div>
                ) : (
                  <div
                    style={{
                      maxHeight: 160,
                      overflowY: 'auto',
                      background: '#fff',
                      border: '1px solid #cbd5e1',
                      borderRadius: 6,
                      padding: 8,
                      fontSize: 11,
                      fontFamily: 'var(--font-mono)',
                    }}
                  >
                    {filePaths.map((fp) => (
                      <div key={fp} style={{ padding: '2px 0' }}>
                        {fp}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {step === 2 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {stepError && (
                <div className="aqua-banner danger" style={{ fontSize: 11.5 }}>
                  <span>{stepError}</span>
                </div>
              )}
              <div className="epod-capacity-card">
                <label style={{ display: 'block', fontWeight: 700, marginBottom: 6 }}>
                  Search Official Metadata (*arr / MusicBrainz / TMDB / TVDB / OpenLibrary):
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    className="aqua-input"
                    style={{ flex: 1 }}
                    value={searchQuery}
                    placeholder="Enter album, movie, series, or book title..."
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleSearchMetadata();
                    }}
                  />
                  <button
                    className="aqua-btn primary"
                    onClick={handleSearchMetadata}
                    disabled={searching}
                  >
                    <Search size={13} /> {searching ? 'Searching...' : 'Search Metadata'}
                  </button>
                </div>

                {mediaType === 'tv' && (
                  <div style={{ display: 'flex', gap: 14, marginTop: 10 }}>
                    <div>
                      <label style={{ fontSize: 11, fontWeight: 600, marginRight: 6 }}>Season Number:</label>
                      <input
                        type="number"
                        className="aqua-input"
                        style={{ width: 70 }}
                        value={seasonNum}
                        onChange={(e) => setSeasonNum(Number(e.target.value) || 1)}
                      />
                    </div>
                    <div>
                      <label style={{ fontSize: 11, fontWeight: 600, marginRight: 6 }}>
                        Starting Episode #:
                      </label>
                      <input
                        type="number"
                        className="aqua-input"
                        style={{ width: 70 }}
                        value={episodeStart}
                        onChange={(e) => setEpisodeStart(Number(e.target.value) || 1)}
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="epod-capacity-card">
                <strong style={{ display: 'block', marginBottom: 8 }}>
                  Select Release Match:
                </strong>
                {matches.length === 0 ? (
                  <div style={{ fontSize: 11.5, color: '#64748b' }}>
                    Click &ldquo;Search Metadata&rdquo; above to match against your *arr service or public catalog, or proceed directly using the title above.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 220, overflowY: 'auto' }}>
                    {matches.map((m) => {
                      const active = selectedMatch?.id === m.id;
                      return (
                        <div
                          key={m.id}
                          onClick={() => setSelectedMatch(m)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            padding: '8px 10px',
                            borderRadius: 6,
                            cursor: 'pointer',
                            background: active ? '#dbeafe' : '#ffffff',
                            border: active ? '1px solid #2563eb' : '1px solid #cbd5e1',
                          }}
                        >
                          <div>
                            <div style={{ fontWeight: 700, fontSize: 12.5 }}>{m.title}</div>
                            <div style={{ fontSize: 11, color: '#475569' }}>{m.subtitle}</div>
                          </div>
                          {active && <CheckCircle2 size={16} color="#1d4ed8" />}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {step === 3 && previewPlan && (
            <div className="epod-capacity-card">
              <strong style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                <FolderCheck size={15} /> Dynamic *arr Naming & Destination Preview
              </strong>
              {stepError && (
                <div className="aqua-banner danger" style={{ marginBottom: 10, fontSize: 11.5 }}>
                  <span>{stepError}</span>
                </div>
              )}
              <div style={{ fontSize: 11.5, color: '#1e3a8a', marginBottom: 10 }}>
                <strong>Active Naming Scheme:</strong> {previewPlan.namingSchemeSummary}
                <br />
                <strong>Target Share Root:</strong> <code>{previewPlan.targetRootDir}</code>
              </div>
              <div
                style={{
                  background: '#f8fafc',
                  color: '#1e293b',
                  border: '1px solid #cbd5e1',
                  boxShadow: 'inset 0 1px 2px rgba(15, 23, 42, 0.08)',
                  padding: 12,
                  borderRadius: 6,
                  fontFamily: 'var(--font-mono)',
                  fontSize: 11,
                  maxHeight: 220,
                  overflowY: 'auto',
                }}
              >
                {previewPlan.items.map((item, idx) => (
                  <div
                    key={idx}
                    style={{
                      marginBottom: idx < previewPlan.items.length - 1 ? 8 : 0,
                      paddingBottom: idx < previewPlan.items.length - 1 ? 8 : 0,
                      borderBottom: idx < previewPlan.items.length - 1 ? '1px solid #e2e8f0' : 'none',
                    }}
                  >
                    <div style={{ color: '#475569', wordBreak: 'break-all' }}>Source: {item.sourcePath}</div>
                    <div style={{ color: '#15803d', fontWeight: 600, wordBreak: 'break-all' }}>
                      → Dest: {item.destinationPath}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {step === 4 && resultSummary && (
            <div
              className="epod-capacity-card"
              style={{
                background: resultSummary.queuedForApproval ? '#fffbeb' : '#f0fdf4',
                borderColor: resultSummary.queuedForApproval ? '#fcd34d' : '#86efac',
              }}
            >
              <h3
                style={{
                  margin: '0 0 8px 0',
                  color: resultSummary.queuedForApproval ? '#b45309' : '#15803d',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <CheckCircle2 size={18} />{' '}
                {resultSummary.queuedForApproval
                  ? 'Upload Queued for Label Approval'
                  : 'Upload & *arr Check-Off Complete!'}
              </h3>
              <p
                style={{
                  fontSize: 12,
                  color: resultSummary.queuedForApproval ? '#92400e' : '#166534',
                  margin: '0 0 6px 0',
                }}
              >
                {resultSummary.queuedForApproval ? (
                  <>
                    Your files remain safely staged (Request #{resultSummary.approvalId}) until a{' '}
                    <strong>Label</strong> administrator approves moving them into the library.
                  </>
                ) : (
                  <>
                    Successfully formatted and copied <strong>{resultSummary.copiedCount}</strong>{' '}
                    file(s) to your media share and indexed them in rTunes SQLite.
                  </>
                )}
              </p>
              <p
                style={{
                  fontSize: 11.5,
                  color: resultSummary.queuedForApproval ? '#b45309' : '#15803d',
                  margin: 0,
                }}
              >
                <strong>Status:</strong> {resultSummary.arrMessage}
              </p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            padding: '10px 18px',
            borderTop: '1px solid #9da6b4',
            background: '#dfe4ec',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <button className="aqua-btn" onClick={onClose}>
            {step === 4 ? 'Close' : 'Cancel'}
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            {step > 1 && step < 4 && (
              <button
                className="aqua-btn"
                disabled={executing}
                onClick={() => {
                  setStepError(null);
                  setStep((s) => (s - 1) as 1 | 2 | 3);
                }}
              >
                Back
              </button>
            )}
            {step === 1 && (
              <button
                className="aqua-btn primary"
                disabled={filePaths.length === 0 || uploadingFiles}
                onClick={() => {
                  setStepError(null);
                  setStep(2);
                  void handleSearchMetadata();
                }}
              >
                Next: Match Metadata →
              </button>
            )}
            {step === 2 && (
              <button className="aqua-btn primary" onClick={handleBuildPreview}>
                Next: Preview *arr Naming →
              </button>
            )}
            {step === 3 && (
              <button
                className="aqua-btn primary"
                disabled={executing}
                onClick={handleExecuteUpload}
              >
                {executing ? (
                  <>
                    <RefreshCw size={13} />{' '}
                    {approvalRequired ? 'Submitting for Approval...' : 'Copying & Triggering *arr Scan...'}
                  </>
                ) : (
                  <>
                    <Upload size={13} />{' '}
                    {approvalRequired ? 'Submit for Approval' : 'Upload to Share & Trigger *arr Import'}
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
