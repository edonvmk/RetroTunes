import {
  CheckCircle2,
  Database,
  Film,
  HardDrive,
  Sparkles,
  Upload,
} from 'lucide-react';
import {
  PendingUploadRow,
  RolePermissions,
  UserRecord,
} from '../../types';

export type UacViewSelection =
  | { kind: 'uac_role'; roleId: number }
  | { kind: 'uac_all_users' }
  | { kind: 'uac_approvals' };

export type UacExternalModalTrigger = {
  kind: 'new_user' | 'new_role' | 'reset_code' | 'inspect_user';
  userId?: number;
  nonce: number;
};

export type PermissionKey = keyof RolePermissions;
export type CategoryId = 'libraries' | 'discovery' | 'devices_cache' | 'ingest_store' | 'approvals' | 'admin';

export interface PermissionFieldDef {
  key: PermissionKey;
  category: CategoryId;
  label: string;
  description: string;
  kind: 'levels' | 'number';
  options?: { value: number; label: string }[];
  unit?: string;
}

export interface PolicyCardDef {
  id: CategoryId;
  title: string;
  subtitle: string;
  accentGradient: string;
  icon: 'libraries' | 'discovery' | 'cache' | 'ingest' | 'approvals' | 'admin';
}

export const POLICY_CARDS: PolicyCardDef[] = [
  {
    id: 'libraries',
    title: 'Media Libraries',
    subtitle: 'Access & metadata editing per library',
    accentGradient: 'linear-gradient(135deg, #27539c 0%, #4d88e5 100%)',
    icon: 'libraries',
  },
  {
    id: 'discovery',
    title: 'Music Discovery & AI',
    subtitle: 'eGenius Mixes & Genre Map tuning',
    accentGradient: 'linear-gradient(135deg, #4f3b8c 0%, #8367d6 100%)',
    icon: 'discovery',
  },
  {
    id: 'devices_cache',
    title: 'Devices & Local Cache',
    subtitle: 'ePod sync & SSD pre-cache quotas',
    accentGradient: 'linear-gradient(135deg, #1b6978 0%, #3aa3b6 100%)',
    icon: 'cache',
  },
  {
    id: 'ingest_store',
    title: 'Uploads, Store & Playlists',
    subtitle: 'Smart Upload, *arr requests & shared lists',
    accentGradient: 'linear-gradient(135deg, #8b4a1f 0%, #cc7b37 100%)',
    icon: 'ingest',
  },
  {
    id: 'approvals',
    title: 'Approvals & Moderation',
    subtitle: 'Review staged uploads & *arr queue items',
    accentGradient: 'linear-gradient(135deg, #1c6b42 0%, #37a46b 100%)',
    icon: 'approvals',
  },
  {
    id: 'admin',
    title: 'Server Administration',
    subtitle: 'Library indexing, keys, logs & UAC',
    accentGradient: 'linear-gradient(135deg, #4b5563 0%, #7c8798 100%)',
    icon: 'admin',
  },
];

export const LIB_OPTIONS = [
  { value: 0, label: 'Hidden' },
  { value: 1, label: 'Read-Only' },
  { value: 2, label: 'Full Edit' },
];

export const SWITCH_OPTIONS = [
  { value: 0, label: 'Disabled' },
  { value: 1, label: 'Enabled' },
];

