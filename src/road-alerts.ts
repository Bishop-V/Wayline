// Railway crossings, speed bumps and school zones along a drive, from the cells that `wayline data sync` prepares from
// OpenStreetMap. They are matched to the route on the device: the server is asked for whole cells, about 25 km across.
import type { Feature, Geometry } from 'geojson';
import type { DriveAlerts, RoadAlert } from './drive-alerts';
import { cellLoader } from './map-cells';
import { distance } from './navigation-core';
import type { LonLat, NavTrip } from './navigation-core';

type RoadFeature = Feature<Geometry, { alert: string }>;
const kinds: Partial<Record<string, RoadAlert['kind']>> = { rail_crossing: 'crossing', speed_bump: 'bump', school_zone: 'school' };

/**
 * A route goes through the very points of the roads it follows, so what is on it is this close. It keeps out what is on
 * the road beside it, on a side road and on the road under a bridge.
 */
const onRouteMetres = 1;
const metresPerDegree = 111_195;

type Vertex = { at: number; point: LonLat };

/** The trip's points between two distances along it, and the one after. */
function verticesBetween(trip: NavTrip, from: number, to: number) {
  const all = trip.steps.flatMap(({ start, offsets, points }): Vertex[] =>
    points.map((point, index) => ({ at: start + offsets[index], point })));
  const first = all.findIndex(({ at }) => at >= from);
  const after = all.findIndex(({ at }) => at > to);
  return first < 0 ? [] : all.slice(first, after < 0 ? undefined : after + 1);
}

type Bounds = [west: number, south: number, east: number, north: number];
function boundsOf(route: readonly Vertex[]): Bounds {
  const [lons, lats] = [route.map(({ point }) => point[0]), route.map(({ point }) => point[1])];
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
}

/** A feature's points: one for a place, several for a stretch of road. */
function pointsOf({ geometry }: RoadFeature) {
  if (geometry.type === 'Point') return [geometry.coordinates as LonLat];
  return geometry.type === 'LineString' ? geometry.coordinates as LonLat[] : [];
}

const between = (value: number, low: number, high: number) => value >= low - 0.0001 && value <= high + 0.0001;

/** Whether any of the points is near enough to the bounds to look at closely. */
const anyAround = (points: readonly LonLat[], [west, south, east, north]: Bounds) =>
  points.some(([lon, lat]) => between(lon, west, east) && between(lat, south, north));

/** Whether a point lies on a line. */
function onLine([lon, lat]: LonLat, line: readonly LonLat[]) {
  const scale = Math.cos(lat * Math.PI / 180);
  return line.slice(1).some((end, index) => {
    const start = line[index];
    const [x, y] = [(start[0] - lon) * scale, start[1] - lat];
    const [dx, dy] = [(end[0] - start[0]) * scale, end[1] - start[1]];
    const squared = dx * dx + dy * dy;
    const t = squared ? Math.max(0, Math.min(1, -(x * dx + y * dy) / squared)) : 0;
    return Math.hypot(x + dx * t, y + dy * t) * metresPerDegree <= onRouteMetres;
  });
}

const middle = (a: LonLat, b: LonLat): LonLat => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

type Meeting = { at: number; end: number; point: LonLat };

/** Where the route goes through a place. */
const through = (place: LonLat, route: readonly Vertex[]): Meeting[] =>
  route.filter(({ point }) => distance(point, place) <= onRouteMetres).map(({ at, point }) => ({ at, end: at, point }));

/** Where the route follows a stretch of road, piece by piece. The middle counts too, or a cross street would match. */
const following = (line: readonly LonLat[], route: readonly Vertex[]): Meeting[] => route.slice(1).flatMap((next, index) => {
  const { at, point } = route[index];
  const shared = [point, middle(point, next.point), next.point].every((one) => onLine(one, line));
  return shared && next.at > at ? [{ at, end: next.at, point }] : [];
});

/** What is on the trip between two distances along it, in the order of the features. */
export function roadAlertsOn(trip: NavTrip, features: readonly RoadFeature[], from = 0, to = trip.length): RoadAlert[] {
  const route = verticesBetween(trip, from, to);
  const bounds = boundsOf(route);
  return features.flatMap((feature) => {
    const kind = kinds[feature.properties.alert];
    const points = pointsOf(feature);
    if (!kind || !anyAround(points, bounds)) return [];
    const met = points.length > 1 ? following(points, route) : through(points[0], route);
    return met.map((meeting) => ({ kind, ...meeting }));
  });
}

const cellsAround = cellLoader<{ alert: string }>({
  directory: 'road-alerts', regionalFile: 'road-alerts.geojson', maxCells: 9, firstPointCells: false,
});

/** The route is looked up in parts this long: the one the driver is in, and the next. */
const partMetres = 4000;
const retryMilliseconds = 30_000;

/** What is on one part of the trip, or nothing when the server couldn't be asked. */
async function alertsOnPart(trip: NavTrip, part: number, load: typeof cellsAround) {
  const [from, to] = [part * partMetres, (part + 1) * partMetres];
  const route = verticesBetween(trip, from, to);
  if (!route.length) return [];
  const { key, features } = await load(boundsOf(route));
  // The loader falls back to a regional file, which no server has for these.
  return key === 'regional' && !features.length ? undefined : roadAlertsOn(trip, features, from, to);
}

/** Keeps a drive's alerts filled in for the road ahead. Without a connection, or on an older server, there are none. */
export function followRoadAlerts(alerts: DriveAlerts, load = cellsAround) {
  let trip: NavTrip | undefined;
  /** The parts already asked for, and when one that failed can be asked for again. */
  let parts = new Map<number, number>();

  async function fill(wanted: NavTrip, part: number) {
    parts.set(part, Infinity);
    const found = await alertsOnPart(wanted, part, load);
    if (trip !== wanted) return;
    if (found) alerts.add(found);
    else parts.set(part, Date.now() + retryMilliseconds);
  }

  const waiting = (part: number) => (parts.get(part) ?? 0) > Date.now();
  return {
    start(next: NavTrip) {
      trip = next;
      parts = new Map();
      this.near(0);
    },
    /** Looks up the road around a point of the trip and beyond it, once. */
    near(along: number) {
      if (!trip || !alerts.wantsRoad) return;
      const here = Math.floor(along / partMetres);
      const last = Math.floor(trip.length / partMetres);
      for (let part = here; part <= Math.min(here + 1, last); part++) if (!waiting(part)) void fill(trip, part);
    },
  };
}
