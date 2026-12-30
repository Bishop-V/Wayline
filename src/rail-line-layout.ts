import type { Feature, FeatureCollection, LineString, MultiPolygon, Position } from 'geojson';

type Edge = [Position, Position];
type Box = [west: number, south: number, east: number, north: number];
type EdgeEntry = { from: Position; to: Position; colours: Map<string, string | undefined> };
type Corridor = { colours: [string, string | undefined][]; edges: Edge[] };

const featureLines = (geometry: Feature['geometry']): Position[][] =>
  geometry.type === 'LineString' ? [geometry.coordinates]
    : geometry.type === 'MultiLineString' ? geometry.coordinates : [];

const pointKey = ([lon, lat]: Position) => `${lon},${lat}`;

const canonicalEdge = (a: Position, b: Position): [string, Position, Position] => {
  const ka = pointKey(a), kb = pointKey(b);
  return ka <= kb ? [`${ka}|${kb}`, a, b] : [`${kb}|${ka}`, b, a];
};

function addLineEdges(edges: Map<string, EdgeEntry>, line: Position[], colorKey: string, rawColour?: string) {
  for (let i = 0; i < line.length - 1; i++) {
    const [key, from, to] = canonicalEdge(line[i], line[i + 1]);
    if (from[0] === to[0] && from[1] === to[1]) continue;
    let entry = edges.get(key);
    if (!entry) { entry = { from, to, colours: new Map() }; edges.set(key, entry); }
    if (!entry.colours.has(colorKey)) entry.colours.set(colorKey, rawColour);
  }
}

function groupCorridors(edges: Map<string, EdgeEntry>): Corridor[] {
  const corridors = new Map<string, Corridor>();
  for (const { from, to, colours } of edges.values()) {
    const ordered = [...colours.entries()].sort(([a], [b]) => a.localeCompare(b));
    const groupKey = ordered.map(([key]) => key).join('|');
    let group = corridors.get(groupKey);
    if (!group) { group = { colours: ordered, edges: [] }; corridors.set(groupKey, group); }
    group.edges.push([from, to]);
  }
  return [...corridors.values()];
}

function buildAdjacency(keys: [string, string][]): Map<string, number[]> {
  const adjacency = new Map<string, number[]>();
  const add = (node: string, index: number) => {
    const list = adjacency.get(node);
    if (list) list.push(index);
    else adjacency.set(node, [index]);
  };
  keys.forEach(([ka, kb], index) => { add(ka, index); add(kb, index); });
  return adjacency;
}

function takeUnused(adjacency: Map<string, number[]>, used: Uint8Array, node: string): number | undefined {
  const list = adjacency.get(node);
  while (list?.length) {
    const index = list.pop()!;
    if (!used[index]) return index;
  }
  return undefined;
}

function walkChain(
  edges: Edge[], keys: [string, string][], adjacency: Map<string, number[]>,
  used: Uint8Array, startEdge: number, startNode: string,
): Position[] {
  used[startEdge] = 1;
  const [a, b] = edges[startEdge];
  const [ka, kb] = keys[startEdge];
  const forward = startNode === ka;
  const chain: Position[] = forward ? [a, b] : [b, a];
  let tail = forward ? kb : ka;
  for (let next = takeUnused(adjacency, used, tail); next !== undefined; next = takeUnused(adjacency, used, tail)) {
    used[next] = 1;
    const [na, nb] = edges[next];
    const [nka, nkb] = keys[next];
    const stepForward = nka === tail;
    chain.push(stepForward ? nb : na);
    tail = stepForward ? nkb : nka;
  }
  return chain;
}

/** Chains undirected edges into continuous polylines, starting from endpoints and junctions first. */
function chainUndirectedEdges(edges: Edge[]): Position[][] {
  const keys = edges.map(([a, b]): [string, string] => [pointKey(a), pointKey(b)]);
  const adjacency = buildAdjacency(keys);
  const used = new Uint8Array(edges.length);
  const chains: Position[][] = [];
  for (const [node, list] of adjacency) {
    if (list.length === 2) continue;
    for (let edge = takeUnused(adjacency, used, node); edge !== undefined; edge = takeUnused(adjacency, used, node)) {
      chains.push(walkChain(edges, keys, adjacency, used, edge, node));
    }
  }
  for (let i = 0; i < edges.length; i++) {
    if (!used[i]) chains.push(walkChain(edges, keys, adjacency, used, i, keys[i][0]));
  }
  return chains;
}

/**
 * Offsets rail lines that share the same track corridor in different colours so neither covers the other,
 * while deduplicating opposing directions of the same colour on one edge.
 */
export function layoutRailLines(data: FeatureCollection): FeatureCollection<LineString> {
  const edges = new Map<string, EdgeEntry>();
  for (const feature of data.features) {
    const rawColour = typeof feature.properties?.colour === 'string' ? feature.properties.colour.trim() : undefined;
    const colorKey = (rawColour ?? '').toLowerCase();
    for (const line of featureLines(feature.geometry)) addLineEdges(edges, line, colorKey, rawColour);
  }
  const features: Feature<LineString>[] = [];
  for (const { colours, edges: corridorEdges } of groupCorridors(edges)) {
    const count = colours.length;
    for (const coordinates of chainUndirectedEdges(corridorEdges)) {
      colours.forEach(([, colour], index) => {
        features.push({
          type: 'Feature',
          properties: { ...(colour ? { colour } : {}), offset: count > 1 ? index - (count - 1) / 2 : 0 },
          geometry: { type: 'LineString', coordinates },
        });
      });
    }
  }
  return { type: 'FeatureCollection', features };
}

function featureBounds(geometry: Feature['geometry']): Box | undefined {
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const line of featureLines(geometry)) {
    for (const [lon, lat] of line) {
      if (lon < west) west = lon;
      if (lon > east) east = lon;
      if (lat < south) south = lat;
      if (lat > north) north = lat;
    }
  }
  return Number.isFinite(west) ? [west, south, east, north] : undefined;
}

const boxesNear = (a: Box, b: Box, gap: number) =>
  a[0] - gap <= b[2] && a[2] + gap >= b[0] && a[1] - gap <= b[3] && a[3] + gap >= b[1];

function mergeBoxes(boxes: Box[], gap: number): Box[] {
  const merged: Box[] = [];
  for (const box of boxes) {
    let current: Box = [...box];
    for (let i = merged.length - 1; i >= 0; i--) {
      const other = merged[i];
      if (!boxesNear(current, other, gap)) continue;
      current = [Math.min(current[0], other[0]), Math.min(current[1], other[1]),
        Math.max(current[2], other[2]), Math.max(current[3], other[3])];
      merged.splice(i, 1);
    }
    merged.push(current);
  }
  return merged;
}

/**
 * Per-network padded bounding boxes for the server's rail lines, used to mask the basemap's generic
 * transit fallback so fallback colours never bleed beside mapped route colours.
 */
export function railLineCoverage(data: FeatureCollection): Feature<MultiPolygon> | undefined {
  const boxes = data.features.map((feature) => featureBounds(feature.geometry)).filter((box): box is Box => box !== undefined);
  if (!boxes.length) return undefined;
  const pad = 0.02;
  return {
    type: 'Feature',
    properties: {},
    geometry: {
      type: 'MultiPolygon',
      coordinates: mergeBoxes(boxes, 0.15).map(([w, s, e, n]) => [[
        [w - pad, s - pad], [e + pad, s - pad], [e + pad, n + pad], [w - pad, n + pad], [w - pad, s - pad],
      ]]),
    },
  };
}
