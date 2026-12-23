import type { OsrmRoute } from './navigation-core';
import type { Place, Point } from './places';
import type { DriveAvoidOption } from './drive-options';
import region from '../config/region.json';
import { visitorLanguage } from './language';

const feedPrefix = ((region as { transit?: { feed?: string } }).transit?.feed ?? region.id) + '_';
const lightRailNetwork = (region as { transit?: { lightRail?: { network?: string } } }).transit?.lightRail?.network;

export type { DriveAvoidOption };
export type Mode = 'WALK' | 'BIKE' | 'TRANSIT' | 'CAR';
export type RouteTiming = { kind: 'now' } | { kind: 'depart' | 'arrive'; time: string };
export type RouteOptions = {
  transitServices: string[];
  preference: 'recommended' | 'transfers' | 'walking' | 'accessible' | 'climbing' | 'shortest';
  avoid?: readonly DriveAvoidOption[];
};
type Match = { id: string; name: string; lat: number; lon: number; type: string; category?: string; areas?: { name: string }[];
  street?: string; houseNumber?: string; modes?: string[] };
type EncodedLine = { points: string; precision: number; length: number };
export type Step = {
  relativeDirection: string; streetName?: string; distance: number; elevationUp?: number; elevationDown?: number;
  /** Written instruction from the street router, when it provides one. */
  instruction?: string;
};
type Stop = { name: string; lat: number; lon: number; stopCode?: string; arrival?: string; departure?: string };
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
};
export type NavigableRoute = { route: OsrmRoute; mode: Mode; destinations: Point[]; options?: RouteOptions };
export type Departure = {
  mode: string;
  routeId?: string;
  routeType?: number;
  directionId?: string;
  routeShortName: string;
  routeLongName?: string;
  /** Line name for people when the feed has no short name (MOTIS 2.2 and later). */
  displayName?: string;
  /** GTFS route_color and route_text_color, as `RRGGBB`, when the feed sets them. */
  routeColor?: string;
  routeTextColor?: string;
  agencyName?: string;
  headsign: string;
  realTime: boolean;
  cancelled?: boolean;
  tripCancelled?: boolean;
  tripId?: string;
  place: {
    name: string; departure: string; stopId?: string; stopCode?: string; scheduledDeparture?: string;
    /** Platform or track, with live changes; `scheduledTrack` is the timetabled one. Missing when the feed has none. */
    track?: string; scheduledTrack?: string;
  };
};
type TransitAlert = {
  title: string;
  description?: string;
  periods: { start: number; end: number }[];
  entities: { stopId?: string; routeId?: string; directionId?: number; tripId?: string; routeType?: number }[];
};

const base = new URL(import.meta.env.BASE_URL, document.baseURI);
const latLon = ([lon, lat]: Point) => [lat.toFixed(6), lon.toFixed(6)].join(',');

async function request<T>(path: string, params: Record<string, string>, signal?: AbortSignal) {
  const url = new URL(path, base);
  url.search = new URLSearchParams(params).toString();
  const response = await fetch(url, { signal, cache: 'no-store', headers: { Accept: 'application/json' } }).catch((error) => {
    if (signal?.aborted) throw error;
    throw new Error('The local MOTIS service is unavailable.');
  });
  if (response.status === 400) throw new Error('The journey planner could not use these endpoints.');
  if (response.status === 429) {
    const reason = await response.json().catch(() => undefined) as { error?: string } | undefined;
    throw new Error(reason?.error || 'Transit trip planning is busy. Try again later.');
  }
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('The local MOTIS service is unavailable.');
  }
  return { data: await response.json() as T, source: response.headers.get('X-Wayline-Transit-Source') };
}

async function get<T>(path: string, params: Record<string, string>, signal?: AbortSignal): Promise<T> {
  return (await request<T>(path, params, signal)).data;
}

