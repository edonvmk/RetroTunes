import crypto from 'crypto';
import fs from 'fs';
import fsp from 'fs/promises';
import http from 'http';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import {
  initDatabase,
  closeAllDatabases,
  getDb,
  getDeltaSyncBatch,
  applyPlaybackDeltaSync,
  PlaybackDeltaUpdate,
} from './db';
import {
  getAppDataPath,
  getAppPath,
  isPackaged,
  onRendererEvent,
  openExternalUrl,
} from './runtimeBus';
import { registerCoreRpcHandlers, assertChannelPermission, RpcHandlerFn } from './rpcHandlers';
import { handleMediaHttpRequest } from './mediaServer';
import { handleOpenSubsonicRequest } from './api/openSubsonicRouter';
import {
  AppProfile,
  AppSettings,
  getSettings,
  getStoredLocalPinHash,
  resolveEffectiveRemoteServerUrl,
  isServerProfile,
  resolveAppMode,
  saveSettings,
  verifyLocalPin,
} from './settings';
import {
  CallerContext,
  createGuestCallerContext,
  createLocalOwnerCallerContext,
  ForbiddenError,
  runWithCallerContext,
  UnauthorizedError,
} from './auth/callerContext';
import {
  authenticateLocalUser,
  bootstrapEnvAdminIfNeeded,
  consumeResetCode,
  createSession,
  createUser,
  ensureRbacSeeded,
  getUserById,
  getUserCount,
  provisionExternalUser,
  resolveGuestRoleContext,
  resolveSessionToken,
  revokeSessionToken,
} from './auth/rbac';
import {
  hasPendingIndexCheckpoint,
  reconcileBackgroundWatchers,
  runLibraryScan,
  stopBackgroundWatchers,
} from './indexer';
import { runStartupTranscoderCheck } from './transcoder/binaryManager';
import { logger } from './logger';

const STATIC_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

export interface UnifiedHttpServerOptions {
  port: number;
  apiPort?: number;
  host: string;
  registry: Map<string, RpcHandlerFn>;
  serveStaticDist?: boolean;
  mountMedia?: boolean;
  appMode?: AppProfile;
  enforceAuthGate?: boolean;
}

function isPrivateOrLanIp(req: http.IncomingMessage): boolean {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const raw = xff || req.socket.remoteAddress || '';
  const ip = raw.replace(/^::ffff:/i, '').toLowerCase();
  if (!ip || ip === '::1' || ip === 'localhost') return true;
  if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:')) return true;
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 127 || a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // Tailscale / CGNAT 100.64.0.0/10
  return false;
}

const activePinTokens = new Map<string, number>();
const authFailureWindow = new Map<string, number[]>();
const AUTH_RATE_LIMIT_MAX = 10;
const AUTH_RATE_LIMIT_WINDOW_MS = 60_000;

function getClientIp(req: http.IncomingMessage): string {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return (xff || req.socket.remoteAddress || 'unknown').replace(/^::ffff:/i, '');
}

function isAuthRateLimited(ip: string): boolean {
  const now = Date.now();
  const recent = (authFailureWindow.get(ip) || []).filter((t) => now - t < AUTH_RATE_LIMIT_WINDOW_MS);
  if (recent.length === 0) authFailureWindow.delete(ip);
  else authFailureWindow.set(ip, recent);
  return recent.length >= AUTH_RATE_LIMIT_MAX;
}

function recordAuthFailure(ip: string): boolean {
  const now = Date.now();
  const recent = (authFailureWindow.get(ip) || []).filter((t) => now - t < AUTH_RATE_LIMIT_WINDOW_MS);
  recent.push(now);
  authFailureWindow.set(ip, recent);
  return recent.length >= AUTH_RATE_LIMIT_MAX;
}

const SESSION_COOKIE_NAME = 'rtunes_session';
const DEFAULT_SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function isSecureRequest(req: http.IncomingMessage): boolean {
  const sock = req.socket as { encrypted?: boolean };
  const xfp = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return Boolean(sock?.encrypted) || xfp === 'https';
}

