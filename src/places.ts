import { asset } from './region';

export type Point = [number, number];
export type Place = {
  id: string; name: string; point: Point; kind: string; area?: string; source?: 'motis' | 'map';
  osm?: string; address?: string; phone?: string; website?: string;
  description?: string; openingHours?: string; wheelchair?: string; operator?: string; network?: string;
};
export type PlacePhoto = { file: string; source: string; author: string; license: string; licenseUrl?: string };
type Entry = [string, string, number, number, string];

export const categories = {
  food: { title: 'Restaurants', icon: 'utensils', label: 'Nearby restaurants', kinds: ['restaurant', 'fast_food', 'food_court'] },
  coffee: { title: 'Coffee', icon: 'coffee', label: 'Coffee near the map centre', kinds: ['cafe', 'coffee_shop'] },
  parks: { title: 'Parks', icon: 'trees', label: 'Parks near the map centre', kinds: ['park', 'nature_reserve', 'garden'] },
  transit: { title: 'Transit', icon: 'tram-front', label: 'Transit near the map centre', kinds: ['bus_stop', 'station', 'tram_stop', 'railway_station', 'light_rail', 'platform', 'stop'] },
} as const;
export type Category = keyof typeof categories;

const osmReference = /^(node|way|relation)\/\d+$/;
const localPlaceId = /^(pois|places):\d+$/;

export const normalize = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/['’]/g, '').replace(/[^\p{Letter}\p{Number}]+/gu, ' ').trim();
export const kindLabel = (place: Place) => place.kind === 'cafe' ? 'Café'
  : place.kind.replaceAll('_', ' ').replace(/^./, (character) => character.toUpperCase());
let placeData: Promise<{ place: Place; name: string }[]> | undefined;
let catalog: Promise<{ places: Place[]; byId: Map<string, Place>; byOsm: Map<string, Place> }> | undefined;
let photos: Promise<Record<string, PlacePhoto>> | undefined;

async function readData<T>(file: string): Promise<T> {
  const response = await fetch(asset(file));
  if (!response.ok) throw new Error('Local place data is unavailable');
  return response.json() as Promise<T>;
}

function loadCatalog() {
  catalog ??= readData<Place[]>('poi-catalog.json').catch(() => []).then((places) => {
    const byId = new Map<string, Place>();
    const byOsm = new Map<string, Place>();
    for (const place of places) {
      byId.set(place.id, place);
      if (place.osm) byOsm.set(place.osm, place);
    }
    return { places, byId, byOsm };
  });
  return catalog;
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

export async function placeDetails(place: Place) {
  if (place.id.startsWith('pin:')) return place;
  const { byId, byOsm } = await loadCatalog();
  const osm = osmFeature(place);
  const match = byId.get(place.id) ?? (osm ? byOsm.get(osm) : undefined);
  return match && match !== place ? { ...place, ...match, id: place.id } : place;
}

export async function placePhoto(place: Place) {
  const osm = osmFeature(place);
  if (!osm) return;
  photos ??= readData<Record<string, PlacePhoto>>('place-photos.json').catch(() => ({}));
  return (await photos)[osm];
}

async function readPlaces(file: string): Promise<Place[]> {
  return (await readData<Entry[]>(file)).map(([id, name, lon, lat, kind]) => ({
    id, name, point: [lon, lat], kind, source: 'map',
  }));
}

function loadPlaces() {
  placeData ??= Promise.all([readPlaces('places.json'), loadCatalog()]).then(([base, { places }]) => {
    const combined = new Map(base.map((place) => [place.id, place]));
    for (const place of places) combined.set(place.id, place);
    return [...combined.values()].map((place) => ({ place, name: normalize(place.name) }));
  }).catch((error) => {
    placeData = undefined;
    throw error;
  });
  return placeData;
}

export async function findPlaceByReference(reference: string) {
  if (osmReference.test(reference)) return (await loadCatalog()).byOsm.get(reference);
  if (!localPlaceId.test(reference)) return;
  const { byId } = await loadCatalog();
  return byId.get(reference) ?? (await loadPlaces()).find(({ place }) => place.id === reference)?.place;
}

export async function poiPlaces() {
  const { places } = await loadCatalog();
  return places.length ? places : readPlaces('places.json');
}

function proximity(a: Point, b: Point) {
  return (a[1] - b[1]) ** 2 + ((a[0] - b[0]) * Math.cos(b[1] * Math.PI / 180)) ** 2;
}

export async function nearbyPlaces(category: Category, center: Point) {
  const kinds: readonly string[] = categories[category].kinds;
  return (await loadPlaces()).filter(({ place }) => kinds.includes(place.kind))
    .map(({ place }) => ({ place, distance: proximity(place.point, center) }))
    .sort((a, b) => a.distance - b.distance).slice(0, 12).map(({ place }) => place);
}

export async function searchPlaces(query: string, center: Point, limit = 12) {
  const name = normalize(query);
  if (!name) return [];
  const words = name.split(' ');
  const places = await loadPlaces();
  return places.filter((entry) => words.every((word) => entry.name.includes(word)))
    .map((entry) => ({
      place: entry.place,
      rank: entry.name === name ? 0 : entry.name.startsWith(name) ? 1 : 2,
      distance: proximity(entry.place.point, center),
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
