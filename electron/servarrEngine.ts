/**
 * @fileoverview Unified ServarrEngine for Lidarr (/api/v1), Radarr (/api/v3), and Sonarr (/api/v3).
 *
 * - Responsibility: Live *arr metadata discovery, quality/metadata profile & API schema drift validation,
 *   single-album Lidarr scoping, unmonitored album monitor-promotion, and dry-run payload inspection.
 * - Owned Tables / Config Keys:
 *   - `store.sqlite -> arr_sync_cache` (pulled *arr system/rootfolder/profile/tag caches)
 *   - `core.sqlite -> settings` (`store_config_v1` Store Configurator state; API keys remain in `SECRET_KEYS`)
 * - LogSubsystem: `INTEGRATIONS` (component: `store_arr`)
 */

import { getCoreDb, getStoreDb } from './db';
import { getSettings, AppSettings } from './settings';
import { logger } from './logger';
import { CallerContext } from './auth/callerContext';

export type ServarrServiceId = 'lidarr' | 'radarr' | 'sonarr';
export type StoreRoleKey = string;
export type ApprovalPolicy =
  | 'auto_all'
  | 'approve_to_quota'
  | 'auto_existing'
  | 'queue_all'
  | 'disabled';
export type OverQuotaBehavior =
  | 'manual_approval'
  | 'auto_queue_next_cycle'
  | 'hard_limit';
export type QuotaPeriod = 'day' | 'week' | 'month';
export type RTunesQualityTier = 'lossless_max' | 'standard_balanced' | 'compact_mobile' | 'ignore' | 'NEEDS_MAPPING';
export type SchemaDriftResolution = 'OMIT_FIELD' | 'DEFAULT_ID_1' | 'ALIAS_CUSTOM';

export interface RoleAcquisitionBinding {
  qualityProfileId: number;
  approvalPolicy: ApprovalPolicy;
  quotaUnlimited: boolean;
  quotaCount: number;
  quotaPeriod: QuotaPeriod;
  overQuotaBehavior?: OverQuotaBehavior;
}

export interface ServarrServiceConfig {
  discoveryMode: 'arr_native' | 'public_catalog';
  rootFolderPath: string;
  metadataProfileId: number;
  scopeSingleAlbum: boolean;
  autoTag: string;
  appendRoleTag?: boolean;
  profileTierMap: Record<string, RTunesQualityTier>;
  schemaDriftOverrides: Record<string, SchemaDriftResolution>;
  roleBindings: Record<string, RoleAcquisitionBinding>;
}

export interface NonServarrServiceConfig {
  enabled: boolean;
  rootFolderPath: string;
  autoStageForApproval: boolean;
}

export interface StoreVisibilityConfig {
  showMusicStore: boolean;
  showMoviesStore: boolean;
  showTvStore: boolean;
  showAudiobooksStore: boolean;
  showBooksStore: boolean;
  showRejectionReasons: boolean;
}

export interface StoreConfiguratorState {
  lidarr: ServarrServiceConfig;
  radarr: ServarrServiceConfig;
  sonarr: ServarrServiceConfig;
  musicVideos: NonServarrServiceConfig;
  audiobooks: NonServarrServiceConfig;
  books: NonServarrServiceConfig;
  visibility: StoreVisibilityConfig;
}

export interface PulledServiceMetadata {
  service: ServarrServiceId;
  pulledAt: number;
  version: string;
  rootFolders: Array<{ id: number; path: string; freeSpace?: number }>;
  qualityProfiles: Array<{ id: number; name: string }>;
  metadataProfiles: Array<{ id: number; name: string }>;
  tags: Array<{ id: number; label: string }>;
  namingPreview?: Record<string, unknown> | null;
  schemaDrift: SchemaDriftReport;
}

export interface SchemaDriftReport {
  hasDrift: boolean;
  unmappedProfiles: Array<{ id: number; name: string; suggestedTier: RTunesQualityTier }>;
  contractWarnings: Array<{
    field: string;
    message: string;
    resolution?: SchemaDriftResolution;
  }>;
}

export interface DryRunPayloadResult {
  ok: boolean;
  service: ServarrServiceId;
  roleKey: StoreRoleKey;
  method: 'POST' | 'PUT';
  endpoint: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  appliedQualityProfileId: number;
  approvalDecision: ApprovalPolicy;
  overQuotaBehavior: OverQuotaBehavior;
  quotaStatus: { allowed: boolean; used: number; limit: number | null; period: QuotaPeriod };
}

