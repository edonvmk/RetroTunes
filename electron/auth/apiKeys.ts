import crypto from 'crypto';
import { getUsersDb } from '../db';
import { buildCallerContextForUser } from './rbac';
import {
  CallerContext,
  ForbiddenError,
  RolePermissions,
  UnauthorizedError,
} from './callerContext';

export type ApiKeyScope =
  | 'music:read'
  | 'music:stream'
  | 'music:scrobble'
  | 'opensubsonic'
  | 'playlists:write';

export const ALL_API_KEY_SCOPES: ApiKeyScope[] = [
  'music:read',
  'music:stream',
  'music:scrobble',
  'opensubsonic',
  'playlists:write',
];

export const DEFAULT_API_KEY_SCOPES: ApiKeyScope[] = [
  'music:read',
  'music:stream',
  'music:scrobble',
  'opensubsonic',
];

export const ROADIE_ALLOWED_SCOPES: ApiKeyScope[] = [
  'music:read',
  'music:stream',
  'music:scrobble',
  'opensubsonic',
];

export interface UserApiKeyRecord {
  id: string;
  userId: number;
  label: string;
  keyPrefix: string;
  scopes: ApiKeyScope[];
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

export interface ApiKeyAuthResult {
  caller: CallerContext;
  keyId: string;
  scopes: ApiKeyScope[];
}

const API_KEY_PREFIX = 'rtk_live_';
const LAST_USED_THROTTLE_MS = 60_000;

export function hashApiKey(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function parseScopesJson(raw: string | null | undefined): ApiKeyScope[] {
  if (!raw) return [...DEFAULT_API_KEY_SCOPES];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_API_KEY_SCOPES];
    const valid = parsed.filter((s): s is ApiKeyScope =>
      ALL_API_KEY_SCOPES.includes(s as ApiKeyScope)
    );
    return valid.length > 0 ? Array.from(new Set(valid)) : [...DEFAULT_API_KEY_SCOPES];
  } catch {
    return [...DEFAULT_API_KEY_SCOPES];
  }
}

/**
 * Filters requested API key scopes against the caller's live permissions.
 * @param requested Requested scopes array from client.
 * @param caller Resolved CallerContext for the token owner.
 * @returns Sanitized subset of allowed scopes.
 * @calledBy `rpcHandlers.ts` (`apikeys:createMine`)
 */
export function sanitizeRequestedScopes(
  requested: string[] | undefined,
  caller: CallerContext
): ApiKeyScope[] {
  const isReadOnlyRole =
    !caller.isSuperAdmin &&
    caller.permissions.manageApiKeys < 1 &&
    caller.permissions.storeRequest < 1 &&
    caller.permissions.mediaUpload < 1 &&
    caller.permissions.playlists < 1;
  const allowedPool = isReadOnlyRole ? ROADIE_ALLOWED_SCOPES : ALL_API_KEY_SCOPES;
  const source =
    Array.isArray(requested) && requested.length > 0
      ? requested
      : DEFAULT_API_KEY_SCOPES;
  const filtered = source.filter((s): s is ApiKeyScope =>
    allowedPool.includes(s as ApiKeyScope)
  );
  // Also strip playlists:write if caller's role lacks playlists >= 1
  const roleChecked = filtered.filter((s) =>
    s === 'playlists:write' ? caller.permissions.playlists >= 1 : true
  );
  return roleChecked.length > 0
    ? Array.from(new Set(roleChecked))
    : ['music:read', 'music:stream', 'opensubsonic'];
}

/**
 * Mints a scoped personal/app API key (`rtk_live_<64-hex>`), storing only its
 * SHA-256 hash and a 10-character display prefix. The plaintext token is returned once.
 */
export function mintUserApiKey(input: {
  userId: number;
  label: string;
  scopes?: ApiKeyScope[];
}): { key: UserApiKeyRecord; plaintextToken: string } {
  const db = getUsersDb();
  const label = String(input.label || '').trim().slice(0, 80);
  if (!label) {
    throw new Error('API key label is required.');
  }
  const scopes: ApiKeyScope[] =
    Array.isArray(input.scopes) && input.scopes.length > 0
      ? Array.from(
          new Set(
            input.scopes.filter((s): s is ApiKeyScope =>
              ALL_API_KEY_SCOPES.includes(s)
            )
          )
        )
      : [...DEFAULT_API_KEY_SCOPES];

  const id = crypto.randomUUID();
  const plaintextToken = `${API_KEY_PREFIX}${crypto.randomBytes(32).toString('hex')}`;
  const keyPrefix = plaintextToken.slice(0, 10);
  const keyHash = hashApiKey(plaintextToken);
  const createdAt = Date.now();

  db.prepare(
    `INSERT INTO user_api_keys
       (id, user_id, label, key_prefix, key_hash, scopes_json, created_at, last_used_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)`
  ).run(id, input.userId, label, keyPrefix, keyHash, JSON.stringify(scopes), createdAt);

  return {
    key: {
      id,
      userId: input.userId,
      label,
      keyPrefix,
      scopes,
      createdAt,
      lastUsedAt: null,
      revokedAt: null,
    },
    plaintextToken,
  };
}

