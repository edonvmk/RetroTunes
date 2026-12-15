import React, { useEffect, useState } from 'react';
import {
  FileText,
  Grid,
  Layers,
  List,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Search,
  Settings,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { DeviceInfo, IndexProgress, SyncProgress, TrackRow } from '../types';
import { formatDuration, invokeRpc } from '../bridge';

export type LcdMode = 'info' | 'spectrum' | 'db_sync' | 'epod_sync';
export type LibraryViewMode = 'coverflow' | 'list' | 'grid';
export type RepeatMode = 'off' | 'all' | 'one';

interface LcdPlaybackHeaderProps {
  audioRef: React.RefObject<HTMLAudioElement | null>;
  analyserRef: React.RefObject<AnalyserNode | null>;
  currentTrack: TrackRow | null;
  isPlaying: boolean;
  volume: number;
  isMuted: boolean;
  lcdMode: LcdMode;
  setLcdMode: (mode: LcdMode) => void;
  indexProgress: IndexProgress;
  syncProgress: SyncProgress;
  trackCount: number;
  videoCount: number;
  albumCount: number;
  devices: DeviceInfo[];
  activeLyrics: string | null;
  viewMode: LibraryViewMode;
  setViewMode: (mode: LibraryViewMode) => void;
  searchQuery: string;
  setSearchQuery: (q: string) => void;
  lcdArtistClickBehavior?: 'jump' | 'filter';
  shuffleEnabled: boolean;
  repeatMode: RepeatMode;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onPlayPrev: () => void;
  onTogglePlayPause: () => void;
  onPlayNext: () => void;
  onSeekTo?: (nextTimeSec: number) => void;
  onVolumeChange: (nextVolume: number) => void;
  onToggleMute: () => void;
  onOpenTrackContextMenu: (e: React.MouseEvent, track: TrackRow) => void;
  onJumpToTrack: (track: TrackRow) => void;
  onLcdArtistClick: (artist: string) => void;
  onRateTrack?: (trackId: number, stars: number | null, loved?: -1 | 0 | 1) => void;
  onOpenLyrics: () => void;
  onOpenPreferences: () => void;
  bootStatus?: string | null;
}

/**
 * Isolated top brushed-metal transport & LCD panel.
 * Owns high-frequency playback time and spectrum bar updates locally so
 * 4Hz-60Hz updates never re-render the main library tables or Cover Flow.
 *
 * @calledBy App
 * @calls formatDuration, invokeRpc
 */
export const LcdPlaybackHeader: React.FC<LcdPlaybackHeaderProps> = React.memo(
  ({
    audioRef,
    analyserRef,
    currentTrack,
    isPlaying,
    volume,
    isMuted,
    lcdMode,
    setLcdMode,
    indexProgress,
    syncProgress,
    trackCount,
    videoCount,
    albumCount,
    devices,
    activeLyrics,
    viewMode,
    setViewMode,
    searchQuery,
    setSearchQuery,
    lcdArtistClickBehavior,
    shuffleEnabled,
    repeatMode,
    onToggleShuffle,
    onCycleRepeat,
    onPlayPrev,
    onTogglePlayPause,
    onPlayNext,
    onSeekTo,
    onVolumeChange,
    onToggleMute,
    onOpenTrackContextMenu,
    onJumpToTrack,
    onLcdArtistClick,
    onRateTrack,
    onOpenLyrics,
    onOpenPreferences,
    bootStatus,
  }) => {
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(currentTrack?.duration || 0);
    const [showRemainingTime, setShowRemainingTime] = useState(false);
    const [spectrumBars, setSpectrumBars] = useState<number[]>(() => new Array(28).fill(3));

    useEffect(() => {
      setDuration(audioRef.current?.duration || currentTrack?.duration || 0);
      setCurrentTime(audioRef.current?.currentTime || 0);
    }, [audioRef, currentTrack?.id, currentTrack?.duration]);

    useEffect(() => {
      const audio = audioRef.current;
      if (!audio) return;

      const handleTimeUpdate = () => {
        setCurrentTime(audio.currentTime || 0);
      };
      const handleMeta = () => {
        setDuration(audio.duration || currentTrack?.duration || 0);
      };
      const handleEmptied = () => {
        setCurrentTime(0);
        setDuration(currentTrack?.duration || 0);
      };

      audio.addEventListener('timeupdate', handleTimeUpdate);
      audio.addEventListener('loadedmetadata', handleMeta);
      audio.addEventListener('durationchange', handleMeta);
      audio.addEventListener('emptied', handleEmptied);
      return () => {
        audio.removeEventListener('timeupdate', handleTimeUpdate);
        audio.removeEventListener('loadedmetadata', handleMeta);
        audio.removeEventListener('durationchange', handleMeta);
        audio.removeEventListener('emptied', handleEmptied);
      };
    }, [audioRef, currentTrack?.duration]);

    useEffect(() => {
      if (lcdMode !== 'spectrum' || !isPlaying) return;
      let rafId = 0;
      const updateSpectrum = () => {
        if (analyserRef.current) {
          const data = new Uint8Array(analyserRef.current.frequencyBinCount);
          analyserRef.current.getByteFrequencyData(data);
          const bars: number[] = [];
          const step = Math.max(1, Math.floor(data.length / 28));
          for (let i = 0; i < 28; i++) {
            const val = data[i * step] || 0;
            bars.push(Math.max(2, Math.round((val / 255) * 28)));
          }
          setSpectrumBars(bars);
        }
        rafId = requestAnimationFrame(updateSpectrum);
      };
      rafId = requestAnimationFrame(updateSpectrum);
      return () => cancelAnimationFrame(rafId);
    }, [analyserRef, lcdMode, isPlaying]);

    return (
      <header className="top-chrome">
        {/* Left: Shuffle/Repeat, Transport, & Volume */}
        <div className="transport-cluster no-drag">
          <div className="playback-mode-controls" role="group" aria-label="Playback Mode">
            <button
              type="button"
              className={`aqua-mode-btn ${shuffleEnabled ? 'active' : ''}`}
              onClick={onToggleShuffle}
              aria-pressed={shuffleEnabled}
              aria-label={shuffleEnabled ? 'Shuffle On' : 'Shuffle Off'}
              title={
                shuffleEnabled
                  ? 'Shuffle: On (Click to turn Off)'
                  : 'Shuffle: Off (Click to turn On)'
              }
            >
              <Shuffle size={12} />
            </button>
            <button
              type="button"
              className={`aqua-mode-btn ${repeatMode !== 'off' ? 'active' : ''} ${
                repeatMode === 'one' ? 'repeat-one' : ''
              }`}
              onClick={onCycleRepeat}
              aria-pressed={repeatMode !== 'off'}
              aria-label={
                repeatMode === 'one'
                  ? 'Repeat One'
                  : repeatMode === 'all'
                  ? 'Repeat All'
                  : 'Repeat Off'
              }
              title={
                repeatMode === 'off'
                  ? 'Repeat: Off (Click for Repeat All)'
                  : repeatMode === 'all'
                  ? 'Repeat: All (Click for Repeat One)'
                  : 'Repeat: One (Click to turn Off)'
              }
            >
              {repeatMode === 'one' ? <Repeat1 size={12} /> : <Repeat size={12} />}
            </button>
          </div>

          <div className="transport-buttons">
            <button className="metal-circle-btn" onClick={onPlayPrev} title="Previous Track">
              <SkipBack size={13} fill="#2f353f" />
            </button>
            <button
              className="metal-circle-btn play-main"
              onClick={onTogglePlayPause}
              title={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? (
                <Pause size={16} fill="#2f353f" />
              ) : (
                <Play size={16} fill="#2f353f" style={{ marginLeft: 2 }} />
              )}
            </button>
            <button className="metal-circle-btn" onClick={onPlayNext} title="Next Track">
              <SkipForward size={13} fill="#2f353f" />
            </button>
          </div>

          <div className="volume-control">
            <button
              style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, color: '#363d48' }}
              onClick={onToggleMute}
            >
              {isMuted || volume === 0 ? <VolumeX size={14} /> : <Volume2 size={14} />}
            </button>
            <input
              type="range"
              className="aqua-slider"
              min={0}
              max={1}
              step={0.01}
              value={isMuted ? 0 : volume}
              onChange={(e) => onVolumeChange(parseFloat(e.target.value))}
            />
          </div>
        </div>

        {/* Center: Inset Green-Yellow Retro LCD Display */}
        <div
          className="lcd-panel no-drag"
          onContextMenu={(e) => {
            if (!currentTrack) return;
            onOpenTrackContextMenu(e, currentTrack);
          }}
        >
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              marginRight: 8,
            }}
          >
            <div style={{ display: 'flex', gap: 2 }}>
              <button
                className="lcd-mode-btn"
                style={{
                  width: 'auto',
                  height: 15,
                  padding: '0 4px',
                  fontSize: 8.5,
                  fontWeight: 700,
                  marginRight: 0,
                  background: lcdMode === 'info' ? 'rgba(30,43,24,0.28)' : 'rgba(30,43,24,0.08)',
                }}
                onClick={() => setLcdMode('info')}
                title="Show Currently Playing"
              >
                PLAY
              </button>
              <button
                className="lcd-mode-btn"
                style={{
                  width: 'auto',
                  height: 15,
                  padding: '0 4px',
                  fontSize: 8.5,
                  fontWeight: 700,
                  marginRight: 0,
                  background: lcdMode === 'spectrum' ? 'rgba(30,43,24,0.28)' : 'rgba(30,43,24,0.08)',
                }}
                onClick={() => setLcdMode('spectrum')}
                title="Show Real-Time Audio Spectrum"
              >
                EQ
              </button>
            </div>
            <div style={{ display: 'flex', gap: 2 }}>
              <button
                className="lcd-mode-btn"
                style={{
                  width: 'auto',
                  height: 15,
                  padding: '0 4px',
                  fontSize: 8.5,
                  fontWeight: 700,
                  marginRight: 0,
                  background: lcdMode === 'db_sync' ? 'rgba(30,43,24,0.28)' : 'rgba(30,43,24,0.08)',
                }}
                onClick={() => setLcdMode('db_sync')}
                title="Show Database Indexing & Hydration Status"
              >
                {indexProgress?.running ? 'DB●' : 'DB'}
              </button>
              <button
                className="lcd-mode-btn"
                style={{
                  width: 'auto',
                  height: 15,
                  padding: '0 4px',
                  fontSize: 8.5,
                  fontWeight: 700,
                  marginRight: 0,
                  background: lcdMode === 'epod_sync' ? 'rgba(30,43,24,0.28)' : 'rgba(30,43,24,0.08)',
                }}
                onClick={() => setLcdMode('epod_sync')}
                title="Show ePod Sync Status"
              >
                {syncProgress?.running ? 'ePod●' : 'ePod'}
              </button>
            </div>
          </div>

          {lcdMode === 'db_sync' ? (
            <div className="lcd-content">
              <div className="lcd-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>
                  {indexProgress?.running
                    ? indexProgress.phase === 'remote_sync'
                      ? 'DB Sync — Syncing with Remote Server...'
                      : indexProgress.phase === 'artists'
                      ? 'DB Sync — Step 1/3: Scanning Artists...'
                      : indexProgress.phase === 'albums'
                      ? 'DB Sync — Step 2/3: Building Album Directory...'
                      : 'DB Sync — Step 3/3: Indexing Songs...'
                    : `DB Sync Idle (${trackCount.toLocaleString()} Songs • ${videoCount.toLocaleString()} Videos)`}
                </span>
                {indexProgress?.running ? (
                  <button
                    className="aqua-btn"
                    style={{ padding: '0 6px', fontSize: 9.5, height: 16 }}
                    onClick={() => void invokeRpc('indexer:cancel')}
                  >
                    Stop
                  </button>
                ) : (
                  <button
                    className="aqua-btn"
                    style={{ padding: '0 6px', fontSize: 9.5, height: 16 }}
                    onClick={() => void invokeRpc('indexer:scan')}
                  >
                    Rescan
                  </button>
                )}
              </div>
              <div className="lcd-subtitle">
                {indexProgress.running
                  ? indexProgress.currentFile || 'Syncing...'
                  : indexProgress.currentFile || 'Library SQLite + FTS5 index verified & up to date'}
              </div>
              <div className="lcd-scrubber-track" style={{ width: '90%' }}>
                <div
                  className="lcd-scrubber-fill"
                  style={{
                    width: `${
                      indexProgress.running
                        ? (indexProgress.total ?? 0) > 0
                          ? Math.min(
                              100,
                              Math.round(
                                ((indexProgress.processed ?? 0) / Math.max(1, indexProgress.total ?? 1)) * 100
                              )
                            )
                          : 50
                        : 100
                    }%`,
                  }}
                />
              </div>
            </div>
          ) : lcdMode === 'epod_sync' ? (
            <div className="lcd-content">
              <div className="lcd-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>
                  {syncProgress?.running
                    ? `ePod Sync: ${syncProgress.stage} (${syncProgress.processed}/${syncProgress.total})`
                    : devices.length > 0
                    ? `ePod Ready: ${devices[0].name} (${syncProgress.stage || 'Idle'})`
                    : 'No ePod Connected'}
                </span>
                {syncProgress?.running ? (
                  <button
                    className="aqua-btn"
                    style={{ padding: '0 6px', fontSize: 9.5, height: 16 }}
                    onClick={() => void invokeRpc('devices:cancelSync')}
                  >
                    Stop
                  </button>
                ) : devices.length > 0 ? (
                  <button
                    className="aqua-btn"
                    style={{ padding: '0 6px', fontSize: 9.5, height: 16 }}
                    onClick={() => void invokeRpc('devices:sync', devices[0].uuid)}
                  >
                    Sync Now
                  </button>
                ) : null}
              </div>
              <div className="lcd-subtitle">
                {syncProgress.running
                  ? syncProgress.currentFile
                  : syncProgress.currentFile ||
                    (devices.length > 0
                      ? `Mounted at ${devices[0].mount_path}`
                      : 'Connect your ePod or USB player to sync')}
              </div>
              <div className="lcd-scrubber-track" style={{ width: '90%' }}>
                <div
                  className="lcd-scrubber-fill"
                  style={{
                    width: `${
                      syncProgress?.running && syncProgress.total > 0
                        ? Math.min(100, Math.round((syncProgress.processed / Math.max(1, syncProgress.total)) * 100))
                        : syncProgress.tracksSynced > 0 || syncProgress.videosSynced > 0
                        ? 100
                        : 0
                    }%`,
                  }}
                />
              </div>
            </div>
          ) : lcdMode === 'spectrum' && isPlaying ? (
            <div className="lcd-content">
              <div className="lcd-title" style={{ fontSize: 10 }}>
                {currentTrack ? `${currentTrack.artist} — ${currentTrack.title}` : 'Spectrum Analyzer'}
              </div>
              <div className="lcd-spectrum-bars">
                {spectrumBars.map((h, idx) => (
                  <div key={idx} className="lcd-spec-bar" style={{ height: `${h}px` }} />
                ))}
              </div>
            </div>
          ) : currentTrack ? (
            <div className="lcd-content">
              <div className="lcd-title">
                <span
                  onClick={() => onJumpToTrack(currentTrack)}
                  title="Click to jump to this song in Library"
                  style={{ cursor: 'pointer' }}
                  onMouseEnter={(e) => (e.currentTarget.style.textDecoration = 'underline')}
                  onMouseLeave={(e) => (e.currentTarget.style.textDecoration = 'none')}
                >
                  {currentTrack.title}
                </span>
                <span
                  style={{
                    marginLeft: 8,
                    fontSize: 9,
                    padding: '0 4px',
                    borderRadius: 3,
                    background: currentTrack.local_cache_path ? '#365314' : '#4d5742',
                    color: '#ecfccb',
                  }}
                >
                  {currentTrack.local_cache_path ? 'SSD CACHED' : 'NFS MASTER'}
                </span>
              </div>
              <div className="lcd-subtitle">
                <span
                  onClick={() => onLcdArtistClick(currentTrack.artist)}
                  title={
                    lcdArtistClickBehavior === 'filter'
                      ? `Filter library to ${currentTrack.artist}`
                      : `Jump to ${currentTrack.artist}'s first song in Library`
                  }
                  style={{ cursor: 'pointer' }}
                  onMouseEnter={(e) => (e.currentTarget.style.textDecoration = 'underline')}
                  onMouseLeave={(e) => (e.currentTarget.style.textDecoration = 'none')}
                >
                  {currentTrack.artist}
                </span>
                {' — '}
                <span>{currentTrack.album}</span>
              </div>
              <div className="lcd-scrubber-row">
                <span className="lcd-time">{formatDuration(currentTime)}</span>
                <div
                  className="lcd-scrubber-track"
                  onClick={(e) => {
                    if (!audioRef.current || !duration) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                    const nextSec = pct * duration;
                    audioRef.current.currentTime = nextSec;
                    setCurrentTime(nextSec);
                    onSeekTo?.(nextSec);
                  }}
                >
                  <div
                    className="lcd-scrubber-fill"
                    style={{
                      width: `${duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0}%`,
                    }}
                  />
                  <div
                    className="lcd-scrubber-diamond"
                    style={{
                      left: `${duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0}%`,
                    }}
                  />
                </div>
                <span
                  className="lcd-time"
                  onClick={() => setShowRemainingTime((prev) => !prev)}
                  title="Click to toggle Remaining / Total Time"
                >
                  {showRemainingTime
                    ? `-${formatDuration(Math.max(0, duration - currentTime))}`
                    : formatDuration(duration)}
                </span>
              </div>
            </div>
          ) : (
            <div className="lcd-content">
              <div className="lcd-title" style={{ fontSize: 13, letterSpacing: 0.4 }}>
                RetroTunes
              </div>
              <div className="lcd-subtitle" style={{ marginBottom: 0 }}>
                {bootStatus
                  ? bootStatus
                  : indexProgress?.running && indexProgress.phase === 'remote_sync'
                  ? indexProgress.currentFile || 'Syncing remote delta...'
                  : `${trackCount.toLocaleString()} Songs • ${albumCount.toLocaleString()} Albums`}
              </div>
            </div>
          )}

          {currentTrack && onRateTrack && (
            <div style={{ display: 'flex', gap: 2, marginLeft: 8, flexShrink: 0 }}>
              <button
                type="button"
                className="lcd-mode-btn"
                style={{
                  marginRight: 0,
                  width: 22,
                  height: 22,
                  fontSize: 12,
                  fontWeight: 700,
                  color: currentTrack.is_loved === 1 ? '#b91c1c' : '#36402a',
                  background: currentTrack.is_loved === 1 ? 'rgba(225,29,72,0.16)' : 'rgba(255,255,255,0.22)',
                }}
                onClick={() =>
                  onRateTrack(currentTrack.id, null, currentTrack.is_loved === 1 ? 0 : 1)
                }
                title={currentTrack.is_loved === 1 ? 'Clear Loved (Neutral)' : 'Love Track'}
              >
                {currentTrack.is_loved === 1 ? '♥' : '♡'}
              </button>
              <button
                type="button"
                className="lcd-mode-btn"
                style={{
                  marginRight: 0,
                  width: 22,
                  height: 22,
                  fontSize: 11,
                  fontWeight: 700,
                  color: currentTrack.is_loved === -1 ? '#b91c1c' : '#36402a',
                  background: currentTrack.is_loved === -1 ? 'rgba(185,28,28,0.18)' : 'rgba(255,255,255,0.22)',
                }}
                onClick={() =>
                  onRateTrack(currentTrack.id, null, currentTrack.is_loved === -1 ? 0 : -1)
                }
                title={
                  currentTrack.is_loved === -1
                    ? 'Clear Dislike (Neutral)'
                    : 'Dislike / Exclude from eGenius Radio'
                }
              >
                ⊘
              </button>
            </div>
          )}

          {activeLyrics && (
            <button
              className="lcd-mode-btn"
              style={{ marginLeft: 8, marginRight: 0, width: 'auto', padding: '0 6px', fontSize: 10, fontWeight: 700 }}
              onClick={onOpenLyrics}
              title="View Synchronized .LRC Karaoke Lyrics"
            >
              <FileText size={11} style={{ marginRight: 3 }} /> .LRC
            </button>
          )}
        </div>

        {/* Right: View Switcher, Preferences, & Search */}
        <div className="top-right-controls no-drag">
          <div className="segmented-group" title="Switch Library View Mode">
            <button
              className={`segmented-btn ${viewMode === 'list' ? 'active' : ''}`}
              onClick={() => setViewMode('list')}
            >
              <List size={13} /> List
            </button>
            <button
              className={`segmented-btn ${viewMode === 'grid' ? 'active' : ''}`}
              onClick={() => setViewMode('grid')}
            >
              <Grid size={13} /> Grid
            </button>
            <button
              className={`segmented-btn ${viewMode === 'coverflow' ? 'active' : ''}`}
              onClick={() => setViewMode('coverflow')}
            >
              <Layers size={13} /> Cover Flow
            </button>
          </div>

          <button
            className="aqua-btn"
            onClick={onOpenPreferences}
            title="Open Aqua Preferences & API Connection Testers"
          >
            <Settings size={13} /> Prefs
          </button>

          <div className="aqua-pill-search">
            <Search size={12} color="#64748b" />
            <input
              placeholder="Search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button
                style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}
                onClick={() => setSearchQuery('')}
              >
                <X size={11} color="#64748b" />
              </button>
            )}
          </div>
        </div>
      </header>
    );
  }
);
