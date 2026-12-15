import { useState, useCallback } from 'react';
import {
  getConfiguredRemoteServerUrl,
  getStoredAuthToken,
  invokeRpc,
  normalizeServerUrl,
  probeRemoteServerAuth,
  resetSharedEventSource,
  setConfiguredRemoteServerUrl,
  setStoredAuthToken,
} from '../bridge';
import type { RemoteAuthInfo } from '../types';
import type {
  AppSettings,
  AudiobookRow,
  AuthState,
  BookRow,
  CacheStats,
  CallerMeResponse,
  DeviceInfo,
  PhotoRow,
  PlaylistRow,
  RuntimeModeInfo,
  TrackRow,
  VideoRow,
} from '../types';

export interface UseBootSequenceOptions {
  applyLoadedTableColumns: (cfg?: AppSettings | null) => void;
  refreshUacState: (cfgOverride?: AppSettings | null) => Promise<CallerMeResponse | null>;
  showToast: (msg: string) => void;
  setPlaylists: (pls: PlaylistRow[]) => void;
  setTracks: (trks: TrackRow[]) => void;
  setVideos: (vids: VideoRow[]) => void;
  setBooks: (bks: BookRow[]) => void;
  setAudiobooks: (abs: AudiobookRow[]) => void;
  setPhotos: (phs: PhotoRow[]) => void;
  setDevices: (devs: DeviceInfo[]) => void;
  setCacheStats: (stats: CacheStats | null) => void;
}

