import type { RemoteAuthInfo, RolePermissions, UserRecord } from './types';

declare global {
  interface Window {
    electronAPI?: {
      isDev: boolean;
      platform?: NodeJS.Platform;
    };
    rtunesElectron?: {
      isDev?: boolean;
      invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
      on: (channel: string, listener: (payload: unknown) => void) => () => void;
    };
  }
}

export function normalizeServerUrl(raw?: string | null): string {
  let cleaned = typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : '';
  if (!cleaned || cleaned === 'https://rtunes-server.local:8443') return '';
  if (!/^https?:\/\//i.test(cleaned)) {
    cleaned = `http://${cleaned}`;
  }
  return cleaned;
}

export function getRpcBaseUrl(): string {
  if (typeof window !== 'undefined') {
    try {
      const configured = normalizeServerUrl(window.localStorage?.getItem('rtunes_server_url'));
      if (configured) {
        return configured;
      }
    } catch {
      // ignore storage errors
    }
    const { protocol, origin, port } = window.location || {};
    if ((protocol === 'http:' || protocol === 'https:') && port !== '5173') {
      return origin.replace(/\/+$/, '');
    }
  }
  return 'http://127.0.0.1:42815';
}

export function getConfiguredRemoteServerUrl(): string {
  if (typeof window === 'undefined') return '';
  try {
    return normalizeServerUrl(window.localStorage?.getItem('rtunes_server_url'));
  } catch {
    return '';
  }
}

export function setConfiguredRemoteServerUrl(url: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const cleaned = normalizeServerUrl(url);
    if (cleaned) {
      window.localStorage?.setItem('rtunes_server_url', cleaned);
    } else {
      window.localStorage?.removeItem('rtunes_server_url');
    }
  } catch {
    // ignore storage errors
  }
}

export function getStoredAuthToken(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage?.getItem('rtunes_auth_token')?.trim() || '';
  } catch {
    return '';
  }
}

export async function setStoredAuthToken(
  token: string | null,
  explicitServerUrl?: string
): Promise<void> {
  if (typeof window === 'undefined') return;
  const cleaned = (token || '').trim();
  try {
    if (cleaned) {
      window.localStorage?.setItem('rtunes_auth_token', cleaned);
    } else {
      window.localStorage?.removeItem('rtunes_auth_token');
    }
  } catch {
    // ignore storage errors
  }
  if (window.rtunesElectron?.invoke) {
    const remoteUrl = normalizeServerUrl(explicitServerUrl) || getConfiguredRemoteServerUrl();
    try {
      await window.rtunesElectron.invoke('auth:setRemoteToken', cleaned || '', remoteUrl || undefined);
    } catch {
      // ignore IPC errors
    }
  }
}

