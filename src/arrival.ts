import type { Feature, FeatureCollection, Point as GeoJSONPoint, Polygon } from 'geojson';
import { distance } from './navigation-core';
import type { LonLat } from './navigation-core';
import type { JsonElement } from './editor/osm-graph';

export type ArrivalEntrance = {
  point: LonLat;
  kind: 'main' | 'secondary';
  label?: string;
  access?: string;
};

export type ArrivalParking = {
  id: string;
  point: LonLat;
  name?: string;
  distanceMetres: number;
  polygon?: LonLat[];
};

export type ArrivalGuidance = {
  destination: LonLat;
  building?: LonLat[];
  entrances: ArrivalEntrance[];
  parking: ArrivalParking[];
};

export const arrivalApproachMetres = 350;
/** How much farther than that the trip must get before the arrival details are dropped. */
const arrivalLeaveMetres = 100;

/** Whether to show arrival details this far out. Once shown, a distance that wavers at the edge doesn't reload them. */
export function nearArrival(remainingMetres: number, showing: boolean) {
  return remainingMetres <= arrivalApproachMetres + (showing ? arrivalLeaveMetres : 0);
}
export const arrivalParkingRadiusMetres = 250;
export const maxArrivalParking = 5;

const excludedParkingAccess = new Set([
  'private',
  'no',
  'customers',
  'residents',
  'permit',
  'delivery',
  'agricultural',
  'forestry',
  'employees',
  'students',
  'members',
  'disabled',
]);

const ignoredEntranceKinds = new Set(['no', 'emergency', 'service']);
const restrictedDoorAccess = new Set(['private', 'employees', 'delivery', 'permit']);
/** A side door that visitors can't be expected to open. A private main entrance is still where a home is entered. */
const restrictedDoor = (entrance: ArrivalEntrance) => entrance.kind !== 'main' && restrictedDoorAccess.has(entrance.access ?? '');

export function isPublicParking(tags: Record<string, string>): boolean {
  if (tags.amenity !== 'parking') return false;
  const access = tags.access?.trim().toLowerCase();
  if (access && excludedParkingAccess.has(access)) return false;
  return true;
}

export function pointInRing([lon, lat]: LonLat, ring: readonly LonLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersects = (yi > lat) !== (yj > lat)
      && lon < ((xj - xi) * (lat - yi)) / ((yj - yi) || 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function pointToSegmentDistance(point: LonLat, a: LonLat, b: LonLat): number {
  const cosLat = Math.cos((point[1] * Math.PI) / 180);
  const ax = (a[0] - point[0]) * cosLat;
  const ay = a[1] - point[1];
  const bx = (b[0] - point[0]) * cosLat;
  const by = b[1] - point[1];
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lengthSq)) : 0;
  return distance(point, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
}

export function distanceToRing(point: LonLat, ring: readonly LonLat[]): number {
  if (ring.length < 3) return Infinity;
  if (pointInRing(point, ring)) return 0;
  let best = Infinity;
  for (let index = 1; index < ring.length; index++) {
    best = Math.min(best, pointToSegmentDistance(point, ring[index - 1], ring[index]));
  }
  return best;
}

function ringCenter(ring: readonly LonLat[]): LonLat {
  const unique = ring.length > 1 && ring[0][0] === ring.at(-1)![0] && ring[0][1] === ring.at(-1)![1]
    ? ring.slice(0, -1)
    : ring;
  const total = unique.length || 1;
  return [
    unique.reduce((sum, [lon]) => sum + lon, 0) / total,
    unique.reduce((sum, [, lat]) => sum + lat, 0) / total,
  ];
}

function ringSpan(ring: readonly LonLat[]): number {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of ring) {
    minLon = Math.min(minLon, lon);
    maxLon = Math.max(maxLon, lon);
    minLat = Math.min(minLat, lat);
    maxLat = Math.max(maxLat, lat);
  }
  return (maxLon - minLon) * (maxLat - minLat);
}

