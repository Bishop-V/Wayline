// Small geometry helpers on longitude and latitude, accurate enough at the scale of a street.
import type { Graph, LonLat, OsmWay } from './osm-graph';

const metresPerDegree = 111_320;

/** Distance in metres between two points. */
export function metres([lon1, lat1]: LonLat, [lon2, lat2]: LonLat) {
  const x = (lon2 - lon1) * Math.cos(((lat1 + lat2) / 2) * Math.PI / 180);
  return Math.hypot(x, lat2 - lat1) * metresPerDegree;
}

/** The closest point on a segment to a point, and how far along the segment it is (0 to 1). */
export function closestOnSegment(point: LonLat, a: LonLat, b: LonLat): { loc: LonLat; t: number } {
  const scale = Math.cos(point[1] * Math.PI / 180);
  const ax = a[0] * scale; const ay = a[1];
  const dx = b[0] * scale - ax; const dy = b[1] - ay;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((point[0] * scale - ax) * dx + (point[1] - ay) * dy) / length)) : 0;
  return { loc: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], t };
}

/** Where on a way a point is closest: the position a new corner goes at, and the spot on the line. */
export function nearestSegment(graph: Graph, way: OsmWay, point: LonLat) {
  let best: { index: number; loc: LonLat; distance: number } | undefined;
  for (let i = 0; i < way.nodes.length - 1; i++) {
    const a = graph.node(way.nodes[i])?.loc;
    const b = graph.node(way.nodes[i + 1])?.loc;
    if (!a || !b) continue;
    const { loc } = closestOnSegment(point, a, b);
    const distance = metres(point, loc);
    if (!best || distance < best.distance) best = { index: i + 1, loc, distance };
  }
  return best;
}

/** The length of a line in metres. */
export function lineLength(points: LonLat[]) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += metres(points[i - 1], points[i]);
  return total;
}

/** The area of a ring in square metres. */
export function ringArea(points: LonLat[]) {
  if (points.length < 4) return 0;
  const lat = points[0][1];
  const scale = Math.cos(lat * Math.PI / 180) * metresPerDegree;
  let sum = 0;
  for (let i = 1; i < points.length; i++) {
    const [x1, y1] = points[i - 1];
    const [x2, y2] = points[i];
    sum += (x1 * scale) * (y2 * metresPerDegree) - (x2 * scale) * (y1 * metresPerDegree);
  }
  return Math.abs(sum / 2);
}

/** Whether segments ab and cd cross (touching at an end does not count). */
export function segmentsCross(a: LonLat, b: LonLat, c: LonLat, d: LonLat) {
  const orient = (p: LonLat, q: LonLat, r: LonLat) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = orient(c, d, a); const d2 = orient(c, d, b);
  const d3 = orient(a, b, c); const d4 = orient(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/**
 * Web Mercator tiles at one zoom covering a box, for loading the map data a piece at a time. The box can cross the
 * 180th meridian, given either as west > east or with longitudes past ±180, as a map view gives them.
 */
export function tilesCovering([west, south, east, north]: [number, number, number, number], zoom: number) {
  const n = 2 ** zoom;
  const column = (lon: number) => (lon + 180) / 360 * n;
  const y = (lat: number) => {
    const rad = Math.max(-85, Math.min(85, lat)) * Math.PI / 180;
    return Math.min(n - 1, Math.max(0, Math.floor((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2 * n)));
  };
  const first = Math.floor(column(west));
  // A tile's east edge belongs to the next tile, so a box ending exactly on an edge (such as 180) stops before it.
  const last = Math.max(first, Math.ceil(column(east < west ? east + 360 : east)) - 1);
  const columns = new Set<number>();
  for (let tx = first; tx <= last && columns.size < n; tx++) columns.add(((tx % n) + n) % n);
  const tiles: [number, number][] = [];
  for (const tx of columns) for (let ty = y(north); ty <= y(south); ty++) tiles.push([tx, ty]);
  return tiles;
}

/** The longitude and latitude box of a tile: west, south, east, north. */
export function tileBox(x: number, y: number, zoom: number): [number, number, number, number] {
  const n = 2 ** zoom;
  const lon = (tx: number) => tx / n * 360 - 180;
  const lat = (ty: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * ty / n))) * 180 / Math.PI;
  return [lon(x), lat(y + 1), lon(x + 1), lat(y)];
}
