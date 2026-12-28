// What a trip keeps away from where it can: the choices under Avoid, kept in this browser.
type StreetMode = 'WALK' | 'BIKE' | 'CAR';
export type AvoidOption = 'tolls' | 'highways' | 'ferries' | 'unpaved' | 'busy-roads' | 'stairs';

/** What each way of travelling can keep away from. */
const choices: Record<StreetMode, readonly AvoidOption[]> = {
  CAR: ['tolls', 'highways', 'ferries', 'unpaved'],
  BIKE: ['busy-roads'],
  WALK: ['stairs'],
};
const everyChoice = new Set<unknown>(Object.values(choices).flat());
// Named for driving, which was all there was to avoid at first.
const storageKey = 'wayline:drive-avoid';

export function parseAvoid(value: unknown): AvoidOption[] {
  return Array.isArray(value) ? [...new Set(value.filter((item): item is AvoidOption => everyChoice.has(item)))] : [];
}

/** The choices that are for this way of travelling. Transit has none. */
export function avoidFor(mode: string, avoid: readonly AvoidOption[] = []): AvoidOption[] {
  const own: readonly AvoidOption[] = choices[mode as StreetMode] ?? [];
  return avoid.filter((option) => own.includes(option));
}

export function readAvoid(): AvoidOption[] {
  try {
    return parseAvoid(JSON.parse(localStorage.getItem(storageKey) ?? 'null'));
  } catch {
    return [];
  }
}

export function saveAvoid(avoid: readonly AvoidOption[]): boolean {
  try {
    localStorage.setItem(storageKey, JSON.stringify(parseAvoid(avoid)));
    return true;
  } catch {
    return false;
  }
}

/** The same settings the Wayline server gives Valhalla, for a site that asks Valhalla itself. */
export function avoidCostingOptions(mode: StreetMode, avoid?: readonly AvoidOption[]) {
  const settings: Record<AvoidOption, object> = {
    tolls: { use_tolls: 0 }, highways: { use_highways: 0 }, ferries: { use_ferry: 0 }, unpaved: { exclude_unpaved: true },
    'busy-roads': { use_roads: 0 }, stairs: { step_penalty: 3600 },
  };
  return Object.assign({}, ...avoidFor(mode, avoid).map((option) => settings[option])) as object;
}

const unmetNotes: Partial<Record<AvoidOption, string>> = {
  unpaved: 'unpaved roads', 'busy-roads': 'busy roads', stairs: 'stairs',
};

/** Says what a route has though it was to be avoided, or nothing when it kept away from it all. */
export function unmetNote(unmet: readonly AvoidOption[] = []) {
  const names = unmet.flatMap((option) => unmetNotes[option] ?? []);
  return names.length ? `Still has ${names.join(' and ')}` : undefined;
}
