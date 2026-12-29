import { app, BrowserWindow, crashReporter, ipcMain, dialog, Menu, shell } from 'electron';
import path from 'path';
import fs from 'fs';
import http from 'http';
import https from 'https';
import { emitRendererEvent, getAppDataPath, openExternalUrl } from './runtimeBus';
import { initDatabase, closeAllDatabases } from './db';
import {
  getSettings,
  saveSettings,
  redactSettingsForCaller,
  resolveAppMode,
  resolveEffectiveRemoteServerUrl,
  resolveEffectiveRemoteServerToken,
} from './settings';
import {
  runLibraryScan,
  hasPendingIndexCheckpoint,
  hydrateVideoArtwork,
  startBackgroundMetadataTrickle,
  syncAudiobookshelfProgress,
  reconcileBackgroundWatchers,
  stopBackgroundWatchers,
} from './indexer';
import {
  listMountedVolumes,
  getRegisteredDevicesAsync,
  provisionDevice,
  updateDeviceProfile,
  deleteRegisteredDevice,
  syncDevice,
  cancelDeviceSync,
  getSyncProgress,
  ejectDevice,
  migrateDeviceToMtp,
  startMtpUsbPoller,
  getDeviceCatalog,
  removeDeviceCatalogItem,
  DeviceProfile,
} from './deviceSync';
import { runStartupTranscoderCheck } from './transcoder/binaryManager';
import {
  autoMountSharesOnStartup,
  unmountAllManagedSharesOnQuit,
} from './shareManager';
import { startMediaServer } from './mediaServer';
import {
  registerCoreRpcHandlers,
  handleRemoteAuthRpcAction,
  triggerBackgroundRemoteSync,
  parseVerifiedRemoteUserId,
  activateRemoteSession,
  clearRemoteSessionToStandalone,
  setCachedRemoteCallerContext,
  getCachedRemoteCallerContext,
  clearCachedRemoteCallerContext,
  buildRemoteCallerFromPayload,
  RpcHandlerFn,
} from './rpcHandlers';
import { startUnifiedHttpServer, bootHeadlessServer } from './server';
import { cancelActiveRemoteSync, remoteServerProvider } from './providers/remoteServer';
import {
  createLocalOwnerCallerContext,
  getCallerContext,
  runWithCallerContext,
} from './auth/callerContext';
import { ensureRbacSeeded } from './auth/rbac';
import { logger } from './logger';
import { platformDriver } from './platform';

try {
  crashReporter.start({ uploadToServer: false });
} catch {
  // ignore if crashReporter unavailable
}

process.on('uncaughtException', (err) => {
  logger.flushSync({
    level: 'ERROR',
    subsystem: 'SYSTEM',
    component: 'crash',
    message: `Uncaught exception in main process: ${err?.message || String(err)}`,
    details: { name: err?.name, stack: err?.stack, memory: process.memoryUsage() },
  });
});

process.on('unhandledRejection', (reason) => {
  const err = reason instanceof Error ? reason : null;
  logger.flushSync({
    level: 'ERROR',
    subsystem: 'SYSTEM',
    component: 'crash',
    message: `Unhandled promise rejection in main process: ${err?.message || String(reason)}`,
    details: { name: err?.name, stack: err?.stack, memory: process.memoryUsage() },
  });
});

app.on('child-process-gone', (_event, details) => {
  logger.flushSync({
    level: 'ERROR',
    subsystem: 'SYSTEM',
    component: 'crash',
    message: `Electron child process gone (${details.type}): ${details.reason}`,
    details: { ...details, memory: process.memoryUsage() },
  });
});