const STORE_CONFIG_KEY = 'store_config_v1';

function defaultRoleBindings(defaultQualityId = 1): Record<StoreRoleKey, RoleAcquisitionBinding> {
  return {
    label: { qualityProfileId: defaultQualityId, approvalPolicy: 'auto_all', quotaUnlimited: true, quotaCount: 0, quotaPeriod: 'week', overQuotaBehavior: 'manual_approval' },
    manager: { qualityProfileId: defaultQualityId, approvalPolicy: 'auto_all', quotaUnlimited: true, quotaCount: 0, quotaPeriod: 'week', overQuotaBehavior: 'manual_approval' },
    band: { qualityProfileId: defaultQualityId, approvalPolicy: 'approve_to_quota', quotaUnlimited: false, quotaCount: 5, quotaPeriod: 'week', overQuotaBehavior: 'manual_approval' },
    roadie: { qualityProfileId: defaultQualityId, approvalPolicy: 'disabled', quotaUnlimited: false, quotaCount: 0, quotaPeriod: 'week', overQuotaBehavior: 'hard_limit' },
  };
}

export function getDefaultStoreConfiguratorState(): StoreConfiguratorState {
  return {
    lidarr: {
      discoveryMode: 'arr_native',
      rootFolderPath: '',
      metadataProfileId: 1,
      scopeSingleAlbum: true,
      autoTag: 'rtunes',
      appendRoleTag: false,
      profileTierMap: {},
      schemaDriftOverrides: {},
      roleBindings: defaultRoleBindings(1),
    },
    radarr: {
      discoveryMode: 'arr_native',
      rootFolderPath: '',
      metadataProfileId: 1,
      scopeSingleAlbum: true,
      autoTag: 'rtunes',
      appendRoleTag: false,
      profileTierMap: {},
      schemaDriftOverrides: {},
      roleBindings: defaultRoleBindings(1),
    },
    sonarr: {
      discoveryMode: 'arr_native',
      rootFolderPath: '',
      metadataProfileId: 1,
      scopeSingleAlbum: true,
      autoTag: 'rtunes',
      appendRoleTag: false,
      profileTierMap: {},
      schemaDriftOverrides: {},
      roleBindings: defaultRoleBindings(1),
    },
    musicVideos: { enabled: true, rootFolderPath: '', autoStageForApproval: true },
    audiobooks: { enabled: true, rootFolderPath: '', autoStageForApproval: true },
    books: { enabled: true, rootFolderPath: '', autoStageForApproval: true },
    visibility: {
      showMusicStore: true,
      showMoviesStore: true,
      showTvStore: true,
      showAudiobooksStore: true,
      showBooksStore: true,
      showRejectionReasons: true,
    },
  };
}

/**
 * Loads the persisted Store Configurator state from `core.sqlite -> settings`.
 * @returns Merged `StoreConfiguratorState` with defaults.
 * @calledBy `rpcHandlers.ts` (`store:getConfig`), `servarrEngine.ts`, `storeArr.ts`, `cli.ts`
 * @calls `getCoreDb()`
 */
export function getStoreConfiguratorState(): StoreConfiguratorState {
  const defaults = getDefaultStoreConfiguratorState();
  try {
    const db = getCoreDb();
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(STORE_CONFIG_KEY) as { value: string } | undefined;
    if (!row?.value) return defaults;
    const parsed = JSON.parse(row.value) as Partial<StoreConfiguratorState>;
    return {
      lidarr: { ...defaults.lidarr, ...(parsed.lidarr || {}), roleBindings: { ...defaults.lidarr.roleBindings, ...(parsed.lidarr?.roleBindings || {}) } },
      radarr: { ...defaults.radarr, ...(parsed.radarr || {}), roleBindings: { ...defaults.radarr.roleBindings, ...(parsed.radarr?.roleBindings || {}) } },
      sonarr: { ...defaults.sonarr, ...(parsed.sonarr || {}), roleBindings: { ...defaults.sonarr.roleBindings, ...(parsed.sonarr?.roleBindings || {}) } },
      musicVideos: { ...defaults.musicVideos, ...(parsed.musicVideos || {}) },
      audiobooks: { ...defaults.audiobooks, ...(parsed.audiobooks || {}) },
      books: { ...defaults.books, ...(parsed.books || {}) },
      visibility: { ...defaults.visibility, ...(parsed.visibility || {}) },
    };
  } catch {
    return defaults;
  }
}