function buildSessionCookie(
  req: http.IncomingMessage,
  token: string,
  maxAgeSeconds = DEFAULT_SESSION_MAX_AGE_SECONDS
): string {
  const secure = isSecureRequest(req) ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}${secure}`;
}

function clearSessionCookie(req: http.IncomingMessage): string {
  return buildSessionCookie(req, '', 0);
}

function extractBearerToken(req: http.IncomingMessage, reqUrl: URL): string {
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookies = parseCookies(typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined);
  const cookieToken = (cookies[SESSION_COOKIE_NAME] || '').trim();
  if (cookieToken) {
    return cookieToken;
  }
  return (reqUrl.searchParams.get('token') || '').trim();
}

/**
 * Resolves the authenticated caller context for an HTTP request.
 * Enforces SPEC-004: server hosts (`isServerRole === true`) MUST NEVER fall back to
 * `createLocalOwnerCallerContext()` on HTTP requests, even if `authMode` is stale.
 *
 * @param req Incoming HTTP request.
 * @param reqUrl Parsed request URL.
 * @param settings Active AppSettings snapshot.
 * @param enforceGate Whether the auth gate is enabled on this listener.
 * @param isServerRole Whether this server runs a multi-user server profile.
 * @returns Authenticated/guest `CallerContext`, or `null` to return HTTP 401.
 * @calledBy startUnifiedHttpServer (`handleRequest`)
 * @calls extractBearerToken, resolveSessionToken, provisionExternalUser, resolveGuestRoleContext
 */
async function resolveRequestCaller(
  req: http.IncomingMessage,
  reqUrl: URL,
  settings: AppSettings,
  enforceGate: boolean,
  isServerRole: boolean
): Promise<CallerContext | null> {
  if (!enforceGate && !isServerRole) {
    return createLocalOwnerCallerContext();
  }

  const token = extractBearerToken(req, reqUrl);
  if (token) {
    const sessionCaller = resolveSessionToken(token);
    if (sessionCaller) {
      return sessionCaller;
    }

    if (settings.authMode === 'local-pin') {
      const expiresAt = activePinTokens.get(token);
      if (expiresAt && expiresAt > Date.now()) {
        return {
          ...createLocalOwnerCallerContext(),
          authSource: 'local-pin',
        };
      }
      activePinTokens.delete(token);
    }
  }

  if (settings.authMode === 'proxy-headers') {
    const headerKey = (settings.trustedProxyHeader || 'X-Forwarded-User').trim().toLowerCase();
    const headerVal = req.headers[headerKey];
    const rawUser = Array.isArray(headerVal) ? headerVal[0] : headerVal;
    const username = typeof rawUser === 'string' ? rawUser.trim() : '';
    if (username) {
      return provisionExternalUser({
        username,
        displayName: username,
        isAdmin: getUserCount() === 0,
        authSource: 'proxy-headers',
      });
    }
  }

  const userCount = getUserCount();
  if (settings.allowGuestRoadie && userCount > 0) {
    if (settings.allowWanGuestRoadie || isPrivateOrLanIp(req)) {
      const g = resolveGuestRoleContext(settings.guestRoleId, settings.guestRoleName);
      return createGuestCallerContext(g.permissions, g.roleName);
    }
    return null;
  }

  // SPEC-004: Server hosts (Docker headless-server, desktop-server HTTP) NEVER fall back to Local Owner.
  if (isServerRole || userCount > 0) {
    return null;
  }

  if (!settings.authGateEnabled && settings.authMode === 'standalone') {
    return createLocalOwnerCallerContext();
  }

  return null;
}

function readJsonBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

/**
 * Produces a log-safe snapshot of incoming HTTP headers with auth/cookie/secret
 * values redacted so credentials are never written to diagnostic logs.
 *
 * @param headers Incoming Node HTTP request headers.
 * @returns Plain header map with sensitive fields replaced by `[REDACTED]`.
 * @calledBy startUnifiedHttpServer (`handleRequest`)
 * @calls Object.entries
 */
function redactRequestHeaders(headers: http.IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    const rawVal = Array.isArray(value) ? value.join(', ') : String(value ?? '');
    if (
      lower === 'authorization' ||
      lower === 'cookie' ||
      lower === 'set-cookie' ||
      lower === 'proxy-authorization' ||
      lower.includes('token') ||
      lower.includes('secret') ||
      lower.includes('key') ||
      lower.includes('password') ||
      lower.includes('auth')
    ) {
      out[key] = rawVal ? '[REDACTED]' : '';
    } else {
      out[key] = rawVal.slice(0, 200);
    }
  }
  return out;
}

/**
 * Stages uploaded media files from either `multipart/form-data` (Web UI) or raw
 * binary HTTP streaming with `x-file-name` header (Desktop Remote Client, safe
 * for multi-GB `.mkv` transfers without buffering in RAM).
 *
 * @param req Incoming HTTP POST request to `/api/upload-files`.
 * @param res Outgoing HTTP response returning `{ ok: true, filePaths }`.
 * @returns Promise resolved once files are staged and response is written.
 * @calledBy startUnifiedHttpServer (`handleRequest`)
 * @calls pipeline, fsp.mkdir, fsp.writeFile, fsp.rm, logger.info
 */
async function handleFileUploadRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse
): Promise<void> {
  req.setTimeout(0);
  res.setTimeout(0);

  const startedAt = Date.now();
  const batchId = `${startedAt}-${crypto.randomBytes(4).toString('hex')}`;
  const stagingDir = path.join(getAppDataPath(), 'staging', batchId);
  await fsp.mkdir(stagingDir, { recursive: true });
  const filePaths: string[] = [];
  let totalBytes = 0;

  const contentType = String(req.headers['content-type'] || '');
  const isMultipart = contentType.includes('multipart/form-data');

  if (isMultipart) {
    const webReq = new Request('http://localhost/api/upload-files', {
      method: 'POST',
      headers: req.headers as Record<string, string>,
      body: Readable.toWeb(req) as any,
      duplex: 'half',
    } as RequestInit);
    const form = await webReq.formData();
    for (const [, value] of form.entries()) {
      if (typeof value === 'string') continue;
      const safeName =
        path.basename(value.name || 'upload.bin').replace(/[/\\?%*:|"<>]/g, '_').trim() ||
        'upload.bin';
      const destPath = path.join(stagingDir, safeName);
      const buf = Buffer.from(await value.arrayBuffer());
      await fsp.writeFile(destPath, buf);
      totalBytes += buf.byteLength;
      filePaths.push(destPath);
    }
  } else {
    const rawHeader = Array.isArray(req.headers['x-file-name'])
      ? req.headers['x-file-name'][0]
      : req.headers['x-file-name'];
    let decodedName = String(rawHeader || 'upload.bin');
    try {
      decodedName = decodeURIComponent(decodedName);
    } catch {
      // Fallback to raw header when filename contains unencoded '%' characters.
    }
    const safeName =
      path.basename(decodedName).replace(/[/\\?%*:|"<>]/g, '_').trim() || 'upload.bin';
    const destPath = path.join(stagingDir, safeName);
    const ws = fs.createWriteStream(destPath);
    try {
      await pipeline(req, ws);
      totalBytes = ws.bytesWritten;
      filePaths.push(destPath);
    } catch (err) {
      await fsp.rm(destPath, { force: true }).catch(() => {});
      await fsp.rmdir(stagingDir).catch(() => {});
      throw err;
    }
  }

  logger.info(
    'LIBRARY',
    `Staged ${filePaths.length} uploaded file(s) via HTTP upload endpoint`,
    {
      mode: isMultipart ? 'multipart' : 'raw-stream',
      stagingDir,
      files: filePaths.map((p) => path.basename(p)),
      bytesWritten: totalBytes,
    },
    Date.now() - startedAt,
    'import'
  );

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true, filePaths }));
}

function serveStaticAsset(reqPath: string, distDir: string, res: http.ServerResponse): boolean {
  if (!fs.existsSync(distDir)) return false;
  const cleanRel = decodeURIComponent(reqPath.split('?')[0]).replace(/^\/+/, '');
  let target = path.resolve(distDir, cleanRel || 'index.html');
  if (!target.startsWith(distDir) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    target = path.join(distDir, 'index.html');
  }
  if (!fs.existsSync(target)) return false;
  const ext = path.extname(target).toLowerCase();
  const headers: Record<string, string> = {
    'Content-Type': STATIC_MIME[ext] || 'application/octet-stream',
  };
  if (ext === '.html') {
    // Prevent browsers from caching stale index.html across Docker rebuilds.
    headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
  }
  res.writeHead(200, headers);
  fs.createReadStream(target).pipe(res);
  return true;
}

function resolveStaticDistDir(): string {
  const candidates = [
    path.join(process.cwd(), 'dist'),
    path.resolve(getAppPath(), 'dist'),
    path.resolve(__dirname, '..', 'dist'),
    path.resolve(__dirname, '..', '..', 'dist'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return path.resolve(getAppPath(), 'dist');
}

/**
 * Starts the unified RetroTunes HTTP server (Web UI, `/rpc`, `/api/*`, `/events`,
 * OpenSubsonic `/rest/*`, and optional media streaming / split API listener).
 *
 * @param options Listener bind address, RPC registry, static UI, media mount, and auth gate config.
 * @returns Promise resolving to the bound `http.Server` instance(s) and port(s).
 * @calledBy bootHeadlessServer, startEmbeddedLanServer (electron/main.ts)
 * @calls resolveRequestCaller, handleFileUploadRequest, handleMediaHttpRequest, handleOpenSubsonicRequest
 */