export function appendAuthTokenParam(url: string): string {
  const token = getStoredAuthToken();
  if (!token || !url) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}token=${encodeURIComponent(token)}`;
}

function buildAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra || {}) };
  const token = getStoredAuthToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function resolveRemoteAuthTarget(serverUrl?: string): { explicit: string; base: string } {
  const explicit = normalizeServerUrl(serverUrl) || getConfiguredRemoteServerUrl();
  return {
    explicit,
    base: explicit || getRpcBaseUrl(),
  };
}

export async function probeRemoteServerAuth(serverUrl?: string): Promise<RemoteAuthInfo> {
  const { base } = resolveRemoteAuthTarget(serverUrl);
  if (typeof window !== 'undefined' && window.rtunesElectron?.invoke) {
    const resp = (await window.rtunesElectron.invoke('auth:probeRemoteServer', base)) as {
      ok?: boolean;
      info?: RemoteAuthInfo;
      error?: string;
    };
    if (!resp?.ok || !resp.info) {
      throw new Error(resp?.error || 'Probe failed');
    }
    return resp.info;
  }
  const res = await fetch(`${base}/api/auth/info`, { credentials: 'include' });
  if (!res.ok) {
    throw new Error(`Probe failed (HTTP ${res.status})`);
  }
  return (await res.json()) as RemoteAuthInfo;
}

/**
 * Probes the active server session via `GET /api/auth/me` using `HttpOnly`
 * cookies (`credentials: 'include'`) and an optional Bearer token when present.
 * @calledBy Web UI bootstrap & auth session verification flows
 * @calls fetch, resolveRemoteAuthTarget, buildAuthHeaders
 */
export async function probeAuthMe(serverUrl?: string): Promise<{
  ok: boolean;
  status: number;
  user?: UserRecord | null;
  permissions?: RolePermissions;
  isGuest?: boolean;
  authSource?: string;
}> {
  const { base } = resolveRemoteAuthTarget(serverUrl);
  const res = await fetch(`${base}/api/auth/me`, {
    method: 'GET',
    credentials: 'include',
    headers: buildAuthHeaders(),
  });
  const json = (await res.json().catch(() => null)) as {
    ok?: boolean;
    user?: UserRecord | null;
    permissions?: RolePermissions;
    isGuest?: boolean;
    authSource?: string;
  } | null;
  if (!res.ok) {
    return { ok: false, status: res.status };
  }
  return {
    ok: Boolean(json?.ok ?? true),
    status: res.status,
    user: json?.user,
    permissions: json?.permissions,
    isGuest: json?.isGuest,
    authSource: json?.authSource,
  };
}

export async function loginWithPin(
  pin: string,
  serverUrl?: string
): Promise<{ ok: boolean; token?: string; error?: string }> {
  const { explicit, base } = resolveRemoteAuthTarget(serverUrl);
  let json: { ok: boolean; token?: string; error?: string };
  if (typeof window !== 'undefined' && window.rtunesElectron?.invoke) {
    json = (await window.rtunesElectron.invoke('auth:pinLogin', pin, explicit || undefined)) as {
      ok: boolean;
      token?: string;
      error?: string;
    };
  } else {
    const res = await fetch(`${base}/api/auth/pin-login`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin }),
    });
    json = (await res.json()) as { ok: boolean; token?: string; error?: string };
    if (!res.ok) {
      return { ok: false, error: json?.error || `HTTP ${res.status}` };
    }
  }
  const isElectron = typeof window !== 'undefined' && Boolean(window.rtunesElectron?.invoke);
  if (json?.ok) {
    if (explicit) setConfiguredRemoteServerUrl(explicit);
    if (isElectron && json.token) {
      await setStoredAuthToken(json.token, explicit || undefined);
    } else if (!isElectron) {
      await setStoredAuthToken(null, explicit || undefined);
    }
    resetSharedEventSource();
  }
  return json;
}

export async function setupServerMasterAccount(
  payload: {
    username: string;
    displayName?: string;
    email?: string;
    password: string;
    accessMode?: 'local-accounts' | 'guest-lan';
    allowGuestRoadie?: boolean;
  },
  serverUrl?: string
): Promise<{
  ok: boolean;
  token?: string;
  user?: UserRecord;
  permissions?: RolePermissions;
  error?: string;
}> {
  const { explicit, base } = resolveRemoteAuthTarget(serverUrl);
  let json: {
    ok: boolean;
    token?: string;
    user?: UserRecord;
    permissions?: RolePermissions;
    error?: string;
  };
  if (typeof window !== 'undefined' && window.rtunesElectron?.invoke) {
    json = (await window.rtunesElectron.invoke('auth:login', {
      kind: 'setup',
      serverUrl: explicit || undefined,
      ...payload,
    })) as typeof json;
  } else {
    const res = await fetch(`${base}/api/auth/setup`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    json = (await res.json()) as typeof json;
    if (!res.ok) {
      return { ok: false, error: json?.error || `HTTP ${res.status}` };
    }
  }
  const isElectron = typeof window !== 'undefined' && Boolean(window.rtunesElectron?.invoke);
  if (json?.ok) {
    if (explicit) setConfiguredRemoteServerUrl(explicit);
    if (isElectron && json.token) {
      await setStoredAuthToken(json.token, explicit || undefined);
    } else if (!isElectron) {
      await setStoredAuthToken(null, explicit || undefined);
    }
    resetSharedEventSource();
  }
  return json;
}

export async function loginWithPassword(
  username: string,
  password: string,
  serverUrl?: string
): Promise<{
  ok: boolean;
  token?: string;
  user?: UserRecord;
  permissions?: RolePermissions;
  error?: string;
}> {
  const { explicit, base } = resolveRemoteAuthTarget(serverUrl);
  let json: {
    ok: boolean;
    token?: string;
    user?: UserRecord;
    permissions?: RolePermissions;
    error?: string;
  };
  if (typeof window !== 'undefined' && window.rtunesElectron?.invoke) {
    json = (await window.rtunesElectron.invoke('auth:login', {
      kind: 'password',
      serverUrl: explicit || undefined,
      username,
      password,
    })) as typeof json;
  } else {
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    json = (await res.json()) as typeof json;
    if (!res.ok) {
      return { ok: false, error: json?.error || `HTTP ${res.status}` };
    }
  }
  const isElectron = typeof window !== 'undefined' && Boolean(window.rtunesElectron?.invoke);
  if (json?.ok) {
    if (explicit) setConfiguredRemoteServerUrl(explicit);
    if (isElectron && json.token) {
      await setStoredAuthToken(json.token, explicit || undefined);
    } else if (!isElectron) {
      await setStoredAuthToken(null, explicit || undefined);
    }
    resetSharedEventSource();
  }
  return json;
}

export async function resetPasswordWithCode(
  payload: { username: string; code: string; newPassword: string },
  serverUrl?: string
): Promise<{ ok: boolean; error?: string }> {
  const { explicit, base } = resolveRemoteAuthTarget(serverUrl);
  if (typeof window !== 'undefined' && window.rtunesElectron?.invoke) {
    return (await window.rtunesElectron.invoke('auth:login', {
      kind: 'reset',
      serverUrl: explicit || undefined,
      ...payload,
    })) as { ok: boolean; error?: string };
  }
  const res = await fetch(`${base}/api/auth/reset-with-code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return (await res.json()) as { ok: boolean; error?: string };
}