/**
 * Persists Store Configurator state to `core.sqlite -> settings` (never writes API keys).
 * @param patch Partial or full `StoreConfiguratorState` update.
 * @returns Updated `StoreConfiguratorState`.
 * @calledBy `rpcHandlers.ts` (`store:saveConfig`)
 * @calls `getCoreDb()`, `getStoreConfiguratorState()`, `logger.info`
 */
export function saveStoreConfiguratorState(patch: Partial<StoreConfiguratorState>): StoreConfiguratorState {
  const cur = getStoreConfiguratorState();
  const next: StoreConfiguratorState = {
    lidarr: { ...cur.lidarr, ...(patch.lidarr || {}), roleBindings: { ...cur.lidarr.roleBindings, ...(patch.lidarr?.roleBindings || {}) } },
    radarr: { ...cur.radarr, ...(patch.radarr || {}), roleBindings: { ...cur.radarr.roleBindings, ...(patch.radarr?.roleBindings || {}) } },
    sonarr: { ...cur.sonarr, ...(patch.sonarr || {}), roleBindings: { ...cur.sonarr.roleBindings, ...(patch.sonarr?.roleBindings || {}) } },
    musicVideos: { ...cur.musicVideos, ...(patch.musicVideos || {}) },
    audiobooks: { ...cur.audiobooks, ...(patch.audiobooks || {}) },
    books: { ...cur.books, ...(patch.books || {}) },
    visibility: { ...cur.visibility, ...(patch.visibility || {}) },
  };
  const db = getCoreDb();
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(STORE_CONFIG_KEY, JSON.stringify(next));
  logger.info('INTEGRATIONS', 'Saved Store Configurator state', { visibility: next.visibility }, undefined, 'store_arr');
  return next;
}

export function getServarrConnection(service: ServarrServiceId, settings: AppSettings = getSettings()): {
  baseUrl: string;
  apiKey: string;
  apiVer: 'v1' | 'v3';
} {
  if (service === 'lidarr') {
    return { baseUrl: (settings.lidarrUrl || '').trim().replace(/\/+$/, ''), apiKey: (settings.lidarrApiKey || '').trim(), apiVer: 'v1' };
  }
  if (service === 'radarr') {
    return { baseUrl: (settings.radarrUrl || '').trim().replace(/\/+$/, ''), apiKey: (settings.radarrApiKey || '').trim(), apiVer: 'v3' };
  }
  return { baseUrl: (settings.sonarrUrl || '').trim().replace(/\/+$/, ''), apiKey: (settings.sonarrApiKey || '').trim(), apiVer: 'v3' };
}

function classifyProfileTier(name: string): RTunesQualityTier {
  const lower = name.toLowerCase();
  if (/flac|lossless|24bit|remux|4k|2160p|ultra|max/.test(lower)) return 'lossless_max';
  if (/standard|1080p|320|high|balanced|any/.test(lower)) return 'standard_balanced';
  if (/mobile|compact|720p|sd|aac|128|192/.test(lower)) return 'compact_mobile';
  return 'NEEDS_MAPPING';
}

/**
 * Validates pulled *arr quality profiles and API contract fields against expected rTunes schemas.
 * @param service Target Servarr service (`lidarr` | `radarr` | `sonarr`).
 * @param pulled Pulled metadata snapshot.
 * @param savedConfig Saved service config with profile mappings and drift overrides.
 * @returns `SchemaDriftReport` detailing unmapped profiles and contract warnings.
 * @calledBy `pullServiceMetadata`, `getCachedServiceMetadata`
 */
export function validateServiceSchema(
  service: ServarrServiceId,
  pulled: Omit<PulledServiceMetadata, 'schemaDrift'>,
  savedConfig: ServarrServiceConfig
): SchemaDriftReport {
  const unmappedProfiles: SchemaDriftReport['unmappedProfiles'] = [];
  for (const qp of pulled.qualityProfiles) {
    const mapped = savedConfig.profileTierMap[String(qp.id)];
    if (!mapped || mapped === 'NEEDS_MAPPING') {
      const suggested = classifyProfileTier(qp.name);
      if (suggested === 'NEEDS_MAPPING') {
        unmappedProfiles.push({ id: qp.id, name: qp.name, suggestedTier: 'NEEDS_MAPPING' });
      }
    }
  }

  const contractWarnings: SchemaDriftReport['contractWarnings'] = [];
  if (service === 'sonarr' && pulled.version.startsWith('4.')) {
    contractWarnings.push({
      field: 'languageProfileId',
      message: 'Sonarr v4+ removed languageProfileId; engine will omit it unless overridden.',
      resolution: savedConfig.schemaDriftOverrides.languageProfileId || 'OMIT_FIELD',
    });
  }
  if (pulled.rootFolders.length === 0) {
    contractWarnings.push({
      field: 'rootFolderPath',
      message: `No root folders configured in ${service}.`,
    });
  }

  return {
    hasDrift: unmappedProfiles.length > 0 || contractWarnings.length > 0,
    unmappedProfiles,
    contractWarnings,
  };
}

