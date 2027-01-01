import type { Feature, FeatureCollection, LineString, MultiPolygon, Position } from 'geojson';
import type { ExpressionSpecification, LineLayerSpecification } from 'maplibre-gl';
import { transitLinesMinZoom } from './map-overlay-style';
import { railLineColor } from './rail-lines';

type Edge = [Position, Position];
type Box = [west: number, south: number, east: number, north: number];
type EdgeEntry = { from: Position; to: Position; colours: Map<string, string | undefined> };
type Corridor = { colours: [string, string | undefined][]; edges: Edge[] };
type ChainGraph = { edges: Edge[]; keys: [string, string][]; adjacency: Map<string, number[]>; used: Uint8Array };

const featureLines = (geometry: Feature['geometry']): Position[][] =>
  geometry.type === 'LineString' ? [geometry.coordinates]
    : geometry.type === 'MultiLineString' ? geometry.coordinates : [];

const pointKey = ([lon, lat]: Position) => `${lon},${lat}`;

const canonicalEdge = (a: Position, b: Position): [string, Position, Position] => {
  const ka = pointKey(a), kb = pointKey(b);
  return ka <= kb ? [`${ka}|${kb}`, a, b] : [`${kb}|${ka}`, b, a];
};

function recordEdge(edges: Map<string, EdgeEntry>, a: Position, b: Position, colour?: string) {
  if (a[0] === b[0] && a[1] === b[1]) return;
  const [key, from, to] = canonicalEdge(a, b);
  const entry = edges.get(key) ?? { from, to, colours: new Map() };
  edges.set(key, entry);
  const colorKey = (colour ?? '').toLowerCase();
  if (!entry.colours.has(colorKey)) entry.colours.set(colorKey, colour);
}

function collectEdges(data: FeatureCollection): Map<string, EdgeEntry> {
  const edges = new Map<string, EdgeEntry>();
  for (const feature of data.features) {
    const raw = typeof feature.properties?.colour === 'string' ? feature.properties.colour.trim() : undefined;
    for (const line of featureLines(feature.geometry)) {
      for (let i = 0; i < line.length - 1; i++) recordEdge(edges, line[i], line[i + 1], raw);
    }
  }
  return edges;
}

function groupCorridors(edges: Map<string, EdgeEntry>): Corridor[] {
  const corridors = new Map<string, Corridor>();
  for (const { from, to, colours } of edges.values()) {
    const ordered = [...colours.entries()].sort(([a], [b]) => a.localeCompare(b));
    const groupKey = ordered.map(([key]) => key).join('|');
    const group = corridors.get(groupKey) ?? { colours: ordered, edges: [] };
    corridors.set(groupKey, group);
    group.edges.push([from, to]);
  }
  return [...corridors.values()];
}

function buildGraph(edges: Edge[]): ChainGraph {
  const keys = edges.map(([a, b]): [string, string] => [pointKey(a), pointKey(b)]);
  const adjacency = new Map<string, number[]>();
  const add = (node: string, index: number) => {
    const list = adjacency.get(node);
    if (list) list.push(index);
    else adjacency.set(node, [index]);
  };
  keys.forEach(([ka, kb], index) => { add(ka, index); add(kb, index); });
  return { edges, keys, adjacency, used: new Uint8Array(edges.length) };
}

function takeUnused(graph: ChainGraph, node: string): number | undefined {
  const list = graph.adjacency.get(node);
  while (list?.length) {
    const index = list.pop()!;
    if (!graph.used[index]) return index;
  }
  return undefined;
}

function walkChain(graph: ChainGraph, startEdge: number, startNode: string): Position[] {
  graph.used[startEdge] = 1;
  const [a, b] = graph.edges[startEdge];
  const [ka, kb] = graph.keys[startEdge];
  const chain: Position[] = startNode === ka ? [a, b] : [b, a];
  let tail = startNode === ka ? kb : ka;
  let next = takeUnused(graph, tail);
  while (next !== undefined) {
    graph.used[next] = 1;
    const [na, nb] = graph.edges[next];
    const [nka, nkb] = graph.keys[next];
    chain.push(nka === tail ? nb : na);
    tail = nka === tail ? nkb : nka;
    next = takeUnused(graph, tail);
  }
  return chain;
}

