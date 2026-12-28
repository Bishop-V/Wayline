import type { OsrmRoute } from './navigation-core';
import type { Place, Point } from './places';
import { serverReverse, thisSite } from './server-api';
import type { AvoidOption } from './route-avoid';
import { visitorLanguage } from './language';
import { serverStops } from './server-geocode';
import { unanswered, worldSearch } from './world-search';

export type Mode = 'WALK' | 'BIKE' | 'TRANSIT' | 'CAR';
/** What the directions tabs offer: a mode, or the best trip of each. */
export type ModeChoice = Mode | 'BEST';
export type RouteTiming = { kind: 'now' } | { kind: 'depart' | 'arrive'; time: string };
export type RouteOptions = {
  transitServices: string[];
  preference: 'recommended' | 'transfers' | 'walking' | 'accessible' | 'climbing' | 'shortest';
  avoid?: readonly AvoidOption[];
};
type Match = { id: string; name: string; lat: number; lon: number; type: string; category?: string; areas?: { name: string }[];
  street?: string; houseNumber?: string; modes?: string[] };
/** An encoded line. Without `length`, every point in it counts. */
type EncodedLine = { points: string; precision: number; length?: number };
export type Step = {
  relativeDirection: string; streetName?: string; distance: number; elevationUp?: number; elevationDown?: number;
  /** Written instruction from the street router, when it provides one. */
  instruction?: string;
  /** Where the turn is, for steps from the street router whose directions can be reported. */
  turnAt?: Point;
};
export type Stop = {
  name: string; lat: number; lon: number; stopCode?: string; arrival?: string; departure?: string;
  /** The time zone the stop's times are shown in, when the planner knows it. */
  timeZone?: string;
};
export type Leg = {
  mode: string;
  duration: number;
  distance?: number;
  startTime: string;
  endTime: string;
  from: Stop;
  to: Stop;
  routeShortName?: string;
  routeLongName?: string;
  headsign?: string;
  agencyName?: string;
  agencyUrl?: string;
  agencyFareUrl?: string;
  intermediateStops?: Stop[] | null;
  legGeometry: EncodedLine;
  steps?: Step[];
};
export type RouteStop = { number: number; name: string; point: Point; afterLeg: number };
export type Journey = {
  duration: number; startTime: string; endTime: string; legs: Leg[]; transfers?: number; stops?: RouteStop[];
  /** Present when the route came from Valhalla and can be followed with turn-by-turn guidance. */
  navigation?: NavigableRoute;
  /** Set when a Transitous server planned the trip instead of this server's MOTIS. */
  source?: 'transitous';
  /** What the trip was to keep away from and has all the same. */
  avoidUnmet?: AvoidOption[];
};
/** How a trip is made as a whole: transit when any of it is by bus, train or the like. */
export function journeyMode({ legs }: Journey): Mode {
  const modes = new Set(legs.map((leg) => leg.mode));
  const [only] = modes;
  return modes.size === 1 && (only === 'WALK' || only === 'BIKE' || only === 'CAR') ? only : 'TRANSIT';
}
export type NavigableRoute = { route: OsrmRoute; mode: Mode; destinations: Point[]; options?: RouteOptions };
/** The planner itself couldn't answer, so the same trip may well work on another try. */
export class PlannerUnavailable extends Error {
  constructor(text = 'Directions couldn’t be loaded. Check your connection and try again.') { super(text); }
}
const base = new URL(import.meta.env.BASE_URL, document.baseURI);
const latLon = ([lon, lat]: Point) => [lat.toFixed(6), lon.toFixed(6)].join(',');

async function get<T>(path: string, params: Record<string, string>, signal?: AbortSignal): Promise<T> {
  const url = new URL(path, base);
  url.search = new URLSearchParams(params).toString();
  const response = await fetch(url, { signal, cache: 'no-store', headers: { Accept: 'application/json' } }).catch((error) => {
    if (signal?.aborted) throw error;
    throw new PlannerUnavailable();
  });
  if (response.status === 400) throw new Error('The journey planner could not use these endpoints.');
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    throw new PlannerUnavailable();
  }
  return await response.json() as T;
}

/**
 * The nearby half of a name search: this server's stops, since `/search` (`worldSearch`) finds everything else. A
 * server without a search index or timetables has MOTIS's geocoder answer for both, as before.
 */
