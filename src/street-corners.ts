import type { GeoJSONSource, GeoJSONSourceSpecification, LayerSpecification, Map as MapLibreMap } from 'maplibre-gl';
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

const dot = (a: Position, b: Position) => a[0] * b[0] + a[1] * b[1];
const sameWay = Math.cos(12 * Math.PI / 180);

/** Adds an arm, keeping one for each direction: two tiles hold the same street where they meet. */
function addArm(arms: Arm[], arm: Arm) {
  const same = arms.findIndex((other) => dot(other.direction, arm.direction) > sameWay);
  if (same < 0) arms.push(arm);
  else if (arm.length > arms[same].length) arms[same] = { ...arm, half: Math.max(arm.half, arms[same].half) };
}

/** The ways a segment leads away from a point on it, toward each of its ends. */
function armsAlong(point: Position, segment: Segment, street: Street) {
  return ([[segment.a, segment.at, -1], [segment.b, segment.at + 1, 1]] as const)
    // A segment that ends at the junction leads away from it only through its other end.
    .filter(([end]) => length(sub(end, point)) > touch)
    .flatMap(([, next, step]) => armAlong(point, street, next, step) ?? []);
}

/** Every way out of a junction along the streets whose segments pass through it, one per direction. */
function armsAt(point: Position, segments: Segment[], streets: Street[]) {
  const arms: Arm[] = [];
  segments.filter((segment) => nearest(point, segment).distance <= touch)
    .flatMap((segment) => armsAlong(point, segment, streets[segment.street]))
    .forEach((arm) => addArm(arms, arm));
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

/** Segments by the square they pass through, so each point only asks its neighbours. */
const cell = 50;

function squares(a: number, b: number) {
  const first = Math.floor((Math.min(a, b) - touch) / cell);
  return Array.from({ length: Math.floor((Math.max(a, b) + touch) / cell) - first + 1 }, (_, i) => first + i);
}

const push = <T>(map: Map<string, T[]>, key: string, value: T) => map.get(key)?.push(value) ?? map.set(key, [value]);

function segmentGrid(segments: Segment[]) {
  const grid = new Map<string, Segment[]>();
  for (const segment of segments) {
    const rows = squares(segment.a[1], segment.b[1]);
    squares(segment.a[0], segment.b[0]).forEach((x) => rows.forEach((y) => push(grid, `${x},${y}`, segment)));
  }
  return (point: Position) => grid.get(`${Math.floor(point[0] / cell)},${Math.floor(point[1] / cell)}`) ?? [];
}

const around = [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((y) => [x, y]));

/** Junctions already done, so one met from several streets is filled once. */
function pointSet() {
  const seen = new Map<string, Position[]>();
  const square = (point: Position): Position => [Math.floor(point[0] / 4), Math.floor(point[1] / 4)];
  return {
    has(point: Position) {
      const [x, y] = square(point);
      return around.some(([dx, dy]) => seen.get(`${x + dx},${y + dy}`)?.some((other) => length(sub(other, point)) <= touch * 2));
    },
    add: (point: Position) => push(seen, square(point).join(','), point),
  };
}

/** The fillets between each arm of a junction and the next. A bend or a straight join has none. */
function junctionFillets(arms: Arm[], point: Position) {
  if (arms.length < 3) return [];
  return arms.flatMap((arm, i) => {
    const ring = fillet(point, arm, arms[(i + 1) % arms.length]);
    return ring ? [ring] : [];
  });
}

/** The corner fillets of every junction, for streets given in metres. */
export function cornerFillets(streets: Street[]): Position[][] {
  const segments = streets.flatMap(({ line }, street) =>
    line.slice(1).map((b, at): Segment => ({ a: line[at], b, street, at })));
  const near = segmentGrid(segments);
  const done = pointSet();
  return candidates(streets, segments).flatMap((point) => {
    if (done.has(point)) return [];
    const rings = junctionFillets(armsAt(point, near(point), streets), point);
    if (rings.length) done.add(point);
    return rings;
  });
}

const metresPerDegree = 111_195;
const circumference = 40_075_016.686;
type Basemap = { kind?: string; kind_detail?: string; is_link?: unknown; is_bridge?: unknown; is_tunnel?: unknown };
const widthClass: Record<string, keyof typeof roadWidth> = { highway: 'highway', major_road: 'major', minor_road: 'local' };

/** The kind of width a basemap road draws with, for the ones that take rounded corners. */
function streetClass({ kind = '', kind_detail: detail, is_link: link }: Basemap) {
  const found = widthClass[kind];
  if (!found || detail === 'service') return;
  if (link) return 'local';
  return detail === 'trunk' ? 'highway' : found;
}

/** The width in CSS pixels at zoom 18 of a street on the ground. */
function pixelsAt18(properties: Basemap) {
  const found = properties.is_bridge || properties.is_tunnel ? undefined : streetClass(properties);
  return found && widthAt(roadWidth[found], 18);
}

/**
 * The corners' layer and empty source for a style. They are worked out in the browser, so only the web map has them.
 */
export function streetCornerStyle(web: boolean, color: string) {
  const layers: LayerSpecification[] = web
    ? [{ id: 'street_corners', type: 'fill', source: streetCornersSource, minzoom: streetCornersZoom, paint: { 'fill-color': color } }] : [];
  const sources: Record<string, GeoJSONSourceSpecification> = web
    ? { [streetCornersSource]: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } } } : {};
  return { layers, sources };
}

function linesOf(geometry: GeoJSON.Geometry): number[][][] {
  if (geometry.type === 'LineString') return [geometry.coordinates];
  return geometry.type === 'MultiLineString' ? geometry.coordinates : [];
}

/** Loaded tiles reach well past the view; only streets that enter it are worked on. */
function viewFilter(map: MapLibreMap) {
  const bounds = map.getBounds();
  const [west, south, east, north] = [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()];
  const outside = (values: number[], low: number, high: number) => Math.max(...values) < low || Math.min(...values) > high;
  return (line: number[][]) => !outside(line.map(([lon]) => lon), west, east) && !outside(line.map(([, lat]) => lat), south, north);
}

/** The corners of the basemap streets loaded in view, as polygons on the map. */
export function cornersInView(map: MapLibreMap) {
  const shrink = Math.cos(map.getCenter().lat * Math.PI / 180);
  const east = metresPerDegree * shrink;
  // Ground-true from zoom 17, so the pixel widths at 18 stand for these metres at every zoom the corners show.
  const metresPerPixel = circumference * shrink / (512 * 2 ** 18);
  const inView = viewFilter(map);
  const streets = map.querySourceFeatures('basemap', { sourceLayer: 'roads' }).flatMap(({ geometry, properties }) => {
    const pixels = pixelsAt18(properties as Basemap);
    if (pixels === undefined) return [];
    return linesOf(geometry).filter(inView).map((line): Street => ({
      line: line.map(([lon, lat]): Position => [lon * east, lat * metresPerDegree]), width: pixels * metresPerPixel,
    }));
  });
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
