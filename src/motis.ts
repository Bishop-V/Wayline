import type { Place, Point } from './places';

export type Mode = 'WALK' | 'BIKE' | 'TRANSIT' | 'CAR';
type Match = { id: string; name: string; lat: number; lon: number; type: string; category?: string; areas: { name: string }[] };
type EncodedLine = { points: string; precision: number; length: number };
export type Step = { relativeDirection: string; streetName?: string; distance: number; exit?: number };
export type Leg = {
  mode: string;
  duration: number;
  distance?: number;
  startTime: string;
  endTime: string;
  from: { name: string; lat: number; lon: number };
  to: { name: string; lat: number; lon: number };
  routeShortName?: string;
  routeLongName?: string;
  headsign?: string;
  legGeometry: EncodedLine;
  steps?: Step[];
};
export type Journey = { duration: number; startTime: string; endTime: string; legs: Leg[] };
export type Departure = {
  mode: string;
  routeShortName: string;
  headsign: string;
  realTime: boolean;
  place: { name: string; departure: string };
};

const base = new URL(import.meta.env.BASE_URL, document.baseURI);
const latLon = ([lon, lat]: Point) => [lat.toFixed(6), lon.toFixed(6)].join(',');

async function get<T>(path: string, params: Record<string, string>, signal?: AbortSignal): Promise<T> {
  const url = new URL(path, base);
  url.search = new URLSearchParams(params).toString();
  const response = await fetch(url, { signal, cache: 'no-store', headers: { Accept: 'application/json' } }).catch((error) => {
    if (signal?.aborted) throw error;
    throw new Error('The local MOTIS service is unavailable.');
  });
  if (response.status === 400) throw new Error('The journey planner could not use these endpoints.');
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('The local MOTIS service is unavailable.');
  }
  return response.json() as Promise<T>;
}

export async function geocode(text: string, center: Point, signal?: AbortSignal): Promise<Place[]> {
  const matches = await get<Match[]>('api/v1/geocode', {
    text, place: latLon(center), language: 'en', numResults: '10',
  }, signal);
  return matches.filter((match) => match.name && Number.isFinite(match.lon) && Number.isFinite(match.lat))
    .map((match) => ({
      id: 'motis:' + (match.id || [match.type, match.name, match.lon, match.lat].join(':')),
      name: match.name,
      point: [match.lon, match.lat],
      kind: match.category && match.category !== 'none' ? match.category.replace(/_\d+$/, '') : match.type.toLowerCase(),
      area: match.areas[0]?.name,
      source: 'motis',
    }));
}

export async function plan(from: Point, to: Point, mode: Mode, depart: string, signal: AbortSignal): Promise<Journey[]> {
  const transit = mode === 'TRANSIT';
  const result = await get<{ direct: Journey[]; itineraries: Journey[] }>('api/v6/plan', {
    fromPlace: latLon(from), toPlace: latLon(to),
    transitModes: transit ? 'TRANSIT' : '',
    directModes: transit ? '' : mode,
    ...(!transit ? { maxDirectTime: '14400' } : {}),
    ...(depart ? { time: depart } : {}),
  }, signal);
  return (transit ? result.itineraries : result.direct).slice(0, 6);
}

export async function departures(place: Place) {
  const result = await get<{ stopTimes: Departure[] }>('api/v6/stoptimes', {
    center: latLon(place.point), radius: '100', n: '6',
  });
  return result.stopTimes.filter((departure) => departure.place.departure).slice(0, 6);
}

export function decodeLine({ points, precision, length }: EncodedLine): Point[] {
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
  return result;
}