export async function geocode(text: string, center: Point, signal?: AbortSignal): Promise<Place[]> {
  return await serverStops(text, center, signal) ?? motisGeocode(text, center, signal);
}

/** For a trip's end that was typed and not picked: stops, and addresses and places too. */
export async function geocodeTrip(text: string, center: Point, signal?: AbortSignal): Promise<Place[]> {
  // `worldSearch` needs three characters.
  const stops = text.trim().length >= 3 ? await serverStops(text, center, signal) : undefined;
  if (stops) {
    const found = await worldSearch(text, center);
    if (found !== unanswered) return [...stops, ...found];
  }
  return motisGeocode(text, center, signal);
}

async function motisGeocode(text: string, center: Point, signal?: AbortSignal): Promise<Place[]> {
  const matches = await get<Match[]>('api/v1/geocode', {
    text, place: latLon(center), language: visitorLanguage(), numResults: '10',
  }, signal);
  return matches.filter((match) => match.name && Number.isFinite(match.lon) && Number.isFinite(match.lat))
    .map((match) => ({
      id: 'motis:' + (match.id || [match.type, match.name, match.lon, match.lat].join(':')),
      name: match.name,
      point: [match.lon, match.lat],
      kind: match.type === 'STOP' && match.modes?.some((mode) => ['TRAM', 'RAIL', 'SUBURBAN', 'METRO'].includes(mode))
        ? 'station' : match.category && match.category !== 'none' ? match.category.replace(/_\d+$/, '') : match.type.toLowerCase(),
      area: match.areas?.[0]?.name,
      street: match.street,
      houseNumber: match.houseNumber,
      address: match.houseNumber && match.street ? `${match.houseNumber} ${match.street}` : undefined,
      stopIds: match.type === 'STOP' && match.id ? [match.id] : undefined,
      source: 'motis',
    }));
}

/**
 * The street address at a point, when one is close, from this site's `/reverse`. "Near" marks a house number worked
 * out from the houses beside it. MOTIS's geocoder is asked only where the server has no search data.
 */
export async function nearbyAddress(point: Point, signal: AbortSignal) {
  const [lon, lat] = point;
  const found = await serverReverse(thisSite(), { lat: lat.toFixed(5), lon: lon.toFixed(5) }, { signal }).catch((error: unknown) => {
    if (signal.aborted) throw error;
  });
  if (found?.covered) {
    const address = found.address;
    if (!address?.name.trim()) return;
    return address.estimated ? `Near ${address.name}` : address.name;
  }
  const matches = await get<Match[]>('api/v1/reverse-geocode', {
    place: latLon(point), type: 'ADDRESS', numResults: '1',
  }, signal);
  const address = matches[0];
  if (!address?.houseNumber || !address.street) return;
  const meters = 111_195 * Math.hypot((address.lon - lon) * Math.cos(lat * Math.PI / 180), address.lat - lat);
  if (meters <= 80) return `${address.houseNumber} ${address.street}`;
}

export function routeDistance(journey: Journey) {
  return journey.legs.reduce((sum, leg) => sum + (leg.distance ?? 0), 0);
}

export function walkingDuration(journey: Journey) {
  return journey.legs.reduce((sum, leg) => sum + (leg.mode === 'WALK' ? leg.duration : 0), 0);
}

export function hasRouteElevation(journey: Journey) {
  return journey.legs.some((leg) => leg.steps?.some((step) => step.elevationUp != null || step.elevationDown != null));
}

async function plan(from: Point, to: Point, mode: Mode, timing: RouteTiming, signal: AbortSignal, options?: RouteOptions,
  elevationCosts = options?.preference === 'climbing' ? 'LOW' : 'NONE'): Promise<Journey[]> {
  const { direct: journeys } = await get<{ direct: Journey[] }>('api/v6/plan', {
    fromPlace: latLon(from), toPlace: latLon(to),
    transitModes: '', directModes: mode, maxDirectTime: '14400',
    ...(options?.preference === 'accessible' ? { pedestrianProfile: 'WHEELCHAIR' } : {}),
    ...(mode === 'BIKE' && elevationCosts !== 'NONE' ? { elevationCosts } : {}),
    ...(timing.kind !== 'now' ? { time: timing.time, arriveBy: String(timing.kind === 'arrive') } : {}),
  }, signal);
  if (options?.preference === 'walking') {
    journeys.sort((a, b) => walkingDuration(a) - walkingDuration(b));
  } else if (options?.preference === 'shortest') {
    journeys.sort((a, b) => routeDistance(a) - routeDistance(b));
  }
  return journeys.slice(0, 6);
}