function closedRing(nodeIds: readonly number[] | undefined, nodes: ReadonlyMap<number, LonLat>): LonLat[] | undefined {
  if (!nodeIds || nodeIds.length < 3) return undefined;
  const points: LonLat[] = [];
  for (const id of nodeIds) {
    const point = nodes.get(id);
    if (!point) return undefined;
    points.push(point);
  }
  const first = points[0];
  const last = points[points.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) points.push(first);
  return points.length >= 4 ? points : undefined;
}

/**
 * Extracts destination building footprint, mapped entrances, and (for driving) nearby public
 * parking lots from an OpenStreetMap `/api/0.6/map.json` response in any city.
 */
export function extractArrivalGuidance(
  elements: readonly JsonElement[],
  destination: LonLat,
  options: { includeParking: boolean; parkingRadius?: number },
): ArrivalGuidance | undefined {
  const nodes = new Map<number, LonLat>();
  const nodeTags = new Map<number, Record<string, string>>();
  for (const item of elements) {
    if (item.type !== 'node' || item.lon === undefined || item.lat === undefined) continue;
    nodes.set(item.id, [item.lon, item.lat]);
    if (item.tags) nodeTags.set(item.id, item.tags);
  }

  let bestBuilding: { nodeIds: Set<number>; ring: LonLat[]; dist: number; span: number } | undefined;
  const parkingCandidates: ArrivalParking[] = [];
  const parkingRadius = options.parkingRadius ?? arrivalParkingRadiusMetres;

  for (const item of elements) {
    if (item.type !== 'way') continue;
    const ring = closedRing(item.nodes, nodes);
    if (ring && item.tags?.building && item.tags.building !== 'no') {
      const dist = distanceToRing(destination, ring);
      const span = ringSpan(ring);
      if (dist <= 35 && (!bestBuilding || dist < bestBuilding.dist - 0.5
        || (Math.abs(dist - bestBuilding.dist) <= 0.5 && span < bestBuilding.span))) {
        bestBuilding = { nodeIds: new Set(item.nodes ?? []), ring, dist, span };
      }
    }
    if (options.includeParking && item.tags && isPublicParking(item.tags) && ring) {
      const dist = distanceToRing(destination, ring);
      if (dist <= parkingRadius) {
        parkingCandidates.push({
          id: 'way/' + item.id,
          point: ringCenter(ring),
          name: item.tags.name,
          distanceMetres: Math.round(dist),
          polygon: ring,
        });
      }
    }
  }

  if (options.includeParking) {
    for (const item of elements) {
      if (item.type !== 'node' || !item.tags || !isPublicParking(item.tags)) continue;
      const point = nodes.get(item.id);
      if (!point) continue;
      const dist = distance(destination, point);
      if (dist <= parkingRadius) {
        parkingCandidates.push({
          id: 'node/' + item.id,
          point,
          name: item.tags.name,
          distanceMetres: Math.round(dist),
        });
      }
    }
  }

  const buildingNodeIds = bestBuilding?.nodeIds;
  const onBuildingEntrances: ArrivalEntrance[] = [];
  const nearEntrances: ArrivalEntrance[] = [];

  for (const [id, tags] of nodeTags) {
    const rawEntrance = tags.entrance?.trim().toLowerCase();
    if (!rawEntrance || ignoredEntranceKinds.has(rawEntrance)) continue;
    const access = tags.access?.trim().toLowerCase();
    if (access === 'no') continue;
    const point = nodes.get(id);
    if (!point) continue;
    const entry: ArrivalEntrance = {
      point,
      kind: rawEntrance === 'main' ? 'main' : 'secondary',
      label: tags.name || tags.ref,
      access,
    };
    if (buildingNodeIds?.has(id)) {
      onBuildingEntrances.push(entry);
    } else if (!buildingNodeIds && distance(destination, point) <= 25) {
      nearEntrances.push(entry);
    }
  }

  const entrances = (onBuildingEntrances.length ? onBuildingEntrances : nearEntrances)
    .sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'main' ? -1 : 1;
      if (restrictedDoor(a) !== restrictedDoor(b)) return restrictedDoor(a) ? 1 : -1;
      return distance(destination, a.point) - distance(destination, b.point);
    });

  const parking = parkingCandidates
    .sort((a, b) => a.distanceMetres - b.distanceMetres)
    .slice(0, maxArrivalParking);

  if (!entrances.length && !parking.length) return undefined;

  return {
    destination,
    // Outline the building only when OSM also provides at least one mapped entrance, so
    // places without entrance data continue to show just the usual destination pin.
    building: entrances.length ? bestBuilding?.ring : undefined,
    entrances,
    parking,
  };
}