/**
 * Fetches live *arr system status, root folders, quality/metadata profiles, and tags,
 * caches the snapshot in `store.sqlite -> arr_sync_cache`, and runs schema drift validation.
 * @param service Target Servarr service (`lidarr` | `radarr` | `sonarr`).
 * @returns `PulledServiceMetadata` with `schemaDrift` report.
 * @calledBy `rpcHandlers.ts` (`store:pullProfiles`), `cli.ts` (`store config pull`)
 * @calls `getServarrConnection()`, `validateServiceSchema()`, `getStoreDb()`, `logger.info`
 */
export async function pullServiceMetadata(service: ServarrServiceId): Promise<PulledServiceMetadata> {
  const { baseUrl, apiKey, apiVer } = getServarrConnection(service);
  if (!baseUrl || !apiKey) {
    throw new Error(`${service} URL and API key must be configured first.`);
  }

  const headers = { 'X-Api-Key': apiKey, Accept: 'application/json' };
  const fetchJson = async <T>(path: string, fallback: T): Promise<T> => {
    try {
      const res = await fetch(`${baseUrl}/api/${apiVer}${path}`, { headers, signal: AbortSignal.timeout(8000) });
      if (!res.ok) return fallback;
      return (await res.json()) as T;
    } catch {
      return fallback;
    }
  };

  const [statusObj, rootFolders, qualityProfiles, metadataProfiles, tags, namingPreview] = await Promise.all([
    fetchJson<{ version?: string }>('/system/status', {}),
    fetchJson<Array<{ id: number; path: string; freeSpace?: number }>>('/rootfolder', []),
    fetchJson<Array<{ id: number; name: string }>>('/qualityprofile', []),
    service === 'lidarr'
      ? fetchJson<Array<{ id: number; name: string }>>('/metadataprofile', [])
      : Promise.resolve([]),
    fetchJson<Array<{ id: number; label: string }>>('/tag', []),
    service === 'lidarr'
      ? fetchJson<Record<string, unknown> | null>('/config/naming', null)
      : Promise.resolve(null),
  ]);

  const baseData: Omit<PulledServiceMetadata, 'schemaDrift'> = {
    service,
    pulledAt: Date.now(),
    version: String(statusObj?.version || 'unknown'),
    rootFolders: Array.isArray(rootFolders) ? rootFolders : [],
    qualityProfiles: Array.isArray(qualityProfiles) ? qualityProfiles : [],
    metadataProfiles: Array.isArray(metadataProfiles) ? metadataProfiles : [],
    tags: Array.isArray(tags) ? tags : [],
    namingPreview,
  };

  const cfg = getStoreConfiguratorState()[service];
  const schemaDrift = validateServiceSchema(service, baseData, cfg);
  const full: PulledServiceMetadata = { ...baseData, schemaDrift };

  const storeDb = getStoreDb();
  storeDb
    .prepare(
      `INSERT INTO arr_sync_cache (cache_key, service, payload_json, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`
    )
    .run(`servarr_meta_${service}`, service, JSON.stringify(full), full.pulledAt);

  logger.info(
    'INTEGRATIONS',
    `Pulled ${service} metadata (${full.qualityProfiles.length} quality profiles, ${full.rootFolders.length} root folders)`,
    { service, version: full.version, hasDrift: schemaDrift.hasDrift },
    undefined,
    'store_arr'
  );
  return full;
}

/**
 * Reads cached *arr metadata from `store.sqlite -> arr_sync_cache` without network I/O.
 * @param service Target Servarr service.
 * @returns Cached `PulledServiceMetadata` or `null` if not pulled yet.
 * @calledBy `rpcHandlers.ts` (`store:getConfig`), `cli.ts` (`store config status`)
 */
