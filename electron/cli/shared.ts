import { platformDriver } from '../platform';

export function parseArgs(argv: string[]) {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') {
      flags.help = true;
      continue;
    }
    if (a.startsWith('--')) {
      const eqIdx = a.indexOf('=');
      if (eqIdx > 2) {
        flags[a.slice(2, eqIdx)] = a.slice(eqIdx + 1);
        continue;
      }
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

export function out(data: unknown, asJson: boolean) {
  if (asJson) {
    console.log(JSON.stringify(data, null, 2));
  } else if (typeof data === 'string') {
    console.log(data);
  } else {
    console.log(JSON.stringify(data, null, 2));
  }
}

export function buildCpuDiagnostics(configuredWorkers?: number) {
  const cpuInfo = platformDriver.getCpuQuotaInfo();
  const availableCores = platformDriver.getAvailableCpuCores();
  const maxSonicWorkers = Math.max(1, availableCores - 1);
  const rawConfigured = configuredWorkers ?? Math.min(2, maxSonicWorkers);
  const effectiveSonicWorkers = Number.isFinite(rawConfigured)
    ? Math.max(0, Math.min(maxSonicWorkers, Math.round(rawConfigured)))
    : Math.min(2, maxSonicWorkers);
  return {
    availableCores,
    hostCores: cpuInfo.hostCores,
    source: cpuInfo.source,
    maxSonicWorkers,
    configuredSonicWorkers: rawConfigured,
    effectiveSonicWorkers,
  };
}