export async function logoutServerSession(serverUrl?: string): Promise<void> {
  const { explicit, base } = resolveRemoteAuthTarget(serverUrl);
  const currentToken = getStoredAuthToken();
  if (typeof window !== 'undefined' && window.rtunesElectron?.invoke) {
    try {
      await window.rtunesElectron.invoke('auth:logout', {
        kind: 'remote-logout',
        serverUrl: explicit || undefined,
        token: currentToken || undefined,
      });
    } catch {
      // ignore IPC errors on logout
    }
  } else {
    try {
      await fetch(`${base}/api/auth/logout`, {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders(),
      });
    } catch {
      // ignore network errors on logout
    }
  }
  await setStoredAuthToken(null, explicit || undefined);
  resetSharedEventSource();
}

export async function postPlaybackSync(
  updates: {
    track_uid: string;
    play_count_delta?: number;
    rating?: number;
    loved?: boolean | number;
    last_played_at?: string;
  }[]
): Promise<{ ok: boolean; current_rev: number; applied: number }> {
  const remoteUrl = getConfiguredRemoteServerUrl();
  if (window.rtunesElectron?.invoke && remoteUrl) {
    return (await window.rtunesElectron.invoke('sync:playback', updates, remoteUrl)) as {
      ok: boolean;
      current_rev: number;
      applied: number;
    };
  }
  const base = remoteUrl || getRpcBaseUrl();
  const res = await fetch(`${base}/api/sync/playback`, {
    method: 'POST',
    credentials: 'include',
    headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ updates }),
  });
  if (!res.ok) {
    throw new Error(`Playback sync failed (HTTP ${res.status})`);
  }
  return (await res.json()) as { ok: boolean; current_rev: number; applied: number };
}

export function getMediaBaseUrl(mediaPort?: number): string {
  if (typeof window !== 'undefined') {
    try {
      const configured = normalizeServerUrl(window.localStorage?.getItem('rtunes_server_url'));
      if (configured) {
        return configured;
      }
    } catch {
      // ignore storage errors
    }
    const { protocol, hostname, origin, port } = window.location || {};
    if (
      !window.rtunesElectron &&
      (protocol === 'http:' || protocol === 'https:') &&
      port !== '5173'
    ) {
      return origin.replace(/\/+$/, '');
    }
    if (mediaPort && mediaPort > 0) {
      const host = hostname && hostname !== '' ? hostname : '127.0.0.1';
      return `http://${host}:${mediaPort}`;
    }
  }
  return mediaPort && mediaPort > 0 ? `http://127.0.0.1:${mediaPort}` : '';
}

