import {
  initDatabase,
  getStoreDb,
  getUsersDb,
  getDatabaseDiagnostics,
  getDomainDatabaseHealth,
  getPendingApprovalTotal,
} from '../db';
import {
  getSettings,
  resolveAppMode,
  resolveEffectiveRemoteServerUrl,
  resolveEffectiveRemoteServerToken,
} from '../settings';
import { ensureRbacSeeded } from '../auth/rbac';
import { detectHardwareEncoder, getTranscoderBinaryStatus } from '../transcoder/binaryManager';
import { readPlaybackSettings } from './playback';
import { buildCpuDiagnostics, out } from './shared';

/**
 * Report runtime mode, CPU quota diagnostics, playback controls, 5-DB health, UAC, and transcoder status.
 * @calledBy electron/cli/index.ts (main)
 * @calls initDatabase, ensureRbacSeeded, getSettings, resolveAppMode, buildCpuDiagnostics, readPlaybackSettings
 */
export async function cmdStatus(asJson: boolean) {
  initDatabase();
  ensureRbacSeeded();
  const settings = getSettings();
  const cpu = buildCpuDiagnostics(settings.sonicWorkerCount);
  const playback = readPlaybackSettings(settings);
  const runtime = resolveAppMode(settings.appMode);
  const domainDbs = getDomainDatabaseHealth();
  const dbDiag = getDatabaseDiagnostics();
  const usersDb = getUsersDb();
  const storeDb = getStoreDb();

  const totalUsers = Number(
    (usersDb.prepare('SELECT COUNT(*) AS c FROM users').get() as { c?: number })?.c || 0
  );
  const activeUsers = Number(
    (usersDb.prepare("SELECT COUNT(*) AS c FROM users WHERE status = 'active'").get() as { c?: number })?.c || 0
  );
  const suspendedUsers = totalUsers - activeUsers;
  const activeSessions = Number(
    (usersDb.prepare('SELECT COUNT(*) AS c FROM sessions WHERE expires_at > ?').get(Date.now()) as { c?: number })?.c || 0
  );

  const pendingUploads = Number(
    (storeDb.prepare("SELECT COUNT(*) AS c FROM upload_history WHERE approval_status = 'pending'").get() as { c?: number })?.c || 0
  );
  const pendingStoreRequests = Number(
    (storeDb.prepare("SELECT COUNT(*) AS c FROM store_requests WHERE approval_status = 'pending'").get() as { c?: number })?.c || 0
  );

  const transcoderStatus = await getTranscoderBinaryStatus();
  const hwEncoder = transcoderStatus.ffmpeg.path
    ? detectHardwareEncoder(transcoderStatus.ffmpeg.path, settings.hardwareAccelMode)
    : 'libx264';

  const remoteServerUrl = resolveEffectiveRemoteServerUrl();
  const hasRemoteServerToken = Boolean(resolveEffectiveRemoteServerToken());

  const payload = {
    ok: domainDbs.every((d) => d.ok),
    appMode: runtime.appMode,
    isModeLocked: runtime.isModeLocked,
    lockReason: runtime.lockReason,
    isDocker: runtime.isDocker,
    isHeadless: runtime.isHeadless,
    isServerRole: runtime.isServerRole,
    webUiEnabled: runtime.webUiEnabled,
    clientSource: settings.clientSource,
    dockerServerUrl: remoteServerUrl,
    hasRemoteServerToken,
    cpu,
    playback,
    auth: {
      authGateEnabled: Boolean(settings.authGateEnabled),
      authMode: settings.authMode,
      allowGuestRoadie: Boolean(settings.allowGuestRoadie),
      totalUsers,
      activeUsers,
      suspendedUsers,
      activeSessions,
    },
    pendingApprovals: {
      total: getPendingApprovalTotal(),
      uploads: pendingUploads,
      storeRequests: pendingStoreRequests,
    },
    databases: domainDbs,
    libraryCounts: {
      tracks: dbDiag.tracksCount,
      videos: dbDiag.videosCount,
      playlists: dbDiag.playlistsCount,
      devices: dbDiag.devicesCount,
    },
    transcoder: {
      ...transcoderStatus,
      hardwareAccelMode: settings.hardwareAccelMode,
      activeHardwareEncoder: hwEncoder,
    },
  };

  if (asJson) {
    out(payload, true);
  } else {
    console.log('=== RetroTunes (rTunes) Status ===');
    console.log(`App Mode        : ${payload.appMode} (locked=${payload.isModeLocked}, reason=${payload.lockReason || 'none'})`);
    console.log(
      `CPU Cores       : ${payload.cpu.availableCores} available / ${payload.cpu.hostCores} host (source=${payload.cpu.source}, sonicWorkers=${payload.cpu.effectiveSonicWorkers}/${payload.cpu.maxSonicWorkers})`
    );
    console.log(`Playback        : shuffle=${payload.playback.shuffleEnabled ? 'on' : 'off'} repeat=${payload.playback.repeatMode}`);
    console.log(`Remote Server   : ${payload.dockerServerUrl || '(none)'} [token=${payload.hasRemoteServerToken ? 'SET' : 'NONE'}]`);
    console.log(`Auth Gate       : enabled=${payload.auth.authGateEnabled} mode=${payload.auth.authMode} guestRoadie=${payload.auth.allowGuestRoadie}`);
    console.log(`Users & Sessions: ${totalUsers} user(s) (${activeUsers} active, ${suspendedUsers} suspended), ${activeSessions} active session(s)`);
    console.log(`Approvals Queue : ${payload.pendingApprovals.total} pending (${pendingUploads} uploads, ${pendingStoreRequests} store requests)`);
    for (const d of domainDbs) {
      console.log(`DB [${d.domain.padEnd(14)}]: ${d.path} (${d.sizeBytes}B, integrity=${d.integrity})`);
    }
    console.log(`Transcoder      : ffmpeg=${transcoderStatus.ffmpeg.present} ffprobe=${transcoderStatus.ffprobe.present} handbrake=${transcoderStatus.handbrake.present} hwEncoder=${hwEncoder}`);
  }
  return payload.ok ? 0 : 1;
}
