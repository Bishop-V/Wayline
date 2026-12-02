import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export const binDir = resolve('.data/tools');
export const dataDir = resolve('.data');

export function routingDirectory(metro) {
  return metro ? resolve(dataDir, 'metro') : dataDir;
}

export function toolPath(name, override) {
  if (override) return override.includes('/') ? resolve(override) : override;
  const local = resolve(binDir, name);
  return existsSync(local) ? local : name;
}
