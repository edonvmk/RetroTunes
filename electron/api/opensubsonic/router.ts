import http from 'http';
import { getCoreDb } from '../../db';
import { getSettings } from '../../settings';
import { logger } from '../../logger';
import {
  ResponseFormat,
  SubsonicRequestContext,
  parseSubsonicParams,
  authenticateSubsonicRequest,
  sendSubsonicResponse,
  sendSubsonicError,
} from './format';
import { handleBrowsingEndpoint } from './browsing';
import { handlePlaylistsEndpoint } from './playlists';
import { handleAnnotationEndpoint } from './annotation';
import { handleBookmarksEndpoint } from './bookmarks';
import { handleMediaEndpoint } from './media';
import { handleLyricsEndpoint } from './lyrics';

export async function handleOpenSubsonicRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  reqUrl: URL,
  isServerRole: boolean
): Promise<boolean> {
  const reqPath = reqUrl.pathname;
  if (!reqPath.startsWith('/rest/')) {
    return false;
  }

  const startedAt = Date.now();
  const params = await parseSubsonicParams(req, reqUrl);
  const format: ResponseFormat =
    (params.get('f') || 'xml').toLowerCase() === 'json' ? 'json' : 'xml';

  const safeParams: Record<string, string> = {};
  params.forEach((v, k) => {
    const lk = k.toLowerCase();
    safeParams[k] =
      lk === 'apikey' || lk === 'p' || lk === 't' || lk === 's' || lk === 'password' || lk === 'token'
        ? '***REDACTED***'
        : v;
  });
  let logUserId: number | null = null;
  let logUsername = 'anonymous';
  let logRoles: string[] = [];
  res.once('finish', () => {
    logger.info(
      'API',
      `${req.method || 'GET'} ${reqPath} -> ${res.statusCode}`,
      {
        ip: String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(),
        client: params.get('c') || String(req.headers['user-agent'] || '').slice(0, 80),
        userId: logUserId,
        username: logUsername,
        roles: logRoles,
        params: safeParams,
      },
      Date.now() - startedAt,
      'opensubsonic'
    );
  });

  const settings = getSettings();
  if (!isServerRole || settings.openSubsonicEnabled === false) {
    sendSubsonicError(
      res,
      format,
      0,
      'OpenSubsonic API is disabled on this server.',
      404
    );
    return true;
  }

  const rawEndpoint = reqPath.slice('/rest/'.length).replace(/\.view$/i, '');
  const endpoint = rawEndpoint.trim();

  const auth = await authenticateSubsonicRequest(req, params);
  if (!auth) {
    sendSubsonicError(res, format, 40, 'Wrong username or password.');
    return true;
  }

  const { caller, scopes } = auth;
  logUserId = caller.userId;
  logUsername = caller.username;
  logRoles = caller.roles;
  const userId = caller.userId;
  const db = getCoreDb();

  // System / capability endpoints
  if (endpoint === 'ping') {
    sendSubsonicResponse(res, format, {});
    return true;
  }

  if (endpoint === 'getLicense') {
    sendSubsonicResponse(res, format, {
      license: {
        valid: true,
        email: `${caller.username}@retrotunes.local`,
        licenseExpires: '2099-12-31T23:59:59.000Z',
      },
    });
    return true;
  }

  if (endpoint === 'getOpenSubsonicExtensions') {
    sendSubsonicResponse(res, format, {
      openSubsonicExtensions: [
        { name: 'apiKeyAuthentication', versions: [1] },
        { name: 'formPost', versions: [1] },
        { name: 'sonicSimilarity', versions: [1] },
        { name: 'songLyrics', versions: [1] },
      ],
    });
    return true;
  }

  // Enforce music library read access on all library/media endpoints
  if (!caller.isSuperAdmin && caller.permissions.libMusic < 1) {
    sendSubsonicError(res, format, 50, 'User is not authorized for the given operation.');
    return true;
  }


  const ctx: SubsonicRequestContext = {
    req,
    res,
    params,
    format,
    endpoint,
    caller,
    scopes,
    userId,
    db,
    settings,
  };

  if (handleBrowsingEndpoint(ctx)) return true;
  if (handlePlaylistsEndpoint(ctx)) return true;
  if (handleAnnotationEndpoint(ctx)) return true;
  if (handleBookmarksEndpoint(ctx)) return true;
  if (handleMediaEndpoint(ctx)) return true;
  if (handleLyricsEndpoint(ctx)) return true;

  sendSubsonicError(res, format, 0, `Unsupported OpenSubsonic endpoint: ${endpoint}`);
  return true;
}
