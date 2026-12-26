import type { ExpressionSpecification, GeoJSONSource, GeoJSONSourceSpecification, LayerSpecification, Map as MapLibreMap } from 'maplibre-gl';
import { roadWidth, widthAt } from './map-detail';

/**
 * Rounds the corners where streets meet close in. The basemap carries each street as a centre line, so two wide lines
 * cross in square corners; a small fillet in the street's colour fills each one, worked out from the lines on screen.
 */
export const streetCornersSource = 'street-corners';
/** Corners show from the zoom where streets take their real widths and turn one flat colour. */
export const streetCornersZoom = 17;

type Position = [number, number];
/** A street's centre line and how wide the map draws it, in metres on the ground. */
export type Street = { line: Position[]; width: number };
type Segment = { a: Position; b: Position; street: number; at: number };
type Arm = { angle: number; direction: Position; half: number; length: number };

/** The curb's radius on the ground. */
const radius = 5;
/** Lines that pass this close share a junction: tile geometry is rounded to about a third of a metre. */
const touch = 0.8;
/** An arm's direction is taken this far from the junction, so a kink right at it doesn't turn the corner. */
const sample = 6;
/** Corners sharper or flatter than these angles are left as they are. */
const sharpest = 35 * Math.PI / 180;
const flattest = 150 * Math.PI / 180;

const sub = (a: Position, b: Position): Position => [a[0] - b[0], a[1] - b[1]];
const along = (from: Position, direction: Position, distance: number): Position =>
  [from[0] + direction[0] * distance, from[1] + direction[1] * distance];
const length = ([x, y]: Position) => Math.hypot(x, y);

/** The nearest point of a segment to `p`, as a fraction along it. */
function nearest(p: Position, { a, b }: Segment) {
  const d = sub(b, a);
  const square = d[0] * d[0] + d[1] * d[1];
  const t = square ? Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / square)) : 0;
  return { t, distance: length(sub(p, along(a, d, t))) };
}

/** Where two segments cross, if they do. */
function crossing(first: Segment, second: Segment): Position | undefined {
  const d = sub(first.b, first.a), e = sub(second.b, second.a), f = sub(second.a, first.a);
  const cross = d[0] * e[1] - d[1] * e[0];
  if (!cross) return;
  const t = (f[0] * e[1] - f[1] * e[0]) / cross, u = (f[0] * d[1] - f[1] * d[0]) / cross;
  return t > 0 && t < 1 && u > 0 && u < 1 ? along(first.a, d, t) : undefined;
}

/** The arm that leaves `from` along a street: toward its vertex `next`, then on in steps of `step`. */
function armAlong(from: Position, street: Street, next: number, step: 1 | -1): Arm | undefined {
  let walked = 0, last = from, towards: Position | undefined;
  for (let i = next; i >= 0 && i < street.line.length; i += step) {
    const span = length(sub(street.line[i], last));
    if (!towards && walked + span >= sample) towards = along(last, sub(street.line[i], last), (sample - walked) / span);
    walked += span;
    last = street.line[i];
  }
  if (walked < 1) return;
  const vector = sub(towards ?? last, from);
  const size = length(vector);
  if (!size) return;
  const direction: Position = [vector[0] / size, vector[1] / size];
  return { angle: Math.atan2(direction[1], direction[0]), direction, half: street.width / 2, length: walked };
}

/** Every way out of a junction along the streets whose segments pass through it, one per direction. */
function armsAt(point: Position, segments: Segment[], streets: Street[]) {
  const arms: Arm[] = [];
  for (const segment of segments) {
    if (nearest(point, segment).distance > touch) continue;
    const street = streets[segment.street];
    for (const [end, next, step] of [[segment.a, segment.at, -1], [segment.b, segment.at + 1, 1]] as const) {
      // A segment that ends at the junction leads away from it only through its other end.
      if (length(sub(end, point)) <= touch) continue;
      const arm = armAlong(point, street, next, step);
      if (!arm) continue;
      // Two tiles hold the same street where they meet: keep one arm for each direction.
      const same = arms.findIndex((other) =>
        other.direction[0] * arm.direction[0] + other.direction[1] * arm.direction[1] > Math.cos(12 * Math.PI / 180));
      if (same < 0) arms.push(arm);
      else if (arm.length > arms[same].length) arms[same] = { ...arm, half: Math.max(arm.half, arms[same].half) };
    }
  }
  return arms.sort((a, b) => a.angle - b.angle);
}