export function useBootSequence({
  applyLoadedTableColumns,
  refreshUacState,
  showToast,
  setPlaylists,
  setTracks,
  setVideos,
  setBooks,
  setAudiobooks,
  setPhotos,
  setDevices,
  setCacheStats,
}: UseBootSequenceOptions) {
  const [mediaPort, setMediaPort] = useState<number>(0);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [runtimeInfo, setRuntimeInfo] = useState<RuntimeModeInfo | null>(null);
  const [authState, setAuthState] = useState<AuthState>({
    authenticated: false,
    mode: 'standalone',
    user: null,
    accessToken: null,
    expiresAt: null,
  });
  const [initialLoading, setInitialLoading] = useState<boolean>(false);
  const [bootStatus, setBootStatus] = useState<string | null>('Initializing UI...');
  const [showPinUnlockModal, setShowPinUnlockModal] = useState(false);
  const [showServerSetupModal, setShowServerSetupModal] = useState(false);
  const [showClientOnboardingModal, setShowClientOnboardingModal] = useState(false);
  const [activeAuthInfo, setActiveAuthInfo] = useState<RemoteAuthInfo | null>(null);
  const [onboardingServerUrl, setOnboardingServerUrl] = useState<string | undefined>(undefined);

  // Ordered 4-phase boot: 1. UI/UX First -> 2. Server Connection -> 3. Database -> 4. Everything Else
  const runOrderedStartup = useCallback(async () => {
    try {
      // Phase 1 / Step A: Lightweight config & profile hydration while Aqua UI is already mounted
      setBootStatus('Loading profile & configuration...');
      if (!window.rtunesElectron) {
        try {
          const info = await probeRemoteServerAuth();
          setActiveAuthInfo(info);
          if (info.needsSetup) {
            setShowServerSetupModal(true);
            return;
          }
        } catch {
          // continue
        }
      }

      const [port, cfg, rt, auth] = await Promise.all([
        invokeRpc<number>('media:port'),
        invokeRpc<AppSettings>('settings:get'),
        invokeRpc<RuntimeModeInfo>('system:runtimeInfo').catch(() => null),
        invokeRpc<AuthState>('auth:getState'),
      ]);
      setMediaPort(port);
      setSettings(cfg);
      if (rt) setRuntimeInfo(rt);
      setAuthState(auth);
      applyLoadedTableColumns(cfg);
      if (window.rtunesElectron && cfg.hasCompletedOnboarding === false && cfg.appMode === 'client') {
        setShowClientOnboardingModal(true);
      }

      // Phase 2: If connected to server, attempt connection & auth/UAC check first
      const normalizedRemoteUrl = normalizeServerUrl(cfg.dockerServerUrl);
      const isRemoteMode =
        (cfg.appMode === 'client' || cfg.appMode === 'headless-client') &&
        cfg.clientSource === 'remote' &&
        Boolean(normalizedRemoteUrl);

      if (isRemoteMode) {
        const prevUrl = getConfiguredRemoteServerUrl();
        const prevToken = getStoredAuthToken();
        if (prevUrl !== normalizedRemoteUrl) {
          setConfiguredRemoteServerUrl(normalizedRemoteUrl);
        }
        if (auth.remoteServerToken && !prevToken) {
          await setStoredAuthToken(auth.remoteServerToken, normalizedRemoteUrl);
        }
        if (prevUrl !== normalizedRemoteUrl || (auth.remoteServerToken && !prevToken)) {
          resetSharedEventSource();
        }
      }

      let serverReachable = false;
      let needsInteractiveSetupOrGate = false;
      if (isRemoteMode) {
        setBootStatus(`Connecting to server (${normalizedRemoteUrl})...`);
        try {
          const [info, me] = await Promise.all([
            probeRemoteServerAuth(normalizedRemoteUrl),
            refreshUacState(cfg),
          ]);
          serverReachable = true;
          setActiveAuthInfo(info);
          setOnboardingServerUrl(normalizedRemoteUrl);
          if (info.needsSetup) {
            needsInteractiveSetupOrGate = true;
            setShowServerSetupModal(true);
          } else if (
            info.authGateEnabled &&
            info.authMode !== 'standalone' &&
            !info.allowGuestRoadie &&
            (!me || me.isGuest)
          ) {
            needsInteractiveSetupOrGate = true;
            setShowPinUnlockModal(true);
          }
        } catch {
          serverReachable = false;
          void refreshUacState(cfg);
          showToast('Remote server unreachable — using offline local library.');
        }
      } else {
        void refreshUacState(cfg);
      }

      // Phase 3: Load primary music database & playlists
      setBootStatus('Loading library database...');
      const [pls, trks] = await Promise.all([
        invokeRpc<PlaylistRow[]>('playlists:list').catch(() => [] as PlaylistRow[]),
        invokeRpc<TrackRow[]>('tracks:search', '', 200000).catch(() => [] as TrackRow[]),
      ]);
      setPlaylists(Array.isArray(pls) ? pls : []);
      setTracks(Array.isArray(trks) ? trks : []);
      setBootStatus(null);

      // Phase 4: Yield to paint, then load secondary media, devices, cache, and background delta sync
      await new Promise<void>((resolve) => setTimeout(resolve, 40));
      const [vids, bks, abs, phs, devs, cStats, latePort] = await Promise.all([
        invokeRpc<VideoRow[]>('videos:search', '').catch(() => [] as VideoRow[]),
        invokeRpc<BookRow[]>('books:list').catch(() => [] as BookRow[]),
        invokeRpc<AudiobookRow[]>('audiobooks:list').catch(() => [] as AudiobookRow[]),
        invokeRpc<PhotoRow[]>('photos:list').catch(() => [] as PhotoRow[]),
        invokeRpc<DeviceInfo[]>('devices:list').catch(() => [] as DeviceInfo[]),
        invokeRpc<CacheStats | null>('cache:stats').catch(() => null),
        port > 0 ? Promise.resolve(port) : invokeRpc<number>('media:port').catch(() => 0),
      ]);
      if (latePort > 0 && latePort !== port) setMediaPort(latePort);
      setVideos(Array.isArray(vids) ? vids : []);
      setBooks(Array.isArray(bks) ? bks : []);
      setAudiobooks(Array.isArray(abs) ? abs : []);
      setPhotos(Array.isArray(phs) ? phs : []);
      setDevices(Array.isArray(devs) ? devs : []);
      if (cStats) setCacheStats(cStats);

      if (window.rtunesElectron && isRemoteMode && serverReachable && !needsInteractiveSetupOrGate) {
        void invokeRpc('sync:remoteDelta', normalizedRemoteUrl).catch(() => {});
      }
    } finally {
      setBootStatus(null);
      setInitialLoading(false);
    }
  }, [
    applyLoadedTableColumns,
    refreshUacState,
    showToast,
    setPlaylists,
    setTracks,
    setVideos,
    setBooks,
    setAudiobooks,
    setPhotos,
    setDevices,
    setCacheStats,
  ]);

  const openServerAuthModal = useCallback(
    async (explicitUrl?: string, explicitInfo?: RemoteAuthInfo | null) => {
      const targetUrl =
        normalizeServerUrl(explicitUrl) ||
        normalizeServerUrl(settings?.dockerServerUrl) ||
        getConfiguredRemoteServerUrl() ||
        undefined;
      if (targetUrl) {
        setOnboardingServerUrl(targetUrl);
      }
      if (explicitInfo !== undefined) {
        setActiveAuthInfo(explicitInfo);
      }
      try {
        const info = await probeRemoteServerAuth(targetUrl);
        setActiveAuthInfo(info);
        if (info.needsSetup) {
          setShowServerSetupModal(true);
        } else {
          setShowPinUnlockModal(true);
        }
      } catch {
        if (explicitInfo === undefined) {
          setActiveAuthInfo(null);
        }
        setShowPinUnlockModal(true);
      }
    },
    [settings?.dockerServerUrl]
  );

  return {
    mediaPort,
    setMediaPort,
    settings,
    setSettings,
    runtimeInfo,
    setRuntimeInfo,
    authState,
    setAuthState,
    initialLoading,
    setInitialLoading,
    bootStatus,
    setBootStatus,
    showPinUnlockModal,
    setShowPinUnlockModal,
    showServerSetupModal,
    setShowServerSetupModal,
    showClientOnboardingModal,
    setShowClientOnboardingModal,
    activeAuthInfo,
    setActiveAuthInfo,
    onboardingServerUrl,
    setOnboardingServerUrl,
    runOrderedStartup,
    openServerAuthModal,
  };
}