export function startUnifiedHttpServer(
  options: UnifiedHttpServerOptions
): Promise<{ server: http.Server; port: number; apiServer?: http.Server; apiPort?: number }> {
  const {
    port,
    host,
    registry,
    serveStaticDist = false,
    mountMedia = false,
    enforceAuthGate = false,
  } = options;
  const distDir = resolveStaticDistDir();

  const handleRequest = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    apiOnly = false
  ): Promise<void> => {
      const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
      if (reqOrigin) {
        res.setHeader('Access-Control-Allow-Origin', reqOrigin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Vary', 'Origin');
      } else {
        res.setHeader('Access-Control-Allow-Origin', '*');
      }
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-File-Name, Authorization');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      const settings = getSettings();
      const effectiveAppMode = options.appMode || settings.appMode;
      const isServerRole = isServerProfile(effectiveAppMode);
      const reqUrl = new URL(req.url || '/', `http://${host || '127.0.0.1'}:${port}`);
      const reqPath = reqUrl.pathname;

      if (reqPath.startsWith('/api/') && reqPath !== '/api/health') {
        const startedAt = Date.now();
        res.once('finish', () => {
          const safeParams: Record<string, string> = {};
          reqUrl.searchParams.forEach((v, k) => {
            const lk = k.toLowerCase();
            safeParams[k] =
              lk === 'apikey' || lk === 'p' || lk === 't' || lk === 's' || lk === 'password' || lk === 'token'
                ? '***REDACTED***'
                : v;
          });
          const status = res.statusCode;
          const level = status >= 500 ? 'ERROR' : status >= 400 ? 'WARN' : 'INFO';
          logger.log(
            level,
            'API',
            `${req.method || 'GET'} ${reqPath} -> ${status}`,
            {
              ip: getClientIp(req),
              userAgent: String(req.headers['user-agent'] || '').slice(0, 120),
              params: safeParams,
              ...(status >= 400 ? { headers: redactRequestHeaders(req.headers) } : {}),
            },
            Date.now() - startedAt
          );
        });
      }

      const isUiOrAdminPath =
        reqPath === '/' ||
        reqPath === '/index.html' ||
        reqPath.startsWith('/assets/') ||
        reqPath === '/rpc';

      if (apiOnly && isUiOrAdminPath) {
        const error = 'Not found on API port';
        if (reqPath === '/rpc') {
          logger.warn(
            'API',
            'POST /rpc -> 404 (Not found on API port)',
            {
              channel: '(blocked-api-port)',
              status: 404,
              ip: getClientIp(req),
              error,
              headers: redactRequestHeaders(req.headers),
            },
            undefined,
            'rpc'
          );
        }
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error }));
        return;
      }

      if (!apiOnly && settings.restrictUiToLan && isUiOrAdminPath && !isPrivateOrLanIp(req)) {
        const error = 'Forbidden: Web UI & Admin RPC restricted to LAN / Private Network IPs.';
        if (reqPath === '/rpc') {
          logger.warn(
            'API',
            'POST /rpc -> 403 (LAN restriction)',
            {
              channel: '(blocked-lan-only)',
              status: 403,
              ip: getClientIp(req),
              error,
              headers: redactRequestHeaders(req.headers),
            },
            undefined,
            'rpc'
          );
        }
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error }));
        return;
      }

      if (req.method === 'GET' && reqPath === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            mode: effectiveAppMode,
            appMode: effectiveAppMode,
            webUiEnabled: serveStaticDist,
            authGateEnabled: Boolean(settings.authGateEnabled),
            version: '1.0.0',
          })
        );
        return;
      }

      const isHeadlessClientProxyRoute =
        reqPath === '/rpc' ||
        reqPath.startsWith('/api/auth/') ||
        reqPath === '/events' ||
        reqPath === '/track' ||
        reqPath === '/video' ||
        reqPath === '/artwork' ||
        reqPath === '/api/upload-files' ||
        reqPath.startsWith('/api/sync/');

      if (effectiveAppMode === 'headless-client' && isHeadlessClientProxyRoute) {
        const remoteUrl = resolveEffectiveRemoteServerUrl();
        if (remoteUrl) {
          const targetUrl = `${remoteUrl.replace(/\/+$/, '')}${req.url || reqPath}`;
          const fwdHeaders: Record<string, string> = {};
          for (const h of [
            'authorization',
            'cookie',
            'content-type',
            'content-length',
            'x-file-name',
            'range',
            'accept',
            'if-none-match',
            'if-modified-since',
          ]) {
            const val = req.headers[h];
            if (typeof val === 'string' && val.trim()) {
              fwdHeaders[h] = val;
            }
          }
          const isStreamingProxy =
            reqPath === '/events' ||
            reqPath === '/track' ||
            reqPath === '/video' ||
            reqPath === '/artwork';
          if (isStreamingProxy && (req.method === 'GET' || req.method === 'HEAD')) {
            const ctrl = new AbortController();
            req.on('close', () => ctrl.abort());
            try {
              const upstreamRes = await fetch(targetUrl, {
                method: req.method || 'GET',
                headers: fwdHeaders,
                signal: ctrl.signal,
              });
              const outHeaders: Record<string, string> = {};
              const upstreamCt = upstreamRes.headers.get('content-type');
              if (upstreamRes.status !== 304) {
                outHeaders['Content-Type'] =
                  upstreamCt ||
                  (reqPath === '/events' ? 'text/event-stream' : 'application/octet-stream');
              }
              for (const rh of [
                'cache-control',
                'etag',
                'last-modified',
                'accept-ranges',
                'content-range',
                'content-length',
              ]) {
                const v = upstreamRes.headers.get(rh);
                if (v) outHeaders[rh] = v;
              }
              if (reqPath === '/events') {
                outHeaders['Cache-Control'] = 'no-cache';
                outHeaders.Connection = 'keep-alive';
              }
              res.writeHead(upstreamRes.status, outHeaders);
              if (upstreamRes.body && req.method !== 'HEAD' && upstreamRes.status !== 304) {
                Readable.fromWeb(upstreamRes.body as unknown as import('stream/web').ReadableStream).pipe(res);
              } else {
                res.end();
              }
            } catch {
              if (!res.headersSent) {
                res.writeHead(502, { 'Content-Type': 'application/json' });
                res.end(
                  JSON.stringify({
                    ok: false,
                    error: reqPath === '/events' ? 'Upstream SSE connection failed' : 'Upstream proxy failed',
                  })
                );
              }
            }
            return;
          }
          if (reqPath === '/api/upload-files' && req.method === 'POST') {
            req.setTimeout(0);
            res.setTimeout(0);
            try {
              const upstreamRes = await fetch(targetUrl, {
                method: 'POST',
                headers: fwdHeaders,
                body: Readable.toWeb(req) as any,
                duplex: 'half',
              } as RequestInit);
              const respHeaders: Record<string, string> = {
                'Content-Type': upstreamRes.headers.get('content-type') || 'application/json',
              };
              const buf = Buffer.from(await upstreamRes.arrayBuffer());
              res.writeHead(upstreamRes.status, respHeaders);
              res.end(buf);
            } catch (err) {
              if (!res.headersSent) {
                res.writeHead(502, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
              }
            }
            return;
          }
          try {
            const rawBody =
              req.method !== 'GET' && req.method !== 'HEAD' ? await readJsonBody(req) : undefined;
            const upstreamRes = await fetch(targetUrl, {
              method: req.method || 'GET',
              headers: fwdHeaders,
              body: rawBody,
            });
            const respHeaders: Record<string, string> = {
              'Content-Type': upstreamRes.headers.get('content-type') || 'application/json',
            };
            const setCookies =
              typeof (upstreamRes.headers as { getSetCookie?: () => string[] }).getSetCookie === 'function'
                ? (upstreamRes.headers as { getSetCookie: () => string[] }).getSetCookie()
                : [];
            if (setCookies.length > 0) {
              res.setHeader('Set-Cookie', setCookies);
            }
            const buf = Buffer.from(await upstreamRes.arrayBuffer());
            res.writeHead(upstreamRes.status, respHeaders);
            res.end(buf);
          } catch (err) {
            res.writeHead(502, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
          }
          return;
        }
      }

      if (req.method === 'GET' && reqPath === '/api/auth/info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            serverName: os.hostname(),
            version: '1.0.0',
            serverVersion: '1.0.0',
            appMode: effectiveAppMode,
            needsSetup: isServerRole && getUserCount() === 0,
            authGateEnabled: Boolean(settings.authGateEnabled),
            authMode: settings.authMode,
            allowGuestRoadie: Boolean(settings.allowGuestRoadie),
            trustedProxyHeader:
              settings.authMode === 'proxy-headers' ? settings.trustedProxyHeader : '',
          })
        );
        return;
      }

      if (req.method === 'POST' && reqPath === '/api/auth/setup') {
        if (!isServerRole) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Setup is only available on server hosts.' }));
          return;
        }
        if (getUserCount() > 0) {
          res.writeHead(409, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Server master account has already been set up.' }));
          return;
        }
        try {
          const parsed = JSON.parse((await readJsonBody(req)) || '{}') as {
            username?: string;
            displayName?: string;
            email?: string;
            password?: string;
            accessMode?: 'local-accounts' | 'guest-lan';
            allowGuestRoadie?: boolean;
          };
          const username = String(parsed.username || '').trim();
          const password = String(parsed.password || '');
          if (!username || password.length < 4) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Username and password (min 4 chars) are required.' }));
            return;
          }
          const user = await createUser({
            username,
            displayName: parsed.displayName?.trim() || username,
            email: parsed.email?.trim() || '',
            password,
            roleNames: ['Label'],
          });
          const chosenMode = 'local-accounts';
          const guestEnabled =
            parsed.accessMode === 'guest-lan' || Boolean(parsed.allowGuestRoadie);
          saveSettings({
            authGateEnabled: true,
            authMode: chosenMode,
            allowGuestRoadie: guestEnabled,
            hasCompletedOnboarding: true,
          });
          const { token, expiresAt } = createSession(user.id, 'local');
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Set-Cookie': buildSessionCookie(req, token),
          });
          res.end(
            JSON.stringify({
              ok: true,
              token,
              expiresAt,
              user,
              permissions: user.effectivePermissions,
            })
          );
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        }
        return;
      }

      if (req.method === 'POST' && reqPath === '/api/auth/login') {
        const clientIp = getClientIp(req);
        if (isAuthRateLimited(clientIp)) {
          logger.warn('AUTH_OIDC', 'Rate-limited repeated /api/auth/login attempts', { ip: clientIp });
          res.writeHead(429, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Too many failed login attempts. Try again in 60 seconds.' }));
          return;
        }
        try {
          const parsed = JSON.parse((await readJsonBody(req)) || '{}') as {
            username?: string;
            password?: string;
          };
          const result = await authenticateLocalUser(
            String(parsed.username || ''),
            String(parsed.password || '')
          );
          if (!result) {
            const tripped = recordAuthFailure(clientIp);
            if (tripped) {
              logger.warn('AUTH_OIDC', 'Auth failure rate limit threshold reached', { ip: clientIp });
            }
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Invalid credentials or suspended account.' }));
            return;
          }
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Set-Cookie': buildSessionCookie(req, result.token),
          });
          res.end(
            JSON.stringify({
              ok: true,
              token: result.token,
              expiresAt: result.expiresAt,
              user: result.user,
              permissions: result.user.effectivePermissions,
            })
          );
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        }
        return;
      }

      if (req.method === 'POST' && reqPath === '/api/auth/logout') {
        const token = extractBearerToken(req, reqUrl);
        if (token) {
          revokeSessionToken(token);
          activePinTokens.delete(token);
        }
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': clearSessionCookie(req),
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (req.method === 'POST' && reqPath === '/api/auth/reset-with-code') {
        try {
          const parsed = JSON.parse((await readJsonBody(req)) || '{}') as {
            username?: string;
            code?: string;
            newPassword?: string;
          };
          await consumeResetCode(
            String(parsed.username || ''),
            String(parsed.code || ''),
            String(parsed.newPassword || '')
          );
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        } catch (err) {
          const status = err instanceof UnauthorizedError ? 401 : 400;
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        }
        return;
      }

      if (req.method === 'POST' && reqPath === '/api/auth/pin-login') {
        try {
          const raw = await readJsonBody(req);
          const parsed = JSON.parse(raw || '{}') as { pin?: string };
          const storedHash = getStoredLocalPinHash();
          if (!storedHash || !verifyLocalPin(String(parsed.pin || ''), storedHash)) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Invalid PIN.' }));
            return;
          }
          const token = crypto.randomBytes(32).toString('hex');
          activePinTokens.set(token, Date.now() + 30 * 86_400_000);
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Set-Cookie': buildSessionCookie(req, token),
          });
          res.end(JSON.stringify({ ok: true, token }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        }
        return;
      }

      if (reqPath.startsWith('/rest/')) {
        await handleOpenSubsonicRequest(req, res, reqUrl, isServerRole);
        return;
      }

      const isProtectedEndpoint =
        reqPath === '/api/auth/me' ||
        reqPath === '/rpc' ||
        reqPath === '/events' ||
        reqPath === '/api/upload-files' ||
        reqPath.startsWith('/api/sync/') ||
        reqPath === '/track' ||
        reqPath === '/video' ||
        reqPath === '/artwork';

      let caller: CallerContext | null = null;
      if (isProtectedEndpoint) {
        caller = await resolveRequestCaller(req, reqUrl, settings, enforceAuthGate, isServerRole);
        if (!caller) {
          const needsSetup = isServerRole && getUserCount() === 0;
          if (reqPath === '/api/upload-files') {
            logger.warn(
              'LIBRARY',
              'POST /api/upload-files -> 401 (Unauthorized)',
              {
                status: 401,
                ip: getClientIp(req),
                authMode: settings.authMode,
                needsSetup,
                error: 'Unauthorized',
                headers: redactRequestHeaders(req.headers),
              },
              undefined,
              'import'
            );
          } else if (reqPath === '/rpc') {
            logger.warn(
              'API',
              'POST /rpc -> 401 (Unauthorized)',
              {
                channel: '(unauthenticated)',
                status: 401,
                ip: getClientIp(req),
                authMode: settings.authMode,
                needsSetup,
                error: 'Unauthorized',
                headers: redactRequestHeaders(req.headers),
              },
              undefined,
              'rpc'
            );
          }
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              ok: false,
              error: 'Unauthorized',
              authMode: settings.authMode,
              needsSetup,
            })
          );
          return;
        }
      }

      if (req.method === 'GET' && reqPath === '/api/auth/me' && caller) {
        const user = caller.userId !== null ? getUserById(caller.userId) : null;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            user,
            username: caller.username,
            displayName: caller.displayName,
            roles: caller.roles,
            isGuest: caller.isGuest,
            isSuperAdmin: caller.isSuperAdmin,
            authSource: caller.authSource,
            permissions: caller.permissions,
          })
        );
        return;
      }

      if (caller) {
        const scopedCaller: CallerContext = { ...caller, isRemoteSession: true };
        let handledAsyncStream = false;
        await runWithCallerContext(scopedCaller, async () => {
          if (req.method === 'GET' && reqPath === '/api/sync/delta') {
            if (!isServerRole) {
              res.writeHead(404, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: false, error: 'Sync endpoints disabled in client mode.' }));
              return;
            }
            if (!caller.isSuperAdmin && caller.permissions.libMusic < 1) {
              res.writeHead(403, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: false, error: 'Forbidden: Music library access disabled.' }));
              return;
            }
            const sinceRev = Number(reqUrl.searchParams.get('since_rev')) || 0;
            const limit = Math.min(5000, Math.max(1, Number(reqUrl.searchParams.get('limit')) || 2000));
            const includeAuxiliary = reqUrl.searchParams.get('aux') === '1';
            const payload = getDeltaSyncBatch(sinceRev, limit, { includeAuxiliary, caller });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(payload));
            return;
          }

          if (req.method === 'POST' && reqPath === '/api/sync/playback') {
            if (!isServerRole) {
              res.writeHead(404, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: false, error: 'Sync endpoints disabled in client mode.' }));
              return;
            }
            if (!caller.isSuperAdmin && caller.permissions.libMusic < 1) {
              res.writeHead(403, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: false, error: 'Forbidden: Music library access disabled.' }));
              return;
            }
            try {
              const body = await readJsonBody(req);
              const parsed = JSON.parse(body || '{}') as { updates?: PlaybackDeltaUpdate[] };
              const result = applyPlaybackDeltaSync(Array.isArray(parsed.updates) ? parsed.updates : [], caller);
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify(result));
            } catch (err) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
            }
            return;
          }

          if (req.method === 'GET' && reqPath === '/events') {
            res.writeHead(200, {
              'Content-Type': 'text/event-stream',
              'Cache-Control': 'no-cache',
              Connection: 'keep-alive',
              'Access-Control-Allow-Origin': '*',
            });
            res.write(': connected\n\n');

            const unsubscribe = onRendererEvent((channel, payload) => {
              try {
                res.write(`data: ${JSON.stringify({ channel, payload })}\n\n`);
              } catch {
                // ignore closed socket
              }
            });

            const keepAlive = setInterval(() => {
              try {
                res.write(': ping\n\n');
              } catch {
                clearInterval(keepAlive);
              }
            }, 25000);

            req.on('close', () => {
              clearInterval(keepAlive);
              unsubscribe();
            });
            return;
          }

          if (req.method === 'POST' && reqPath === '/api/upload-files') {
            const uploadStartedAt = Date.now();
            if (!caller.isSuperAdmin && caller.permissions.mediaUpload < 1) {
              const error = 'Forbidden: Media uploads are disabled for your role.';
              logger.warn(
                'LIBRARY',
                'POST /api/upload-files -> 403 (Forbidden)',
                {
                  status: 403,
                  caller: caller.username,
                  mediaUpload: caller.permissions.mediaUpload,
                  ip: getClientIp(req),
                  error,
                  headers: redactRequestHeaders(req.headers),
                },
                Date.now() - uploadStartedAt,
                'import'
              );
              res.writeHead(403, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: false, error }));
              return;
            }
            try {
              await handleFileUploadRequest(req, res);
            } catch (err) {
              const error = err instanceof Error ? err.message : String(err);
              logger.error(
                'LIBRARY',
                'POST /api/upload-files -> 500 (Upload failed)',
                {
                  status: 500,
                  caller: caller.username,
                  ip: getClientIp(req),
                  error,
                  stack: err instanceof Error ? err.stack : undefined,
                  headers: redactRequestHeaders(req.headers),
                },
                Date.now() - uploadStartedAt,
                'import'
              );
              if (!res.headersSent) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error }));
              }
            }
            return;
          }

          if (req.method === 'POST' && reqPath === '/rpc') {
            const rpcStartedAt = Date.now();
            let channel = '(unknown)';
            try {
              const body = await readJsonBody(req);
              const parsed = JSON.parse(body || '{}') as { channel?: string; args?: unknown[] };
              channel = typeof parsed.channel === 'string' && parsed.channel ? parsed.channel : '(missing)';
              assertChannelPermission(channel, caller);
              const fn = registry.get(channel);
              if (!fn) {
                const error = `Unknown RPC channel: ${channel}`;
                logger.warn(
                  'API',
                  `POST /rpc [${channel}] -> 404 (Unknown channel)`,
                  {
                    channel,
                    status: 404,
                    caller: caller.username,
                    ip: getClientIp(req),
                    error,
                    headers: redactRequestHeaders(req.headers),
                  },
                  Date.now() - rpcStartedAt,
                  'rpc'
                );
                res.writeHead(404, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error }));
                return;
              }
              const data = await fn(...(parsed.args || []));
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: true, data }));
            } catch (err) {
              const status =
                err instanceof ForbiddenError
                  ? 403
                  : err instanceof UnauthorizedError
                  ? 401
                  : 500;
              const error = err instanceof Error ? err.message : String(err);
              const logDetails = {
                channel,
                status,
                caller: caller.username,
                ip: getClientIp(req),
                error,
                ...(status === 500 && err instanceof Error ? { stack: err.stack } : {}),
                headers: redactRequestHeaders(req.headers),
              };
              if (status === 500) {
                logger.error(
                  'API',
                  `POST /rpc [${channel}] -> 500`,
                  logDetails,
                  Date.now() - rpcStartedAt,
                  'rpc'
                );
              } else {
                logger.warn(
                  'API',
                  `POST /rpc [${channel}] -> ${status}`,
                  logDetails,
                  Date.now() - rpcStartedAt,
                  'rpc'
                );
              }
              if (!res.headersSent) {
                res.writeHead(status, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error }));
              }
            }
            return;
          }

          if (reqPath === '/track' && !caller.isSuperAdmin && caller.permissions.libMusic < 1) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Forbidden: Music streaming is disabled for your role.' }));
            return;
          }

          if (
            reqPath === '/video' &&
            !caller.isSuperAdmin &&
            Math.max(caller.permissions.libMovies, caller.permissions.libTvShows, caller.permissions.libMusicVideos) < 1
          ) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Forbidden: Video streaming is disabled for your role.' }));
            return;
          }

          if (mountMedia && handleMediaHttpRequest(req, res)) {
            handledAsyncStream = true;
            return;
          }
        });
        if (res.writableEnded || handledAsyncStream || reqPath === '/events') {
          return;
        }
      }

      if (serveStaticDist && req.method === 'GET' && serveStaticAsset(req.url || '/', distDir, res)) {
        return;
      }

      res.writeHead(404);
      res.end('Not found');
  };

  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      void handleRequest(req, res, false);
    });
    // Allow multi-GB /api/upload-files streams and long-lived SSE/media connections without 5-minute cutoffs.
    srv.requestTimeout = 0;

    srv.on('error', (err) => {
      logger.warn('SYSTEM', `HTTP server listen error on ${host}:${port}`, { error: String(err) });
      reject(err);
    });

    srv.listen(port, host, () => {
      const addr = srv.address();
      const boundPort = addr && typeof addr === 'object' ? addr.port : port;
      logger.info('SYSTEM', `rTunes-Server listening on http://${host}:${boundPort}`);

      const requestedApiPort = Number(options.apiPort) || 0;
      if (requestedApiPort > 0 && requestedApiPort !== boundPort) {
        const apiSrv = http.createServer((req, res) => {
          void handleRequest(req, res, true);
        });
        apiSrv.requestTimeout = 0;
        apiSrv.on('error', (err) => {
          logger.warn('SYSTEM', `API port listen error on ${host}:${requestedApiPort}`, { error: String(err) });
        });
        apiSrv.listen(requestedApiPort, host, () => {
          const apiAddr = apiSrv.address();
          const boundApiPort = apiAddr && typeof apiAddr === 'object' ? apiAddr.port : requestedApiPort;
          logger.info('SYSTEM', `rTunes-Server API/Media listener on http://${host}:${boundApiPort}`);
          resolve({ server: srv, port: boundPort, apiServer: apiSrv, apiPort: boundApiPort });
        });
      } else {
        resolve({ server: srv, port: boundPort });
      }
    });
  });
}

