// Finds cities, places, streets and stations by name anywhere. The configured region's own index and MOTIS only
// know the region, so this is what finds Vancouver, a station in another city or a street there. It asks this
// site's Wayline server first, whose search reads its own data and then a worldwide geocoder, and falls back to
// the older /api/geocode endpoint (a Photon geocoder over OpenStreetMap data) when the server has no search.
import type { Place, PlaceBounds, Point } from './places';
import { ServerProblem, serverSearch, serverSearchSuggest, thisSite } from './server-api';
import type { SearchResult } from './server-api';
import { lookupTimeLimit, timeLimit } from './time-limit';

type Properties = {
  osm_type?: string; osm_id?: number; osm_key?: string; osm_value?: string; type?: string;
  name?: string; housenumber?: string; street?: string; city?: string; district?: string; county?: string;
  state?: string; country?: string;
};
type Feature = { geometry?: { type?: string; coordinates?: unknown }; properties?: Properties };

const osmTypes: Record<string, string> = { N: 'node', W: 'way', R: 'relation' };
const placeKinds = new Set(['country', 'state', 'province', 'region', 'city', 'town', 'village', 'hamlet',
  'suburb', 'neighbourhood', 'quarter', 'locality', 'county', 'island']);
const layerKinds: Record<string, string> = { country: 'country', state: 'state', county: 'county', city: 'city', district: 'suburb' };
const stationValues = new Set(['station', 'halt']);

function kindOf({ osm_key: key = '', osm_value: value = '', type, name }: Properties) {
  if (key === 'place' && placeKinds.has(value)) return value === 'province' ? 'state' : value;
  if (key === 'boundary' && type && layerKinds[type]) return layerKinds[type];
  if ((key === 'railway' || key === 'public_transport') && stationValues.has(value)) return 'station';
  if (key === 'railway' && value === 'tram_stop') return 'tram_stop';
  if (key === 'highway' && value === 'bus_stop') return 'bus_stop';
  if (key === 'highway' || type === 'street') return 'street';
  if (type === 'house' && !name) return 'address';
  return value && value !== 'yes' ? value : type ?? 'place';
}