app.on('web-contents-created', (_event, contents) => {
  contents.on('render-process-gone', (_e, details) => {
    logger.flushSync({
      level: 'ERROR',
      subsystem: 'SYSTEM',
      component: 'crash',
      message: `Renderer process gone: ${details.reason} (exitCode=${details.exitCode})`,
      details: { ...details, memory: process.memoryUsage() },
    });
  });
  contents.on('unresponsive', () => {
    logger.flushSync({
      level: 'WARN',
      subsystem: 'SYSTEM',
      component: 'crash',
      message: 'Renderer window became unresponsive.',
      details: { memory: process.memoryUsage() },
    });
  });
});

try {
  app.setPath('userData', getAppDataPath());
} catch {
  // ignore if running outside Electron app context
}

/**
 * Configures Chromium's native OS Media Session bridge (`HardwareMediaKeyHandling`
 * and `MediaSessionService`) before `app.whenReady()` so macOS MPNowPlayingInfoCenter /
 * MPRemoteCommandCenter, Windows SMTC, and Linux MPRIS receive `navigator.mediaSession`
 * metadata and Next/Previous/Play/Pause hardware media keys cleanly without registering
 * conflicting `globalShortcut` hooks (which would double-trigger or steal keys globally).
 *
 * @calledBy electron/main.ts (module bootstrap)
 * @calls app.commandLine.getSwitchValue, app.commandLine.appendSwitch
 */
function configureChromiumMediaSessionSwitches(): void {
  try {
    const existing = app.commandLine.getSwitchValue('enable-features');
    const features = new Set(
      (existing || '')
        .split(',')
        .map((f) => f.trim())
        .filter(Boolean)
    );
    features.add('HardwareMediaKeyHandling');
    features.add('MediaSessionService');
    app.commandLine.appendSwitch('enable-features', Array.from(features).join(','));
  } catch {
    // ignore outside Electron GUI context
  }
}

configureChromiumMediaSessionSwitches();

export const isDev =
  (!app.isPackaged && process.env.NODE_ENV !== 'production') ||
  process.env.NODE_ENV === 'development' ||
  process.argv.includes('--dev');

const handlerRegistry = new Map<string, RpcHandlerFn>();

function registerChannel(channel: string, fn: RpcHandlerFn) {
  handlerRegistry.set(channel, fn);
  ipcMain.removeHandler(channel);
  ipcMain.handle(channel, async (_event, ...args) => {
    const start = Date.now();
    try {
      const result = await runWithCallerContext(createLocalOwnerCallerContext(), () =>
        fn(...args)
      );
      if (channel !== 'logs:get' && channel !== 'media:port' && channel !== 'arr:queue') {
        logger.debug('IPC', `Handled ${channel}`, { argsCount: args.length }, Date.now() - start);
      }
      return result;
    } catch (err) {
      logger.error('IPC', `IPC Handler error on ${channel}`, err, Date.now() - start);
      throw err;
    }
  });
}

