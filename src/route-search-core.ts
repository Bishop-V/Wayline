// Geometry, corridor filtering, and detour ranking for searching places along a route.
// Kept free of DOM and Vite imports so unit tests can run directly in Node.

export type RoutePoint = [number, number];

export type RouteSearchChip = {
  id: string;
  label: string;
  icon: string;
  query: string;
  kind?: string;
  category?: 'food' | 'coffee' | 'hotels';
  /** Travel modes where this quick chip is relevant; omitted means every street mode. */
  modes?: readonly ('CAR' | 'BIKE' | 'WALK')[];
};

export const routeSearchChips: readonly RouteSearchChip[] = [
  { id: 'fuel', label: 'Fuel', icon: 'fuel', query: 'fuel', kind: 'fuel', modes: ['CAR'] },
  { id: 'ev', label: 'EV charging', icon: 'plug-zap', query: 'ev charging', kind: 'charging_station', modes: ['CAR'] },
  { id: 'hotels', label: 'Hotels', icon: 'bed-double', query: 'hotels', category: 'hotels', modes: ['CAR'] },
  { id: 'food', label: 'Food', icon: 'utensils', query: 'food', category: 'food' },
  { id: 'coffee', label: 'Coffee', icon: 'coffee', query: 'coffee', category: 'coffee' },
  { id: 'toilets', label: 'Toilets', icon: 'toilet', query: 'toilets', kind: 'toilets' },
];

export function routeSearchChipsForMode(mode?: string) {
  if (!mode) return routeSearchChips;
  return routeSearchChips.filter((chip) => !chip.modes || chip.modes.includes(mode as 'CAR' | 'BIKE' | 'WALK'));
}

export type RoutePlaceLike = {
  id: string;
  name: string;
  point: RoutePoint;
  kind: string;
};

export type RoutePlaceMatch<T extends RoutePlaceLike = RoutePlaceLike> = {
  place: T;
  /** Distance from the start of the full route to the closest point on the route, in metres. */
  along: number;
  /** Distance ahead of the search origin (`fromAlong`) along the route, in metres. */
  ahead: number;
  /** Straight-line distance from the route line to the place, in metres. */
  offRouteMetres: number;
  /** Estimated or routed added distance for stopping at this place, in metres. */
  detourMetres: number;
  /** Added travel time from Valhalla when available, in seconds. */
  detourSeconds?: number;
  /** Index of the route leg this place sits alongside, for inserting a stop in order. */
  legIndex: number;
};

export type RouteSearchOptions = {
  /** Metres already travelled along the route; places behind this position are skipped. */
  fromAlong?: number;
  /** Maximum perpendicular distance from the route line, in metres. */
  maxOffRouteMetres?: number;
  /** Maximum number of ranked matches to return. */
  limit?: number;
  /** Cumulative distance at the end of each leg, in metres, for computing `legIndex`. */
  legEndOffsets?: readonly number[];
};

const earthRadius = 6_371_008.8;
const radians = Math.PI / 180;
const metresPerDegreeLat = 111_195;

export function distanceMetres([lon1, lat1]: RoutePoint, [lon2, lat2]: RoutePoint) {
  const dLat = (lat2 - lat1) * radians;
  const dLon = (lon2 - lon1) * radians;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * radians) * Math.cos(lat2 * radians) * Math.sin(dLon / 2) ** 2;
  return 2 * earthRadius * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function routeOffsets(points: readonly RoutePoint[]) {
  const offsets: number[] = [];
  let total = 0;
  for (let index = 0; index < points.length; index++) {
    if (index > 0) total += distanceMetres(points[index - 1], points[index]);
    offsets.push(total);
  }
  return offsets;
}

export function buildRouteLine(legs: readonly (readonly RoutePoint[])[]) {
  const points: RoutePoint[] = [];
  const offsets: number[] = [];
  const legEndOffsets: number[] = [];
  let total = 0;
  for (const leg of legs) {
    for (const point of leg) {
      const previous = points.at(-1);
      if (previous && previous[0] === point[0] && previous[1] === point[1]) continue;
      if (previous) total += distanceMetres(previous, point);
      points.push(point);
      offsets.push(total);
    }
    legEndOffsets.push(total);
  }
  return { points, offsets, legEndOffsets, length: total };
}

