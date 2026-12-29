// Finds cities, places, streets and stations by name anywhere. The configured region's own index and MOTIS only
// know the region, so this is what finds Vancouver, a station in another city or a street there. It asks this
// site's Wayline server, whose search reads its own data and then a worldwide geocoder.
import type { Place, PlaceBounds, Point } from './places';
import { ServerProblem, serverSearch, serverSearchSuggest, thisSite } from './server-api';
import type { SearchResult } from './server-api';
import { lookupTimeLimit, timeLimit } from './time-limit';

const unique = (parts: (string | undefined)[], name: string) => {
  const seen = new Set([name.toLowerCase()]);
  return parts.filter((part): part is string => {
    const key = part?.trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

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
    ...(result.review_snippet ? { reviewSnippet: result.review_snippet } : {}),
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

/** The server's answer, or undefined when this site's server couldn't give one. */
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
    // Too many at once isn't an answer either, so the same search is asked again once the pause is over.
    if (error instanceof ServerProblem && error.slug === 'rate-limited') pausedUntil = Date.now() + 10_000;
    return;
  }
}

/** What `worldSearch` answers with when nothing could, as against an empty answer from a search that ran. */
export const unanswered: readonly Place[] = Object.freeze([]);

const cache = new Map<string, Promise<Place[]>>();
let pausedUntil = 0;

/**
 * Places anywhere whose name matches the text, preferring those near the map's centre. Fails quietly to `unanswered`.
 * Answers are cached for the page's life, and the server spaces requests to the shared geocoder.
 */
export function worldSearch(text: string, center: Point, limit = 8): Promise<Place[]> {
  const q = text.replace(/\s+/g, ' ').trim();
  if (q.length < 3) return Promise.resolve([]);
  if (Date.now() < pausedUntil) return Promise.resolve(unanswered as Place[]);
  const key = [q, near(center[1]), near(center[0]), limit].join('\n').toLowerCase();
  let request = cache.get(key);
  if (!request) {
    request = fromServer(q, center, limit).then((found) => {
      if (found) return found;
      cache.delete(key);
      return unanswered as Place[];
    });
    cache.set(key, request);
    if (cache.size > 200) cache.delete(cache.keys().next().value!);
  }
  return request;
}
