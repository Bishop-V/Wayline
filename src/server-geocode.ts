// Typed text looked up on this site's Wayline server: its stops, where the server's own data answers as well as
// MOTIS's geocoder does. `/search` covers addresses and places.
import { visitorLanguage } from './language';
import type { Place, Point } from './places';
import { getJson, thisSite, thisSiteMeta } from './server-api';
import { lookupTimeLimit, timeLimit } from './time-limit';

const railKinds = new Set(['rail', 'metro', 'light-rail']);
let capable: Promise<boolean> | undefined;

/** Whether this server has both a search index and timetables. Asked once per page, again after a failure. */
function serverHasBoth() {
  capable ??= thisSiteMeta().then(async ({ modules }) => modules.includes('search') && modules.includes('transit')
    // `covered` says whether there is a search index at all, so the position asked about doesn't matter.
    && (await getJson(thisSite(), '/api/wayline/v1/reverse', { query: { lat: '0', lon: '0' }, signal: timeLimit(lookupTimeLimit) })).covered)
    .catch(() => {
      capable = undefined;
      return false;
    });
  return capable;
}

/** The stops whose names match, or undefined where MOTIS should be asked instead. */
export async function serverStops(text: string, center: Point, signal?: AbortSignal): Promise<Place[] | undefined> {
  if (!await serverHasBoth()) return undefined;
  try {
    const { stops } = await getJson(thisSite(), '/api/wayline/v1/transit/stops', {
      query: { q: text.slice(0, 200), lat: center[1].toFixed(2), lon: center[0].toFixed(2), lang: visitorLanguage() },
      signal: timeLimit(lookupTimeLimit, signal),
    });
    return stops.map(({ id, name, location: [lon, lat], modes, areas }) => ({
      id: 'motis:' + id, name, point: [lon, lat], kind: modes.some((mode) => railKinds.has(mode)) ? 'station' : 'stop',
      area: areas[0], stopIds: [id], source: 'motis',
    }));
  } catch (error) {
    signal?.throwIfAborted();
    return undefined;
  }
}
