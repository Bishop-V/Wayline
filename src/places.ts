import { asset } from './region';

export type Point = [number, number];
export type Place = {
  id: string; name: string; point: Point; kind: string; area?: string; source?: 'motis' | 'map';
  osm?: string; address?: string; phone?: string; website?: string;
  description?: string; openingHours?: string; wheelchair?: string; operator?: string; network?: string;
  wikidata?: string; areaM2?: number; campus?: true;
};
export type PlacePhoto = { file: string; source: string; author: string; license: string; licenseUrl?: string; taken?: string };
type PlaceOverview = { text: string; project: 'Wikivoyage' | 'Wikipedia' | 'Wikidata'; url: string };
type Entry = [string, string, number, number, string];
type CatalogEntry = [...Entry, string, (string | null)?, (number | null)?, (1 | null)?, 1?];
type CatalogLookup = { byId: Map<string, Place>; byOsm: Map<string, Place> };
type Catalog = { places: Place[]; detailed?: WeakSet<Place>; lookup?: CatalogLookup };

export const categories = {
  food: { title: 'Restaurants', icon: 'utensils', kinds: ['restaurant', 'fast_food', 'food_court'] },
  coffee: { title: 'Coffee', icon: 'coffee', kinds: ['cafe', 'coffee_shop'] },
  parks: { title: 'Parks', icon: 'trees', kinds: ['park', 'nature_reserve', 'garden'] },
  transit: { title: 'Transit', icon: 'tram-front', kinds: ['bus_stop', 'station', 'tram_stop', 'railway_station', 'light_rail', 'platform', 'stop'] },
} as const;
export type Category = keyof typeof categories;

const osmReference = /^(node|way|relation)\/\d+$/;
const localPlaceId = /^(pois|places):\d+$/;

