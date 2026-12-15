import { Activity } from 'lucide-react';
import { AppSettings, NetworkShareRow } from '../../types';
import { PrefsFormContext } from './usePrefsForm';

export function useSharedSections(prefs: PrefsFormContext) {
  const {
    isServerContext,
    onSaved,
    testingTarget,
    testResults,
    binaryStatus,
    setBinaryStatus,
    checkingBinaries,
    setCheckingBinaries,
    form,
    setForm,
    setStatusBanner,
    shares,
    shareDraft,
    setShareDraft,
    sonicStats,
    setSonicStats,
    runningSonic,
    setRemoteServerForm,
    loadShares,
    updateField,
    serverHostForm,
    updateServerHostField,
    invokeForServerScope,
    browseDirectory,
    browseFile,
    runTest,
  } = prefs;

  const renderMediaRootsSection = (
    cfg: AppSettings,
    onChangeField: <K extends keyof AppSettings>(key: K, val: AppSettings[K]) => void,
    scope: 'local' | 'serverHost',
    useRemoteRpc: boolean
  ) => {
    const hostPlatform = window.electronAPI?.platform || 'win32';
    const isWin = hostPlatform === 'win32';
    const isMac = hostPlatform === 'darwin';
    const shareRootPlaceholder = isWin
      ? '\\\\NAS-SERVER\\MediaShare or Z:\\MediaShare'
      : isMac
      ? '/Volumes/MediaShare'
      : '/mnt/nfs/media';
    const sep = isWin ? '\\' : '/';
    const sub = (folder: string) =>
      isWin ? `Z:\\MediaShare\\${folder}` : isMac ? `/Volumes/MediaShare/${folder}` : `/media/${folder}`;
    const rows = [
      {
        key: 'nfsSharePath' as const,
        label: 'Master Media Share Root (fallback if dedicated roots below are blank):',
        placeholder: shareRootPlaceholder,
      },
      { key: 'musicRootPath' as const, label: 'Music Library Root (FLAC/MP3/M4A):', placeholder: sub('Music') },
      { key: 'videoRootPath' as const, label: 'Movies Library Root:', placeholder: sub('Movies') },
      { key: 'tvRootPath' as const, label: 'TV Shows Library Root:', placeholder: sub(`TV Shows${sep ? '' : ''}`) },
      { key: 'musicVideosRootPath' as const, label: 'Music Videos Library Root:', placeholder: sub('Music Videos') },
      { key: 'booksRootPath' as const, label: 'Books (eBooks) Library Root (EPUB/PDF/CBZ):', placeholder: sub('Books') },
      { key: 'audiobooksRootPath' as const, label: 'Audiobooks Library Root (M4B/MP3):', placeholder: sub('Audiobooks') },
      { key: 'photosRootPath' as const, label: 'Photos / Immich Library Root:', placeholder: sub('Photos') },
    ];
    return (
      <div className="aqua-group-box">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <strong>Master Media Share &amp; Library Roots</strong>
          <button
            type="button"
            className="aqua-btn"
            onClick={() => void runTest('paths', useRemoteRpc)}
          >
            <Activity size={13} /> Test Directory Access
          </button>
        </div>
        {rows.map((row) => (
          <div key={row.key} style={{ marginBottom: 9 }}>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
              {row.label}
            </label>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                className="aqua-input"
                style={{ flex: 1 }}
                value={(cfg[row.key] as string) || ''}
                placeholder={row.placeholder}
                onChange={(e) => onChangeField(row.key, e.target.value as any)}
              />
              <button
                type="button"
                className="aqua-btn"
                onClick={() => void browseDirectory(row.key, `Select ${row.label}`, scope)}
              >
                Browse...
              </button>
            </div>
          </div>
        ))}
        {renderTestBadge('paths')}
      </div>
    );
  };

  const renderSharesSection = (useRemoteRpc: boolean) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="aqua-group-box">
        <strong style={{ display: 'block', marginBottom: 8 }}>
          Direct NFS / SMB Network Share &amp; Folder Mapping
        </strong>
        <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 0.7fr 1.2fr 1.2fr', gap: 8, marginBottom: 10 }}>
          <div>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 600 }}>Connection Name:</label>
            <input
              className="aqua-input"
              style={{ width: '100%' }}
              value={shareDraft.name}
              onChange={(e) => setShareDraft((p) => ({ ...p, name: e.target.value }))}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 600 }}>Protocol:</label>
            <select
              className="aqua-input"
              style={{ width: '100%' }}
              value={shareDraft.protocol}
              onChange={(e) => setShareDraft((p) => ({ ...p, protocol: e.target.value as 'nfs' | 'smb' }))}
            >
              <option value="smb">SMB / CIFS</option>
              <option value="nfs">NFSv3 / NFSv4</option>
            </select>
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 600 }}>Host / IP:</label>
            <input
              className="aqua-input"
              style={{ width: '100%' }}
              placeholder="192.168.1.50 or nas.local"
              value={shareDraft.host}
              onChange={(e) => setShareDraft((p) => ({ ...p, host: e.target.value }))}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 600 }}>Base Share / Export:</label>
            <input
              className="aqua-input"
              style={{ width: '100%' }}
              placeholder="/mnt/pool/media or /Volumes/Media"
              value={shareDraft.base_path}
              onChange={(e) => setShareDraft((p) => ({ ...p, base_path: e.target.value }))}
            />
          </div>
        </div>

        {shareDraft.protocol === 'smb' && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 10 }}>
            <div>
              <label style={{ display: 'block', fontSize: 11, fontWeight: 600 }}>SMB Username:</label>
              <input
                className="aqua-input"
                style={{ width: '100%' }}
                value={shareDraft.username}
                onChange={(e) => setShareDraft((p) => ({ ...p, username: e.target.value }))}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 11, fontWeight: 600 }}>Password:</label>
              <input
                type="password"
                className="aqua-input"
                style={{ width: '100%' }}
                placeholder="Password"
                value={shareDraft.password}
                onChange={(e) => setShareDraft((p) => ({ ...p, password: e.target.value }))}
              />
            </div>
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
          <strong style={{ fontSize: 11.5 }}>Media Folders:</strong>
          <button
            type="button"
            className="aqua-btn"
            style={{ fontSize: 11 }}
            onClick={async () => {
              const disc = await invokeForServerScope<{
                shares: string[];
                existingMount: string | null;
                folderMap: Record<string, string>;
              }>(useRemoteRpc, 'shares:discover', {
                protocol: shareDraft.protocol,
                host: shareDraft.host,
                username: shareDraft.username,
                password: shareDraft.password,
              });
              const nextBase =
                disc.shares.length > 0
                  ? disc.shares[0].startsWith('/')
                    ? disc.shares[0]
                    : `/${disc.shares[0]}`
                  : shareDraft.base_path;
              const detected =
                Object.keys(disc.folderMap || {}).length > 0
                  ? disc.folderMap
                  : await invokeForServerScope<Record<string, string>>(
                      useRemoteRpc,
                      'shares:autoDetect',
                      disc.existingMount || serverHostForm.nfsSharePath || nextBase
                    );
              setShareDraft((p) => ({
                ...p,
                base_path: nextBase,
                folder_map: { ...p.folder_map, ...detected },
              }));
              setStatusBanner(
                disc.shares.length > 0
                  ? `Detected share ${nextBase} on ${shareDraft.host}.`
                  : 'Detected media folders.'
              );
            }}
          >
            Auto-Detect Folders
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, marginBottom: 12 }}>
          {[
            { k: 'music', label: 'Music Subfolder' },
            { k: 'movies', label: 'Movies Subfolder' },
            { k: 'tvShows', label: 'TV Shows Subfolder' },
            { k: 'musicVideos', label: 'Music Videos' },
            { k: 'books', label: 'Books (eBooks)' },
            { k: 'audiobooks', label: 'Audiobooks' },
            { k: 'photos', label: 'Photos / Immich' },
            { k: 'transcodeCache', label: '360p Cache' },
          ].map((f) => (
            <div key={f.k}>
              <label style={{ display: 'block', fontSize: 10.5, fontWeight: 600 }}>{f.label}:</label>
              <input
                className="aqua-input"
                style={{ width: '100%' }}
                value={shareDraft.folder_map[f.k] || ''}
                onChange={(e) =>
                  setShareDraft((p) => ({
                    ...p,
                    folder_map: { ...p.folder_map, [f.k]: e.target.value },
                  }))
                }
              />
            </div>
          ))}
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 600 }}>
            <input
              type="checkbox"
              checked={shareDraft.auto_connect}
              onChange={(e) => setShareDraft((p) => ({ ...p, auto_connect: e.target.checked }))}
            />
            Auto-Connect &amp; Mount Share on Launch
          </label>
          <button
            type="button"
            className="aqua-btn primary"
            onClick={async () => {
              const saved = await invokeForServerScope<NetworkShareRow>(
                useRemoteRpc,
                'shares:save',
                shareDraft
              );
              const mRes = await invokeForServerScope<{ ok: boolean; message: string }>(
                useRemoteRpc,
                'shares:mount',
                saved.id
              );
              setStatusBanner(mRes.message);
              await loadShares(useRemoteRpc);
              const fresh = await invokeForServerScope<AppSettings>(useRemoteRpc, 'settings:get');
              if (useRemoteRpc) setRemoteServerForm(fresh);
              else {
                setForm(fresh);
                onSaved(fresh);
              }
            }}
          >
            Save &amp; Mount Share
          </button>
        </div>
      </div>

      <div className="aqua-group-box">
        <strong style={{ display: 'block', marginBottom: 8 }}>Configured Network Shares</strong>
        {shares.length === 0 ? (
          <div style={{ fontSize: 11.5, color: '#64748b' }}>No network shares configured.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {shares.map((sh) => (
              <div
                key={sh.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '8px 10px',
                  background: '#ffffff',
                  border: '1px solid #cbd5e1',
                  borderRadius: 6,
                }}
              >
                <div>
                  <strong>
                    {sh.name} ({sh.protocol.toUpperCase()})
                  </strong>{' '}
                  <span style={{ fontSize: 11, color: '#475569' }}>
                    {sh.host}:{sh.base_path} → <code>{sh.mount_point}</code>
                  </span>
                  <div style={{ fontSize: 10.5, color: sh.is_mounted ? '#15803d' : '#64748b', fontWeight: 600 }}>
                    {sh.is_mounted ? '● Mounted & Mapped' : '○ Unmounted'}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="aqua-btn"
                    onClick={async () => {
                      const res = await invokeForServerScope<{ ok: boolean; message: string }>(
                        useRemoteRpc,
                        sh.is_mounted ? 'shares:unmount' : 'shares:mount',
                        sh.id
                      );
                      setStatusBanner(res.message);
                      await loadShares(useRemoteRpc);
                    }}
                  >
                    {sh.is_mounted ? 'Unmount' : 'Mount'}
                  </button>
                  <button
                    type="button"
                    className="aqua-btn"
                    onClick={async () => {
                      await invokeForServerScope(useRemoteRpc, 'shares:delete', sh.id);
                      await loadShares(useRemoteRpc);
                    }}
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  const renderBinariesCard = (
    cfg: AppSettings,
    onChangeField: <K extends keyof AppSettings>(key: K, val: AppSettings[K]) => void,
    scope: 'local' | 'serverHost',
    useRemoteRpc: boolean
  ) => {
    const transcoderOn = cfg.transcoderEnabled !== false;
    const showHandbrake = Boolean(binaryStatus?.handbrake?.present);
    const binaryRows = [
      { key: 'ffmpegBinaryPath' as const, label: 'FFmpeg Binary Path:' },
      { key: 'ffprobeBinaryPath' as const, label: 'FFprobe Binary Path:' },
      ...(showHandbrake
        ? [{ key: 'handbrakeBinaryPath' as const, label: 'HandBrakeCLI Binary Path (Optional):' }]
        : []),
    ];

    return (
    <div className="aqua-group-box">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            role="switch"
            aria-checked={transcoderOn}
            aria-label="Toggle Transcoder"
            className={`aqua-pill-switch ${transcoderOn ? 'on' : ''}`}
            onClick={() => {
              const next = !transcoderOn;
              onChangeField('transcoderEnabled', next);
              void invokeForServerScope(useRemoteRpc, 'settings:save', {
                transcoderEnabled: next,
              }).catch(() => {});
            }}
          >
            <span className="aqua-pill-switch-thumb" />
          </button>
          <strong>Transcoder Binaries (FFmpeg &amp; FFprobe{showHandbrake ? ' & HandBrakeCLI' : ''})</strong>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <select
            className="aqua-input"
            value={cfg.transcoderUpdateSchedule || 'weekly'}
            onChange={(e) => onChangeField('transcoderUpdateSchedule', e.target.value as any)}
            title="Startup Transcoder Binary Update Schedule"
          >
            <option value="off">Auto-Check: Off</option>
            <option value="daily">Auto-Check: Daily</option>
            <option value="weekly">Auto-Check: Weekly</option>
          </select>
          <button type="button" className="aqua-btn" onClick={() => void runTest('binaries', useRemoteRpc)}>
            <Activity size={13} /> Test
          </button>
          <button
            type="button"
            className="aqua-btn"
            disabled={checkingBinaries}
            onClick={async () => {
              setCheckingBinaries(true);
              setStatusBanner('Checking transcoder binary updates...');
              try {
                const res = await invokeForServerScope<any>(useRemoteRpc, 'transcoder:checkUpdates');
                setBinaryStatus(res);
                onChangeField('lastTranscoderUpdateCheckAt', Date.now());
                setStatusBanner('Transcoder update check complete.');
              } catch (err) {
                setStatusBanner(`Binary check failed: ${String(err)}`);
              } finally {
                setCheckingBinaries(false);
              }
            }}
          >
            {checkingBinaries ? 'Checking...' : 'Check Now'}
          </button>
          <button
            type="button"
            className="aqua-btn primary"
            disabled={checkingBinaries}
            onClick={async () => {
              setCheckingBinaries(true);
              setStatusBanner('Checking / updating FFmpeg & HandBrakeCLI...');
              try {
                const res = await invokeForServerScope<any>(
                  useRemoteRpc,
                  'transcoder:checkUpdateBinaries',
                  { forceDownload: true, autoDownload: true }
                );
                setBinaryStatus(res);
                onChangeField('lastTranscoderUpdateCheckAt', Date.now());
                setStatusBanner('Transcoder binaries checked & updated.');
              } catch (err) {
                setStatusBanner(`Binary check failed: ${String(err)}`);
              } finally {
                setCheckingBinaries(false);
              }
            }}
          >
            {checkingBinaries ? 'Downloading...' : 'Force Re-Download'}
          </button>
        </div>
      </div>

      {!transcoderOn && (
        <div className="aqua-banner warn" style={{ marginBottom: 10 }}>
          {scope === 'serverHost'
            ? 'Disabling the Transcoder turns off on-the-fly bitrate transcoding, server-side audio transcode caching, and server-side video conversion for devices. Direct lossless/MP3 streaming continues normally.'
            : 'Disabling the Transcoder turns off local audio transcoding for SSD pre-caching and on-the-fly audio/video conversion when syncing to ePod/MP3 devices. Direct local playback and copy-only device sync continue normally.'}
        </div>
      )}

      <div className={transcoderOn ? '' : 'aqua-section-dimmed'}>
        {binaryRows.map((row) => (
          <div key={row.key} style={{ marginBottom: 8 }}>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
              {row.label}
            </label>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                className="aqua-input"
                style={{ flex: 1 }}
                value={cfg[row.key] || ''}
                onChange={(e) => onChangeField(row.key, e.target.value)}
              />
              {!useRemoteRpc && (
                <button
                  type="button"
                  className="aqua-btn"
                  onClick={() => void browseFile(row.key, `Select ${row.label}`, scope)}
                >
                  Browse...
                </button>
              )}
            </div>
          </div>
        ))}

        <div style={{ fontSize: 11, color: '#334155', display: 'flex', flexDirection: 'column', gap: 3, marginTop: 8 }}>
          <div>
            <strong>FFmpeg:</strong>{' '}
            {binaryStatus?.ffmpeg?.present
              ? `${binaryStatus.ffmpeg.version || 'Installed'} (${binaryStatus.ffmpeg.path})`
              : 'Not found — click Check Now to auto-install'}
          </div>
          <div>
            <strong>FFprobe:</strong>{' '}
            {binaryStatus?.ffprobe?.present
              ? `${binaryStatus.ffprobe.version || 'Installed'} (${binaryStatus.ffprobe.path})`
              : 'Not found — click Check Now to auto-install'}
          </div>
          {showHandbrake && (
            <div>
              <strong>HandBrakeCLI:</strong>{' '}
              {binaryStatus?.handbrake?.present
                ? `${binaryStatus.handbrake.version || 'Installed'} (${binaryStatus.handbrake.path})`
                : 'Not found — optional fallback'}
            </div>
          )}
          <div style={{ color: '#64748b' }}>
            <strong>Last Check:</strong>{' '}
            {cfg.lastTranscoderUpdateCheckAt ? new Date(cfg.lastTranscoderUpdateCheckAt).toLocaleString() : 'Never'}
          </div>
        </div>
        {renderTestBadge('binaries')}
      </div>
    </div>
    );
  };

  const renderSonicCard = (useRemoteRpc: boolean) => {
    const activeCfg = useRemoteRpc ? serverHostForm : form;
    const sonicOn = activeCfg.sonicEnabled !== false;
    const totalCpus = sonicStats?.totalCpus || 2;
    const maxWorkers = sonicStats?.maxWorkers || Math.max(1, totalCpus - 1);
    const rawWorkers = activeCfg.sonicWorkerCount ?? sonicStats?.workerLimit ?? Math.min(2, maxWorkers);
    const workerLimit = Math.max(0, Math.min(maxWorkers, Math.round(rawWorkers)));
    const isRunning = Boolean(sonicStats?.running || runningSonic);
    const activeTracks = sonicStats?.activeTracks || [];
    const progressPct =
      sonicStats && sonicStats.totalTracks > 0
        ? Math.min(
            100,
            Math.round(((sonicStats.analyzedTracks + (sonicStats.failedTracks || 0)) / sonicStats.totalTracks) * 100)
          )
        : 0;

    return (
      <div className="aqua-group-box">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              role="switch"
              aria-checked={sonicOn}
              aria-label="Toggle Sonic DNA"
              className={`aqua-pill-switch ${sonicOn ? 'on' : ''}`}
              onClick={() => {
                const next = !sonicOn;
                if (useRemoteRpc) updateServerHostField('sonicEnabled', next);
                else updateField('sonicEnabled', next);
                void invokeForServerScope(useRemoteRpc, 'settings:save', {
                  sonicEnabled: next,
                }).catch(() => {});
                if (next && workerLimit >= 1) {
                  void invokeForServerScope(useRemoteRpc, 'indexer:analyzeSonic', {
                    continuous: true,
                    workerCount: workerLimit,
                  }).catch(() => {});
                }
              }}
            >
              <span className="aqua-pill-switch-thumb" />
            </button>
            <span className={`status-dot ${sonicOn && sonicStats?.binaryAvailable ? 'green' : 'gray'}`} />
            <strong>Background Sonic Analyzer (bliss-rs / Sonic DNA)</strong>
          </div>
          <span style={{ fontSize: 10.5, color: '#64748b' }}>
            {!sonicOn
              ? 'Disabled'
              : workerLimit <= 0
              ? 'Paused (0 workers)'
              : isRunning
              ? 'Running automatically'
              : 'Auto-runs on boot & scan'}
          </span>
        </div>

        {!sonicOn && (
          <div className="aqua-banner warn" style={{ marginBottom: 10 }}>
            {useRemoteRpc || isServerContext
              ? 'Disabling Sonic DNA pauses server-side acoustic vector indexing and disables acoustic similarity matching across eGenius and OpenSubsonic clients.'
              : 'Disabling Sonic DNA pauses local acoustic vector indexing and disables acoustic similarity matching in eGenius.'}
          </div>
        )}

        <div className={sonicOn ? '' : 'aqua-section-dimmed'}>

        {/* Worker Concurrency Slider (0 to CPU Cores - 1) */}
        <div
          style={{
            marginBottom: 10,
            padding: '8px 10px',
            borderRadius: 6,
            background: 'rgba(255,255,255,0.6)',
            border: '1px solid #c3ccd9',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
            <span style={{ fontSize: 11, fontWeight: 700, color: '#1e293b' }}>
              Worker Concurrency (CPU Cores - 1 Max):
            </span>
            <span className="aqua-dev-badge">
              {workerLimit === 0
                ? '0 Workers (Paused / Off)'
                : `${workerLimit} Worker${workerLimit === 1 ? '' : 's'} (max ${maxWorkers} of ${totalCpus} cores)`}
            </span>
          </div>
          <input
            type="range"
            className="aqua-slider"
            min={0}
            max={maxWorkers}
            step={1}
            value={workerLimit}
            onChange={(e) => {
              const nextWorkers = Number(e.target.value);
              if (useRemoteRpc) updateServerHostField('sonicWorkerCount', nextWorkers);
              else updateField('sonicWorkerCount', nextWorkers);
              setSonicStats((prev) => (prev ? { ...prev, workerLimit: nextWorkers } : prev));
              void invokeForServerScope(useRemoteRpc, 'settings:save', {
                sonicWorkerCount: nextWorkers,
              }).catch(() => {});
            }}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, color: '#64748b', marginTop: 3 }}>
            <span>0 (Off)</span>
            {maxWorkers > 2 && <span>{Math.ceil(maxWorkers / 2)} Workers</span>}
            <span>{maxWorkers} (Cores - 1)</span>
          </div>
        </div>

        {sonicStats ? (
          <>
            <div style={{ fontSize: 11, color: '#334155', marginBottom: 6 }}>
              <strong>Binary:</strong>{' '}
              {sonicStats.binaryAvailable ? (
                <code style={{ fontSize: 10.5 }}>{sonicStats.binaryPath || 'rtunes-sonic'}</code>
              ) : (
                <span style={{ color: '#64748b' }}>
                  rtunes-sonic not detected on host (library scans skip gracefully)
                </span>
              )}
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: '#334155', marginBottom: 4, gap: 8, flexWrap: 'wrap' }}>
              <span>
                Analyzed: <strong>{sonicStats.analyzedTracks.toLocaleString()}</strong> /{' '}
                {sonicStats.totalTracks.toLocaleString()} tracks ({sonicStats.pendingTracks.toLocaleString()} pending
                {sonicStats.failedTracks ? `, ${sonicStats.failedTracks.toLocaleString()} skipped` : ''})
              </span>
              <span>
                CSLS Indexed: <strong>{sonicStats.cslsComputedTracks.toLocaleString()}</strong>
              </span>
            </div>
            <div className="aqua-progress-track">
              <div className="aqua-progress-fill" style={{ width: `${progressPct}%` }} />
            </div>

            {/* iTunes 9 Recessed Live Activity Tray */}
            <div className="aqua-activity-tray">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 10.5, fontWeight: 700, color: '#334155' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <span className={`status-dot ${isRunning ? 'green' : 'gray'}`} />
                  {isRunning
                    ? `Currently Analyzing (${activeTracks.length || sonicStats.activeWorkers} active worker${(activeTracks.length || sonicStats.activeWorkers) === 1 ? '' : 's'})`
                    : sonicStats.pendingTracks > 0
                    ? 'Background Analyzer Idle'
                    : 'All Reachable Library Tracks Analyzed'}
                </span>
                {isRunning && typeof sonicStats.tracksPerMin === 'number' && (
                  <span style={{ fontFamily: 'var(--font-mono)', color: '#1d4ed8' }}>
                    {sonicStats.tracksPerMin.toFixed(1)} tracks/min
                  </span>
                )}
              </div>

              {isRunning && activeTracks.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {activeTracks.map((tr) => (
                    <div key={`${tr.workerId}-${tr.trackId}`} className="aqua-activity-row">
                      <span className="aqua-worker-badge">W{tr.workerId}</span>
                      <span
                        style={{
                          fontWeight: 700,
                          color: '#0f172a',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          maxWidth: '48%',
                        }}
                        title={`${tr.title} — ${tr.artist} (${tr.album})`}
                      >
                        {tr.title}
                      </span>
                      <span
                        style={{
                          color: '#475569',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          flex: 1,
                        }}
                      >
                        — {tr.artist}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 10.5, color: '#64748b', fontStyle: 'italic' }}>
                  {isRunning
                    ? 'Preparing next audio tracks for bliss-rs analysis...'
                    : sonicStats.pendingTracks > 0
                    ? workerLimit <= 0
                      ? 'Worker concurrency is 0 (Off) — raise slider above 0 to enable background analysis.'
                      : `Click "Run Sonic Analysis" to stream through remaining pending tracks with ${workerLimit} worker${workerLimit === 1 ? '' : 's'}.`
                    : 'Sonic DNA & CSLS hubness vectors are up to date.'}
                </div>
              )}
            </div>
          </>
        ) : (
          <div style={{ fontSize: 11, color: '#64748b' }}>Loading Sonic analyzer status...</div>
        )}
        </div>
      </div>
    );
  };


  const renderTestBadge = (target: string) => {
    const res = testResults[target];
    if (testingTarget === target) {
      return (
        <span style={{ fontSize: 11, color: '#1d4ed8', fontWeight: 600 }}>
          Testing connection...
        </span>
      );
    }
    if (!res) {
      return (
        <span style={{ fontSize: 11, color: '#64748b', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <span className="status-dot gray" /> Untested
        </span>
      );
    }
    return (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          fontSize: 11,
          color: res.ok ? '#15803d' : '#b91c1c',
          marginTop: 4,
        }}
      >
        <span className={`status-dot ${res.ok ? 'green' : 'red'}`} />
        <span>
          {res.message} ({res.latencyMs}ms)
        </span>
      </div>
    );
  };


  return {
    renderTestBadge,
    renderMediaRootsSection,
    renderSharesSection,
    renderBinariesCard,
    renderSonicCard,
  };
}
