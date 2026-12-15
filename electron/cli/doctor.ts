import fs from 'fs';
import { initDatabase, getDatabaseDiagnostics, getDomainDatabaseHealth } from '../db';
import { getSettings } from '../settings';
import { platformDriver } from '../platform';
import { getRtunesMtpBinaryPath } from '../deviceSync';
import { ensureRbacSeeded } from '../auth/rbac';
import { buildCpuDiagnostics, out } from './shared';

/**
 * Run 5-DB integrity checks, CPU/container quota diagnostics, MTP helper, and transcoder checks.
 * @calledBy electron/cli/index.ts (main)
 * @calls initDatabase, ensureRbacSeeded, getDatabaseDiagnostics, getDomainDatabaseHealth, platformDriver.getCpuQuotaInfo, platformDriver.getAvailableCpuCores
 */
export async function cmdDoctor(asJson: boolean) {
  initDatabase();
  ensureRbacSeeded();
  const dbDiag = getDatabaseDiagnostics();
  const domainDbs = getDomainDatabaseHealth();
  const allDbsOk = domainDbs.length === 5 && domainDbs.every((d) => d.ok);
  const coreIntegrity = domainDbs.find((d) => d.domain === 'core')?.integrity || 'unknown';
  const settings = getSettings();
  const cpu = buildCpuDiagnostics(settings.sonicWorkerCount);
  const mtpBin = getRtunesMtpBinaryPath();
  const mtpExists = fs.existsSync(mtpBin);
  const isDev = process.env.NODE_ENV === 'development' || process.argv.includes('--dev');
  const mtpBackend = process.platform === 'win32' ? 'Windows WPD (PortableDeviceApi)' : 'libmtp / libusb';

  const result = {
    ok: allDbsOk,
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    electronRunAsNode: process.env.ELECTRON_RUN_AS_NODE === '1',
    isDev,
    platformDriver: platformDriver.platform,
    cpu,
    database: {
      path: dbDiag.dbFilePath,
      integrity: allDbsOk ? 'ok' : coreIntegrity,
      sizeBytes: dbDiag.dbSizeBytes,
    },
    databases: domainDbs,
    mtp: {
      backend: mtpBackend,
      binaryPath: mtpBin,
      binaryPresent: mtpExists,
    },
    transcoder: {
      ffmpegPath: settings.ffmpegBinaryPath,
      ffmpegPresent: Boolean(settings.ffmpegBinaryPath && fs.existsSync(settings.ffmpegBinaryPath)),
      handbrakePath: settings.handbrakeBinaryPath,
      handbrakePresent: Boolean(settings.handbrakeBinaryPath && fs.existsSync(settings.handbrakeBinaryPath)),
    },
    provider: { mode: 'standalone', connected: true, label: 'Local Standalone Library' },
  };

  if (asJson) {
    out(result, true);
  } else {
    console.log('=== RetroTunes (rTunes) Doctor ===');
    console.log(`OS / Arch       : ${result.platform} (${result.arch})`);
    console.log(`PlatformDriver  : ${result.platformDriver}`);
    console.log(
      `CPU Cores       : ${result.cpu.availableCores} available / ${result.cpu.hostCores} host (source=${result.cpu.source}, sonicWorkers=${result.cpu.effectiveSonicWorkers}/${result.cpu.maxSonicWorkers})`
    );
    console.log(`isDev           : ${result.isDev}`);
    for (const d of domainDbs) {
      console.log(
        `SQLite [${d.domain.padEnd(14)}]: ${d.path} [integrity=${d.integrity}, size=${d.sizeBytes}B]`
      );
    }
    console.log(`MTP Backend     : ${result.mtp.backend}`);
    console.log(`MTP Helper      : ${result.mtp.binaryPath} [${result.mtp.binaryPresent ? 'OK' : 'MISSING'}]`);
    console.log(`FFmpeg          : ${result.transcoder.ffmpegPath} [${result.transcoder.ffmpegPresent ? 'OK' : 'MISSING'}]`);
    console.log(`HandBrakeCLI    : ${result.transcoder.handbrakePath || '(not configured)'} [${result.transcoder.handbrakePresent ? 'OK' : 'NOT FOUND'}]`);
  }

  return result.ok ? 0 : 1;
}