function applyContainerMediaDefaults(): void {
  const mediaRoot = process.env.RTUNES_MEDIA_DIR?.trim();
  if (!mediaRoot || !fs.existsSync(mediaRoot)) return;
  const settings = getSettings();
  if (settings.musicRootPath || settings.nfsSharePath) return;

  const subIfExists = (name: string) => {
    const candidate = path.join(mediaRoot, name);
    return fs.existsSync(candidate) ? candidate : '';
  };

  saveSettings({
    nfsSharePath: mediaRoot,
    musicRootPath: subIfExists('Music') || mediaRoot,
    videoRootPath: subIfExists('Movies'),
    tvRootPath: subIfExists('TV Shows'),
    musicVideosRootPath: subIfExists('Music Videos'),
    booksRootPath: subIfExists('Books'),
    audiobooksRootPath: subIfExists('Audiobooks'),
    photosRootPath: subIfExists('Photos'),
  });
}

export async function bootHeadlessServer(): Promise<void> {
  initDatabase();
  ensureRbacSeeded();
  const bootstrappedEnvAdmin = await bootstrapEnvAdminIfNeeded();
  let initialSettings = getSettings();
  const existingUsersCount = getUserCount();
  if (
    (bootstrappedEnvAdmin || existingUsersCount > 0) &&
    (!initialSettings.authGateEnabled || initialSettings.authMode === 'standalone')
  ) {
    logger.info(
      'AUTH_OIDC',
      'Auto-healing stale standalone auth settings on server with configured RBAC accounts (SPEC-004).',
      { userCount: existingUsersCount, previousAuthMode: initialSettings.authMode }
    );
    initialSettings = saveSettings({
      authGateEnabled: true,
      authMode: 'local-accounts',
      hasCompletedOnboarding: true,
    });
  }
  if (!resolveAppMode(initialSettings.appMode).isHeadless) {
    process.env.RTUNES_MODE = 'headless-server';
  }
  const runtime = resolveAppMode(initialSettings.appMode);
  const isServerRole = isServerProfile(runtime.appMode);

  if (isServerRole) {
    applyContainerMediaDefaults();
  }

  const port = runtime.cliPort || Number(initialSettings.lanServerPort) || 3000;
  const host = runtime.cliHost || (runtime.appMode === 'headless-client' ? '127.0.0.1' : '0.0.0.0');
  const isDev = process.env.NODE_ENV === 'development' && !isPackaged();

  const registry = new Map<string, RpcHandlerFn>();
  let activePort = port;
  registerCoreRpcHandlers((ch, fn) => registry.set(ch, fn), {
    isDev,
    mediaPortGetter: () => activePort,
  });

  const started = await startUnifiedHttpServer({
    port,
    apiPort: isServerRole ? Number(process.env.RTUNES_API_PORT || initialSettings.apiPort) || port : undefined,
    host,
    registry,
    serveStaticDist: runtime.webUiEnabled,
    mountMedia: true,
    appMode: runtime.appMode,
    enforceAuthGate: isServerRole,
  });
  activePort = started.port;

  const noOpenBrowserFlag =
    process.argv.includes('--no-open-browser') ||
    process.argv.includes('--no-browser') ||
    process.env.RTUNES_OPEN_BROWSER === 'false' ||
    process.env.RTUNES_OPEN_BROWSER === '0';
  const shouldAutoOpen =
    !runtime.isDocker &&
    runtime.webUiEnabled &&
    !noOpenBrowserFlag &&
    (runtime.autoOpenBrowserOnHeadless || Boolean(initialSettings.headlessAutoOpenBrowser));
  if (shouldAutoOpen) {
    const browserHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
    const browserUrl = `http://${browserHost}:${started.port}`;
    logger.info('SYSTEM', `Auto-launching ${runtime.appMode} Web UI in browser: ${browserUrl}`);
    openExternalUrl(browserUrl);
  }

  reconcileBackgroundWatchers(runtime.appMode);
  setTimeout(() => {
    void runStartupTranscoderCheck(runtime.appMode);
  }, 4000).unref();

  const handleUncaughtException = (err: Error) => {
    logger.flushSync({
      level: 'ERROR',
      subsystem: 'SYSTEM',
      component: 'crash',
      message: 'Uncaught exception',
      details: {
        name: err?.name,
        message: err?.message,
        stack: err?.stack,
        memoryUsage: process.memoryUsage(),
      },
    });
    logger.writeSessionEnd('uncaughtException', Math.round(process.uptime() * 1000));
    process.exit(1);
  };
  const handleUnhandledRejection = (reason: unknown) => {
    const details =
      reason instanceof Error
        ? {
            name: reason.name,
            message: reason.message,
            stack: reason.stack,
            memoryUsage: process.memoryUsage(),
          }
        : {
            reason: String(reason),
            memoryUsage: process.memoryUsage(),
          };
    logger.flushSync({
      level: 'ERROR',
      subsystem: 'SYSTEM',
      component: 'crash',
      message: 'Unhandled promise rejection',
      details,
    });
  };
  process.on('uncaughtException', handleUncaughtException);
  process.on('unhandledRejection', handleUnhandledRejection);

  const shutdown = (signal: string) => {
    stopBackgroundWatchers();
    try {
      started.server.close();
    } catch {
      // ignore
    }
    closeAllDatabases();
    logger.writeSessionEnd(signal, Math.round(process.uptime() * 1000));
    process.exit(0);
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  if (isServerRole) {
    if (hasPendingIndexCheckpoint()) {
      void runLibraryScan(undefined, { resume: true });
    } else if (process.env.RTUNES_MEDIA_DIR) {
      const count = (getDb().prepare('SELECT COUNT(*) as c FROM tracks').get() as { c: number }).c;
      if (count === 0) {
        void runLibraryScan();
      }
    }
  }
}

if (require.main === module) {
  bootHeadlessServer().catch((err) => {
    logger.error('SYSTEM', 'Fatal rTunes-Server startup failure', err);
    process.exit(1);
  });
}
