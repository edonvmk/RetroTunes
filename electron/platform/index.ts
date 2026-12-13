import { CpuQuotaInfo, PlatformDriver } from './types';
import { darwinDriver } from './darwin';
import { win32Driver } from './win32';
import { linuxDriver } from './linux';

export * from './types';

function resolvePlatformDriver(): PlatformDriver {
  switch (process.platform) {
    case 'darwin':
      return darwinDriver;
    case 'win32':
      return win32Driver;
    default:
      return linuxDriver;
  }
}

export const platformDriver: PlatformDriver = resolvePlatformDriver();

/**
 * Return the effective number of available CPU cores for the current platform/container.
 * @calledBy electron/cli.ts, electron/settings.ts, electron/sonicAnalyzer.ts
 * @calls platformDriver.getAvailableCpuCores
 */
export function getAvailableCpuCores(): number {
  return platformDriver.getAvailableCpuCores();
}

/**
 * Return detailed CPU core quota information (availableCores, hostCores, source) for diagnostics.
 * @calledBy electron/cli.ts
 * @calls platformDriver.getCpuQuotaInfo
 */
export function getCpuQuotaInfo(): CpuQuotaInfo {
  return platformDriver.getCpuQuotaInfo();
}