export function sliceRouteFrom(points: readonly RoutePoint[], offsets: readonly number[], fromAlong: number) {
  const total = offsets.at(-1) ?? 0;
  const clamped = Math.max(0, Math.min(total, fromAlong));
  if (points.length < 2 || clamped >= total) {
    return { driven: [...points], remaining: [] as RoutePoint[], remainingOffsets: [] as number[], startAlong: clamped, remainingLength: 0 };
  }
  if (clamped <= 0) {
    return {
      driven: [] as RoutePoint[],
      remaining: [...points],
      remainingOffsets: [...offsets],
      startAlong: 0,
      remainingLength: total,
    };
  }
  let splitIndex = 1;
  while (splitIndex < offsets.length - 1 && offsets[splitIndex] < clamped) splitIndex++;
  const startOffset = offsets[splitIndex - 1];
  const endOffset = offsets[splitIndex];
  const span = endOffset - startOffset;
  const ratio = span > 0 ? Math.max(0, Math.min(1, (clamped - startOffset) / span)) : 0;
  const a = points[splitIndex - 1];
  const b = points[splitIndex];
  const splitPoint: RoutePoint = [a[0] + (b[0] - a[0]) * ratio, a[1] + (b[1] - a[1]) * ratio];
  const driven = points.slice(0, splitIndex);
  if (ratio > 0) driven.push(splitPoint);
  const remaining = [splitPoint, ...points.slice(splitIndex)];
  const remainingOffsets = [clamped, ...offsets.slice(splitIndex)];
  return { driven, remaining, remainingOffsets, startAlong: clamped, remainingLength: total - clamped };
}

export function defaultCorridorMetres(remainingLength: number) {
  return Math.min(5_000, Math.max(1_000, Math.round(remainingLength * 0.15)));
}

export function routeCorridorBounds(points: readonly RoutePoint[], marginMetres: number): [RoutePoint, RoutePoint] | undefined {
  if (!points.length) return;
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (const [lon, lat] of points) {
    if (lon < west) west = lon;
    if (lon > east) east = lon;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  }
  const latMargin = marginMetres / metresPerDegreeLat;
  const maxAbsLat = Math.min(89, Math.max(Math.abs(south), Math.abs(north)));
  const lonMargin = latMargin / Math.max(Math.cos(maxAbsLat * radians), 0.05);
  return [[west - lonMargin, south - latMargin], [east + lonMargin, north + latMargin]];
}

type Projection = {
  distance: number;
  along: number;
  segmentIndex: number;
  rawT: number;
};

function projectToPolyline(
  point: RoutePoint,
  line: readonly RoutePoint[],
  offsets: readonly number[],
  maxDistance: number,
): Projection | undefined {
  if (line.length < 2) return;
  const scale = Math.cos(point[1] * radians);
  const latMargin = maxDistance / metresPerDegreeLat;
  const lonMargin = latMargin / Math.max(scale, 0.05);
  let best: Projection | undefined;
  let bestMetric = Infinity;

  for (let index = 1; index < line.length; index++) {
    const a = line[index - 1];
    const b = line[index];
    const minLon = a[0] < b[0] ? a[0] : b[0];
    const maxLon = a[0] > b[0] ? a[0] : b[0];
    const minLat = a[1] < b[1] ? a[1] : b[1];
    const maxLat = a[1] > b[1] ? a[1] : b[1];
    if (point[0] < minLon - lonMargin || point[0] > maxLon + lonMargin
      || point[1] < minLat - latMargin || point[1] > maxLat + latMargin) {
      continue;
    }
    const ax = (a[0] - point[0]) * scale;
    const ay = a[1] - point[1];
    const bx = (b[0] - point[0]) * scale;
    const by = b[1] - point[1];
    const dx = bx - ax;
    const dy = by - ay;
    const lengthSquared = dx * dx + dy * dy;
    const rawT = lengthSquared > 0 ? -(ax * dx + ay * dy) / lengthSquared : 0;
    const t = Math.max(0, Math.min(1, rawT));
    const sx = ax + dx * t;
    const sy = ay + dy * t;
    const metric = sx * sx + sy * sy;
    if (metric >= bestMetric) continue;
    const snapped: RoutePoint = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const dist = distanceMetres(point, snapped);
    if (dist > maxDistance) continue;
    bestMetric = metric;
    const along = offsets[index - 1] + (offsets[index] - offsets[index - 1]) * t;
    best = { distance: dist, along, segmentIndex: index - 1, rawT };
  }
  return best;
}

