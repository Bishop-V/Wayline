import type { FeatureCollection } from 'geojson';
import { asset } from './region';

/** The rail lines file a server's data release writes. */
export const RAIL_LINES = 'rail-lines.geojson';
/** The name servers with data built by 0.3.0 and before still use. */
const OLD_RAIL_LINES = 'ctrain.geojson';

/** The light rail, subway and tram lines, from the new file name or else the old one. */
export async function loadRailLines(fetcher: typeof fetch = fetch): Promise<FeatureCollection> {
  for (const file of [RAIL_LINES, OLD_RAIL_LINES]) {
    const response = await fetcher(asset(file));
    if (response.ok) return response.json() as Promise<FeatureCollection>;
  }
  throw new Error('Rail lines are unavailable.');
}
