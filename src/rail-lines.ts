import type { FeatureCollection, Position } from 'geojson';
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

let loaded: Promise<FeatureCollection> | undefined;
/** The same lines, read once for the page. A failed read is tried again next time. */
export function railLinesOnce(): Promise<FeatureCollection> {
  loaded ??= loadRailLines().catch((error: unknown) => {
    loaded = undefined;
    throw error;
  });
  return loaded;
}

/**
 * True when one of the region's own lines, by the numbers its settings give them, crosses the box around the view.
 * A file that numbers none of its lines holds only the region's, so all of it counts.
 */
export function linesInView({ features }: FeatureCollection, numbers: string[],
  [[west, south], [east, north]]: [Position, Position]): boolean {
  const numbered = features.some(({ properties }) => properties?.route_short_name);
  return features.some(({ geometry, properties }) => {
    if (numbered && !numbers.includes(properties?.route_short_name)) return false;
    const lines = geometry.type === 'LineString' ? [geometry.coordinates]
      : geometry.type === 'MultiLineString' ? geometry.coordinates : [];
    return lines.some((line) => {
      const lons = line.map(([lon]) => lon);
      const lats = line.map(([, lat]) => lat);
      return Math.min(...lons) <= east && Math.max(...lons) >= west
        && Math.min(...lats) <= north && Math.max(...lats) >= south;
    });
  });
}