function legForOffset(along: number, legEndOffsets?: readonly number[]) {
  if (!legEndOffsets?.length) return 0;
  for (let index = 0; index < legEndOffsets.length; index++) {
    if (along <= legEndOffsets[index] + 1) return index;
  }
  return legEndOffsets.length - 1;
}

/**
 * Filters candidate places to those near the remaining route line and ranks them by added detour.
 * When `fromAlong > 0` (active navigation), places behind the current position are excluded.
 */
export function rankPlacesAlongRoute<T extends RoutePlaceLike>(
  places: readonly T[],
  routePoints: readonly RoutePoint[],
  options: RouteSearchOptions = {},
): RoutePlaceMatch<T>[] {
  if (routePoints.length < 2 || !places.length) return [];
  const offsets = routeOffsets(routePoints);
  const totalLength = offsets.at(-1) ?? 0;
  if (totalLength <= 1) return [];

  const fromAlong = Math.max(0, options.fromAlong ?? 0);
  if (fromAlong >= totalLength) return [];

  const { driven, remaining, remainingOffsets, remainingLength } = sliceRouteFrom(routePoints, offsets, fromAlong);
  if (remaining.length < 2) return [];

  const maxOffRoute = options.maxOffRouteMetres ?? defaultCorridorMetres(remainingLength);
  const bounds = routeCorridorBounds(remaining, maxOffRoute);
  if (!bounds) return [];
  const [[west, south], [east, north]] = bounds;
  const drivenOffsets = driven.length >= 2 ? routeOffsets(driven) : [];

  const matches: RoutePlaceMatch<T>[] = [];
  for (const place of places) {
    const [lon, lat] = place.point;
    if (lon < west || lon > east || lat < south || lat > north) continue;
    const snap = projectToPolyline(place.point, remaining, remainingOffsets, maxOffRoute);
    if (!snap) continue;

    const ahead = Math.max(0, snap.along - fromAlong);
    if (fromAlong > 0) {
      // Strictly behind the current position along the upcoming segment.
      if (snap.segmentIndex === 0 && snap.rawT <= 0) continue;
      // Right around a sharp turn, exclude places that sat on the already-driven leg.
      if (ahead < snap.distance && driven.length >= 2) {
        const drivenSnap = projectToPolyline(place.point, driven, drivenOffsets, snap.distance);
        if (drivenSnap && drivenSnap.distance < snap.distance) continue;
      }
    }

    matches.push({
      place,
      along: snap.along,
      ahead,
      offRouteMetres: Math.round(snap.distance),
      detourMetres: Math.round(snap.distance * 2),
      legIndex: legForOffset(snap.along, options.legEndOffsets),
    });
  }

  matches.sort((a, b) =>
    a.detourMetres - b.detourMetres
    || a.ahead - b.ahead
    || a.place.name.localeCompare(b.place.name, 'en')
    || a.place.id.localeCompare(b.place.id, 'en'));

  return matches.slice(0, options.limit ?? 20);
}

export function formatDetourLabel(match: Pick<RoutePlaceMatch, 'offRouteMetres' | 'detourMetres' | 'detourSeconds'>,
  /** Writes a distance in the units the person chose. */
  length: (metres: number) => string) {
  if (match.detourSeconds != null) {
    const minutes = Math.round(match.detourSeconds / 60);
    const time = minutes <= 0 ? '+<1 min' : '+' + minutes + ' min';
    const distance = match.detourMetres < 50 ? '' : ' · +' + length(match.detourMetres);
    return time + distance;
  }
  if (match.offRouteMetres < 50) return 'On route';
  return '+' + length(match.detourMetres) + ' detour';
}

export function formatAheadLabel(aheadMetres: number, length: (metres: number) => string) {
  if (aheadMetres < 100) return 'Right ahead';
  return length(aheadMetres) + ' ahead';
}
