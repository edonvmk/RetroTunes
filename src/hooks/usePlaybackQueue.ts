import { useState, useRef, useCallback, useEffect } from 'react';
import { invokeRpc } from '../bridge';
import { RepeatMode } from '../components/LcdPlaybackHeader';
import {
  createOsMediaSessionController,
  OsMediaSessionController,
  OsMediaSessionHandlers,
} from '../utils/osMediaSession';
import type { AppSettings, TrackRow } from '../types';

export interface ShuffleDeckState {
  scopeKey: string;
  order: number[];
  cursor: number;
}

export interface UsePlaybackQueueOptions {
  filteredTracks: TrackRow[];
  filteredTrackIndexMapRef: React.MutableRefObject<Map<number, number>>;
  mediaPort: number;
  currentTrack: TrackRow | null;
  currentTrackRef: React.MutableRefObject<TrackRow | null>;
  isPlaying: boolean;
  audioRef: React.RefObject<HTMLAudioElement | null>;
  getArtworkUrl: (coverArtPath?: string | null) => string | null;
  setSettings: (s: AppSettings) => void;
}

export function usePlaybackQueue({
  filteredTracks,
  filteredTrackIndexMapRef,
  mediaPort,
  currentTrack,
  currentTrackRef,
  isPlaying,
  audioRef,
  getArtworkUrl,
  setSettings,
}: UsePlaybackQueueOptions) {
  const [shuffleEnabled, setShuffleEnabled] = useState<boolean>(false);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>('off');
  const shuffleEnabledRef = useRef<boolean>(shuffleEnabled);
  shuffleEnabledRef.current = shuffleEnabled;
  const repeatModeRef = useRef<RepeatMode>(repeatMode);
  repeatModeRef.current = repeatMode;

  const shuffleDeckRef = useRef<ShuffleDeckState>({ scopeKey: '', order: [], cursor: -1 });
  const preloadAudioRef = useRef<HTMLAudioElement | null>(null);
  const preloadedTrackKeyRef = useRef<string | null>(null);
  const preloadedSrcUrlRef = useRef<string | null>(null);

  const osMediaSessionRef = useRef<OsMediaSessionController | null>(null);
  const mediaSessionHandlersRef = useRef<OsMediaSessionHandlers>({
    onPlay: () => {},
    onPause: () => {},
    onPreviousTrack: () => {},
    onNextTrack: () => {},
    onSeekTo: () => {},
    onSeekBackward: () => {},
    onSeekForward: () => {},
  });

  const resetPreloader = useCallback(() => {
    preloadedTrackKeyRef.current = null;
    preloadedSrcUrlRef.current = null;
    if (preloadAudioRef.current) {
      preloadAudioRef.current.removeAttribute('src');
      preloadAudioRef.current.load();
    }
  }, []);

  useEffect(() => {
    resetPreloader();
  }, [filteredTracks, mediaPort, shuffleEnabled, repeatMode, resetPreloader]);

  const computeTrackListScopeKey = (list: TrackRow[]): string => {
    if (list.length === 0) return 'empty';
    const mid = list[Math.floor(list.length / 2)]?.id ?? 0;
    return `${list.length}:${list[0].id}:${mid}:${list[list.length - 1].id}`;
  };

  const buildShuffledOrder = (
    list: TrackRow[],
    anchorTrackId?: number | null,
    avoidFirstTrackId?: number | null
  ): number[] => {
    const ids = list.map((t) => t.id);
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = ids[i];
      ids[i] = ids[j];
      ids[j] = tmp;
    }
    if (anchorTrackId != null) {
      const anchorIdx = ids.indexOf(anchorTrackId);
      if (anchorIdx > 0) {
        ids.splice(anchorIdx, 1);
        ids.unshift(anchorTrackId);
      }
    } else if (avoidFirstTrackId != null && ids.length > 1 && ids[0] === avoidFirstTrackId) {
      const swapIdx = 1 + Math.floor(Math.random() * (ids.length - 1));
      const tmp = ids[0];
      ids[0] = ids[swapIdx];
      ids[swapIdx] = tmp;
    }
    return ids;
  };

  const ensureShuffleDeck = useCallback((list: TrackRow[], currentId?: number | null) => {
    const scopeKey = computeTrackListScopeKey(list);
    const deck = shuffleDeckRef.current;
    if (deck.scopeKey !== scopeKey || deck.order.length !== list.length) {
      const order = buildShuffledOrder(list, currentId);
      const foundIdx = currentId != null ? order.indexOf(currentId) : -1;
      shuffleDeckRef.current = { scopeKey, order, cursor: foundIdx >= 0 ? foundIdx : -1 };
      return shuffleDeckRef.current;
    }
    if (currentId != null && deck.order[deck.cursor] !== currentId) {
      const foundIdx = deck.order.indexOf(currentId);
      deck.cursor = foundIdx >= 0 ? foundIdx : -1;
    }
    return deck;
  }, []);

  const peekNextTrackForPreload = useCallback(
    (activeTrack: TrackRow, list: TrackRow[]): TrackRow | null => {
      if (list.length === 0) return null;
      const mode = repeatModeRef.current;
      if (mode === 'one') return null;

      const indexMap = filteredTrackIndexMapRef.current;
      if (shuffleEnabledRef.current) {
        const deck = ensureShuffleDeck(list, activeTrack.id);
        const nextCursor = deck.cursor + 1;
        if (nextCursor < deck.order.length) {
          const nextIdx = indexMap.get(deck.order[nextCursor]);
          return nextIdx !== undefined ? list[nextIdx] : null;
        }
        return null;
      }

      const idx = indexMap.get(activeTrack.id) ?? -1;
      if (idx >= 0 && idx + 1 < list.length) {
        return list[idx + 1];
      }
      if (mode === 'all' && list.length > 1) {
        return list[0];
      }
      return null;
    },
    [ensureShuffleDeck, filteredTrackIndexMapRef]
  );

  const handleToggleShuffle = useCallback(() => {
    const next = !shuffleEnabledRef.current;
    shuffleEnabledRef.current = next;
    setShuffleEnabled(next);
    shuffleDeckRef.current = { scopeKey: '', order: [], cursor: -1 };
    resetPreloader();
    void invokeRpc<AppSettings>('settings:save', {
      shuffleEnabled: next,
    })
      .then((updated) => {
        if (updated) setSettings(updated);
      })
      .catch(() => {});
  }, [resetPreloader, setSettings]);

  const handleCycleRepeat = useCallback(() => {
    const prev = repeatModeRef.current;
    const next: RepeatMode = prev === 'off' ? 'all' : prev === 'all' ? 'one' : 'off';
    repeatModeRef.current = next;
    setRepeatMode(next);
    resetPreloader();
    void invokeRpc<AppSettings>('settings:save', {
      repeatMode: next,
    })
      .then((updated) => {
        if (updated) setSettings(updated);
      })
      .catch(() => {});
  }, [resetPreloader, setSettings]);

  const syncMediaSessionPosition = useCallback(() => {
    const audio = audioRef.current;
    const active = currentTrackRef.current;
    if (!audio || !active || !osMediaSessionRef.current) return;
    const rawDuration =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration
        : active.duration || 0;
    osMediaSessionRef.current.updatePositionState({
      duration: rawDuration,
      position: audio.currentTime || 0,
    });
  }, [audioRef, currentTrackRef]);

  useEffect(() => {
    const controller = createOsMediaSessionController(mediaSessionHandlersRef);
    osMediaSessionRef.current = controller;
    const detach = controller.attach();
    return () => {
      detach();
      osMediaSessionRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!osMediaSessionRef.current) return;
    if (!currentTrack) {
      osMediaSessionRef.current.setTrackMetadata(null);
      return;
    }
    const artUrl = getArtworkUrl(currentTrack.cover_art_path);
    osMediaSessionRef.current.setTrackMetadata({
      id: currentTrack.id,
      title: currentTrack.title || 'Unknown Title',
      artist: currentTrack.artist || 'Unknown Artist',
      album: currentTrack.album || 'Unknown Album',
      artworkUrl: artUrl,
    });
    syncMediaSessionPosition();
  }, [currentTrack, getArtworkUrl, syncMediaSessionPosition]);

  useEffect(() => {
    if (!osMediaSessionRef.current) return;
    osMediaSessionRef.current.setPlaybackState(
      !currentTrack ? 'none' : isPlaying ? 'playing' : 'paused'
    );
  }, [currentTrack, isPlaying]);

  return {
    shuffleEnabled,
    setShuffleEnabled,
    shuffleEnabledRef,
    repeatMode,
    setRepeatMode,
    repeatModeRef,
    shuffleDeckRef,
    preloadAudioRef,
    preloadedTrackKeyRef,
    preloadedSrcUrlRef,
    osMediaSessionRef,
    mediaSessionHandlersRef,
    resetPreloader,
    buildShuffledOrder,
    ensureShuffleDeck,
    peekNextTrackForPreload,
    handleToggleShuffle,
    handleCycleRepeat,
    syncMediaSessionPosition,
  };
}