export function getCachedServiceMetadata(service: ServarrServiceId): PulledServiceMetadata | null {
  try {
    const storeDb = getStoreDb();
    const row = storeDb
      .prepare('SELECT payload_json FROM arr_sync_cache WHERE cache_key = ?')
      .get(`servarr_meta_${service}`) as { payload_json: string } | undefined;
    if (!row?.payload_json) return null;
    const parsed = JSON.parse(row.payload_json) as PulledServiceMetadata;
    const cfg = getStoreConfiguratorState()[service];
    return { ...parsed, schemaDrift: validateServiceSchema(service, parsed, cfg) };
  } catch {
    return null;
  }
}

/**
 * Resolves the caller's matching StoreRoleKey from dynamic `roleBindings`, matching assigned roles
 * first and falling back by RBAC permission flags rather than hardcoded role names.
 * @param caller Active `CallerContext`.
 * @param roleBindings Optional `roleBindings` map from `ServarrServiceConfig`.
 * @returns Matching role binding key (or `'band'`/`'roadie'` fallback).
 * @calledBy `storeArr.ts` (`requestStoreItem`), `servarrEngine.ts` (`buildOutboundPayload`)
 */
export function resolveCallerStoreRoleKey(
  caller: CallerContext,
  roleBindings?: Record<string, RoleAcquisitionBinding>
): StoreRoleKey {
  if (roleBindings) {
    for (const roleName of caller.roles) {
      const key = roleName.trim().toLowerCase();
      if (key && roleBindings[key]) return key;
    }
  }
  if (caller.isSuperAdmin || caller.permissions.manageStoreConfig >= 1) return 'label';
  if (caller.permissions.approveStore >= 1) return 'manager';
  if (caller.permissions.storeRequest >= 1) return 'band';
  return 'roadie';
}

/**
 * Resolves or creates *arr tag IDs via `GET /api/{ver}/tag` and `POST /api/{ver}/tag`.
 * @param service Target Servarr service (`lidarr` | `radarr` | `sonarr`).
 * @param tagLabels List of tag labels (e.g. `['rtunes', 'rtunes-band']`).
 * @returns Array of numeric tag IDs created/matched in the *arr instance.
 * @calledBy `storeArr.ts` (`dispatchStoreRequestExternal`)
 * @calls `getServarrConnection()`
 */
export async function resolveOrCreateServarrTagIds(
  service: ServarrServiceId,
  tagLabels: string[]
): Promise<number[]> {
  const { baseUrl, apiKey, apiVer } = getServarrConnection(service);
  if (!baseUrl || !apiKey) return [];
  const cleaned = Array.from(
    new Set(tagLabels.map((t) => t.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '')).filter(Boolean))
  );
  if (cleaned.length === 0) return [];

  const headers = { 'X-Api-Key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' };
  try {
    const res = await fetch(`${baseUrl}/api/${apiVer}/tag`, { headers, signal: AbortSignal.timeout(5000) });
    const existing = res.ok ? ((await res.json()) as Array<{ id: number; label: string }>) : [];
    const byLabel = new Map<string, number>();
    for (const t of Array.isArray(existing) ? existing : []) {
      if (t.label) byLabel.set(t.label.toLowerCase(), Number(t.id));
    }
    const ids: number[] = [];
    for (const label of cleaned) {
      let id = byLabel.get(label);
      if (!id) {
        const createRes = await fetch(`${baseUrl}/api/${apiVer}/tag`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ label }),
          signal: AbortSignal.timeout(5000),
        });
        if (createRes.ok) {
          const created = (await createRes.json()) as { id?: number };
          if (created?.id) id = Number(created.id);
        }
      }
      if (id) ids.push(id);
    }
    return ids;
  } catch {
    return [];
  }
}

/**
 * Evaluates a user's non-dismissed Store request quota within the configured day/week/month window.
 * @param userId User ID (null for standalone local-owner, which is always unlimited).
 * @param binding Role's `RoleAcquisitionBinding`.
 * @returns Quota status `{ allowed, used, limit, period }`.
 * @calledBy `buildOutboundPayload`, `storeArr.ts` (`requestStoreItem`)
 */
