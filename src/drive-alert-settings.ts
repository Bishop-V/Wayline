// Which alerts to give while driving. Kept on this device, as the kinds that are switched off, so a new kind starts on.

export type DriveAlertKind = 'limit' | 'crossing' | 'bump' | 'school';
export const driveAlertKinds: readonly DriveAlertKind[] = ['limit', 'crossing', 'bump', 'school'];
const storageKey = 'wayline:drive-alerts-off';

export function parseAlertsOff(value: unknown): Set<DriveAlertKind> {
  return new Set(Array.isArray(value) ? driveAlertKinds.filter((kind) => value.includes(kind)) : []);
}

export function readAlertsOff(): Set<DriveAlertKind> {
  try { return parseAlertsOff(JSON.parse(localStorage.getItem(storageKey) ?? 'null')); } catch { return new Set(); }
}

export function setAlertOn(kind: DriveAlertKind, on: boolean) {
  const off = readAlertsOff();
  if (on) off.delete(kind);
  else off.add(kind);
  try { localStorage.setItem(storageKey, JSON.stringify([...off])); } catch { /* private browsing */ }
}
