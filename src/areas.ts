import type { Feature, FeatureCollection, MultiPolygon, Polygon, Position } from 'geojson';
import { normalize, osmFeature, proximityTo } from './places';
import type { Place, PlaceBounds, Point } from './places';
import { asset } from './region';

export type MapArea = Omit<Feature<Polygon | MultiPolygon, { osm: string; place: Place; labelPoint?: Point; relatedLandmarks?: string[] }>, 'bbox'> & {
  bbox: [number, number, number, number];
};

export const areaOutlineColor = '#ce5d46';
export const areaOutlineWidth = 2.5;
const maxLabelDistance = (5 / 111.195) ** 2;
export const neighbourhoodKinds = ['suburb', 'neighbourhood', 'quarter', 'macrohood'];
export const isNeighbourhood = (place: Pick<Place, 'kind'>) => neighbourhoodKinds.includes(place.kind);
export const isPopulatedPlace = (place: Pick<Place, 'kind'>) => ['locality', 'city', 'town', 'village', 'hamlet'].includes(place.kind);
// Countries, provinces and states are only ever names on the map, like cities, never pins.
export const adminAreaKinds = ['country', 'region', 'state', 'province'];
export const isAdminArea = (place: Pick<Place, 'kind'>) => adminAreaKinds.includes(place.kind);
// Places that are only ever a name on the map, never a pin, even when selected. First Nations reserves and other
// Indigenous lands come from Wayline's own place data rather than the map's labels.
export const boundaryKinds = ['aboriginal_lands'];
export const isNameOnly = (place: Pick<Place, 'kind'>) => isLocality(place) || boundaryKinds.includes(place.kind);
export const isLocality = (place: Pick<Place, 'kind'>) => isNeighbourhood(place) || isPopulatedPlace(place) || isAdminArea(place)
  || place.kind === 'administrative';

let areas: Promise<MapArea[]> | undefined;
function areaSize({ bbox: [west, south, east, north] }: MapArea) {
  return (east - west) * (north - south);
}

/**
 * The site's areas, or none. A site without the file (a 404) answers once; after a dropped connection or a server
 * error, the next call asks again.
 */
export function loadAreas() {
  if (areas) return areas;
  const request: Promise<MapArea[]> = fetch(asset('areas.geojson')).then(async (response) => {
    if (response.status >= 500) throw new Error('Areas are unavailable just now');
    if (!response.ok) return [];
    const data: FeatureCollection<Polygon | MultiPolygon, MapArea['properties']> = await response.json();
    return (data.features as MapArea[]).sort((a, b) =>
      Number(isNeighbourhood(b.properties.place)) - Number(isNeighbourhood(a.properties.place)) || areaSize(a) - areaSize(b));
  }).catch(() => {
    if (areas === request) areas = undefined;
    return [];
  });
  areas = request;
  return request;
}

export async function centredNeighbourhoods() {
  const labels = new Map<number, { point: Point; name: string; kind: string }>();
  for (const { properties: { place, labelPoint } } of await loadAreas()) {
    if (!labelPoint || !isNeighbourhood(place) || !/^places:\d+$/.test(place.id)) continue;
    const id = Number(place.id.slice('places:'.length));
    if (!labels.has(id)) labels.set(id, { point: labelPoint, name: place.name, kind: place.kind });
  }
  return labels;
}

export function areaBounds({ bbox: [west, south, east, north] }: MapArea): PlaceBounds {
  return [[west, south], [east, north]];
}

export async function areaDisplayGroups() {
  const groups = new Map<string, string>();
  for (const { properties: { osm, place, relatedLandmarks } } of await loadAreas()) {
    if (!relatedLandmarks?.length) continue;
    for (const key of [osm, place.id, ...relatedLandmarks]) {
      if (!groups.has(key)) groups.set(key, osm);
    }
  }
  return groups;
}

function ringContains(ring: Position[], [lon, lat]: Point) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = ring[i];
    const [c, d] = ring[j];
    if ((b > lat) !== (d > lat) && lon < a + (c - a) * (lat - b) / (d - b)) inside = !inside;
  }
  return inside;
}

function contains(area: MapArea, point: Point) {
  const [lon, lat] = point;
  const [west, south, east, north] = area.bbox;
  if (lon < west || lon > east || lat < south || lat > north) return false;
  const { type, coordinates } = area.geometry;
  const polygons = type === 'Polygon' ? [coordinates] : coordinates;
  return polygons.some(([outer, ...holes]) => ringContains(outer, point) && !holes.some((hole) => ringContains(hole, point)));
}

export async function areaAt(point: Point) {
  return (await loadAreas()).find((area) => contains(area, point));
}

export async function areaForPlace(place: Place) {
  const areas = await loadAreas();
  const osm = osmFeature(place);
  const exact = areas.find(({ properties }) => properties.place.id === place.id || properties.osm === osm);
  if (exact) return exact;
  // A country, province or state is found by where its label is and what it is, never by its name.
  if (isAdminArea(place) || boundaryKinds.includes(place.kind)) return areas.find((area) => area.properties.place.kind === place.kind && contains(area, place.point));
  const name = normalize(place.name);
  const distanceTo = proximityTo(place.point);
  const named = areas.filter(({ properties }) => normalize(properties.place.name) === name
    && (place.kind === 'administrative' || isNeighbourhood(properties.place) === isNeighbourhood(place)));
  return named.find((area) => contains(area, place.point))
    ?? named.sort((a, b) => distanceTo(a.properties.place.point) - distanceTo(b.properties.place.point))
      .find((area) => distanceTo(area.properties.place.point) < maxLabelDistance)
    ?? (isNeighbourhood(place) ? areas.find((area) => isNeighbourhood(area.properties.place) && contains(area, place.point)) : undefined);
}

export async function areaByReference(reference: string) {
  return (await loadAreas()).find(({ properties }) => properties.osm === reference || properties.place.id === reference)?.properties.place;
}