function intersectPermissionsWithScopes(
  basePerms: RolePermissions,
  scopes: ApiKeyScope[]
): RolePermissions {
  const canReadMusic =
    scopes.includes('music:read') || scopes.includes('opensubsonic');
  const canWritePlaylists = scopes.includes('playlists:write');

  return {
    ...basePerms,
    libMusic: canReadMusic ? basePerms.libMusic : 0,
    playlists: canWritePlaylists ? basePerms.playlists : 0,
    // App API keys never grant server/UAC/admin privileges
    approveUploads: 0,
    approveStore: 0,
    rescanLibrary: 0,
    rebuildDb: 0,
    manageApiKeys: 0,
    manageServerSettings: 0,
    viewServerLogs: 0,
    viewRemoteRbac: 0,
    manageUac: 0,
  };
}

/**
 * Validates an incoming `rtk_live_...` API key, resolves the owning user's live
 * RBAC permissions, and intersects them with the key's granted scopes.
 */
export function authenticateApiKey(rawToken: string): ApiKeyAuthResult | null {
  const token = String(rawToken || '').trim();
  if (!token || !token.startsWith(API_KEY_PREFIX)) return null;

  const db = getUsersDb();
  const keyHash = hashApiKey(token);
  const row = db
    .prepare(
      `SELECT id, user_id, scopes_json, last_used_at
       FROM user_api_keys
       WHERE key_hash = ? AND revoked_at IS NULL`
    )
    .get(keyHash) as
    | { id: string; user_id: number; scopes_json: string; last_used_at: number | null }
    | undefined;

  if (!row) return null;

  const baseCaller = buildCallerContextForUser(Number(row.user_id), 'local');
  if (!baseCaller) return null;

  const now = Date.now();
  if (!row.last_used_at || now - row.last_used_at >= LAST_USED_THROTTLE_MS) {
    try {
      db.prepare('UPDATE user_api_keys SET last_used_at = ? WHERE id = ?').run(
        now,
        row.id
      );
    } catch {
      // Non-fatal telemetry update
    }
  }

  const scopes = parseScopesJson(row.scopes_json);
  const intersectedPermissions = intersectPermissionsWithScopes(
    baseCaller.permissions,
    scopes
  );

  const caller: CallerContext = {
    ...baseCaller,
    isSuperAdmin: false,
    isRemoteSession: true,
    permissions: intersectedPermissions,
  };

  return {
    caller,
    keyId: row.id,
    scopes,
  };
}

export function listUserApiKeys(userId: number): UserApiKeyRecord[] {
  const db = getUsersDb();
  const rows = db
    .prepare(
      `SELECT id, user_id, label, key_prefix, scopes_json, created_at, last_used_at, revoked_at
       FROM user_api_keys
       WHERE user_id = ?
       ORDER BY created_at DESC`
    )
    .all(userId) as Array<{
    id: string;
    user_id: number;
    label: string;
    key_prefix: string;
    scopes_json: string;
    created_at: number;
    last_used_at: number | null;
    revoked_at: number | null;
  }>;

  return rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    label: r.label,
    keyPrefix: r.key_prefix,
    scopes: parseScopesJson(r.scopes_json),
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
    revokedAt: r.revoked_at,
  }));
}

export function revokeUserApiKey(
  keyId: string,
  actor: CallerContext
): { ok: true; id: string } {
  const db = getUsersDb();
  const existing = db
    .prepare('SELECT id, user_id, revoked_at FROM user_api_keys WHERE id = ?')
    .get(String(keyId || '').trim()) as
    | { id: string; user_id: number; revoked_at: number | null }
    | undefined;

  if (!existing) {
    throw new Error('API key not found.');
  }
  const canManageAll = actor.isSuperAdmin || actor.permissions.manageUac >= 1;
  if (actor.userId === null && !canManageAll) {
    throw new UnauthorizedError('Authentication required to revoke API keys.');
  }
  if (!canManageAll && existing.user_id !== actor.userId) {
    throw new ForbiddenError('You can only revoke your own API keys.');
  }

  if (!existing.revoked_at) {
    db.prepare('UPDATE user_api_keys SET revoked_at = ? WHERE id = ?').run(
      Date.now(),
      existing.id
    );
  }
  return { ok: true, id: existing.id };
}
