import os from 'os';
import { openExternalUrl } from '../runtimeBus';
import { getDatabaseDiagnostics } from '../db';
import { getSettings, resolveAppMode } from '../settings';
import { getMediaServerPort } from '../mediaServer';
import { logger, LogLevel, LogSubsystem } from '../logger';
import { platformDriver } from '../platform';
import { RpcRegisterFn, UNSUPPORTED_SERVER_CHANNEL } from './permissions';

/**
 * Registers system, diagnostics, logs, and desktop-stub RPC channels.
 * @calledBy electron/rpc/index.ts
 * @calls getSettings, resolveAppMode, getMediaServerPort, logger, getDatabaseDiagnostics
 */
export function registerSystemRpcHandlers(
  registerChannel: RpcRegisterFn,
  options: { isDev?: boolean; mediaPortGetter?: () => number } = {}
): void {
  const getPort = options.mediaPortGetter || getMediaServerPort;

  // --- System & Diagnostics ---
  registerChannel('system:runtimeInfo', () => {
    const settings = getSettings();
    const runtime = resolveAppMode(settings.appMode);
    const webUiEnabled =
      runtime.appMode === 'desktop-server'
        ? runtime.webUiEnabled && settings.desktopServerWebUiEnabled !== false
        : runtime.webUiEnabled;
    return {
      ...runtime,
      webUiEnabled,
      serverName: os.hostname(),
    };
  });
  registerChannel('system:openWebUi', (customUrl?: string) => {
    const settings = getSettings();
    const port = Number(settings.lanServerPort) || 3000;
    const targetUrl =
      typeof customUrl === 'string' && (customUrl.startsWith('http://') || customUrl.startsWith('https://'))
        ? customUrl
        : `http://127.0.0.1:${port}`;
    const opened = openExternalUrl(targetUrl);
    return { ok: opened, url: targetUrl };
  });
  registerChannel('media:port', () => getPort());
  registerChannel(
    'logs:get',
    (filter?: { level?: LogLevel; subsystem?: LogSubsystem; search?: string; limit?: number }) => ({
      entries: logger.getEntries(filter),
      paths: logger.getLogPaths(),
      dbDiagnostics: getDatabaseDiagnostics(),
    })
  );
  registerChannel('logs:clear', () => {
    logger.clearEntries();
    return { ok: true };
  });
  registerChannel('logs:testEvent', (level: LogLevel, subsystem: LogSubsystem, message: string) =>
    logger.log(level, subsystem, message, { triggeredBy: 'User Diagnostic Test' })
  );
  registerChannel(
    'logs:reportCrash',
    (payload?: {
      source?: string;
      message?: string;
      stack?: string;
      componentStack?: string;
      href?: string;
    }) => {
      const msg = String(payload?.message || 'Unknown renderer error').slice(0, 1000);
      const stack = typeof payload?.stack === 'string' ? payload.stack.slice(0, 4000) : undefined;
      const componentStack =
        typeof payload?.componentStack === 'string'
          ? payload.componentStack.slice(0, 2000)
          : undefined;
      logger.flushSync({
        level: 'ERROR',
        subsystem: 'SYSTEM',
        component: 'renderer_crash',
        message: `Renderer crash (${String(payload?.source || 'ui')}): ${msg}`,
        details: { stack, componentStack, href: payload?.href || undefined },
      });
      return { ok: true };
    }
  );
  registerChannel('system:credentialStoreLabel', () => platformDriver.credentialStoreLabel);

  // --- Desktop-only stubs in headless server mode (overridden by electron/main.ts in GUI) ---
  registerChannel('dialog:selectDirectory', UNSUPPORTED_SERVER_CHANNEL);
  registerChannel('dialog:selectFile', UNSUPPORTED_SERVER_CHANNEL);
  registerChannel('dialog:selectFiles', UNSUPPORTED_SERVER_CHANNEL);
  registerChannel('shell:showItemInFolder', UNSUPPORTED_SERVER_CHANNEL);
}
