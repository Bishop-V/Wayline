// User-controlled distance units (Automatic / Kilometres / Miles), shared across routes, search distances,
// the measure tool, and the clickable bottom-right map scale bar.
import routing from '../config/routing.json' with { type: 'json' };

export type DistanceUnitPreference = 'auto' | 'kilometers' | 'miles';
export type ResolvedDistanceUnits = 'kilometers' | 'miles';

const storageKey = 'wayline:distance-units';
const legacyScaleKey = 'wayline-scale-units';
const metresPerFoot = 0.3048;
const metresPerMile = 1609.344;

export const defaultDistanceUnits: ResolvedDistanceUnits =
  (routing.valhalla as { units?: string }).units === 'miles' ? 'miles' : 'kilometers';

const listeners = new Set<(units: ResolvedDistanceUnits, pref: DistanceUnitPreference) => void>();

export function parseDistanceUnitPreference(value: unknown): DistanceUnitPreference {
  if (value === 'kilometers' || value === 'miles' || value === 'auto') return value;
  if (value === 'metric') return 'kilometers';
  if (value === 'imperial') return 'miles';
  return 'auto';
}

export function readDistanceUnitPreference(): DistanceUnitPreference {
  try {
    const stored = localStorage.getItem(storageKey);
    if (stored) return parseDistanceUnitPreference(stored);
    const legacy = localStorage.getItem(legacyScaleKey);
    if (legacy === 'metric' || legacy === 'imperial') return parseDistanceUnitPreference(legacy);
  } catch { /* private browsing or non-browser tests */ }
  return 'auto';
}

export function resolveDistanceUnits(preference: DistanceUnitPreference = readDistanceUnitPreference()): ResolvedDistanceUnits {
  return preference === 'auto' ? defaultDistanceUnits : preference;
}

export function saveDistanceUnitPreference(preference: DistanceUnitPreference): ResolvedDistanceUnits {
  const normalized = parseDistanceUnitPreference(preference);
  try {
    localStorage.setItem(storageKey, normalized);
    if (normalized === 'auto') localStorage.removeItem(legacyScaleKey);
    else localStorage.setItem(legacyScaleKey, normalized === 'miles' ? 'imperial' : 'metric');
  } catch { /* private browsing or non-browser tests */ }
  const resolved = resolveDistanceUnits(normalized);
  for (const listener of listeners) listener(resolved, normalized);
  return resolved;
}

export function onDistanceUnitsChange(
  listener: (units: ResolvedDistanceUnits, preference: DistanceUnitPreference) => void,
) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Formats a short distance for routes, steps, and nearby places in the chosen unit system. */
export function formatDistanceValue(metres: number, units: ResolvedDistanceUnits = resolveDistanceUnits()): string {
  if (units === 'miles') {
    if (metres < 1000 * metresPerFoot) return Math.round(metres / metresPerFoot) + ' ft';
    return (metres / metresPerMile).toFixed(1) + ' mi';
  }
  return metres >= 1000 ? (metres / 1000).toFixed(1) + ' km' : Math.round(metres) + ' m';
}