/** The fillet between an arm and the next one counterclockwise, as a ring. */
function fillet(point: Position, first: Arm, second: Arm): Position[] | undefined {
  const turn = (second.angle - first.angle + Math.PI * 2) % (Math.PI * 2);
  if (turn < sharpest || turn > flattest) return;
  const a = first.direction, b = second.direction;
  // Each curb facing the corner: left of the first arm, right of the second.
  const fromA = along(point, [-a[1], a[0]], first.half), fromB = along(point, [b[1], -b[0]], second.half);
  const cross = a[0] * b[1] - a[1] * b[0];
  const gap = sub(fromB, fromA);
  const onA = (gap[0] * b[1] - gap[1] * b[0]) / cross;
  const corner = along(fromA, a, onA);
  const reach = radius / Math.tan(turn / 2);
  const onB = (corner[0] - fromB[0]) * b[0] + (corner[1] - fromB[1]) * b[1];
  if (onA + reach > first.length || onB + reach > second.length) return;
  const middle: Position = [a[0] + b[0], a[1] + b[1]];
  const bisector: Position = [middle[0] / length(middle), middle[1] / length(middle)];
  const centre = along(corner, bisector, radius / Math.sin(turn / 2));
  const start = along(corner, a, reach), end = along(corner, b, reach);
  const from = Math.atan2(start[1] - centre[1], start[0] - centre[0]);
  let sweep = Math.atan2(end[1] - centre[1], end[0] - centre[0]) - from;
  if (sweep > Math.PI) sweep -= Math.PI * 2;
  if (sweep < -Math.PI) sweep += Math.PI * 2;
  const arc = Array.from({ length: 7 }, (_, i): Position => {
    const angle = from + sweep * i / 6;
    return [centre[0] + radius * Math.cos(angle), centre[1] + radius * Math.sin(angle)];
  });
  // Tucked a little into both streets, so no hairline of what lies under shows along the joins.
  const tuck = (p: Position) => along(p, bisector, -0.6);
  return [tuck(corner), tuck(start), ...arc, tuck(end), tuck(corner)];
}

/** Points that may be junctions: street ends, vertices and places where two lines cross. */
function candidates(streets: Street[], segments: Segment[]) {
  const points = streets.flatMap(({ line }) => line);
  const byWest = [...segments].sort((x, y) => Math.min(x.a[0], x.b[0]) - Math.min(y.a[0], y.b[0]));
  byWest.forEach((first, i) => {
    const east = Math.max(first.a[0], first.b[0]);
    for (let j = i + 1; j < byWest.length && Math.min(byWest[j].a[0], byWest[j].b[0]) <= east; j++) {
      if (byWest[j].street === first.street) continue;
      const point = crossing(first, byWest[j]);
      if (point) points.push(point);
    }
  });
  return points;
}

/** The corner fillets of every junction, for streets given in metres. */
export function cornerFillets(streets: Street[]): Position[][] {
  const segments = streets.flatMap(({ line }, street) =>
    line.slice(1).map((b, at): Segment => ({ a: line[at], b, street, at })));
  // Segments by the square they pass through, so each point only asks its neighbours.
  const cell = 50;
  const grid = new Map<string, Segment[]>();
  const squares = (low: number, high: number) => {
    const first = Math.floor((low - touch) / cell);
    return Array.from({ length: Math.floor((high + touch) / cell) - first + 1 }, (_, i) => first + i);
  };
  for (const segment of segments) {
    for (const x of squares(Math.min(segment.a[0], segment.b[0]), Math.max(segment.a[0], segment.b[0]))) {
      for (const y of squares(Math.min(segment.a[1], segment.b[1]), Math.max(segment.a[1], segment.b[1]))) {
        const key = `${x},${y}`;
        grid.get(key)?.push(segment) ?? grid.set(key, [segment]);
      }
    }
  }
  const done: Position[] = [];
  const seen = new Map<string, Position[]>();
  const rings: Position[][] = [];
  for (const point of candidates(streets, segments)) {
    const [x, y] = [Math.floor(point[0] / 4), Math.floor(point[1] / 4)];
    const near = [-1, 0, 1].some((dx) => [-1, 0, 1].some((dy) =>
      seen.get(`${x + dx},${y + dy}`)?.some((other) => length(sub(other, point)) <= touch * 2)));
    if (near) continue;
    const arms = armsAt(point, grid.get(`${Math.floor(point[0] / cell)},${Math.floor(point[1] / cell)}`) ?? [], streets);
    if (arms.length < 3) continue;
    done.push(point);
    const key = `${x},${y}`;
    seen.get(key)?.push(point) ?? seen.set(key, [point]);
    arms.forEach((arm, i) => {
      const ring = fillet(point, arm, arms[(i + 1) % arms.length]);
      if (ring) rings.push(ring);
    });
  }
  return rings;
}