const unique = (parts: (string | undefined)[], name: string) => {
  const seen = new Set([name.toLowerCase()]);
  return parts.filter((part): part is string => {
    const key = part?.trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

/** One geocoder answer as a Wayline place, or undefined when it has no name or position. Exported for tests. */
export function worldPlace(feature: Feature): Place | undefined {
  const properties = feature.properties ?? {};
  const coordinates = feature.geometry?.type === 'Point' ? feature.geometry.coordinates : undefined;
  if (!Array.isArray(coordinates)) return;
  const [lon, lat] = coordinates.map(Number);
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
  const { housenumber, street } = properties;
  const address = housenumber && street ? `${housenumber} ${street}` : undefined;
  const name = properties.name?.trim() || address || street?.trim();
  if (!name) return;
  const kind = kindOf(properties);
  const type = osmTypes[properties.osm_type ?? ''];
  const osm = type && Number.isInteger(properties.osm_id) && properties.osm_id! > 0 ? `${type}/${properties.osm_id}` : undefined;
  // Towns and regions are told apart by what they're in; anything else by its town first.
  const area = (placeKinds.has(kind) || kind === 'county'
    ? unique([properties.state, properties.country], name)
    : unique([properties.city ?? properties.county, properties.state], name)).join(', ');
  return {
    id: osm ? 'osm:' + osm : ['world', name, lon.toFixed(5), lat.toFixed(5)].join(':'),
    name, point: [lon, lat], kind, source: 'world',
    ...(osm ? { osm } : {}),
    ...(area ? { area } : {}),
    ...(address ? { address, houseNumber: housenumber, street } : street && kind !== 'street' ? { street } : {}),
  };
}

const serverTypes: Record<string, string> = { node: 'node', way: 'way', relation: 'relation' };

/** One of the Wayline server's search results as a Wayline place. Exported for tests. */
export function serverResultPlace(result: SearchResult): Place | undefined {
  const name = result.name.trim();
  const { lat, lon } = result;
  if (!name || !Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
  const [source, type, number] = result.id.split(':');
  const osm = source === 'osm' && serverTypes[type] && /^[1-9]\d*$/.test(number ?? '') ? `${type}/${number}` : undefined;
  const kind = result.kind?.trim() || (result.type === 'address' ? 'address' : result.type === 'area' ? 'locality' : 'place');
  const area = unique(result.areas.slice(0, 2), name).join(', ');
  return {
    id: osm ? 'osm:' + osm : ['world', name, lon.toFixed(5), lat.toFixed(5)].join(':'),
    name, point: [lon, lat], kind,
    // The server's own index is this site's data, ranked with the region's places; only what it got from the
    // worldwide geocoder counts as from beyond the area.
    ...(result.found_in === 'worldwide' ? { source: 'world' as const } : {}),
    ...(osm ? { osm } : {}),
    ...(area ? { area } : {}),
    ...(result.type === 'address' ? { address: name } : {}),
    ...(result.estimated ? { estimated: true as const } : {}),
    ...(result.couriers?.length ? { couriers: result.couriers } : {}),
  };
}

/**
 * The map's position as this site's server is told it, to about 1 km, so "nearest" is measured from the view. The
 * server rounds it to about 10 km before anything is asked of the worldwide geocoder.
 */
const near = (degrees: number) => degrees.toFixed(2);

/** Suggestions from this site's index while typing, or undefined when its server can't answer. */
export async function worldSuggestions(text: string, center: Point, limit = 5, signal?: AbortSignal): Promise<Place[] | undefined> {
  try {
    const answer = await serverSearchSuggest(thisSite(), {
      q: text, lat: near(center[1]), lon: near(center[0]), limit: String(Math.min(limit, 10)),
    }, { signal: timeLimit(lookupTimeLimit, signal) });
    return answer.results.flatMap((result) => serverResultPlace(result) ?? []);
  } catch {
    return undefined;
  }
}

/** The area a search named, as in "coffee oslo": what was looked for there and what the server found. */
export type SearchedArea = { name: string; what: string; point: Point; bounds: PlaceBounds; places: Place[] };

const areas = new WeakMap<Place[], SearchedArea>();

/** The area behind an answer from `worldSearch`, when the server read the search as naming one. */
export const searchedArea = (places: Place[]) => areas.get(places);

/** The server's answer, or undefined when this site's server has no search, so the older endpoint is asked. */
async function fromServer(q: string, center: Point, limit: number) {
  try {
    const answer = await serverSearch(thisSite(), {
      q, lat: near(center[1]), lon: near(center[0]), limit: String(Math.min(limit, 20)),
    }, { signal: timeLimit(lookupTimeLimit) });
    const places = answer.results.flatMap((result) => serverResultPlace(result) ?? []);
    if (answer.area) {
      const { name, what, lat, lon, bbox: [west, south, east, north] } = answer.area;
      areas.set(places, { name, what, point: [lon, lat], bounds: [[west, south], [east, north]], places });
    }
    return places;
  } catch (error) {
    if (error instanceof ServerProblem && error.slug === 'rate-limited') {
      pausedUntil = Date.now() + 10_000;
      return [];
    }
    return;
  }
}

async function fromGeocoder(params: URLSearchParams) {
  const url = new URL(import.meta.env.BASE_URL + 'api/geocode', document.baseURI);
  url.search = params.toString();
  const response = await fetch(url, { headers: { Accept: 'application/json' }, signal: timeLimit(lookupTimeLimit) });
  if (response.status === 429 || response.status === 503) pausedUntil = Date.now() + 10_000;
  if (!response.ok) throw new Error('Search beyond the region is unavailable.');
  const body = await response.json() as { features?: Feature[] };
  return (body.features ?? []).flatMap((feature) => worldPlace(feature) ?? []);
}

/** What `worldSearch` answers with when nothing could, as against an empty answer from a search that ran. */
export const unanswered: readonly Place[] = Object.freeze([]);

const cache = new Map<string, Promise<Place[]>>();
let pausedUntil = 0;

/**
 * Places anywhere whose name matches the text, preferring those near the map's centre. Fails quietly to no places.
 * Answers are cached for the page's life, and the server spaces requests to the shared geocoder.
 */
export function worldSearch(text: string, center: Point, zoom?: number, limit = 8): Promise<Place[]> {
  const q = text.replace(/\s+/g, ' ').trim();
  if (q.length < 3) return Promise.resolve([]);
  if (Date.now() < pausedUntil) return Promise.resolve(unanswered as Place[]);
  const params = new URLSearchParams({
    q, lat: near(center[1]), lon: near(center[0]), limit: String(limit),
    ...(zoom !== undefined && Number.isFinite(zoom) ? { zoom: String(Math.round(zoom)) } : {}),
  });
  const key = params.toString().toLowerCase();
  let request = cache.get(key);
  if (!request) {
    request = fromServer(q, center, limit).then((found) => found ?? fromGeocoder(params)).catch(() => {
      cache.delete(key);
      return unanswered as Place[];
    });
    cache.set(key, request);
    if (cache.size > 200) cache.delete(cache.keys().next().value!);
  }
  return request;
}