export const PERMISSION_FIELDS: PermissionFieldDef[] = [
  { key: 'libMusic', category: 'libraries', label: 'Music Library', description: 'Playback, Browse, and Track Metadata Hydration', kind: 'levels', options: LIB_OPTIONS },
  { key: 'libMovies', category: 'libraries', label: 'Movies', description: 'Movie Streaming & Artwork/Metadata Editing', kind: 'levels', options: LIB_OPTIONS },
  { key: 'libTvShows', category: 'libraries', label: 'TV Shows', description: 'Series/Episode Playback & Artwork Updates', kind: 'levels', options: LIB_OPTIONS },
  { key: 'libMusicVideos', category: 'libraries', label: 'Music Videos', description: 'Music Video Access & Tag Edits', kind: 'levels', options: LIB_OPTIONS },
  { key: 'libBooks', category: 'libraries', label: 'Books', description: 'PDF/EPUB Library Reading & Metadata', kind: 'levels', options: LIB_OPTIONS },
  { key: 'libAudiobooks', category: 'libraries', label: 'Audiobooks', description: 'Audiobook Progress Sync & Management', kind: 'levels', options: LIB_OPTIONS },
  { key: 'libPhotos', category: 'libraries', label: 'Photos', description: 'Photo Gallery Browsing & Indexing', kind: 'levels', options: LIB_OPTIONS },

  {
    key: 'featEgenius',
    category: 'discovery',
    label: 'eGenius Mixes',
    description: 'AI & Affinity-Powered Smart Mix Generation',
    kind: 'levels',
    options: [
      { value: 0, label: 'Hidden' },
      { value: 1, label: 'Generate Temporary' },
      { value: 2, label: 'Save & Refresh' },
    ],
  },
  {
    key: 'featGenreMap',
    category: 'discovery',
    label: 'Genre Map Matrix',
    description: 'Subgenre Adjacency Heatmap & Scene Tester',
    kind: 'levels',
    options: [
      { value: 0, label: 'Hidden' },
      { value: 1, label: 'View Only' },
      { value: 2, label: 'Edit & Rebuild' },
    ],
  },

  { key: 'featDevicesSync', category: 'devices_cache', label: 'Portable Devices (ePod / MTP)', description: 'Show Devices in sidebar and allow USB sync', kind: 'levels', options: SWITCH_OPTIONS },
  {
    key: 'localCacheTier',
    category: 'devices_cache',
    label: 'Local Pre-Cache Tier',
    description: 'Pin tracks/videos locally for offline desktop playback',
    kind: 'levels',
    options: [
      { value: 0, label: 'Stream Only' },
      { value: 1, label: 'Capped Quota' },
      { value: 2, label: 'Unlimited' },
    ],
  },
  {
    key: 'localCacheLimitMb',
    category: 'devices_cache',
    label: 'Quota Limit (MB)',
    description: 'Maximum local cache allowance when Capped Quota is active',
    kind: 'number',
    unit: 'MB',
  },

  {
    key: 'mediaUpload',
    category: 'ingest_store',
    label: 'Smart Media Upload',
    description: 'Upload Wizard access & immediate import vs Label review',
    kind: 'levels',
    options: [
      { value: 0, label: 'Disabled' },
      { value: 1, label: 'Approval Queue' },
      { value: 2, label: 'Direct Import' },
    ],
  },
  {
    key: 'storeRequest',
    category: 'ingest_store',
    label: 'rTunes Store (*arr)',
    description: 'Browse Top Charts and request via Lidarr/Radarr/Sonarr/Audiobookshelf/Chaptarr',
    kind: 'levels',
    options: [
      { value: 0, label: 'Hidden' },
      { value: 1, label: 'Approval Queue' },
      { value: 2, label: 'Direct Request' },
    ],
  },
  {
    key: 'playlists',
    category: 'ingest_store',
    label: 'Playlists',
    description: 'Create personal playlists or collaborate on shared server lists',
    kind: 'levels',
    options: [
      { value: 0, label: 'Read-Only' },
      { value: 1, label: 'Personal' },
      { value: 2, label: 'Shared & Full' },
    ],
  },

  { key: 'approveUploads', category: 'approvals', label: 'Approve Media Uploads', description: 'Inspect, commit, or reject staged Smart Uploads', kind: 'levels', options: SWITCH_OPTIONS },
  { key: 'approveStore', category: 'approvals', label: 'Approve Store Requests', description: 'Approve or reject queued Lidarr/Radarr/Sonarr/Chaptarr/Audiobookshelf requests', kind: 'levels', options: SWITCH_OPTIONS },

  { key: 'rescanLibrary', category: 'admin', label: 'Rescan Media Library', description: 'Trigger incremental background indexer scans', kind: 'levels', options: SWITCH_OPTIONS },
  { key: 'rebuildDb', category: 'admin', label: 'Rebuild Database', description: 'Reconstruct FTS5 & domain library indexes', kind: 'levels', options: SWITCH_OPTIONS },
  { key: 'manageApiKeys', category: 'admin', label: 'Manage API Keys & *arr', description: 'View/edit Store & Third-Party API keys tab', kind: 'levels', options: SWITCH_OPTIONS },
  { key: 'manageServerSettings', category: 'admin', label: 'Manage Server & Host Settings', description: 'Configure host media paths, NFS/SMB shares, transcoder scratch disk, binaries, and sonic analysis', kind: 'levels', options: SWITCH_OPTIONS },
  { key: 'manageStoreConfig', category: 'admin', label: 'Configure rTunes Store', description: 'Configure *arr downloaders, quality profiles, quotas, and Store visibility', kind: 'levels', options: SWITCH_OPTIONS },
  { key: 'viewServerLogs', category: 'admin', label: 'View Server Diagnostics', description: 'Open Diagnostics logs viewer and JSON export', kind: 'levels', options: SWITCH_OPTIONS },
  { key: 'viewRemoteRbac', category: 'admin', label: 'View RBAC in Remote Sessions', description: 'View Access Control roles & users when connected remotely (default: Label only)', kind: 'levels', options: SWITCH_OPTIONS },
  { key: 'manageUac', category: 'admin', label: 'Manage Access Control (UAC)', description: 'Full Access Control admin (Users, Roles, Auth Gate)', kind: 'levels', options: SWITCH_OPTIONS },
];

