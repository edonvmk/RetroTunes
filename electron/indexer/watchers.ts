import fs from 'fs';
import { AppProfile, getSettings, isServerProfile } from '../settings';
import { logger } from '../logger';
import { indexerState } from './state';
import { runLibraryScan, scheduleBackgroundSonicAnalysis } from './scanner';
import { startBackgroundMetadataTrickle } from './hydration';
import { scheduleBackgroundLyricImport } from './lyrics';

const activeFsWatchers: fs.FSWatcher[] = [];
let watcherDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let watcherInterval: ReturnType<typeof setInterval> | null = null;

/**
 * Stops all active filesystem watchers, hourly scan intervals, and deferred background
 * hydration, lyric import, and sonic analysis schedulers.
 *
 * @calledBy electron/main.ts (`will-quit`), electron/server.ts (`shutdown`), reconcileBackgroundWatchers
 * @calls clearTimeout, clearInterval
 */
export function stopBackgroundWatchers(): void {
  indexerState.backgroundHydrationRunning = false;
  indexerState.backgroundLyricImportRunning = false;
  if (indexerState.sonicScheduleTimer) {
    clearTimeout(indexerState.sonicScheduleTimer);
    indexerState.sonicScheduleTimer = null;
  }
  if (indexerState.lyricImportScheduleTimer) {
    clearTimeout(indexerState.lyricImportScheduleTimer);
    indexerState.lyricImportScheduleTimer = null;
  }
  if (indexerState.popularityScheduleTimer) {
    clearTimeout(indexerState.popularityScheduleTimer);
    indexerState.popularityScheduleTimer = null;
  }
  if (watcherDebounceTimer) {
    clearTimeout(watcherDebounceTimer);
    watcherDebounceTimer = null;
  }
  if (watcherInterval) {
    clearInterval(watcherInterval);
    watcherInterval = null;
  }
  while (activeFsWatchers.length > 0) {
    const w = activeFsWatchers.pop();
    try {
      w?.close();
    } catch {
      // ignore close errors
    }
  }
}

/**
 * Reconciles background filesystem watchers, periodic scan timers, and boot-time
 * metadata hydration, background lyric importing, and sonic analysis scheduling.
 *
 * @calledBy electron/main.ts, electron/server.ts, electron/rpcHandlers.ts (`settings:save`)
 * @calls stopBackgroundWatchers, getSettings, runLibraryScan, startBackgroundMetadataTrickle, scheduleBackgroundLyricImport, scheduleBackgroundSonicAnalysis, logger.info, logger.debug, logger.warn
 */
export function reconcileBackgroundWatchers(appMode?: AppProfile): { active: boolean; watchedRoots: number } {
  stopBackgroundWatchers();
  const settings = getSettings();
  const effectiveMode = appMode || settings.appMode;

  if (!isServerProfile(effectiveMode) || settings.backgroundWatchers === false) {
    logger.debug('LIBRARY', 'Background FS watchers suppressed.', {
      appMode: effectiveMode,
      clientSource: settings.clientSource,
      backgroundWatchers: settings.backgroundWatchers,
    }, undefined, 'watcher');
    return { active: false, watchedRoots: 0 };
  }

  const candidateDirs = [
    settings.musicRootPath,
    settings.videoRootPath,
    settings.tvRootPath,
    settings.musicVideosRootPath,
    settings.booksRootPath,
    settings.audiobooksRootPath,
    settings.photosRootPath,
  ]
    .map((p) => (p || '').trim())
    .filter((p) => p.length > 0 && fs.existsSync(p));

  const uniqueDirs = Array.from(new Set(candidateDirs));
  const triggerDebouncedScan = () => {
    if (watcherDebounceTimer) clearTimeout(watcherDebounceTimer);
    watcherDebounceTimer = setTimeout(() => {
      watcherDebounceTimer = null;
      if (!indexerState.currentProgress.running) {
        void runLibraryScan();
      }
    }, 10_000);
    if (watcherDebounceTimer.unref) watcherDebounceTimer.unref();
  };

  for (const dir of uniqueDirs) {
    try {
      const watcher = fs.watch(dir, { recursive: process.platform !== 'linux' }, triggerDebouncedScan);
      watcher.on('error', () => {});
      activeFsWatchers.push(watcher);
    } catch (err) {
      logger.warn('LIBRARY', `Failed to watch media root: ${dir}`, { error: String(err) }, undefined, 'watcher');
    }
  }

  watcherInterval = setInterval(() => {
    if (!indexerState.currentProgress.running) {
      void runLibraryScan();
    }
  }, 60 * 60 * 1000);
  if (watcherInterval.unref) watcherInterval.unref();

  logger.info('LIBRARY', `Reconciled background server watchers (${activeFsWatchers.length} roots active).`, {
    appMode: effectiveMode,
    roots: uniqueDirs,
  }, undefined, 'watcher');

  if (settings.metadataHydrationMode === 'hybrid' && !indexerState.cancelRequested) {
    setTimeout(() => {
      void startBackgroundMetadataTrickle().catch(() => {});
    }, 2000).unref();
    scheduleBackgroundLyricImport('watcher-reconcile', { delayMs: 4000 });
  }
  if (!indexerState.cancelRequested && settings.sonicEnabled !== false && (settings.sonicWorkerCount ?? 2) > 0) {
    scheduleBackgroundSonicAnalysis('watcher-reconcile', { delayMs: 3000 });
  }

  return { active: true, watchedRoots: activeFsWatchers.length };
}
