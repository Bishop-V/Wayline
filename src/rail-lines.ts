import type { FeatureCollection, Position } from 'geojson';
import type { ExpressionSpecification } from 'maplibre-gl';
import { asset } from './region';

/** The rail lines file a server's data release writes. */
export const RAIL_LINES = 'rail-lines.geojson';
/** The name servers with data built by 0.3.0 and before still use. */
const OLD_RAIL_LINES = 'ctrain.geojson';

/** The colour of a line whose mapped colour is missing or unreadable. */
const PLAIN_LINE = '#784c78';

/** Shades for lines mapped with a plain colour name, which a browser would draw at full strength. The legend uses them too. */
export const lineShades: Record<string, string> = {
  red: '#ba2f50', blue: '#255b9f', green: '#2e8b57', yellow: '#d4a017', orange: '#e07b24', purple: PLAIN_LINE,
};

/** Each line in its own mapped colour. On the dark map a very dark one is mixed with white, which keeps its hue. */
export function railLineColor(dark: boolean): ExpressionSpecification {
  const mapped: ExpressionSpecification = ['match', ['downcase', ['to-string', ['get', 'colour']]],
    ...Object.entries(lineShades).flat(), ['to-string', ['get', 'colour']]] as unknown as ExpressionSpecification;
  const own: ExpressionSpecification = ['case', ['to-boolean', ['get', 'colour']], ['to-color', mapped, PLAIN_LINE], ['to-color', PLAIN_LINE]];
  if (!dark) return own;
  const part = (index: number): ExpressionSpecification => ['at', index, ['var', 'rgba']];
  const lifted = (index: number): ExpressionSpecification => ['+', part(index), ['*', 0.45, ['-', 255, part(index)]]];
  const brightness: ExpressionSpecification = ['+', ['*', 0.2126, part(0)], ['*', 0.7152, part(1)], ['*', 0.0722, part(2)]];
  return ['let', 'rgba', ['to-rgba', own], ['case', ['<', brightness, 40], ['rgb', lifted(0), lifted(1), lifted(2)], own]];
}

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
