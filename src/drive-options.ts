export type DriveAvoidOption = 'tolls' | 'highways' | 'ferries';

const validAvoidOptions = new Set<DriveAvoidOption>(['tolls', 'highways', 'ferries']);
const driveAvoidStorageKey = 'wayline:drive-avoid';

export function parseDriveAvoid(value: unknown): DriveAvoidOption[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<DriveAvoidOption>();
  for (const item of value) {
    if (typeof item === 'string' && validAvoidOptions.has(item as DriveAvoidOption)) {
      seen.add(item as DriveAvoidOption);
    }
  }
  return [...seen];
}

export function readDriveAvoid(): DriveAvoidOption[] {
  try {
    return parseDriveAvoid(JSON.parse(localStorage.getItem(driveAvoidStorageKey) ?? 'null'));
  } catch {
    return [];
  }
}

export function saveDriveAvoid(avoid: readonly DriveAvoidOption[]): boolean {
  try {
    localStorage.setItem(driveAvoidStorageKey, JSON.stringify(parseDriveAvoid(avoid)));
    return true;
  } catch {
    return false;
  }
}

export function driveCostingOptions(shortest: boolean, avoid?: readonly DriveAvoidOption[]) {
  const choices = new Set(parseDriveAvoid(avoid));
  return {
    ...(shortest ? { shortest: true } : {}),
    ...(choices.has('tolls') ? { use_tolls: 0 } : {}),
    ...(choices.has('highways') ? { use_highways: 0 } : {}),
    ...(choices.has('ferries') ? { use_ferry: 0 } : {}),
  };
}