export function hasArrivalData(guidance: ArrivalGuidance | undefined): guidance is ArrivalGuidance {
  return Boolean(guidance && (guidance.entrances.length > 0 || guidance.parking.length > 0));
}

/** The door to walk to: the main one, or else the nearest that visitors can use. */
export function bestWalkTarget(guidance: ArrivalGuidance | undefined, fallback: LonLat): LonLat {
  const main = guidance?.entrances.find((entry) => entry.kind === 'main');
  return main?.point ?? guidance?.entrances.find((entry) => !restrictedDoor(entry))?.point ?? fallback;
}

export function arrivalGeoJson(guidance?: ArrivalGuidance): {
  areas: FeatureCollection<Polygon, { kind: 'building' | 'parking' }>;
  points: FeatureCollection<GeoJSONPoint, { kind: 'entrance-main' | 'entrance-secondary' | 'parking'; label: string }>;
} {
  const areaFeatures: Feature<Polygon, { kind: 'building' | 'parking' }>[] = [];
  const pointFeatures: Feature<GeoJSONPoint, { kind: 'entrance-main' | 'entrance-secondary' | 'parking'; label: string }>[] = [];
  if (guidance?.building) {
    areaFeatures.push({
      type: 'Feature',
      properties: { kind: 'building' },
      geometry: { type: 'Polygon', coordinates: [guidance.building] },
    });
  }
  for (const entrance of guidance?.entrances ?? []) {
    pointFeatures.push({
      type: 'Feature',
      properties: {
        kind: entrance.kind === 'main' ? 'entrance-main' : 'entrance-secondary',
        label: entrance.label ?? (entrance.kind === 'main' ? 'Main entrance' : 'Entrance'),
      },
      geometry: { type: 'Point', coordinates: entrance.point },
    });
  }
  for (const lot of guidance?.parking ?? []) {
    if (lot.polygon) {
      areaFeatures.push({
        type: 'Feature',
        properties: { kind: 'parking' },
        geometry: { type: 'Polygon', coordinates: [lot.polygon] },
      });
    }
    pointFeatures.push({
      type: 'Feature',
      properties: {
        kind: 'parking',
        label: lot.name || 'Parking',
      },
      geometry: { type: 'Point', coordinates: lot.point },
    });
  }
  return {
    areas: { type: 'FeatureCollection', features: areaFeatures },
    points: { type: 'FeatureCollection', features: pointFeatures },
  };
}

/** Downloads live OSM building/entrance/parking elements around the destination. Returns undefined cleanly if unavailable. */
export async function fetchArrivalGuidance(
  destination: LonLat,
  includeParking: boolean,
  signal?: AbortSignal,
): Promise<ArrivalGuidance | undefined> {
  const [lon, lat] = destination;
  const radius = includeParking ? arrivalParkingRadiusMetres + 35 : 80;
  const dLat = radius / 111_320;
  const dLon = dLat / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const box: [number, number, number, number] = [lon - dLon, lat - dLat, lon + dLon, lat + dLat];
  try {
    const { downloadMap } = await import('./osm-api');
    const elements = await downloadMap(box, signal);
    if (signal?.aborted) return undefined;
    return extractArrivalGuidance(elements, destination, {
      includeParking,
      parkingRadius: arrivalParkingRadiusMetres,
    });
  } catch {
    return undefined;
  }
}
