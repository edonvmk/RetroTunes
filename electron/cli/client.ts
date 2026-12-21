import { initDatabase } from '../db';
import {
  normalizeConfiguredServerUrl,
  resolveEffectiveRemoteServerUrl,
  resolveEffectiveRemoteServerToken,
} from '../settings';
import {
  activateRemoteSession,
  clearRemoteSessionToStandalone,
  parseVerifiedRemoteUserId,
} from '../rpc/settingsFields';
import { remoteServerProvider } from '../providers/remoteServer';
import { out } from './shared';

export async function cmdClient(
  sub: string | undefined,
  flags: Record<string, string | boolean>,
  asJson: boolean
) {
  initDatabase();
  if (sub === 'login') {
    const rawServer = typeof flags.server === 'string' ? flags.server : process.env.RTUNES_SERVER_URL || '';
    const serverUrl = normalizeConfiguredServerUrl(rawServer);
    const username = typeof flags.username === 'string' ? flags.username.trim() : '';
    const password = typeof flags.password === 'string' ? flags.password : '';
    if (!serverUrl || !username || !password) {
      throw new Error('Usage: cli client login --server <url> --username <user> --password <pass>');
    }
    const res = await fetch(`${serverUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      token?: string;
      expiresAt?: number;
      user?: { username?: string; displayName?: string; roles?: { name?: string }[] };
      error?: string;
    };
    if (!res.ok || !json.ok || !json.token) {
      throw new Error(json.error || `Login failed (HTTP ${res.status})`);
    }
    const verifiedUserId = parseVerifiedRemoteUserId(json.user);
    if (verifiedUserId === null) {
      throw new Error('Server login response did not include a verified numeric user ID.');
    }
    activateRemoteSession({
      serverUrl,
      token: json.token,
      userId: verifiedUserId,
      source: 'cli:login',
      triggerSync: false,
    });
    out(
      {
        ok: true,
        serverUrl,
        username: json.user?.username || username,
        displayName: json.user?.displayName || username,
        roles: (json.user?.roles || []).map((r) => (typeof r === 'string' ? r : r.name)),
        expiresAt: json.expiresAt || null,
        tokenSaved: true,
      },
      asJson
    );
    return 0;
  }

  if (sub === 'logout') {
    const serverUrl = resolveEffectiveRemoteServerUrl(
      typeof flags.server === 'string' ? flags.server : undefined
    );
    const token = resolveEffectiveRemoteServerToken();
    if (serverUrl && token) {
      try {
        await fetch(`${serverUrl}/api/auth/logout`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {
        // ignore network errors on logout
      }
    }
    clearRemoteSessionToStandalone({
      serverUrl: serverUrl || undefined,
      reason: 'cli-logout',
      source: 'cli:logout',
    });
    out({ ok: true, serverUrl: serverUrl || null, tokenCleared: true }, asJson);
    return 0;
  }

  if (sub === 'sync') {
    const serverUrl = resolveEffectiveRemoteServerUrl(
      typeof flags.server === 'string' ? flags.server : undefined
    );
    if (!serverUrl) {
      throw new Error('No remote server URL configured. Pass --server <url>, set RTUNES_SERVER_URL, or run "cli client login" first.');
    }
    const token = resolveEffectiveRemoteServerToken(
      typeof flags.token === 'string' ? flags.token : undefined
    );
    const verified = await remoteServerProvider.verifyRemoteSession(serverUrl, token);
    const verifiedUserId = verified.authenticated
      ? parseVerifiedRemoteUserId(verified.user)
      : null;
    if (!verified.authenticated || verifiedUserId === null) {
      throw new Error(verified.error || 'Remote session could not be verified before sync.');
    }
    activateRemoteSession({
      serverUrl,
      token,
      userId: verifiedUserId,
      source: 'cli:sync',
      triggerSync: false,
    });
    const syncRes = await remoteServerProvider.syncDeltaFromRemoteServer(serverUrl, token);
    out({ ...syncRes, serverUrl }, asJson);
    return 0;
  }

  throw new Error('Usage: cli client <login | logout | sync>');
}