export async function invokeRemoteRpc<T = any>(channel: string, ...args: unknown[]): Promise<T> {
  const baseUrl = getConfiguredRemoteServerUrl() || getRpcBaseUrl();
  const res = await fetch(`${baseUrl}/rpc`, {
    method: 'POST',
    credentials: 'include',
    headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ channel, args }),
  });
  const json = (await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }))) as {
    ok: boolean;
    data?: T;
    error?: string;
    authMode?: string;
  };
  if (res.status === 401 && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('rtunes:auth-required', { detail: json }));
  }
  if (!json.ok) {
    throw new Error(json.error || `RPC error on ${channel}`);
  }
  return json.data as T;
}

function shouldRouteChannelToRemoteServer(channel: string): boolean {
  return (
    channel.startsWith('uac:') ||
    channel.startsWith('store:') ||
    channel === 'upload:searchMetadata' ||
    channel === 'upload:previewPlan' ||
    channel === 'upload:execute' ||
    channel === 'arr:queue' ||
    channel === 'smartPlaylists:getUserFieldPrefs' ||
    channel === 'smartPlaylists:saveUserFieldPrefs'
  );
}

export async function invokeRpc<T = any>(channel: string, ...args: unknown[]): Promise<T> {
  const remoteServerUrl = getConfiguredRemoteServerUrl();
  const routeRemote = Boolean(remoteServerUrl && shouldRouteChannelToRemoteServer(channel));
  if (window.rtunesElectron?.invoke && !routeRemote) {
    return (await window.rtunesElectron.invoke(channel, ...args)) as T;
  }

  return invokeRemoteRpc<T>(channel, ...args);
}

let sharedEventSource: EventSource | null = null;
const sseListeners = new Map<string, Set<(payload: any) => void>>();
const REMOTE_BRIDGE_SSE_CHANNELS = new Set([
  'uac:approvals-updated',
  'uac:permissions-updated',
  'library:updated',
  'sonic:progress',
  'hydration:progress',
]);

function ensureSharedEventSource(): void {
  if (sharedEventSource || typeof window === 'undefined' || typeof EventSource === 'undefined') {
    return;
  }
  const remoteUrl = getConfiguredRemoteServerUrl();
  if (window.rtunesElectron && !remoteUrl) {
    return;
  }
  const baseUrl = remoteUrl || getRpcBaseUrl();
  const es = new EventSource(appendAuthTokenParam(`${baseUrl}/events`), {
    withCredentials: true,
  });
  es.onmessage = (ev) => {
    try {
      const parsed = JSON.parse(ev.data) as { channel?: string; payload?: unknown };
      if (!parsed.channel) return;
      const set = sseListeners.get(parsed.channel);
      if (set) {
        const taggedPayload =
          parsed.payload && typeof parsed.payload === 'object' && !Array.isArray(parsed.payload)
            ? { ...(parsed.payload as Record<string, unknown>), _fromRemoteSse: true }
            : parsed.payload == null && parsed.channel === 'library:updated'
            ? { _fromRemoteSse: true }
            : parsed.payload;
        for (const fn of set) {
          fn(taggedPayload);
        }
      }
    } catch {
      // ignore malformed event
    }
  };
  es.onerror = () => {
    // EventSource automatically reconnects
  };
  sharedEventSource = es;
}

export function resetSharedEventSource(): void {
  if (sharedEventSource) {
    sharedEventSource.close();
    sharedEventSource = null;
  }
  if (sseListeners.size > 0) {
    ensureSharedEventSource();
  }
}

export function subscribeEvent<T = any>(
  channel: string,
  listener: (payload: T) => void
): () => void {
  const unsubElectron = window.rtunesElectron?.on
    ? window.rtunesElectron.on(channel, (data) => listener(data as T))
    : null;

  if (unsubElectron && (!REMOTE_BRIDGE_SSE_CHANNELS.has(channel) || !getConfiguredRemoteServerUrl())) {
    return unsubElectron;
  }

  ensureSharedEventSource();
  let set = sseListeners.get(channel);
  if (!set) {
    set = new Set();
    sseListeners.set(channel, set);
  }
  set.add(listener);

  return () => {
    unsubElectron?.();
    const currentSet = sseListeners.get(channel);
    if (currentSet) {
      currentSet.delete(listener);
      if (currentSet.size === 0) {
        sseListeners.delete(channel);
      }
    }
  };
}

export function formatDuration(seconds: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(i >= 2 ? 2 : 0)} ${units[i]}`;
}