export type AllUserColKey = 'username' | 'displayName' | 'roles' | 'status' | 'authSource' | 'email' | 'listenbrainz' | 'lastSeen';

export const ALL_USER_COLUMNS: { key: AllUserColKey; label: string; width: number }[] = [
  { key: 'username', label: 'Username', width: 130 },
  { key: 'displayName', label: 'Display Name', width: 155 },
  { key: 'roles', label: 'Assigned Roles', width: 210 },
  { key: 'status', label: 'Status', width: 92 },
  { key: 'authSource', label: 'Auth Source', width: 105 },
  { key: 'email', label: 'Email', width: 170 },
  { key: 'listenbrainz', label: 'ListenBrainz', width: 120 },
  { key: 'lastSeen', label: 'Last Seen', width: 135 },
];

export function renderCardIcon(icon: PolicyCardDef['icon']) {
  switch (icon) {
    case 'libraries':
      return <Film size={30} color="#ffffff" />;
    case 'discovery':
      return <Sparkles size={30} color="#ffffff" />;
    case 'cache':
      return <HardDrive size={30} color="#ffffff" />;
    case 'ingest':
      return <Upload size={30} color="#ffffff" />;
    case 'approvals':
      return <CheckCircle2 size={30} color="#ffffff" />;
    case 'admin':
      return <Database size={30} color="#ffffff" />;
  }
}

export function summarizeCardPermissions(cardId: CategoryId, perms: RolePermissions): string[] {
  const fields = PERMISSION_FIELDS.filter((f) => f.category === cardId);
  return fields.slice(0, 4).map((f) => {
    const val = perms[f.key];
    if (f.kind === 'number') {
      return `${f.label}: ${perms.localCacheTier === 1 ? `${val} MB` : perms.localCacheTier === 2 ? 'Unlimited' : 'N/A'}`;
    }
    const opt = f.options?.find((o) => o.value === Number(val));
    return `${f.label}: ${opt?.label || String(val)}`;
  });
}

export function describePermissionOrigin(
  key: PermissionKey,
  user: UserRecord
): { label: string; isOverride: boolean; effectiveVal: number } {
  const effectiveVal = Number(user.effectivePermissions[key] ?? 0);
  if (user.roles.some((r) => r.isSuperAdmin)) {
    return { label: 'Label (Super Admin)', isOverride: false, effectiveVal };
  }
  const hasOverride = user.overrides && user.overrides[key] !== undefined;
  const maxRoleVal = user.roles.reduce(
    (max, r) => Math.max(max, Number(r.permissions[key] ?? 0)),
    0
  );
  if (hasOverride && Number(user.overrides?.[key]) >= maxRoleVal) {
    return { label: 'Direct Override', isOverride: true, effectiveVal };
  }
  const winningRoles = user.roles.filter((r) => Number(r.permissions[key] ?? 0) === effectiveVal);
  if (winningRoles.length > 0) {
    return {
      label: `Role: ${winningRoles.map((r) => r.name).join(' + ')}`,
      isOverride: Boolean(hasOverride),
      effectiveVal,
    };
  }
  return { label: 'Default Baseline', isOverride: Boolean(hasOverride), effectiveVal };
}

export function parseStagedFiles(row: PendingUploadRow): {
  formattedPaths: string[];
  matchTitle: string;
  targetRootDir: string;
} {
  try {
    const parsed = JSON.parse(row.staged_payload_json || '{}') as {
      plan?: { targetRootDir?: string; items?: { formattedRelativePath?: string; destinationPath?: string }[] };
      match?: { title?: string; subtitle?: string };
    };
    const items = parsed?.plan?.items || [];
    return {
      formattedPaths: items.map((it) => it.formattedRelativePath || it.destinationPath || ''),
      matchTitle: parsed?.match?.title || row.title,
      targetRootDir: parsed?.plan?.targetRootDir || row.destination_path,
    };
  } catch {
    return { formattedPaths: [], matchTitle: row.title, targetRootDir: row.destination_path };
  }
}
