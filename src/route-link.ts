/**
 * Shareable directions links, in Wayline's own hash shape:
 *
 *   #stop=here&stop=51.045000,-114.060000|node/123|Central Library&mode=car&when=depart&at=2026-12-14T09:30&avoid=tolls
 *
 * Each `stop` is the start, then the stops in order, ending at the destination. A stop is
 * `here` (the reader's own location, so a shared link never gives away where the sender is;
 * only as the start or the destination), or `lat,lon`, then optionally `|reference` (an OSM
 * feature or catalog id) and `|name`.
 */
import type { AvoidOption } from './route-avoid';

export type LinkMode = 'WALK' | 'BIKE' | 'TRANSIT' | 'CAR';
export type LinkStop =
  | { here: true }
  | { here?: false; point: [number, number]; reference?: string; name?: string };
export type RouteLink = {
  stops: LinkStop[];
  mode: LinkMode;
  timing?: { kind: 'depart' | 'arrive'; at: string };
  avoid?: AvoidOption[];
  preference?: string;
};

/** Start plus Wayline's nine destinations. */
export const maxLinkStops = 10;
const modes: LinkMode[] = ['WALK', 'BIKE', 'TRANSIT', 'CAR'];
const preferences = new Set(['transfers', 'walking', 'accessible', 'climbing', 'shortest']);
// The same references place links carry: an OSM feature, or a place in Wayline's own catalog.
const referencePattern = /^(?:(?:node|way|relation)\/\d+|(?:pois|places):\d+)$/;
const localTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const maxNameLength = 120;
const avoidOptions: Record<LinkMode, AvoidOption[]> = {
  CAR: ['tolls', 'highways', 'ferries', 'unpaved'], BIKE: ['busy-roads'], WALK: ['stairs'], TRANSIT: [],
};
// Kept here rather than imported, so this module has no runtime imports and its tests run without a bundler.
const parseAvoid = (mode: LinkMode, values: readonly string[]) => avoidOptions[mode].filter((option) => values.includes(option));

function cleanName(name: string | undefined) {
  const text = name?.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, maxNameLength) : undefined;
}

function formatStop(stop: LinkStop) {
  if (stop.here) return 'here';
  const [lon, lat] = stop.point;
  const parts = [lat.toFixed(6) + ',' + lon.toFixed(6)];
  const reference = stop.reference && referencePattern.test(stop.reference) ? stop.reference : '';
  const name = cleanName(stop.name);
  if (reference || name) parts.push(reference);
  if (name) parts.push(name);
  return parts.join('|');
}

function parseStop(value: string): LinkStop | undefined {
  if (value === 'here') return { here: true };
  const [coordinates, reference, ...rest] = value.split('|');
  const match = coordinates.trim().match(/^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
  if (!match) return;
  const lat = Number(match[1]);
  const lon = Number(match[2]);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
  const stop: LinkStop = { point: [lon, lat] };
  if (reference && referencePattern.test(reference)) stop.reference = reference;
  const name = cleanName(rest.join('|'));
  if (name) stop.name = name;
  return stop;
}

const hereAllowed = (index: number, count: number) => index === 0 || index === count - 1;

/** The hash part (without `#`) of a directions link. */
export function routeLinkHash(link: RouteLink) {
  const params = new URLSearchParams();
  // `here` makes sense as the start or the destination, where it's the reader's own end of the trip. Between them it
  // would be a different stop for each reader, so it's left out.
  const stops = link.stops.slice(0, maxLinkStops);
  stops.forEach((stop, index) => {
    if (stop.here && !hereAllowed(index, stops.length)) return;
    params.append('stop', formatStop(stop));
  });
  params.set('mode', link.mode.toLowerCase());
  if (link.timing && localTime.test(link.timing.at)) {
    params.set('when', link.timing.kind);
    params.set('at', link.timing.at);
  }
  const avoid = parseAvoid(link.mode, link.avoid ?? []);
  if (avoid.length) params.set('avoid', avoid.join(','));
  if (link.preference && preferences.has(link.preference)) params.set('prefer', link.preference);
  return params.toString();
}

/** Reads a directions link from a location hash, or `undefined` when the hash isn't one. */
export function parseRouteLink(hash: string): RouteLink | undefined {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const raw = params.getAll('stop');
  if (raw.length < 2) return;
  const stops: LinkStop[] = [];
  const kept = raw.slice(0, maxLinkStops);
  for (const [index, value] of kept.entries()) {
    const stop = parseStop(value);
    if (!stop || (stop.here && !hereAllowed(index, kept.length))) return;
    stops.push(stop);
  }
  // From the reader to the reader goes nowhere.
  if (stops.every((stop) => stop.here)) return;
  const requested = (params.get('mode') ?? '').toUpperCase() as LinkMode;
  let mode: LinkMode = modes.includes(requested) ? requested : 'WALK';
  // Transit plans one destination, so a link with several stops is driven, as the directions panel does.
  if (mode === 'TRANSIT' && stops.length > 2) mode = 'CAR';
  const link: RouteLink = { stops, mode };
  const kind = params.get('when');
  const at = params.get('at') ?? '';
  if ((kind === 'depart' || kind === 'arrive') && localTime.test(at)) link.timing = { kind, at };
  const avoid = parseAvoid(mode, (params.get('avoid') ?? '').split(','));
  if (avoid.length) link.avoid = avoid;
  const preference = params.get('prefer');
  if (preference && preferences.has(preference)) link.preference = preference;
  return link;
}
