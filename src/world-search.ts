// Finds cities, places, streets and stations by name anywhere, through this site's /api/geocode endpoint
// (a Photon geocoder over OpenStreetMap data). The configured region's own index and MOTIS only know the region,
// so this is what finds Vancouver, a station in another city or a street there.
import type { Place, Point } from './places';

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

const cache = new Map<string, Promise<Place[]>>();
let pausedUntil = 0;

/**
 * Places anywhere whose name matches the text, preferring those near the map's centre. Fails quietly to no places.
 * Answers are cached for the page's life, and the server spaces requests to the shared geocoder.
 */
export function worldSearch(text: string, center: Point, zoom?: number, limit = 8): Promise<Place[]> {
  const q = text.replace(/\s+/g, ' ').trim();
  if (q.length < 3 || Date.now() < pausedUntil) return Promise.resolve([]);
  const params = new URLSearchParams({
    q, lat: center[1].toFixed(1), lon: center[0].toFixed(1), limit: String(limit),
    ...(zoom !== undefined && Number.isFinite(zoom) ? { zoom: String(Math.round(zoom)) } : {}),
  });
  const key = params.toString().toLowerCase();
  let request = cache.get(key);
  if (!request) {
    const url = new URL(import.meta.env.BASE_URL + 'api/geocode', document.baseURI);
    url.search = params.toString();
    request = fetch(url, { headers: { Accept: 'application/json' } }).then(async (response) => {
      if (response.status === 429 || response.status === 503) pausedUntil = Date.now() + 10_000;
      if (!response.ok) throw new Error('Search beyond the region is unavailable.');
      const body = await response.json() as { features?: Feature[] };
      return (body.features ?? []).flatMap((feature) => worldPlace(feature) ?? []);
    }).catch(() => {
      cache.delete(key);
      return [];
    });
    cache.set(key, request);
    if (cache.size > 200) cache.delete(cache.keys().next().value!);
  }
  return request;
}
