import type { Feature, FeatureCollection, LineString, MultiPolygon, Position } from 'geojson';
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

const featureLines = (geometry: Feature['geometry']): Position[][] =>
  geometry.type === 'LineString' ? [geometry.coordinates]
    : geometry.type === 'MultiLineString' ? geometry.coordinates : [];

const pointKey = ([lon, lat]: Position) => `${lon},${lat}`;
const edgeKey = (a: Position, b: Position): [string, Position, Position] => {
  const ka = pointKey(a), kb = pointKey(b);
  return ka <= kb ? [`${ka}|${kb}`, a, b] : [`${kb}|${ka}`, b, a];
};

/**
 * Offsets rail lines that share the same track corridor in different colours so neither covers the other,
 * while deduplicating opposing directions of the same colour on one edge.
 */
export function layoutRailLines(data: FeatureCollection): FeatureCollection<LineString> {
  const edgeColors = new Map<string, { from: Position; to: Position; colours: Map<string, string | undefined> }>();
  for (const feature of data.features) {
    const rawColour = typeof feature.properties?.colour === 'string' ? feature.properties.colour.trim() : undefined;
    const colorKey = (rawColour ?? '').toLowerCase();
    for (const line of featureLines(feature.geometry)) {
      for (let i = 0; i < line.length - 1; i++) {
        const [key, from, to] = edgeKey(line[i], line[i + 1]);
        if (from[0] === to[0] && from[1] === to[1]) continue;
        let edge = edgeColors.get(key);
        if (!edge) { edge = { from, to, colours: new Map() }; edgeColors.set(key, edge); }
        if (!edge.colours.has(colorKey)) edge.colours.set(colorKey, rawColour);
      }
    }
  }
  // Group edges by identical colour set so each shared corridor chains into one consistently oriented polyline.
  const corridors = new Map<string, { colours: [string, string | undefined][]; edges: [Position, Position][] }>();
  for (const { from, to, colours } of edgeColors.values()) {
    const ordered = [...colours.entries()].sort(([a], [b]) => a.localeCompare(b));
    const groupKey = ordered.map(([key]) => key).join('|');
    let group = corridors.get(groupKey);
    if (!group) { group = { colours: ordered, edges: [] }; corridors.set(groupKey, group); }
    group.edges.push([from, to]);
  }
  const features: Feature<LineString>[] = [];
  for (const { colours, edges } of corridors.values()) {
    const count = colours.length;
    for (const coordinates of chainUndirectedEdges(edges)) {
      colours.forEach(([, colour], index) => {
        const offset = count > 1 ? index - (count - 1) / 2 : 0;
        features.push({
          type: 'Feature',
          properties: { ...(colour ? { colour } : {}), offset },
          geometry: { type: 'LineString', coordinates },
        });
      });
    }
  }
  return { type: 'FeatureCollection', features };
}

/** Chains undirected edges into continuous polylines, starting from endpoints and junctions first. */
function chainUndirectedEdges(edges: [Position, Position][]): Position[][] {
  const adjacency = new Map<string, number[]>();
  const keys = edges.map(([a, b]): [string, string] => [pointKey(a), pointKey(b)]);
  keys.forEach(([ka, kb], i) => {
    (adjacency.get(ka) ?? adjacency.set(ka, []).get(ka)!).push(i);
    (adjacency.get(kb) ?? adjacency.set(kb, []).get(kb)!).push(i);
  });
  const used = new Uint8Array(edges.length);
  const takeAt = (node: string): number | undefined => {
    const list = adjacency.get(node);
    while (list?.length) {
      const idx = list.pop()!;
      if (!used[idx]) return idx;
    }
  };
  const walkFrom = (startEdge: number, startNode: string): Position[] => {
    used[startEdge] = 1;
    const [a, b] = edges[startEdge];
    const [ka, kb] = keys[startEdge];
    const chain: Position[] = startNode === ka ? [a, b] : [b, a];
    let tail = startNode === ka ? kb : ka;
    while (true) {
      const next = takeAt(tail);
      if (next === undefined) break;
      used[next] = 1;
      const [na, nb] = edges[next];
      const [nka, nkb] = keys[next];
      if (nka === tail) { chain.push(nb); tail = nkb; }
      else { chain.push(na); tail = nka; }
    }
    return chain;
  };
  const chains: Position[][] = [];
  for (const [node, list] of adjacency) {
    if (list.length === 2) continue;
    let edge = takeAt(node);
    while (edge !== undefined) {
      chains.push(walkFrom(edge, node));
      edge = takeAt(node);
    }
  }
  for (let i = 0; i < edges.length; i++) {
    if (!used[i]) chains.push(walkFrom(i, keys[i][0]));
  }
  return chains;
}

/**
 * Per-network padded bounding boxes for the server's rail lines, used to mask the basemap's generic
 * transit fallback so fallback colours never bleed beside mapped route colours.
 */
export function railLineCoverage(data: FeatureCollection): Feature<MultiPolygon> | undefined {
  type Box = [west: number, south: number, east: number, north: number];
  const boxes: Box[] = [];
  for (const feature of data.features) {
    let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
    for (const line of featureLines(feature.geometry)) {
      for (const [lon, lat] of line) {
        if (lon < west) west = lon;
        if (lon > east) east = lon;
        if (lat < south) south = lat;
        if (lat > north) north = lat;
      }
    }
    if (Number.isFinite(west)) boxes.push([west, south, east, north]);
  }
  if (!boxes.length) return;
  const gap = 0.15;
  const pad = 0.02;
  const merged: Box[] = [];
  for (const box of boxes) {
    let current: Box = [...box];
    for (let i = merged.length - 1; i >= 0; i--) {
      const other = merged[i];
      if (current[0] - gap <= other[2] && current[2] + gap >= other[0]
        && current[1] - gap <= other[3] && current[3] + gap >= other[1]) {
        current = [Math.min(current[0], other[0]), Math.min(current[1], other[1]),
          Math.max(current[2], other[2]), Math.max(current[3], other[3])];
        merged.splice(i, 1);
      }
    }
    merged.push(current);
  }
  return {
    type: 'Feature',
    properties: {},
    geometry: {
      type: 'MultiPolygon',
      coordinates: merged.map(([w, s, e, n]) => [[
        [w - pad, s - pad], [e + pad, s - pad], [e + pad, n + pad], [w - pad, n + pad], [w - pad, s - pad],
      ]]),
    },
  };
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
    return featureLines(geometry).some((line) => {
      const lons = line.map(([lon]) => lon);
      const lats = line.map(([, lat]) => lat);
      return Math.min(...lons) <= east && Math.max(...lons) >= west
        && Math.min(...lats) <= north && Math.max(...lats) >= south;
    });
  });
}