const metresPerDegree = 111_195;
const circumference = 40_075_016.686;
type Basemap = { kind?: string; kind_detail?: string; is_link?: unknown; is_bridge?: unknown; is_tunnel?: unknown };

/** The width in CSS pixels at zoom 18 of a basemap street that takes rounded corners. */
function pixelsAt18({ kind, kind_detail: detail, is_link: link, is_bridge: bridge, is_tunnel: tunnel }: Basemap) {
  if (bridge || tunnel || (kind !== 'highway' && kind !== 'major_road' && kind !== 'minor_road') || detail === 'service') return;
  if (link || kind === 'minor_road') return widthAt(roadWidth.local, 18);
  if (kind === 'highway' || detail === 'trunk') return widthAt(roadWidth.highway, 18);
  return widthAt(roadWidth.major, 18);
}

export function streetCornersSourceSpec(): GeoJSONSourceSpecification {
  return { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
}

export function streetCornersLayer(color: string | ExpressionSpecification): LayerSpecification {
  return { id: 'street_corners', type: 'fill', source: streetCornersSource, minzoom: streetCornersZoom, paint: { 'fill-color': color } };
}

/** The corners of the basemap streets loaded in view, as polygons on the map. */
export function cornersInView(map: MapLibreMap) {
  const latitude = map.getCenter().lat;
  const east = metresPerDegree * Math.cos(latitude * Math.PI / 180);
  // Ground-true from zoom 17, so the pixel widths at 18 stand for these metres at every zoom the corners show.
  const metresPerPixel = circumference * Math.cos(latitude * Math.PI / 180) / (512 * 2 ** 18);
  const bounds = map.getBounds();
  const streets: Street[] = [];
  for (const { geometry, properties } of map.querySourceFeatures('basemap', { sourceLayer: 'roads' })) {
    const pixels = pixelsAt18(properties as Basemap);
    if (pixels === undefined) continue;
    const lines = geometry.type === 'LineString' ? [geometry.coordinates] : geometry.type === 'MultiLineString' ? geometry.coordinates : [];
    for (const line of lines) {
      // Loaded tiles reach well past the view; only streets that enter it are worked on.
      const lons = line.map(([lon]) => lon), lats = line.map(([, lat]) => lat);
      if (Math.max(...lons) < bounds.getWest() || Math.min(...lons) > bounds.getEast()
        || Math.max(...lats) < bounds.getSouth() || Math.min(...lats) > bounds.getNorth()) continue;
      streets.push({ line: line.map(([lon, lat]): Position => [lon * east, lat * metresPerDegree]), width: pixels * metresPerPixel });
    }
  }
  return cornerFillets(streets).map((ring) => ({ type: 'Feature' as const, properties: {},
    geometry: { type: 'Polygon' as const, coordinates: [ring.map(([x, y]) => [x / east, y / metresPerDegree])] } }));
}

/** Keeps the corners in step with the streets on screen. */
export function followStreetCorners(map: MapLibreMap) {
  let shown = '';
  let style: unknown;
  map.on('idle', () => {
    const source = map.getSource(streetCornersSource) as GeoJSONSource | undefined;
    // A new style starts with an empty source.
    if (map.style !== style) { style = map.style; shown = ''; }
    if (!source || map.getZoom() < streetCornersZoom) return;
    const features = cornersInView(map);
    const next = JSON.stringify(features);
    if (next === shown) return;
    shown = next;
    source.setData({ type: 'FeatureCollection', features });
  });
}