function registerAllHandlers() {
  registerCoreRpcHandlers(registerChannel, { isDev });

  // --- Electron GUI Dialogs & Shell ---
  registerChannel('dialog:selectDirectory', async (title?: string) => {
    const res = await dialog.showOpenDialog({
      title: title || 'Select Folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });
  registerChannel('dialog:selectFile', async (title?: string) => {
    const res = await dialog.showOpenDialog({
      title: title || 'Select Binary or File',
      properties: ['openFile'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });
  registerChannel('dialog:selectFiles', async (title?: string) => {
    const res = await dialog.showOpenDialog({
      title: title || 'Select Media Files to Upload',
      properties: ['openFile', 'multiSelections'],
    });
    if (res.canceled || res.filePaths.length === 0) return [];
    return res.filePaths;
  });
  registerChannel(
    'upload:stageLocalFilesToRemote',
    async (localPaths: string[]): Promise<{ ok: boolean; filePaths: string[]; error?: string }> => {
      const files = Array.isArray(localPaths) ? localPaths.filter((p) => typeof p === 'string' && p.trim()) : [];
      if (files.length === 0) {
        return { ok: false, filePaths: [], error: 'No local files selected for upload.' };
      }
      const remoteUrl = resolveEffectiveRemoteServerUrl();
      if (!remoteUrl) {
        return { ok: false, filePaths: [], error: 'No remote rTunes-Server URL is configured.' };
      }
      const token = resolveEffectiveRemoteServerToken();
      const targetEndpoint = new URL('/api/upload-files', remoteUrl.endsWith('/') ? remoteUrl : `${remoteUrl}/`);
      const transport = targetEndpoint.protocol === 'https:' ? https : http;

      // Sum total bytes upfront so multi-GB files report accurate overall progress.
      let totalBytes = 0;
      const stats: { filePath: string; size: number; baseName: string }[] = [];
      for (const fp of files) {
        if (!fs.existsSync(fp)) {
          return { ok: false, filePaths: [], error: `Local file not found: ${fp}` };
        }
        const st = fs.statSync(fp);
        stats.push({ filePath: fp, size: st.size, baseName: path.basename(fp) });
        totalBytes += st.size;
      }

      const collectedServerPaths: string[] = [];
      let uploadedBeforeCurrent = 0;

      for (let i = 0; i < stats.length; i++) {
        const entry = stats[i];
        emitRendererEvent('upload:stageProgress', {
          currentFile: entry.baseName,
          fileIndex: i + 1,
          totalFiles: stats.length,
          percent: totalBytes > 0 ? Math.min(99, Math.round((uploadedBeforeCurrent / totalBytes) * 100)) : 0,
        });

        try {
          const serverPaths = await new Promise<string[]>((resolve, reject) => {
            const headers: Record<string, string | number> = {
              'Content-Type': 'application/octet-stream',
              'Content-Length': entry.size,
              'X-File-Name': encodeURIComponent(entry.baseName),
            };
            if (token) {
              headers.Authorization = `Bearer ${token}`;
            }
            const req = transport.request(
              targetEndpoint,
              { method: 'POST', headers, timeout: 0 },
              (res) => {
                let rawBody = '';
                res.setEncoding('utf8');
                res.on('data', (chunk) => {
                  rawBody += chunk;
                });
                res.on('end', () => {
                  let parsed: { ok?: boolean; filePaths?: string[]; error?: string } | null = null;
                  try {
                    parsed = JSON.parse(rawBody || '{}');
                  } catch {
                    parsed = null;
                  }
                  const status = res.statusCode || 0;
                  if (status >= 200 && status < 300 && parsed?.ok && Array.isArray(parsed.filePaths)) {
                    resolve(parsed.filePaths);
                  } else {
                    reject(
                      new Error(
                        parsed?.error || `Remote upload failed for ${entry.baseName} (HTTP ${status || 'ERR'}).`
                      )
                    );
                  }
                });
              }
            );
            req.on('error', reject);

            let sentForFile = 0;
            let lastEmitAt = 0;
            const rs = fs.createReadStream(entry.filePath);
            rs.on('error', (err) => {
              req.destroy(err);
              reject(err);
            });
            rs.on('data', (chunk) => {
              sentForFile += chunk.length;
              const now = Date.now();
              if (now - lastEmitAt >= 150) {
                lastEmitAt = now;
                const overall = uploadedBeforeCurrent + sentForFile;
                const percent = totalBytes > 0 ? Math.min(99, Math.round((overall / totalBytes) * 100)) : 0;
                emitRendererEvent('upload:stageProgress', {
                  currentFile: entry.baseName,
                  fileIndex: i + 1,
                  totalFiles: stats.length,
                  percent,
                });
              }
            });
            rs.pipe(req);
          });

          collectedServerPaths.push(...serverPaths);
          uploadedBeforeCurrent += entry.size;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          logger.error('LIBRARY', `Remote desktop upload staging failed for ${entry.baseName}`, { error: message }, undefined, 'import');
          return { ok: false, filePaths: [], error: message };
        }
      }

      emitRendererEvent('upload:stageProgress', {
        currentFile: stats[stats.length - 1]?.baseName || '',
        fileIndex: stats.length,
        totalFiles: stats.length,
        percent: 100,
      });
      logger.info(
        'LIBRARY',
        `Streamed ${stats.length} local file(s) to remote server staging`,
        { count: stats.length, totalBytes, remoteUrl },
        undefined,
        'import'
      );
      return { ok: true, filePaths: collectedServerPaths };
    }
  );
  registerChannel('shell:showItemInFolder', (targetPath?: string) => {
    if (!targetPath || typeof targetPath !== 'string') {
      return { ok: false, error: 'No file path available for this item.' };
    }
    const resolved = path.resolve(targetPath);
    if (fs.existsSync(resolved)) {
      shell.showItemInFolder(resolved);
      return { ok: true, path: resolved };
    }
    return { ok: false, error: `File not accessible on this host: ${targetPath}` };
  });

  // --- Universal ePod Device Manager & Sync (MTP + UMS) ---
  registerChannel('devices:volumes', () => listMountedVolumes());
  registerChannel('devices:list', () => getRegisteredDevicesAsync());
  registerChannel('devices:provision', (mountPath: string, profileInput: any) =>
    provisionDevice(mountPath, profileInput)
  );
  registerChannel('devices:updateProfile', async (uuid: string, profile: DeviceProfile) => {
    await updateDeviceProfile(uuid, profile);
    return getRegisteredDevicesAsync();
  });
  registerChannel('devices:migrateToMtp', (uuid: string, targetStorageId?: string) =>
    migrateDeviceToMtp(uuid, targetStorageId)
  );
  registerChannel('devices:sync', (uuid: string) => syncDevice(uuid));
  registerChannel('devices:delete', (uuid: string) => deleteRegisteredDevice(uuid));
  registerChannel('devices:getCatalog', (uuid: string) => getDeviceCatalog(uuid));
  registerChannel('devices:removeItem', (uuid: string, devicePath: string, storageId?: string) =>
    removeDeviceCatalogItem(uuid, devicePath, storageId)
  );
  registerChannel('devices:cancelSync', () => {
    cancelDeviceSync();
    return { ok: true };
  });
  registerChannel('devices:syncProgress', () => getSyncProgress());
  registerChannel('devices:eject', (uuid: string) => ejectDevice(uuid));
  registerChannel('devices:getAutoOpenOnMtp', () => platformDriver.getAutoOpenOnMtp());
  registerChannel('devices:setAutoOpenOnMtp', (enabled: boolean) => {
    const launchCmd = app.isPackaged
      ? `"${process.execPath}"`
      : `"${process.execPath}" "${app.getAppPath()}"`;
    return platformDriver.setAutoOpenOnMtp(enabled, launchCmd);
  });

  // --- Settings save triggers live LAN host server start/stop + watcher reconciliation ---
  registerChannel('settings:save', (partial) => {
    const prevSettings = getSettings();
    const prevMode = prevSettings.appMode;
    const prevSource = prevSettings.clientSource;
    const sanitizedPartial = { ...(partial || {}) };
    delete sanitizedPartial.remoteServerToken;
    if (prevSource === 'remote' && sanitizedPartial.clientSource === 'local') {
      clearRemoteSessionToStandalone({
        serverUrl:
          typeof sanitizedPartial.dockerServerUrl === 'string'
            ? sanitizedPartial.dockerServerUrl
            : prevSettings.dockerServerUrl,
        reason: 'settings-switch-local',
        source: 'main:settings-save',
      });
    }
    const saved = saveSettings(sanitizedPartial);
    const zoomFactor = Math.min(1.75, Math.max(0.75, Number(saved.uiScale) || 1));
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) {
        w.webContents.setZoomFactor(zoomFactor);
      }
    }
    syncOptionalLanServer(saved, {
      modeJustChanged: prevMode !== saved.appMode,
    });
    reconcileBackgroundWatchers(saved.appMode);
    triggerBackgroundRemoteSync(saved);
    if (
      prevMode !== saved.appMode &&
      (saved.appMode === 'headless-client' || saved.appMode === 'headless-server')
    ) {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.close();
        }
      }
    }
    return redactSettingsForCaller(getSettings(), getCallerContext());
  });

  // --- Desktop Remote Auth (SPEC-004: NEVER return raw remoteServerToken to renderer) ---
  registerChannel('auth:getState', async () => {
    const hasToken = Boolean(resolveEffectiveRemoteServerToken());
    const cached = getCachedRemoteCallerContext();
    return {
      authenticated: Boolean(cached && !cached.verifying),
      hasRemoteServerToken: hasToken,
      remoteServerToken: null,
      verifying: Boolean(cached?.verifying),
      caller: cached,
    };
  });
  registerChannel('auth:login', async (arg?: any) => {
    if (arg && typeof arg === 'object' && typeof arg.kind === 'string') {
      cancelActiveRemoteSync('auth_login');
      return handleRemoteAuthRpcAction(arg);
    }
    return { ok: false, error: 'Unsupported auth:login action' };
  });
  registerChannel('auth:logout', async (arg?: any) => {
    if (arg && typeof arg === 'object' && typeof arg.kind === 'string') {
      cancelActiveRemoteSync('auth_logout');
      return handleRemoteAuthRpcAction(arg);
    }
    return { ok: false, error: 'Unsupported auth:logout action' };
  });
}

let activeLanServer: {
  server: import('http').Server;
  port: number;
  serveStaticDist: boolean;
} | null = null;

function syncOptionalLanServer(
  settings = getSettings(),
  options: { isInitialBoot?: boolean; modeJustChanged?: boolean } = {}
) {
  const isHeadlessMode =
    settings.appMode === 'headless-client' || settings.appMode === 'headless-server';
  const shouldRun = settings.appMode === 'desktop-server' || isHeadlessMode;
  const desiredPort = Number(settings.lanServerPort) || 3000;
  const runtime = resolveAppMode(settings.appMode);
  const serveStaticDist = isHeadlessMode
    ? runtime.webUiEnabled
    : runtime.webUiEnabled && settings.desktopServerWebUiEnabled !== false;
  const host =
    runtime.cliHost || (settings.appMode === 'headless-client' ? '127.0.0.1' : '0.0.0.0');
  const enforceAuthGate = settings.appMode === 'desktop-server' || settings.appMode === 'headless-server';

  if (!shouldRun) {
    if (activeLanServer) {
      activeLanServer.server.close();
      activeLanServer = null;
      logger.info('SYSTEM', 'Stopped desktop LAN host HTTP server.');
    }
    return;
  }

  const noOpenBrowserFlag =
    process.argv.includes('--no-open-browser') ||
    process.argv.includes('--no-browser') ||
    process.env.RTUNES_OPEN_BROWSER === 'false' ||
    process.env.RTUNES_OPEN_BROWSER === '0';
  const shouldOpenBrowserNow =
    serveStaticDist &&
    !noOpenBrowserFlag &&
    ((isHeadlessMode &&
      (options.isInitialBoot || options.modeJustChanged) &&
      (runtime.autoOpenBrowserOnHeadless || Boolean(settings.headlessAutoOpenBrowser))) ||
      (settings.appMode === 'desktop-server' &&
        (options.isInitialBoot || options.modeJustChanged) &&
        (runtime.autoOpenBrowserOnHeadless || Boolean(settings.desktopServerAutoOpenWebUi))));

  if (
    activeLanServer &&
    activeLanServer.port === desiredPort &&
    activeLanServer.serveStaticDist === serveStaticDist
  ) {
    if (shouldOpenBrowserNow) {
      const browserUrl = `http://127.0.0.1:${activeLanServer.port}`;
      logger.info('SYSTEM', `Auto-launching ${settings.appMode} Web UI in browser: ${browserUrl}`);
      openExternalUrl(browserUrl);
    }
    return;
  }
  if (activeLanServer) {
    activeLanServer.server.close();
    activeLanServer = null;
  }

  void startUnifiedHttpServer({
    port: desiredPort,
    host,
    registry: handlerRegistry,
    serveStaticDist,
    mountMedia: true,
    appMode: settings.appMode,
    enforceAuthGate,
  })
    .then((started) => {
      activeLanServer = { ...started, serveStaticDist };
      if (shouldOpenBrowserNow) {
        const browserUrl = `http://127.0.0.1:${started.port}`;
        logger.info('SYSTEM', `Auto-launching ${settings.appMode} Web UI in browser: ${browserUrl}`);
        openExternalUrl(browserUrl);
      }
    })
    .catch((err) => {
      logger.warn('SYSTEM', `Failed to start LAN server on port ${desiredPort}`, { error: String(err) });
    });
}

function startHttpFallbackAndOptionalLanServer() {
  void startUnifiedHttpServer({
    port: 42815,
    host: '127.0.0.1',
    registry: handlerRegistry,
    mountMedia: true,
  }).catch(() => {});

  syncOptionalLanServer(getSettings(), { isInitialBoot: true });
}

function sendUiEvent(channel: string) {
  emitRendererEvent(channel);
}

function setupApplicationMenu() {
  const isMac = platformDriver.isMacOsStyleMenu;
  if (!isMac) {
    // Remove the native File/Edit/View/Help bar on Windows & Linux so the brushed-metal bar sits flush.
    Menu.setApplicationMenu(null);
    return;
  }
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: 'RetroTunes',
            submenu: [
              {
                label: 'About RetroTunes (rTunes) & Credits',
                click: () => sendUiEvent('ui:openAbout'),
              },
              { type: 'separator' as const },
              {
                label: 'Preferences...',
                accelerator: 'CmdOrCtrl+,',
                click: () => sendUiEvent('ui:openPreferences'),
              },
              { type: 'separator' as const },
              { role: 'services' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const },
            ],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [
        ...(!isMac
          ? [
              {
                label: 'Preferences...',
                accelerator: 'CmdOrCtrl+,',
                click: () => sendUiEvent('ui:openPreferences'),
              },
              { type: 'separator' as const },
            ]
          : []),
        isMac ? { role: 'close' as const } : { role: 'quit' as const },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' as const },
        { role: 'redo' as const },
        { type: 'separator' as const },
        { role: 'cut' as const },
        { role: 'copy' as const },
        { role: 'paste' as const },
        { role: 'selectAll' as const },
      ],
    },
    {
      label: 'Controls',
      submenu: [
        {
          label: 'Play / Pause',
          click: () => emitRendererEvent('media:command', { action: 'togglePlayPause' }),
        },
        {
          label: 'Next Track',
          click: () => emitRendererEvent('media:command', { action: 'nexttrack' }),
        },
        {
          label: 'Previous Track',
          click: () => emitRendererEvent('media:command', { action: 'previoustrack' }),
        },
        { type: 'separator' as const },
        {
          label: 'Toggle Shuffle',
          click: () => emitRendererEvent('media:command', { action: 'toggleShuffle' }),
        },
        {
          label: 'Cycle Repeat Mode',
          click: () => emitRendererEvent('media:command', { action: 'cycleRepeat' }),
        },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' as const },
        { role: 'forceReload' as const },
        { role: 'toggleDevTools' as const },
        { type: 'separator' as const },
        { role: 'togglefullscreen' as const },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'About RetroTunes (rTunes) & FOSS Credits',
          click: () => sendUiEvent('ui:openAbout'),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createMainWindow() {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    title: 'RetroTunes (rTunes)',
    backgroundColor: '#d4dae2',
    autoHideMenuBar: !platformDriver.isMacOsStyleMenu,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 14 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      additionalArguments: isDev ? ['--rtunes-dev'] : [],
    },
  });

  win.webContents.on('did-finish-load', () => {
    const zoomFactor = Math.min(1.75, Math.max(0.75, Number(getSettings().uiScale) || 1));
    win.webContents.setZoomFactor(zoomFactor);
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    void win.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    void win.loadFile(path.join(__dirname, '../dist/index.html'));
  }
}

app.whenReady().then(async () => {
  const cliRuntimeBoot = resolveAppMode(undefined, process.argv);
  if (cliRuntimeBoot.isHeadless) {
    logger.info('SYSTEM', `Booting RetroTunes in ${cliRuntimeBoot.appMode} mode...`, {
      lockReason: cliRuntimeBoot.lockReason,
      webUiEnabled: cliRuntimeBoot.webUiEnabled,
    });
    await bootHeadlessServer();
    return;
  }

  logger.info('SYSTEM', `Booting RetroTunes (rTunes) - Client Code: ePod Suite...`, { isDev });
  logger.info(
    'PLAYBACK',
    'OS Media Session hardware key bridge enabled (no conflicting globalShortcut)',
    {
      platform: process.platform,
      features: 'HardwareMediaKeyHandling,MediaSessionService',
    },
    undefined,
    'media_session'
  );
  // Phase 1: UI/UX First — register handlers, build menu, and open main window immediately
  registerAllHandlers();
  setupApplicationMenu();
  createMainWindow();

  // Yield a macrotask so Chromium starts rendering the Aqua shell before synchronous DB init
  await new Promise<void>((resolve) => setImmediate(resolve));

  // Phase 3 / Core Backend: initialize SQLite + RBAC + auth + HTTP/media servers
  initDatabase();
  ensureRbacSeeded();
  const currentSettings = getSettings();
  const storedRuntime = resolveAppMode(currentSettings.appMode, process.argv);
  if (storedRuntime.isHeadless) {
    logger.info('SYSTEM', `Booting RetroTunes in saved ${storedRuntime.appMode} mode (Headless Web UI)...`, {
      webUiEnabled: storedRuntime.webUiEnabled,
    });
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.close();
      }
    }
    await bootHeadlessServer();
    return;
  }
  await startMediaServer();
  startHttpFallbackAndOptionalLanServer();

  // Phase 4: Defer background watchers, USB polling, share mounts, hydration, and transcoder checks
  setTimeout(async () => {
    startMtpUsbPoller();
    const initialSettings = getSettings();
    reconcileBackgroundWatchers(initialSettings.appMode);
    await autoMountSharesOnStartup().catch(() => {});
    const activeSettings = getSettings();
    let isRemoteClient =
      activeSettings.appMode === 'client' && activeSettings.clientSource === 'remote';
    const remoteUrl = isRemoteClient
      ? resolveEffectiveRemoteServerUrl(activeSettings.dockerServerUrl)
      : resolveEffectiveRemoteServerUrl(process.env.RTUNES_SERVER_URL);
    if (isRemoteClient) {
      const token = resolveEffectiveRemoteServerToken();
      if (!remoteUrl || !token) {
        clearRemoteSessionToStandalone({
          serverUrl: remoteUrl,
          reason: 'boot-missing-token',
          source: 'main:boot',
        });
        isRemoteClient = false;
      } else {
        setCachedRemoteCallerContext({
          userId: null,
          username: '',
          displayName: '',
          roles: [],
          permissions: {
            libMusic: 0,
            libMovies: 0,
            libTvShows: 0,
            libMusicVideos: 0,
            libBooks: 0,
            libAudiobooks: 0,
            libPhotos: 0,
            featEgenius: 0,
            featGenreMap: 0,
            featDevicesSync: 0,
            localCacheTier: 0,
            localCacheLimitMb: 0,
            mediaUpload: 0,
            storeRequest: 0,
            playlists: 0,
            approveUploads: 0,
            approveStore: 0,
            rescanLibrary: 0,
            rebuildDb: 0,
            manageApiKeys: 0,
            manageServerSettings: 0,
            manageStoreConfig: 0,
            viewServerLogs: 0,
            viewRemoteRbac: 0,
            manageUac: 0,
          },
          isSuperAdmin: false,
          isGuest: true,
          serverUrl: remoteUrl,
          verifying: true,
        });
        try {
          const verified = await remoteServerProvider.verifyRemoteSession(remoteUrl, token);
          const verifiedUserId = verified.authenticated
            ? parseVerifiedRemoteUserId(verified.user)
            : null;
          if (verified.authenticated && verifiedUserId !== null) {
            const remoteCaller = buildRemoteCallerFromPayload(remoteUrl, verified);
            activateRemoteSession({
              serverUrl: remoteUrl,
              token,
              userId: verifiedUserId,
              caller: remoteCaller,
              source: 'main:boot',
              triggerSync: BrowserWindow.getAllWindows().length === 0,
            });
            emitRendererEvent('auth:sessionVerified', {
              serverUrl: remoteUrl,
              caller: getCachedRemoteCallerContext(),
            });
            emitRendererEvent('uac:permissions-updated', {});
          } else {
            clearCachedRemoteCallerContext();
            clearRemoteSessionToStandalone({
              serverUrl: remoteUrl,
              reason: verified.status === 401 ? 'boot-http-401' : 'boot-unverified',
              source: 'main:boot',
            });
            emitRendererEvent('auth:sessionExpired', {
              serverUrl: remoteUrl,
              status: verified.status || 401,
              endpoint: '/api/auth/me',
            });
            isRemoteClient = false;
          }
        } catch (err) {
          logger.warn(
            'AUTH_OIDC',
            'Remote session verification unavailable at boot; isolating into Standalone Mode.',
            { serverUrl: remoteUrl, error: String(err) },
            undefined,
            'remote_auth'
          );
          clearCachedRemoteCallerContext();
          clearRemoteSessionToStandalone({
            serverUrl: remoteUrl,
            reason: 'boot-verify-error',
            source: 'main:boot',
          });
          isRemoteClient = false;
        }
      }
    } else if (remoteUrl && BrowserWindow.getAllWindows().length === 0) {
      logger.debug(
        'SYSTEM',
        'Skipped unauthenticated remote delta sync at boot (not signed into remote namespace).',
        { serverUrl: remoteUrl },
        undefined,
        'sync'
      );
    }
    if (hasPendingIndexCheckpoint() && !isRemoteClient) {
      logger.info('LIBRARY', 'Detected interrupted library scan/rebuild checkpoint; resuming automatically...', undefined, undefined, 'scanner');
      void runLibraryScan(undefined, { resume: true });
    }
    if (!isRemoteClient) {
      void hydrateVideoArtwork();
      void syncAudiobookshelfProgress();
      if (activeSettings.metadataHydrationMode === 'hybrid') {
        void startBackgroundMetadataTrickle();
      }
    }
    void runStartupTranscoderCheck(activeSettings.appMode);
  }, 3500);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('will-quit', () => {
  cancelActiveRemoteSync('app_quit');
  stopBackgroundWatchers();
  if (activeLanServer) {
    try {
      activeLanServer.server.close();
    } catch {
      // ignore
    }
    activeLanServer = null;
  }
  void unmountAllManagedSharesOnQuit();
  closeAllDatabases();
  logger.writeSessionEnd('will-quit', Math.round(process.uptime() * 1000));
});

app.on('window-all-closed', () => {
  const currentMode = getSettings().appMode;
  if (currentMode === 'headless-client' || currentMode === 'headless-server') {
    return;
  }
  if (platformDriver.quitOnAllWindowsClosed) {
    app.quit();
  }
});