export const normalize = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/['’]/g, '').replace(/[^\p{Letter}\p{Number}]+/gu, ' ').trim();
export const kindLabel = (place: Place) => place.kind === 'cafe' ? 'Café'
  : place.kind.replaceAll('_', ' ').replace(/^./, (character) => character.toUpperCase());
let placeData: Promise<{ place: Place; name: string }[]> | undefined;
let basePlaces: Promise<Place[]> | undefined;
let catalog: Promise<Catalog> | undefined;
const detailShards = new Map<string, Promise<Record<string, Partial<Place>>>>();
let photos: Promise<Record<string, PlacePhoto | PlacePhoto[]>> | undefined;
let overviews: Promise<Record<string, PlaceOverview | undefined>> | undefined;

async function readData<T>(file: string): Promise<T> {
  const response = await fetch(asset(file));
  if (!response.ok) throw new Error('Local place data is unavailable');
  return response.json() as Promise<T>;
}

function catalogLookup(catalog: Catalog): CatalogLookup {
  if (catalog.lookup) return catalog.lookup;
  const byId = new Map<string, Place>();
  const byOsm = new Map<string, Place>();
  for (const place of catalog.places) {
    byId.set(place.id, place);
    if (place.osm) byOsm.set(place.osm, place);
  }
  return catalog.lookup = { byId, byOsm };
}

function loadCatalog() {
  catalog ??= readData<CatalogEntry[]>('poi-index.json').then((entries) => {
    const detailed = new WeakSet<Place>();
    const places = entries.map(([id, name, lon, lat, kind, osm, wikidata, areaM2, hasDetails, campus]) => {
      const place: Place = { id, name, point: [lon, lat], kind, osm };
      if (wikidata) place.wikidata = wikidata;
      if (areaM2 != null) place.areaM2 = areaM2;
      if (campus) place.campus = true;
      if (hasDetails) detailed.add(place);
      return place;
    });
    return { places, detailed };
  }).catch(() => readData<Place[]>('poi-catalog.json').catch(() => []).then((places) => ({ places })));
  return catalog;
}

async function catalogDetails(osm: string) {
  const shard = osm.slice(-1);
  let request = detailShards.get(shard);
  if (!request) {
    request = readData<Record<string, Partial<Place>>>('poi-details/' + shard + '.json').catch((error) => {
      detailShards.delete(shard);
      throw error;
    });
    detailShards.set(shard, request);
  }
  return (await request.catch(() => undefined))?.[osm];
}

export function osmFeature(place: Place) {
  const id = place.osm ?? place.id.match(/^(?:motis|osm):(.+)$/)?.[1];
  return id && osmReference.test(id) ? id : undefined;
}

export function placeReference(place: Place) {
  return osmFeature(place) ?? (localPlaceId.test(place.id) ? place.id : undefined);
}

export function samePlace(a: Place, b: Place) {
  const feature = osmFeature(a);
  return a.id === b.id || (feature !== undefined && feature === osmFeature(b));
}

export async function placeDetails(place: Place, includeDetails = true) {
  if (place.id.startsWith('pin:')) return place;
  const data = await loadCatalog();
  const { byId, byOsm } = catalogLookup(data);
  const osm = osmFeature(place);
  const match = byId.get(place.id) ?? (osm ? byOsm.get(osm) : undefined);
  if (!match) return place;
  const metadata = includeDetails && match.osm && data.detailed?.has(match) ? await catalogDetails(match.osm) : undefined;
  return match === place && !metadata ? place : { ...place, ...match, ...metadata, id: place.id };
}

export async function placePhotos(place: Place) {
  const osm = osmFeature(place);
  if (!osm) return [];
  photos ??= readData<Record<string, PlacePhoto | PlacePhoto[]>>('place-photos.json').catch(() => ({}));
  const gallery = (await photos)[osm];
  return Array.isArray(gallery) ? gallery : gallery ? [gallery] : [];
}

export async function placeOverview(place: Place) {
  if (!place.wikidata || !/^Q\d+$/.test(place.wikidata)) return;
  overviews ??= readData<Record<string, PlaceOverview | undefined>>('place-overviews.json').catch(() => ({}));
  return (await overviews)[place.wikidata];
}

function loadBasePlaces() {
  basePlaces ??= readData<Entry[]>('places.json').then((entries) => entries.map(([id, name, lon, lat, kind]): Place => ({
    id, name, point: [lon, lat], kind, source: 'map',
  }))).catch((error) => {
    basePlaces = undefined;
    throw error;
  });
  return basePlaces;
}

function loadPlaces() {
  placeData ??= Promise.all([loadBasePlaces(), loadCatalog()]).then(([base, { places }]) => {
    const combined = new Map<string, Place>();
    for (const place of base) combined.set(place.id, place);
    for (const place of places) combined.set(place.id, place);
    return [...combined.values()].map((place) => ({ place, name: normalize(place.name) }));
  }).catch((error) => {
    placeData = undefined;
    throw error;
  });
  return placeData;
}

export async function findPlaceByReference(reference: string) {
  if (osmReference.test(reference)) return catalogLookup(await loadCatalog()).byOsm.get(reference);
  if (!localPlaceId.test(reference)) return;
  const { byId } = catalogLookup(await loadCatalog());
  return byId.get(reference) ?? (await loadBasePlaces()).find((place) => place.id === reference);
}

export async function poiPlaces() {
  const { places } = await loadCatalog();
  return places.length ? places.filter((place) => !place.id.startsWith('places:')) : loadBasePlaces();
}

function proximityTo([lon, lat]: Point) {
  const longitudeScale = Math.cos(lat * Math.PI / 180);
  return ([x, y]: Point) => (y - lat) ** 2 + ((x - lon) * longitudeScale) ** 2;
}

export async function nearbyPlaces(category: Category, center: Point, spread = false) {
  const kinds: readonly string[] = categories[category].kinds;
  const proximity = proximityTo(center);
  const limit = 12;
  const ranked = (await loadPlaces()).filter(({ place }) => kinds.includes(place.kind))
    .map(({ place }) => ({ place, distance: proximity(place.point) }))
    .sort((a, b) => a.distance - b.distance);
  if (!spread) return ranked.slice(0, limit).map(({ place }) => place);

  const nearbyRadius = (2_400 / 111_195) ** 2;
  const separation = (250 / 111_195) ** 2;
  const chosen = new Set<Place>();
  // Sample the surrounding neighbourhood before filling remaining slots from the closest cluster.
  for (const { place, distance } of ranked) {
    if (chosen.size === limit || distance > nearbyRadius) break;
    const distanceToPlace = proximityTo(place.point);
    if ([...chosen].every((other) => distanceToPlace(other.point) >= separation)) chosen.add(place);
  }
  for (const { place } of ranked.slice(0, limit)) {
    if (chosen.size === limit) break;
    chosen.add(place);
  }
  return [...chosen].sort((a, b) => proximity(a.point) - proximity(b.point));
}

export async function searchPlaces(query: string, center: Point, limit = 12) {
  const name = normalize(query);
  if (!name) return [];
  const words = name.split(' ');
  const places = await loadPlaces();
  const proximity = proximityTo(center);
  return places.filter((entry) => words.every((word) => entry.name.includes(word)))
    .map((entry) => ({
      place: entry.place,
      rank: entry.name === name ? 0 : entry.name.startsWith(name) ? 1 : 2,
      distance: proximity(entry.place.point),
    }))
    .sort((a, b) => a.rank - b.rank || a.distance - b.distance)
    .slice(0, limit).map(({ place }) => place);
}

export function parseCoordinates(text: string): Place | undefined {
  const match = text.trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (!match) return;
  const lat = Number(match[1]);
  const lon = Number(match[2]);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
  return pin([lon, lat]);
}

export function pin(point: Point, label = 'Dropped pin'): Place {
  return {
    id: 'pin:' + point.map((coordinate) => coordinate.toFixed(6)).join(','),
    name: label, point, kind: 'Coordinates',
  };
}