function walkChainsAtNode(graph: ChainGraph, node: string): Position[][] {
  const chains: Position[][] = [];
  let edge = takeUnused(graph, node);
  while (edge !== undefined) {
    chains.push(walkChain(graph, edge, node));
    edge = takeUnused(graph, node);
  }
  return chains;
}

/** Chains undirected edges into continuous polylines, starting from endpoints and junctions first. */
function chainUndirectedEdges(edges: Edge[]): Position[][] {
  const graph = buildGraph(edges);
  const open = [...graph.adjacency.entries()]
    .filter(([, list]) => list.length !== 2)
    .flatMap(([node]) => walkChainsAtNode(graph, node));
  const loops = edges.flatMap((_, i) => (graph.used[i] ? [] : [walkChain(graph, i, graph.keys[i][0])]));
  return [...open, ...loops];
}

function corridorFeatures({ colours, edges }: Corridor): Feature<LineString>[] {
  const count = colours.length;
  return chainUndirectedEdges(edges).flatMap((coordinates) => colours.map(([, colour], index): Feature<LineString> => ({
    type: 'Feature',
    properties: { ...(colour ? { colour } : {}), offset: count > 1 ? index - (count - 1) / 2 : 0 },
    geometry: { type: 'LineString', coordinates },
  })));
}

/**
 * Offsets rail lines that share the same track corridor in different colours so neither covers the other,
 * while deduplicating opposing directions of the same colour on one edge.
 */
export function layoutRailLines(data: FeatureCollection): FeatureCollection<LineString> {
  return {
    type: 'FeatureCollection',
    features: groupCorridors(collectEdges(data)).flatMap(corridorFeatures),
  };
}

function featureBounds(geometry: Feature['geometry']): Box | undefined {
  const points = featureLines(geometry).flat();
  if (!points.length) return undefined;
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const [lon, lat] of points) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  return [west, south, east, north];
}

const boxesNear = (a: Box, b: Box, gap: number) =>
  a[0] - gap <= b[2] && a[2] + gap >= b[0] && a[1] - gap <= b[3] && a[3] + gap >= b[1];

const unionBox = (a: Box, b: Box): Box => [
  Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3]),
];

function insertMergedBox(merged: Box[], box: Box, gap: number) {
  let current: Box = [...box];
  for (let i = merged.length - 1; i >= 0; i--) {
    if (!boxesNear(current, merged[i], gap)) continue;
    current = unionBox(current, merged[i]);
    merged.splice(i, 1);
  }
  merged.push(current);
}

/**
 * Per-network padded bounding boxes for the server's rail lines, used to mask the basemap's generic
 * transit fallback so fallback colours never bleed beside mapped route colours.
 */
export function railLineCoverage(data: FeatureCollection): Feature<MultiPolygon> | undefined {
  const boxes = data.features.map((feature) => featureBounds(feature.geometry)).filter((box): box is Box => box !== undefined);
  if (!boxes.length) return undefined;
  const merged: Box[] = [];
  for (const box of boxes) insertMergedBox(merged, box, 0.15);
  const pad = 0.02;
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

/** The drawing of the rail lines. A line with an `offset` sits that many of its widths aside, so lines on one track show side by side. */
export function railLineLayer(dark: boolean): LineLayerSpecification {
  const offset: ExpressionSpecification = ['coalesce', ['get', 'offset'], 0];
  // MapLibre takes the zoom only at the top of an expression, so each stop multiplies its own width.
  const grow = (times: ExpressionSpecification | number): ExpressionSpecification =>
    ['interpolate', ['linear'], ['zoom'], 10, ['*', times, 2.5], 13, ['*', times, 4.5], 16, ['*', times, 6]];
  return {
    id: 'rail-lines', type: 'line', source: 'rail-lines', minzoom: transitLinesMinZoom,
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-width': grow(1), 'line-offset': grow(offset), 'line-color': railLineColor(dark) },
  };
}
