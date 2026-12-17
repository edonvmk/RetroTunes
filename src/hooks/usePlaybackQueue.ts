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
  mediaPort: number;
  currentTrack: TrackRow | null;
  currentTrackRef: React.MutableRefObject<TrackRow | null>;
  isPlaying: boolean;
  audioRef: React.RefObject<HTMLAudioElement | null>;
  getArtworkUrl: (coverArtPath?: string | null) => string | null;
  setSettings: (s: AppSettings) => void;
}

/**
 * Manages the decoupled active playback queue, duplicate-safe queue index tracking,
 * shuffle deck, repeat mode, gapless preloader, and OS Media Session integration.
 *
 * @calledBy src/App.tsx
 * @calls createOsMediaSessionController, invokeRpc
 */
export function usePlaybackQueue({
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

  const playbackQueueRef = useRef<TrackRow[]>([]);
  const playbackQueueIndexRef = useRef<number>(-1);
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
  }, [mediaPort, shuffleEnabled, repeatMode, resetPreloader]);

  const computeTrackListScopeKey = (list: TrackRow[]): string => {
    if (list.length === 0) return 'empty';
    const mid = list[Math.floor(list.length / 2)]?.id ?? 0;
    return `${list.length}:${list[0].id}:${mid}:${list[list.length - 1].id}`;
  };

  /**
   * Snapshots the given track list into the active playback queue and returns
   * the duplicate-safe index of `targetTrack` within that snapshot.
   */
  const snapshotPlaybackQueue = useCallback((list: TrackRow[], targetTrack: TrackRow): number => {
    const snapshot = list.length > 0 ? [...list] : [targetTrack];
    let idx = snapshot.indexOf(targetTrack);
    if (idx < 0) {
      idx = snapshot.findIndex((t) => t.id === targetTrack.id);
    }
    if (idx < 0) {
      snapshot.unshift(targetTrack);
      idx = 0;
    }
    playbackQueueRef.current = snapshot;
    playbackQueueIndexRef.current = idx;
    return idx;
  }, []);

  /**
   * Builds a Fisher-Yates shuffled array of queue indices (`0 .. list.length - 1`)
   * so playlists containing duplicate track IDs remain uniquely addressable.
   */
  const buildShuffledOrder = (
    list: TrackRow[],
    anchorIndex?: number | null,
    avoidFirstTrackId?: number | null
  ): number[] => {
    const indices = list.map((_, i) => i);
    for (let i = indices.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = indices[i];
      indices[i] = indices[j];
      indices[j] = tmp;
    }
    if (anchorIndex != null && anchorIndex >= 0 && anchorIndex < indices.length) {
      const anchorPos = indices.indexOf(anchorIndex);
      if (anchorPos > 0) {
        indices.splice(anchorPos, 1);
        indices.unshift(anchorIndex);
      }
    } else if (
      avoidFirstTrackId != null &&
      indices.length > 1 &&
      list[indices[0]]?.id === avoidFirstTrackId
    ) {
      const diffPos = indices.findIndex((idx) => list[idx]?.id !== avoidFirstTrackId);
      if (diffPos > 0) {
        const tmp = indices[0];
        indices[0] = indices[diffPos];
        indices[diffPos] = tmp;
      }
    }
    return indices;
  };

  const ensureShuffleDeck = useCallback((list: TrackRow[], currentIndex?: number | null) => {
    const scopeKey = computeTrackListScopeKey(list);
    const deck = shuffleDeckRef.current;
    const validIndex =
      currentIndex != null && currentIndex >= 0 && currentIndex < list.length
        ? currentIndex
        : null;
    if (deck.scopeKey !== scopeKey || deck.order.length !== list.length) {
      const order = buildShuffledOrder(list, validIndex);
      const foundCursor = validIndex != null ? order.indexOf(validIndex) : -1;
      shuffleDeckRef.current = { scopeKey, order, cursor: foundCursor >= 0 ? foundCursor : -1 };
      return shuffleDeckRef.current;
    }
    if (validIndex != null && deck.order[deck.cursor] !== validIndex) {
      const foundCursor = deck.order.indexOf(validIndex);
      deck.cursor = foundCursor >= 0 ? foundCursor : -1;
    }
    return deck;
  }, []);

  const peekNextTrackForPreload = useCallback(
    (activeTrack: TrackRow, list: TrackRow[], activeIndex?: number | null): TrackRow | null => {
      if (list.length === 0) return null;
      const mode = repeatModeRef.current;
      if (mode === 'one') return null;

      const resolvedIdx =
        activeIndex != null &&
        activeIndex >= 0 &&
        activeIndex < list.length &&
        list[activeIndex]?.id === activeTrack.id
          ? activeIndex
          : list.findIndex((t) => t.id === activeTrack.id);

      if (shuffleEnabledRef.current) {
        const deck = ensureShuffleDeck(list, resolvedIdx >= 0 ? resolvedIdx : null);
        const nextCursor = deck.cursor + 1;
        if (nextCursor < deck.order.length) {
          const nextIdx = deck.order[nextCursor];
          return nextIdx !== undefined ? (list[nextIdx] ?? null) : null;
        }
        return null;
      }

      if (resolvedIdx >= 0 && resolvedIdx + 1 < list.length) {
        return list[resolvedIdx + 1];
      }
      if (mode === 'all' && list.length > 1) {
        return list[0];
      }
      return null;
    },
    [ensureShuffleDeck]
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

  const syncMediaSessionPosition = useCallback(
    (force = false) => {
      const audio = audioRef.current;
      const active = currentTrackRef.current;
      if (!audio || !active || !osMediaSessionRef.current) return;
      const rawDur = audio.duration;
      const duration =
        Number.isFinite(rawDur) && rawDur > 0 ? rawDur : Number(active.duration) || 0;
      if (duration <= 0) return;
      osMediaSessionRef.current.updatePositionState(
        {
          duration,
          position: audio.currentTime || 0,
          playbackRate: audio.playbackRate || 1,
        },
        force
      );
    },
    [audioRef, currentTrackRef]
  );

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
      duration: currentTrack.duration,
    });
    syncMediaSessionPosition(true);
  }, [
    currentTrack?.id,
    currentTrack?.title,
    currentTrack?.artist,
    currentTrack?.album,
    currentTrack?.cover_art_path,
    currentTrack?.duration,
    getArtworkUrl,
    syncMediaSessionPosition,
  ]);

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
    playbackQueueRef,
    playbackQueueIndexRef,
    snapshotPlaybackQueue,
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