/** Routes on streets from MOTIS, for a server without a street router. Transit trips come from transit.ts. */
export async function planRoute(places: readonly Place[], mode: Mode, timing: RouteTiming, signal: AbortSignal, options?: RouteOptions): Promise<Journey[]> {
  if (places.length === 2) {
    const [from, to] = places;
    const trips = await plan(from.point, to.point, mode, timing, signal, options);
    if (mode !== 'BIKE' || !trips.some(hasRouteElevation)) return trips;
    const selectedProfile = options?.preference === 'climbing' ? 'LOW' : 'NONE';
    const alternatives = await Promise.all(['NONE', 'LOW', 'HIGH'].filter((profile) => profile !== selectedProfile)
      .map((profile) => plan(from.point, to.point, mode, timing, signal, options, profile).catch(() => [])));
    signal.throwIfAborted();
    const unique = new Map<string, Journey>();
    for (const trip of [...trips, ...alternatives.flat()]) {
      const key = trip.legs.map((leg) => leg.legGeometry.points).join('|');
      if (!unique.has(key)) unique.set(key, trip);
    }
    return [...unique.values()];
  }
  const pairs = places.slice(1).map((to, index) => ({ from: places[index], to }));
  if (pairs.some(({ from, to }) => latLon(from.point) === latLon(to.point))) {
    throw new Error('Choose different places for consecutive stops.');
  }
  const segments = await Promise.all(pairs.map(async ({ from, to }, index) => {
    const [segment] = await plan(from.point, to.point, mode, timing, signal, options);
    if (!segment) {
      const start = index ? 'stop ' + index : 'the starting point';
      const end = index === pairs.length - 1 ? 'the destination' : 'stop ' + (index + 1);
      throw new Error('No route found from ' + start + ' to ' + end + '.');
    }
    return segment;
  }));
  // Street segments use fixed durations. Anchor the combined trip at the requested endpoint in time.
  const totalDuration = segments.reduce((total, segment) => total + segment.duration, 0);
  const start = timing.kind === 'arrive' ? Date.parse(timing.time) - totalDuration * 1000
    : Date.parse(timing.kind === 'depart' ? timing.time : segments[0].startTime);
  let duration = 0;
  const legs: Leg[] = [];
  const stops: RouteStop[] = [];
  segments.forEach((segment, index) => {
    const offset = start + duration * 1000 - Date.parse(segment.startTime);
    const shiftTime = (time: string) => new Date(Date.parse(time) + offset).toISOString();
    legs.push(...segment.legs.map((leg) => ({ ...leg, startTime: shiftTime(leg.startTime), endTime: shiftTime(leg.endTime) })));
    duration += segment.duration;
    if (index < segments.length - 1) {
      const { name, point, kind } = pairs[index].to;
      const label = kind === 'Coordinates' && name === 'Dropped pin' ? latLon(point).replace(',', ', ') : name;
      stops.push({ name: label, point, number: index + 1, afterLeg: legs.length });
    }
  });
  return [{ duration, startTime: new Date(start).toISOString(), endTime: new Date(start + duration * 1000).toISOString(), legs, stops }];
}

const decodedLines = new WeakMap<EncodedLine, Point[]>();

export function decodeLine(line: EncodedLine): Point[] {
  const cached = decodedLines.get(line);
  if (cached) return cached;
  const { points, precision, length } = line;
  const factor = 10 ** precision;
  const result: Point[] = [];
  let offset = 0;
  let lon = 0;
  let lat = 0;
  function readDelta() {
    let value = 0;
    let shift = 0;
    while (offset < points.length && shift <= 50) {
      const byte = points.charCodeAt(offset++) - 63;
      if (byte < 0 || byte > 63) break;
      value += (byte % 32) * (2 ** shift);
      if (byte < 32) return value % 2 ? -(value + 1) / 2 : value / 2;
      shift += 5;
    }
    throw new Error('Unexpected route geometry');
  }
  for (let index = 0; length === undefined ? offset < points.length : index < length; index++) {
    lat += readDelta();
    lon += readDelta();
    result.push([lon / factor, lat / factor]);
  }
  decodedLines.set(line, result);
  return result;
}
