import fs from 'fs';
import path from 'path';
import { getAppDataPath } from '../runtimeBus';

export function getFallbackSecretPath(service: string, account: string): string {
  const dir = path.join(getAppDataPath(), 'secrets');
  fs.mkdirSync(dir, { recursive: true });
  const safeName = `${service}_${account}`.replace(/[^a-zA-Z0-9._-]/g, '_');
  return path.join(dir, `${safeName}.bin`);
}