export function checkUserStoreQuota(
  userId: number | null,
  binding: RoleAcquisitionBinding
): { allowed: boolean; used: number; limit: number | null; period: QuotaPeriod } {
  if (userId === null || binding.quotaUnlimited) {
    return { allowed: true, used: 0, limit: null, period: binding.quotaPeriod };
  }
  if (binding.approvalPolicy === 'disabled' || binding.quotaCount <= 0) {
    return { allowed: false, used: 0, limit: binding.quotaCount, period: binding.quotaPeriod };
  }
  const windowSql =
    binding.quotaPeriod === 'day'
      ? '-1 days'
      : binding.quotaPeriod === 'month'
      ? '-30 days'
      : '-7 days';
  const storeDb = getStoreDb();
  const row = storeDb
    .prepare(
      `SELECT COUNT(*) as c FROM store_requests
       WHERE requested_by_user_id = ?
         AND COALESCE(dismissed_by_requester, 0) = 0
         AND COALESCE(status, '') != 'deferred_quota'
         AND datetime(created_at) >= datetime('now', ?)`
    )
    .get(userId, windowSql) as { c: number } | undefined;
  const used = Number(row?.c || 0);
  return {
    allowed: used < binding.quotaCount,
    used,
    limit: binding.quotaCount,
    period: binding.quotaPeriod,
  };
}

/**
 * Builds the exact redacted outbound *arr payload for a given service, role, and foreignId
 * without issuing any network write.
 * @param service Target Servarr service.
 * @param roleKey Simulated or caller role key.
 * @param foreignId Foreign album/tmdb/tvdb ID.
 * @param callerUserId Optional user ID for quota calculation.
 * @returns `DryRunPayloadResult` with redacted `X-Api-Key: <REDACTED>`.
 * @calledBy `rpcHandlers.ts` (`store:dryRun`), `cli.ts` (`store dry-run`)
 */
export function buildOutboundPayload(
  service: ServarrServiceId,
  roleKey: StoreRoleKey,
  foreignId: string,
  callerUserId: number | null = null
): DryRunPayloadResult {
  const { baseUrl, apiVer } = getServarrConnection(service);
  const cfg = getStoreConfiguratorState()[service];
  const cached = getCachedServiceMetadata(service);
  const binding = cfg.roleBindings[roleKey] || cfg.roleBindings.band;
  const rootFolderPath = cfg.rootFolderPath || cached?.rootFolders[0]?.path || (service === 'lidarr' ? '/music' : service === 'radarr' ? '/movies' : '/tv');
  const qualityProfileId = binding.qualityProfileId || cached?.qualityProfiles[0]?.id || 1;
  const quotaStatus = checkUserStoreQuota(callerUserId, binding);
  const tagLabels = [
    cfg.autoTag || 'rtunes',
    ...(cfg.appendRoleTag ? [`${cfg.autoTag || 'rtunes'}-${roleKey}`] : []),
  ].filter(Boolean);

  let endpoint = `${baseUrl || `http://${service}.local`}/api/${apiVer}`;
  let body: Record<string, unknown> = {};

  if (service === 'lidarr') {
    endpoint += '/album';
    body = {
      foreignAlbumId: foreignId,
      monitored: true,
      addOptions: cfg.scopeSingleAlbum
        ? { monitor: 'none', albumsToMonitor: [foreignId], searchForMissingAlbums: true }
        : { searchForNewAlbum: true },
      artist: {
        qualityProfileId,
        metadataProfileId: cfg.metadataProfileId || 1,
        rootFolderPath,
        monitored: true,
        tags: tagLabels,
      },
    };
  } else if (service === 'radarr') {
    endpoint += '/movie';
    body = {
      tmdbId: Number(foreignId) || foreignId,
      qualityProfileId,
      rootFolderPath,
      monitored: true,
      tags: tagLabels,
      addOptions: { searchForMovie: true },
    };
  } else {
    endpoint += '/series';
    const omitLang = cfg.schemaDriftOverrides.languageProfileId !== 'DEFAULT_ID_1';
    body = {
      tvdbId: Number(foreignId) || foreignId,
      qualityProfileId,
      ...(omitLang ? {} : { languageProfileId: 1 }),
      rootFolderPath,
      monitored: true,
      seasonFolder: true,
      tags: tagLabels,
      addOptions: { searchForMissingEpisodes: true },
    };
  }

  return {
    ok: true,
    service,
    roleKey,
    method: 'POST',
    endpoint,
    headers: { 'X-Api-Key': '<REDACTED>', 'Content-Type': 'application/json' },
    body,
    appliedQualityProfileId: qualityProfileId,
    approvalDecision: binding.approvalPolicy,
    overQuotaBehavior: binding.overQuotaBehavior || 'hard_limit',
    quotaStatus,
  };
}
