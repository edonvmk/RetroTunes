import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import os from 'os';
import { execFile, execFileSync } from 'child_process';
import { promisify } from 'util';
import { getAppDataPath, getSafeStorage } from '../runtimeBus';
import { encryptSecret, decryptSecret, isEncryptedSecret } from '../auth/secretVault';
import { logger } from '../logger';
import { CpuQuotaInfo, PlatformDriver, ShareMountParams } from './types';

const execFileAsync = promisify(execFile);
let lastLoggedCpuSignature = '';

function readTrimmedFile(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return fs.readFileSync(filePath, 'utf8').trim();
  } catch {
    return null;
  }
}

/**
 * Parse a Linux cpuset list string (e.g. "0-3", "0,2,4-5") into a positive core count.
 * @calledBy electron/platform/linux.ts (linuxDriver.getCpuQuotaInfo)
 * @calls Number.isInteger
 */
export function parseCpuSetCount(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let total = 0;
  for (const part of trimmed.split(',')) {
    const token = part.trim();
    if (!token) continue;
    if (token.includes('-')) {
      const bounds = token.split('-');
      if (bounds.length !== 2) return null;
      const start = Number(bounds[0]);
      const end = Number(bounds[1]);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) {
        return null;
      }
      total += end - start + 1;
      continue;
    }
    const cpuId = Number(token);
    if (!Number.isInteger(cpuId) || cpuId < 0) return null;
    total += 1;
  }
  return total > 0 ? total : null;
}

function readCgroupQuotaCores(hostCores: number): { cores: number; source: 'cgroup-v2' | 'cgroup-v1' } | null {
  // cgroup v2: /sys/fs/cgroup/cpu.max -> "<quota> <period>" or "max <period>"
  const cpuMax = readTrimmedFile('/sys/fs/cgroup/cpu.max');
  if (cpuMax) {
    const parts = cpuMax.split(/\s+/);
    if (parts.length >= 2 && parts[0] !== 'max') {
      const quota = Number(parts[0]);
      const period = Number(parts[1]);
      if (Number.isFinite(quota) && Number.isFinite(period) && quota > 0 && period > 0) {
        return {
          cores: Math.max(1, Math.min(hostCores, Math.floor(quota / period))),
          source: 'cgroup-v2',
        };
      }
    }
  }

  // cgroup v1 fallback: cpu.cfs_quota_us / cpu.cfs_period_us
  for (const dir of ['/sys/fs/cgroup/cpu', '/sys/fs/cgroup/cpu,cpuacct']) {
    const quotaRaw = readTrimmedFile(path.join(dir, 'cpu.cfs_quota_us'));
    const periodRaw = readTrimmedFile(path.join(dir, 'cpu.cfs_period_us'));
    if (quotaRaw === null || periodRaw === null) continue;
    const quota = Number(quotaRaw);
    const period = Number(periodRaw);
    if (Number.isFinite(quota) && Number.isFinite(period) && quota > 0 && period > 0) {
      return {
        cores: Math.max(1, Math.min(hostCores, Math.floor(quota / period))),
        source: 'cgroup-v1',
      };
    }
  }

  return null;
}

function readCpusetCores(hostCores: number): number | null {
  const raw =
    readTrimmedFile('/sys/fs/cgroup/cpuset.cpus.effective') ??
    readTrimmedFile('/sys/fs/cgroup/cpuset/cpuset.effective_cpus') ??
    readTrimmedFile('/sys/fs/cgroup/cpuset/cpuset.cpus');
  if (!raw) return null;
  const parsed = parseCpuSetCount(raw);
  if (parsed === null) return null;
  return Math.max(1, Math.min(hostCores, parsed));
}

function getFallbackSecretPath(service: string, account: string): string {
  const dir = path.join(getAppDataPath(), 'secrets');
  fs.mkdirSync(dir, { recursive: true });
  const safeName = `${service}_${account}`.replace(/[^a-zA-Z0-9._-]/g, '_');
  return path.join(dir, `${safeName}.bin`);
}