export async function geocode(text: string, center: Point, signal?: AbortSignal): Promise<Place[]> {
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

export async function nearbyAddress(point: Point, signal: AbortSignal) {
  const matches = await get<Match[]>('api/v1/reverse-geocode', {
    place: latLon(point), type: 'ADDRESS', numResults: '1',
  }, signal);
  const address = matches[0];
  if (!address?.houseNumber || !address.street) return;
  const [lon, lat] = point;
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
  const transit = mode === 'TRANSIT';
  const { data: result, source } = await request<{ direct: Journey[]; itineraries: Journey[] }>('api/v6/plan', {
    fromPlace: latLon(from), toPlace: latLon(to),
    transitModes: transit ? options?.transitServices.join(',') || 'TRANSIT' : '',
    directModes: transit ? '' : mode,
    ...(!transit ? { maxDirectTime: '14400' } : {}),
    ...(options?.preference === 'accessible' ? { pedestrianProfile: 'WHEELCHAIR' } : {}),
    ...(mode === 'BIKE' && elevationCosts !== 'NONE' ? { elevationCosts } : {}),
    ...(timing.kind !== 'now' ? { time: timing.time, arriveBy: String(timing.kind === 'arrive') } : {}),
  }, signal);
  const journeys = transit ? result.itineraries : result.direct;
  if (source === 'transitous') for (const journey of journeys) journey.source = 'transitous';
  if (options?.preference === 'transfers') {
    journeys.sort((a, b) => (a.transfers ?? 0) - (b.transfers ?? 0));
  } else if (options?.preference === 'walking') {
    journeys.sort((a, b) => walkingDuration(a) - walkingDuration(b));
  } else if (options?.preference === 'shortest') {
    journeys.sort((a, b) => routeDistance(a) - routeDistance(b));
  } else if (transit && timing.kind === 'arrive') {
    journeys.sort((a, b) => Date.parse(b.startTime) - Date.parse(a.startTime));
  }
  return journeys.slice(0, 6);
}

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
  if (mode === 'TRANSIT') throw new Error('Choose walking, biking, or driving for multiple stops.');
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

/** How far ahead a station page looks, so a line that runs every hour or two still shows beside frequent ones. */
export const departureWindowSeconds = 2 * 60 * 60;

/**
 * Departures from a station: at least the next 24, and every one in the next two hours, sorted by time. The
 * station page builds its lines and its tabs by kind from these, so a busy kind can't push a rarer one out.
 */
export async function departures(place: Place) {
  // Known stop ids ask for those stops alone, so every kind that serves them is wanted. A lookup by position
  // can reach neighbouring stops, so there the place's own kind keeps the board to this stop's service.
  const mode = place.stopIds?.length ? '' : (lightRailNetwork !== undefined && place.network === lightRailNetwork)
    || place.kind === 'tram_stop' || place.kind === 'light_rail' ? 'TRAM'
    : place.kind === 'bus_stop' || place.kind === 'bus_station' ? 'BUS' : '';
  const options: Record<string, string> = { n: '24', window: String(departureWindowSeconds), ...(mode ? { mode } : {}) };
  const stops = place.stopIds?.length ? place.stopIds.map((stopId) => ({ ...options, stopId, radius: '0' })) : [
    { ...options, center: latLon(place.point), radius: '100' },
  ];
  const boards = await Promise.allSettled(stops.map((params) => get<{ stopTimes: Departure[] }>('api/v6/stoptimes', params)));
  const available = boards.flatMap((board) => board.status === 'fulfilled' ? [board.value] : []);
  if (!available.length && boards[0].status === 'rejected') throw boards[0].reason;
  const unique = new Map<string, Departure>();
  for (const departure of available.flatMap(({ stopTimes }) => stopTimes)) {
    if (!departure.place.departure || !Number.isFinite(Date.parse(departure.place.departure))) continue;
    const key = [departure.tripId ?? departure.routeShortName, departure.headsign, departure.place.departure].join('|');
    unique.set(key, departure);
  }
  return [...unique.values()].sort((a, b) => a.place.departure.localeCompare(b.place.departure));
}

export async function departureAlerts(place: Place, departures: Departure[]) {
  const { fetchedAt, alerts } = await get<{ fetchedAt: number; alerts: TransitAlert[] }>('api/transit-alerts', {});
  const now = Date.now();
  if (!Number.isFinite(fetchedAt) || now - fetchedAt > 5 * 60_000) return [];
  const seconds = now / 1000;
  // MOTIS prefixes ids with the feed's name from config/motis.yml (the region's id).
  const prefix = feedPrefix;
  const localId = (id: string) => id.startsWith(prefix) ? id.slice(prefix.length) : id;
  const routeNumber = (id: string) => localId(id).split('-')[0];
  const knownStops = new Set(place.stopIds?.map(localId));
  return alerts.filter(({ periods, entities }) => {
    if (periods.length && !periods.some(({ start, end }) => (!start || start <= seconds) && (!end || seconds < end))) return false;
    return entities.some(({ stopId, routeId, directionId, tripId, routeType }) => {
      if (stopId && !routeId && directionId == null && !tripId && routeType == null && knownStops.has(localId(stopId))) return true;
      if (!stopId && !routeId && !tripId && routeType == null) return false;
      return departures.some((row) => (!stopId || (row.place.stopId && localId(row.place.stopId) === localId(stopId)))
        && (!routeId || routeNumber(routeId) === routeNumber(row.routeId || row.routeShortName))
        && (directionId == null || String(directionId) === row.directionId)
        && (!tripId || row.tripId?.split(prefix).at(-1) === localId(tripId))
        && (routeType == null || routeType === row.routeType));
    });
  });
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
  for (let index = 0; index < length; index++) {
    lat += readDelta();
    lon += readDelta();
    result.push([lon / factor, lat / factor]);
  }
  decodedLines.set(line, result);
  return result;
}