export const linuxDriver: PlatformDriver = {
  platform: 'linux',
  credentialStoreLabel: 'Linux Secret Service',
  isMacOsStyleMenu: false,
  quitOnAllWindowsClosed: true,

  getDefaultCacheDir() {
    if (process.env.RTUNES_DATA_DIR && process.env.RTUNES_DATA_DIR.trim()) {
      return path.join(path.resolve(process.env.RTUNES_DATA_DIR.trim()), 'cache');
    }
    return path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'RetroTunes');
  },

  getMtpBinaryName() {
    return 'rtunes-mtp';
  },

  /**
   * Resolve container-aware CPU core quota information on Linux via cgroup v2, cgroup v1, and cpuset files.
   * @calledBy electron/platform/index.ts, electron/cli.ts, linuxDriver.getAvailableCpuCores
   * @calls os.cpus, readCgroupQuotaCores, readCpusetCores, logger.info, logger.debug
   */
  getCpuQuotaInfo(): CpuQuotaInfo {
    const hostCores = Math.max(1, os.cpus()?.length || 1);
    const quotaInfo = readCgroupQuotaCores(hostCores);
    const cpusetCores = readCpusetCores(hostCores);

    let availableCores = hostCores;
    let source = 'host';

    if (quotaInfo) {
      availableCores = Math.min(availableCores, quotaInfo.cores);
      source = quotaInfo.source;
    }
    if (cpusetCores !== null && cpusetCores < availableCores) {
      availableCores = cpusetCores;
      source = quotaInfo ? `${quotaInfo.source}+cpuset` : 'cpuset';
    }

    const info: CpuQuotaInfo = {
      availableCores: Math.max(1, Math.min(hostCores, availableCores)),
      hostCores,
      source,
    };

    const sig = `${info.availableCores}:${info.hostCores}:${info.source}`;
    if (sig !== lastLoggedCpuSignature) {
      lastLoggedCpuSignature = sig;
      if (info.source !== 'host') {
        logger.info('SYSTEM', 'Resolved container CPU core limit', info, undefined, 'platform');
      } else {
        logger.debug('SYSTEM', 'Resolved host CPU core count', info, undefined, 'platform');
      }
    }

    return info;
  },

  /**
   * Return effective available CPU cores on Linux, clamped by cgroup quota and cpuset pinning.
   * @calledBy electron/platform/index.ts, electron/cli.ts
   * @calls linuxDriver.getCpuQuotaInfo
   */
  getAvailableCpuCores(): number {
    return this.getCpuQuotaInfo().availableCores;
  },

  setSecret(service: string, account: string, secret: string): boolean {
    if (!secret) {
      return this.deleteSecret(service, account);
    }
    try {
      execFileSync(
        'secret-tool',
        ['store', `--label=${service}:${account}`, 'service', service, 'account', account],
        { input: secret, stdio: ['pipe', 'ignore', 'ignore'] }
      );
      return true;
    } catch {
      try {
        const secretFile = getFallbackSecretPath(service, account);
        const safeStorage = getSafeStorage();
        if (safeStorage?.isEncryptionAvailable?.()) {
          fs.writeFileSync(secretFile, safeStorage.encryptString(secret));
        } else {
          fs.writeFileSync(secretFile, Buffer.from(encryptSecret(secret), 'utf8'), { mode: 0o600 });
        }
        return true;
      } catch {
        return false;
      }
    }
  },

  getSecret(service: string, account: string): string | null {
    try {
      const out = execFileSync('secret-tool', ['lookup', 'service', service, 'account', account], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      if (out.trim()) return out.trim();
    } catch {
      // fall through
    }
    try {
      const secretFile = getFallbackSecretPath(service, account);
      if (!fs.existsSync(secretFile)) return null;
      const buf = fs.readFileSync(secretFile);
      const rawText = buf.toString('utf8');
      if (isEncryptedSecret(rawText)) {
        return decryptSecret(rawText);
      }
      const safeStorage = getSafeStorage();
      if (safeStorage?.isEncryptionAvailable?.()) {
        return safeStorage.decryptString(buf);
      }
      return decryptSecret(rawText);
    } catch {
      return null;
    }
  },

  deleteSecret(service: string, account: string): boolean {
    try {
      execFileSync('secret-tool', ['clear', 'service', service, 'account', account], { stdio: 'ignore' });
    } catch {
      // ignore
    }
    try {
      const secretFile = getFallbackSecretPath(service, account);
      if (fs.existsSync(secretFile)) fs.unlinkSync(secretFile);
      return true;
    } catch {
      return false;
    }
  },

  async renameVolume(mountPath: string) {
    return { ok: false, newMountPath: mountPath };
  },

  async unmountVolume(mountPath: string) {
    try {
      await execFileAsync('udisksctl', ['unmount', '-p', mountPath], { timeout: 8000 });
      return { ok: true, message: `Safely unmounted ${mountPath}.` };
    } catch {
      try {
        await execFileAsync('umount', [mountPath], { timeout: 8000 });
        return { ok: true, message: `Safely unmounted ${mountPath}.` };
      } catch (err) {
        return {
          ok: false,
          message: `Could not unmount volume: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }
  },

  async cleanOsMetadata(mountPath: string): Promise<number> {
    let cleaned = 0;
    const walk = async (dir: string) => {
      let entries: fs.Dirent[];
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        const full = path.join(dir, ent.name);
        if (ent.name.startsWith('.Trash-')) {
          try {
            await fsp.rm(full, { recursive: true, force: true });
            cleaned++;
          } catch {
            // ignore
          }
        } else if (ent.isDirectory()) {
          await walk(full);
        }
      }
    };
    await walk(mountPath);
    return cleaned;
  },

  async resizeImageFallback(): Promise<boolean> {
    return false;
  },

  resolveExistingShareMount(exportPath: string): string | null {
    if ((exportPath.startsWith('/mnt/') || exportPath.startsWith('/media/') || exportPath.startsWith('/run/media/')) && fs.existsSync(exportPath)) {
      return exportPath;
    }
    return null;
  },

  async discoverHostShares(): Promise<string[]> {
    return [];
  },

  async mountNetworkShare(params: ShareMountParams): Promise<void> {
    if (params.protocol === 'smb') {
      const cleanShare = params.exportPath.replace(/^\/+/, '');
      const smbUrl = `smb://${params.host}/${cleanShare}`;
      await execFileAsync('gio', ['mount', smbUrl], { timeout: 15000 });
      return;
    }
    const cleanExport = params.exportPath.startsWith('/') ? params.exportPath : `/${params.exportPath}`;
    await execFileAsync('mount', ['-t', 'nfs', `${params.host}:${cleanExport}`, params.mountPoint], {
      timeout: 15000,
    });
  },

  async unmountNetworkShare(mountPoint: string): Promise<void> {
    await execFileAsync('umount', [mountPoint], { timeout: 8000 }).catch(() => {});
  },

  getPreferredVideoEncoders(mode, availableEncodersOutput) {
    if (mode === 'software') return ['libx264'];
    const order: string[] = [];
    if ((mode === 'auto' || mode === 'nvenc') && availableEncodersOutput.includes('h264_nvenc')) {
      order.push('h264_nvenc');
    }
    if ((mode === 'auto' || mode === 'qsv') && availableEncodersOutput.includes('h264_qsv')) {
      order.push('h264_qsv');
    }
    if (mode === 'auto' && availableEncodersOutput.includes('h264_vaapi')) {
      order.push('h264_vaapi');
    }
    order.push('libx264');
    return order;
  },

  async getAutoOpenOnMtp(): Promise<boolean> {
    return false;
  },

  async setAutoOpenOnMtp(): Promise<{ ok: boolean; message: string }> {
    return { ok: false, message: 'Windows AutoPlay registration is only supported on Windows.' };
  },
};
