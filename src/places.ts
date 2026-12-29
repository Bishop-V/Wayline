import type { LinkedStop } from './address';
import type { Polygon } from 'geojson';
import type { PracticalDetails } from './good-to-know';
import { baseOsmReference, normalize, oneEdit, osmFeature, osmReference, placeCell } from './place-index-fields';
export { normalize, osmFeature, samePlace } from './place-index-fields';
import { asset, photoAsset, serverData } from './region';
import { openAllDay, openingStatusAt } from './place-hours';
import type { ServerOpenState } from './place-hours';
import { serverHolds } from './server-area';
import { serverPlace, serverPlacesIn, serverSearch, thisSite } from './server-api';
import type { PlaceSummary } from './server-api';
import { serverPins } from './server-pins';
import type { OrderedPlace, PinIndex } from './server-pins';

export type Point = [number, number];
/** A courier or post whose parcels or letters a place handles. */
export type Courier = { name: string; drop_off?: boolean; pickup?: boolean };
/** A short quote from a review that matched words of the search query. */
export type ReviewSnippet = { text: string; mentions: number };

export type PlaceBounds = [Point, Point];
export type Place = {
  id: string; name: string; point: Point; kind: string; area?: string; source?: 'motis' | 'map' | 'world';
  osm?: string; address?: string; phone?: string; website?: string;
  description?: string; openingHours?: string; checkDate?: string; lastEdited?: string; wheelchair?: string; operator?: string; network?: string;
  religion?: string;
  wikidata?: string; areaM2?: number; campus?: true; isShop?: true;
  aliases?: string[]; couriers?: Courier[]; reviewSnippet?: ReviewSnippet; cuisine?: string; street?: string; houseNumber?: string; stopIds?: string[]; priceLevel?: PriceLevel;
  practicalDetails?: PracticalDetails;
  /** A house number the map data lacks, worked out from the houses beside it, so its spot is a good guess. */
  estimated?: true;
};
export type PlacePhoto = { url: string; source: string; author: string; license: string; licenseUrl?: string; taken?: string };
type PlacePhotoEntry = Omit<PlacePhoto, 'url'> & { file?: string; url?: string };
export type PlaceOverview = { text: string; project: 'Wikivoyage' | 'Wikipedia' | 'Wikidata'; url: string };
type Entry = [string, string, number, number, string];
type CatalogEntry = [...Entry, string, (string | null)?, (number | null)?, (1 | null)?, (1 | null)?,
  (string[] | null)?, (string | null)?, (string | null)?, ([string, string] | null)?, (string | null)?, number?, (string | null)?];
type PlaceIndex = { places: CatalogEntry[]; kinds: Record<string, number[]>; cells: Record<string, number[]>; wordsFile: string };
type CatalogLookup = { byId: Map<string, Place>; byOsm: Map<string, Place> };
type Catalog = {
  places: Place[];
  detailed?: WeakSet<Place>;
  lookup?: CatalogLookup;
  index?: Omit<PlaceIndex, 'places'>;
  baseIds?: Map<string, Place>;
  poiOrder?: Map<Place, number>;
};

// The server's own list (server/crates/wayline-search/src/categories.rs) has six of these. The web app only asks it for
// kinds, so the others need nothing from it.
export const categories = {
  food: { title: 'Restaurants', icon: 'utensils', kinds: ['restaurant', 'fast_food', 'food_court'] },
  hotels: { title: 'Hotels', icon: 'bed-double', kinds: ['hotel', 'motel', 'hostel', 'guest_house', 'resort'] },
  bars: { title: 'Bars and pubs', icon: 'martini', kinds: ['bar', 'pub', 'biergarten'] },
  coffee: { title: 'Coffee', icon: 'coffee', kinds: ['cafe', 'coffee_shop'] },
  sights: { title: 'Things to do', icon: 'ticket', kinds: ['attraction', 'museum', 'gallery', 'viewpoint', 'zoo', 'aquarium', 'theme_park'] },
  parks: { title: 'Parks', icon: 'trees', kinds: ['park', 'nature_reserve', 'garden'] },
  museums: { title: 'Museums', icon: 'landmark', kinds: ['museum'] },
  transit: { title: 'Transit', icon: 'tram-front', kinds: ['bus_stop', 'station', 'tram_stop', 'railway_station', 'light_rail', 'platform', 'stop'] },
  pharmacies: { title: 'Pharmacies', icon: 'pill', kinds: ['pharmacy'] },
} as const;
export type Category = keyof typeof categories;
const businessKinds = new Set([
  ...categories.food.kinds, ...categories.hotels.kinds, ...categories.bars.kinds, ...categories.coffee.kinds,
  'bakery', 'bank', 'beauty', 'car_rental', 'car_repair', 'car_wash', 'chemist', 'cinema', 'convenience',
  'department_store', 'fitness_centre', 'florist', 'fuel', 'hairdresser', 'ice_cream',
  'laundry', 'mall', 'massage', 'optician', 'pharmacy', 'supermarket', 'tattoo',
]);

export function isBusiness(place: Pick<Place, 'isShop' | 'kind'>) {
  return place.isShop === true || place.kind.split(';').some((kind) => businessKinds.has(kind.trim()));
}

export type PriceLevel = 1 | 2 | 3 | 4;
export type BrowseQuery = {
  category?: Category; kind?: string; openNow?: boolean; allDay?: boolean; nearMe?: boolean; near?: string; cuisine?: string;
  priceLevel?: PriceLevel; minRating?: number;
};

const localPlaceId = /^(pois|places):\d+$/;

export const kindLabel = (place: Pick<Place, 'kind' | 'estimated'>) => place.estimated ? 'Approximate location'
  : place.kind === 'cafe' ? 'Café'
  : place.kind === 'atm' ? 'ATM'
  : place.kind === 'aboriginal_lands' ? 'Indigenous lands'
  : place.kind === 'historic' ? 'Historical landmark'
  : place.kind.replaceAll('_', ' ').replace(/^./, (character) => character.toUpperCase());
let placeData: Promise<Place[]> | undefined;
let basePlaces: Promise<Place[]> | undefined;
let catalog: Promise<Catalog> | undefined;
const detailShards = new Map<string, Promise<Record<string, Partial<Place>>>>();
let photos: Promise<Record<string, PlacePhotoEntry | PlacePhotoEntry[]>> | undefined;
let overviews: Promise<Record<string, PlaceOverview | undefined>> | undefined;

async function readData<T>(file: string): Promise<T> {
  // A site built for a Wayline server has none of these files; its server answers for places instead.
  if (serverData) throw new Error('Local place data is unavailable');
  const response = await fetch(asset(file));
  if (!response.ok) throw new Error('Local place data is unavailable');
  return response.json() as Promise<T>;
}

function catalogLookup(catalog: Catalog): CatalogLookup {
  if (catalog.lookup) return catalog.lookup;
  const byId = catalog.baseIds ?? new Map<string, Place>();
  const byOsm = new Map<string, Place>();
  for (const place of catalog.places) {
    byId.set(place.id, place);
    if (place.osm) byOsm.set(place.osm, place);
  }
  return catalog.lookup = { byId, byOsm };
}

function decodeCatalog(entries: CatalogEntry[], index?: Catalog['index']): Catalog {
  const detailed = new WeakSet<Place>();
  const poiOrder = new Map<Place, number>();
  const baseIds = new Map<string, Place>();
  const places = entries.map(([id, name, lon, lat, kind, osm, wikidata, areaM2, hasDetails, campus,
    aliases, openingHours, cuisine, address, baseId, order, religion]) => {
    const place: Place = { id, name, point: [lon, lat], kind, osm: osm ?? undefined };
    if (order) poiOrder.set(place, order - 1);
    if (index && !order) place.source = 'map';
    if (baseId) baseIds.set(baseId, place);
    if (wikidata) place.wikidata = wikidata;
    if (areaM2 != null) place.areaM2 = areaM2;
    if (campus) place.campus = true;
    if (aliases) place.aliases = aliases;
    if (openingHours) place.openingHours = openingHours;
    if (cuisine) place.cuisine = cuisine;
    if (address) [place.houseNumber, place.street] = address;
    if (religion) place.religion = religion;
    if (hasDetails) detailed.add(place);
    return place;
  });
  return { places, detailed, index, baseIds, poiOrder: index ? poiOrder : undefined };
}

function loadCatalog() {
  catalog ??= readData<PlaceIndex>('place-index.json')
    .then(({ places, ...index }) => decodeCatalog(places, index))
    .catch(() => readData<CatalogEntry[]>('poi-index.json').then((entries) => decodeCatalog(entries))
      .catch(() => readData<Place[]>('poi-catalog.json').catch(() => []).then((places) => ({ places }))));
  return catalog;
}

/** Tells whether a mapped feature, such as a shop unit drawn as a room, is a place that gets its own pin. */
export async function pinnedPlaceOsm() {
  const data = await loadCatalog();
  const { byOsm } = catalogLookup(data);
  return (osm: string) => {
    const place = byOsm.get(osm);
    return !!place && (!data.poiOrder || data.poiOrder.has(place));
  };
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


/** The place's id on a Wayline server, such as `osm:node:123`, for a place from OpenStreetMap. */
export function serverPlaceId(place: { id: string; osm?: string }) {
  const feature = osmFeature(place);
  return feature ? `osm:${feature.replace('/', ':')}` : undefined;
}

/**
 * Whether this site's Wayline server says the place is open now, worked out from its hours in its
 * own time zone. Nothing when the place isn't from OpenStreetMap, the server doesn't have it or
 * can't be reached in 8 seconds, so a site without the places module just shows the hours.
 */
export async function serverOpenState(place: { id: string; osm?: string; point?: Point }, options: { signal?: AbortSignal; fetch?: typeof fetch } = {}): Promise<ServerOpenState | undefined> {
  const id = serverPlaceId(place);
  if (!id || !await serverHolds(place.point, options.fetch)) return;
  const timeout = AbortSignal.timeout(8000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  try {
    return (await serverPlace(thisSite(), id, { signal, fetch: options.fetch })).open ?? undefined;
  } catch {
    return;
  }
}

export function placeReference(place: Place) {
  return osmFeature(place) ?? (localPlaceId.test(place.id) ? place.id : undefined);
}

/** What a link to a trip planner's stop carries, for a stop with no reference of its own. */
export function linkedStopOf(place: Place): LinkedStop | undefined {
  const id = place.stopIds?.[0];
  if (!id || placeReference(place)) return;
  return { id, name: place.name, ...(place.kind === 'station' ? { rail: true as const } : {}) };
}

/** The stop a link names, at the position the link holds. */
export function placeFromLinkedStop({ id, name, rail }: LinkedStop, point: Point): Place {
  return { id: 'motis:' + id, name, point, kind: rail ? 'station' : 'stop', stopIds: [id], source: 'motis' };
}

/** A place's details from this site's server, or nothing when the server doesn't have it or can't be reached. */
async function serverDetails(osm: string): Promise<Partial<Place> | undefined> {
  try {
    const details = await serverPlace(thisSite(), 'osm:' + osm.replace('/', ':'), { signal: AbortSignal.timeout(8000) });
    const phone = details.contact.phones?.[0];
    return {
      osm, name: details.name, kind: details.kind, point: [details.lon, details.lat],
      ...(details.other_names?.length ? { aliases: details.other_names } : {}),
      ...(details.address ? { address: details.address } : {}),
      ...(phone ? { phone } : {}),
      ...(details.contact.website ? { website: details.contact.website } : {}),
      ...(details.opening_hours ? { openingHours: details.opening_hours } : {}),
      ...(details.wheelchair ? { wheelchair: details.wheelchair } : {}),
      ...(details.cuisine?.length ? { cuisine: details.cuisine.join(';') } : {}),
      ...(details.religion ? { religion: details.religion } : {}),
      ...(details.check_date ? { checkDate: details.check_date } : {}),
      ...(details.last_edited ? { lastEdited: details.last_edited } : {}),
      ...(details.wikidata ? { wikidata: details.wikidata } : {}),
    };
  } catch {
    return;
  }
}

export async function placeDetails(place: Place, includeDetails = true) {
  if (place.id.startsWith('pin:')) return place;
  const data = await loadCatalog();
  const { byId, byOsm } = catalogLookup(data);
  const osm = osmFeature(place);
  const match = byId.get(place.id) ?? (osm ? byOsm.get(osm) : undefined);
  // Only tagged POI records enrich the caller's metadata. The lookup also
  // contains tile-derived records so their original share links resolve.
  if (!match && osm && includeDetails) {
    // Outside the prepared catalog, ask this site's server where it holds the area, then OpenStreetMap itself.
    const known = await serverHolds(place.point) ? await serverDetails(osm) : undefined;
    if (known) return { ...place, ...known, id: place.id };
    const { liveOsmDetails } = await import('./osm-details');
    return { ...place, osm, ...await liveOsmDetails(osm), id: place.id };
  }
  if (!match || (data.poiOrder && !data.poiOrder.has(match))) return place;
  const metadata = includeDetails && match.osm && data.detailed?.has(match) ? await catalogDetails(match.osm) : undefined;
  return match === place && !metadata ? place : { ...place, ...match, ...metadata, id: place.id };
}

/**
 * The details of a place kept on this device, such as one in Recents, read again so that nothing the map has since
 * dropped or corrected stays on its page. Offline, or when nothing answers, the kept copy stands.
 */
export async function savedPlaceDetails(saved: Place) {
  // What says which place it is, and what a lookup may not repeat.
  const { id, name, point, kind, osm, source, area, address, wikidata, areaM2, campus, isShop, stopIds, estimated } = saved;
  const known: Place = { id, name, point, kind, osm, source, area, address, wikidata, areaM2, campus, isShop, stopIds, estimated };
  const found = await placeDetails(known);
  const answered = Object.entries(found).some(([key, value]) => key !== 'osm' && value !== known[key as keyof Place]);
  return answered ? found : saved;
}

export async function placePhotos(place: Place) {
  const osm = osmFeature(place);
  if (!osm) return [];
  photos ??= readData<Record<string, PlacePhotoEntry | PlacePhotoEntry[]>>('place-photos.json').catch(() => ({}));
  const gallery = (await photos)[osm];
  const entries = Array.isArray(gallery) ? gallery : gallery ? [gallery] : [];
  return entries.map(resolvePlacePhoto).filter((photo) => photo !== undefined);
}

function resolvePlacePhoto({ file, url, ...credits }: PlacePhotoEntry): PlacePhoto | undefined {
  try {
    if (new URL(credits.source).origin !== 'https://commons.wikimedia.org') return;
    if (file && /^[a-f0-9]{20}\.(jpg|png|webp|gif)$/.test(file)) return { ...credits, url: photoAsset(file) };
    if (!url) return;
    const image = new URL(url);
    if (image.origin === 'https://upload.wikimedia.org' || image.origin === 'https://thumb.wikimedia.org') {
      return { ...credits, url: image.href };
    }
  } catch { return; }
}

export async function placeOverview(place: Place) {
  if (!place.wikidata || !/^Q\d+$/.test(place.wikidata)) return;
  overviews ??= readData<Record<string, PlaceOverview | undefined>>('place-overviews.json').catch(() => ({}));
  return (await overviews)[place.wikidata];
}

function loadBasePlaces() {
  basePlaces ??= readData<Entry[]>('places.json').then((entries) => entries.map<Place>(([id, name, lon, lat, kind]) => {
    const osm = baseOsmReference(id);
    return { id, name, point: [lon, lat], kind, osm, source: 'map' };
  // A site whose server lists its places has no list of map labels; ask again next time in case it was a hiccup.
  })).catch((): Place[] => {
    basePlaces = undefined;
    return [];
  });
  return basePlaces;
}

export function searchPlaceIndex() {
  placeData ??= loadCatalog().then(async ({ places, index }) => {
    if (index) return places;
    const combined = new Map<string, Place>();
    for (const place of await loadBasePlaces()) combined.set(osmFeature(place) ?? place.id, place);
    for (const place of places) combined.set(osmFeature(place) ?? place.id, place);
    return [...combined.values()];
  }).catch((error) => {
    placeData = undefined;
    throw error;
  });
  return placeData;
}

let nameWords: Promise<[string, number[]][]> | undefined;
const wordMatches = new Map<string, number[]>();

export async function nameCandidates(anchors: string[]) {
  const { places, index } = await loadCatalog();
  if (!index || !anchors.length) return searchPlaceIndex();
  nameWords ??= readData<Record<string, number[]>>(index.wordsFile).then(Object.entries).catch((error) => {
    nameWords = undefined;
    throw error;
  });
  const dictionary = await nameWords.catch(() => undefined);
  if (!dictionary) return searchPlaceIndex();

  const ids = new Set<number>();
  for (const anchor of anchors) {
    let matches = wordMatches.get(anchor);
    if (!matches) {
      matches = [];
      const matching = new Set<number>();
      for (const [word, postings] of dictionary) {
        if (word.includes(anchor) || oneEdit(anchor, word)) {
          let id = 0;
          for (const delta of postings) {
            id += delta;
            matching.add(id);
          }
        }
      }
      matches = [...matching];
      if (wordMatches.size >= 32) wordMatches.clear();
      wordMatches.set(anchor, matches);
    }
    for (const id of matches) ids.add(id);
  }
  return [...ids].sort((a, b) => a - b).map((id) => places[id]);
}

export async function findPlaceByReference(reference: string) {
  const osm = osmReference.test(reference);
  if (!osm && !localPlaceId.test(reference)) return;
  const data = await loadCatalog();
  const { byId, byOsm } = catalogLookup(data);
  const match = (osm ? byOsm : byId).get(reference);
  if (match) return match;
  const base = data.index ? undefined : (await loadBasePlaces()).find((place) => (osm ? place.osm : place.id) === reference);
  if (base || !osm) return base;
  // Not in a list on this site: the site's server may have it.
  const known = await serverDetails(reference);
  return known?.name && known.kind && known.point ? { ...known, id: 'osm:' + reference, name: known.name, kind: known.kind, point: known.point } : undefined;
}

/** The place a shared link names: from this site's data or its server, else from OpenStreetMap itself. */
export async function sharedPlaceByReference(reference: string, linked?: Point) {
  const known = await findPlaceByReference(reference).catch(() => undefined);
  if (known || !osmReference.test(reference)) return known;
  const { liveOsmPlace } = await import('./osm-details');
  return liveOsmPlace(reference, linked);
}

export async function poiPlaceIndex(): Promise<PinIndex> {
  const { places, index, poiOrder } = await loadCatalog();
  if (index && poiOrder) {
    return {
      hasPlaces: poiOrder.size ? places.some((place) => poiOrder.has(place) && !place.id.startsWith('places:')) : places.length > 0,
      cell(key: string): OrderedPlace[] {
        return (index.cells[key] ?? []).flatMap((id) => {
          const place = places[id];
          if (!poiOrder.size) return [{ place, order: id }];
          const order = poiOrder.get(place);
          return order === undefined || place.id.startsWith('places:') ? [] : [{ place, order }];
        });
      },
    };
  }
  const imported = places.length ? places.filter((place) => !place.id.startsWith('places:')) : await loadBasePlaces();
  if (!imported.length) return serverPins(summaryPlace);
  const cells = new Map<string, OrderedPlace[]>();
  for (const [order, place] of imported.entries()) {
    const [lon, lat] = place.point;
    const key = placeCell(lon) + ':' + placeCell(lat);
    const bucket = cells.get(key);
    if (bucket) bucket.push({ place, order });
    else cells.set(key, [{ place, order }]);
  }
  return { hasPlaces: imported.length > 0, cell: (key: string) => cells.get(key) ?? [] };
}

export function proximityTo([lon, lat]: Point) {
  const longitudeScale = Math.cos(lat * Math.PI / 180);
  return ([x, y]: Point) => (y - lat) ** 2 + ((x - lon) * longitudeScale) ** 2;
}

/** The places nearest first from a point, so a list reads in the order of the distances it shows. */
export function nearestFirst(places: Place[], from: Point) {
  const proximity = proximityTo(from);
  return [...places].sort((a, b) => proximity(a.point) - proximity(b.point));
}

export function withinPlaceBounds([lon, lat]: Point, [[west, south], [east, north]]: PlaceBounds) {
  return lon >= west && lon <= east && lat >= south && lat <= north;
}

/** Bounds grown by factor in each direction around their middle, kept on the map of the world. */
export function widenBounds([[west, south], [east, north]]: PlaceBounds, factor: number): PlaceBounds {
  const [lon, lat] = [(west + east) / 2, (south + north) / 2];
  const [halfWidth, halfHeight] = [(east - west) / 2 * factor, (north - south) / 2 * factor];
  return [[Math.max(-180, lon - halfWidth), Math.max(-85, lat - halfHeight)], [Math.min(180, lon + halfWidth), Math.min(85, lat + halfHeight)]];
}

/** Whether bounds already reach as far as widenBounds can take them. */
export function coversWorld([[west, south], [east, north]]: PlaceBounds) {
  return west <= -180 && east >= 180 && south <= -85 && north >= 85;
}

/**
 * The nearest matches beyond an area that has none, as Google Maps lists the closest ones instead of reporting
 * nothing. Looks in an area 4 times wider each step until something turns up, then one step wider still, so a
 * match just past the edge of the smaller area isn't passed over for one in its corner. Results come nearest
 * first from the middle of the area, and the search stops at the edges of the world, or past `maxMetres` from the
 * middle when given, leaving out anything farther.
 */
export async function nearestBeyond(bounds: PlaceBounds, find: (area: PlaceBounds) => Promise<Place[]>, limit = 12, maxMetres?: number) {
  const [[west, south], [east, north]] = bounds;
  const [lon, lat] = [(west + east) / 2, (south + north) / 2];
  const proximity = proximityTo([lon, lat]);
  // proximityTo gives squared degrees of latitude; a degree of latitude is about 111 km.
  const reach = maxMetres === undefined ? Infinity : (maxMetres / metresPerDegree) ** 2;
  // An area whose nearer edge is already past the reach is as wide as the search goes.
  const pastReach = ([[areaWest, areaSouth], [areaEast, areaNorth]]: PlaceBounds) => maxMetres !== undefined
    && Math.min((areaNorth - areaSouth) / 2, (areaEast - areaWest) / 2 * Math.cos(lat * Math.PI / 180)) * metresPerDegree >= maxMetres;
  let found: Place[] = [];
  for (let factor = 4; ; factor *= 4) {
    const area = widenBounds(bounds, factor);
    const matches = await find(area);
    if (matches.length) {
      found = coversWorld(area) || pastReach(area) ? matches : await find(widenBounds(bounds, factor * 4));
      break;
    }
    if (coversWorld(area) || pastReach(area)) break;
  }
  return found.map((place) => ({ place, distance: proximity(place.point) }))
    .filter(({ distance }) => distance <= reach)
    .sort((a, b) => a.distance - b.distance).slice(0, limit).map(({ place }) => place);
}

const metresPerDegree = 111_320;

export type BrowseOptions = {
  spread?: boolean; kind?: string; bounds?: PlaceBounds; area?: NearbySearchArea; rating?: (place: Place) => number | undefined;
};

export function cuisineTerms(value?: string) {
  return value?.split(';').map(normalize).filter(Boolean) ?? [];
}

function nearbyIndexBounds([lon, lat]: Point, radius: number): PlaceBounds {
  const lonRadius = radius / Math.max(Math.cos(lat * Math.PI / 180), Number.EPSILON);
  return [[lon - lonRadius, lat - radius], [lon + lonRadius, lat + radius]];
}

const nearbyMetres = 5_000;
const nearbyRadius = nearbyMetres / 111_195;

export function nearbyAreaAt(center: Point, metres = nearbyMetres) {
  const radius = metres / 111_195;
  const bounds = nearbyIndexBounds(center, radius);
  const [lon, lat] = center;
  const lonRadius = bounds[1][0] - lon;
  const ring = Array.from({ length: 64 }, (_, index) => {
    const angle = index * 2 * Math.PI / 64;
    return [lon + lonRadius * Math.cos(angle), lat + radius * Math.sin(angle)];
  });
  ring.push(ring[0]);
  const geometry: Polygon = { type: 'Polygon', coordinates: [ring] };
  const proximity = proximityTo(center);
  return { bounds, geometry, contains: (point: Point) => proximity(point) <= radius ** 2 };
}
export type NearbySearchArea = ReturnType<typeof nearbyAreaAt>;

async function indexedBrowse(kinds?: readonly string[], bounds?: PlaceBounds) {
  const { index, places } = await loadCatalog();
  if (!index) return searchPlaceIndex();
  const kindIds = kinds?.flatMap((kind) => Object.hasOwn(index.kinds, kind) ? index.kinds[kind] : []);
  let cellIds: number[] | undefined;
  if (bounds) {
    const [[west, south], [east, north]] = bounds;
    const [left, bottom, right, top] = [west, south, east, north].map(placeCell);
    if ((right - left + 1) * (top - bottom + 1) <= Object.keys(index.cells).length) {
      cellIds = [];
      for (let x = left; x <= right; x++) {
        for (let y = bottom; y <= top; y++) {
          const cell = index.cells[x + ':' + y];
          if (cell) cellIds.push(...cell);
        }
      }
    }
  }
  const ids = kindIds && (!cellIds || kindIds.length <= cellIds.length) ? kindIds : cellIds;
  return ids ? ids.sort((a, b) => a - b).map((id) => places[id]) : places;
}

/** The widest box the server lists at once, in degrees on each side. */
const widestServerBox = 2;

/** A place from the server's list of places in a box, as the app keeps places. */
export function summaryPlace(summary: PlaceSummary): Place | undefined {
  const [source, type, number] = summary.id.split(':');
  const osm = source === 'osm' && ['node', 'way', 'relation'].includes(type) && /^[1-9]\d*$/.test(number ?? '') ? `${type}/${number}` : undefined;
  if (!osm || !Number.isFinite(summary.lon) || !Number.isFinite(summary.lat)) return;
  return {
    id: 'osm:' + osm, name: summary.name, kind: summary.kind, point: [summary.lon, summary.lat], osm,
    ...(summary.opening_hours ? { openingHours: summary.opening_hours } : {}),
    ...(summary.cuisine?.length ? { cuisine: summary.cuisine.join(';') } : {}),
    ...(summary.wikidata ? { wikidata: summary.wikidata } : {}),
  };
}

/** What `browseCandidates` answers with when the server could not, as against an area with nothing in it. */
export const unansweredBrowse: readonly Place[] = Object.freeze([]);

/** Lists from `browseCandidates` whose area was too wide for the server to read all of. */
export const partialBrowse = new WeakSet<readonly Place[]>();
/** Lists from an "open now" or "open 24 hours" search that left out places because their hours aren't known. */
export const unknownHoursBrowse = new WeakSet<readonly Place[]>();
/** Those of them where no place's hours are known at all. */
export const noHoursBrowse = new WeakSet<readonly Place[]>();

/**
 * The places this site's server has in the bounds, of the given kinds, when the site has no place list of its own.
 * The box is cut to the server's widest around the centre; nothing when the server can't answer.
 */
async function serverBrowse(kinds: readonly string[] | undefined, [[west, south], [east, north]]: PlaceBounds, [lon, lat]: Point,
  // Set when what comes back is narrowed further, so that a full list may be hiding the matches.
  narrowed = false) {
  const half = widestServerBox / 2;
  const box = [Math.max(west, lon - half, -180), Math.max(south, lat - half, -90), Math.min(east, lon + half, 180), Math.min(north, lat + half, 90)];
  try {
    const answer = await serverPlacesIn(thisSite(), {
      bbox: box.map((value) => value.toFixed(5)).join(','),
      ...(kinds?.length ? { kind: kinds.slice(0, 50).join(',') } : {}),
      limit: '500',
    }, { signal: AbortSignal.timeout(8000) });
    const places = answer.places.flatMap((summary) => summaryPlace(summary) ?? []);
    if (answer.partial) partialBrowse.add(places);
    if (narrowed && answer.more) partialBrowse.add(places);
    return places;
  } catch {
    return unansweredBrowse as Place[];
  }
}

/**
 * The places whose name has the word, nearest and most important first, from the server's search; none when it can't
 * answer. A server's lists don't always say what a place cooks, but "Vegan Pizza House" does.
 */
async function serverNamed(word: string, [lon, lat]: Point) {
  try {
    const answer = await serverSearch(thisSite(), { q: word, lat: lat.toFixed(2), lon: lon.toFixed(2), limit: '20' },
      // The list waits for this. It is longer than the server gives its geocoder, so the server's answer arrives.
      { signal: AbortSignal.timeout(5000) });
    return answer.results.flatMap((result) => summaryPlace(result as PlaceSummary) ?? []);
  } catch {
    return [];
  }
}

/** A box of the server's places, with those named after the cuisine that is asked for. */
async function serverCandidates(query: BrowseQuery, kinds: readonly string[] | undefined, box: PlaceBounds, center: Point) {
  const { cuisine } = query;
  const [listed, named] = await Promise.all([
    serverBrowse(kinds ?? (cuisine ? [...foodAndDrinkKinds] : undefined), box, center, Boolean(cuisine)),
    cuisine ? serverNamed(cuisine, center) : [],
  ]);
  if (listed === unansweredBrowse || !named.length) return listed;
  const ids = new Set(listed.map((place) => place.id));
  const both = [...listed, ...named.filter((place) => !ids.has(place.id))];
  if (partialBrowse.has(listed)) partialBrowse.add(both);
  return both;
}

/** The places open now, or all day when that's asked for, marked when some are left out because their hours aren't known. */
function openPlaces(places: Place[], { allDay }: BrowseQuery) {
  const isOpen = allDay ? openAllDay : openingStatusAt();
  const known = places.filter((place) => isOpen(place.openingHours) !== undefined);
  const open = known.filter((place) => isOpen(place.openingHours));
  if (known.length < places.length) unknownHoursBrowse.add(open);
  if (places.length && !known.length) noHoursBrowse.add(open);
  return open;
}

export async function browseCandidates(query: BrowseQuery, center: Point, { kind, bounds, area }: BrowseOptions = {}) {
  const kinds: readonly string[] | undefined = query.category && categories[query.category].kinds;
  const proximity = proximityTo(center);
  const wantsHours = query.openNow || query.allDay;
  const limitToNearby = !bounds && !area && (!query.category || wantsHours || query.nearMe || query.near || query.cuisine);
  kind ||= query.kind;
  const searchBounds = area?.bounds ?? bounds ?? (limitToNearby ? nearbyIndexBounds(center, nearbyRadius) : undefined);
  // A site whose server lists places has no place list of its own; ask the server for the area instead.
  const local = (await loadCatalog()).places.length > 0;
  const candidates = local ? await indexedBrowse(kind ? [kind] : kinds, searchBounds)
    : await serverCandidates(query, kind ? [kind] : kinds, searchBounds ?? nearbyIndexBounds(center, widestServerBox / 2), center);
  if (candidates === unansweredBrowse) return candidates;
  const matches = candidates.filter((place) => (!bounds || withinPlaceBounds(place.point, bounds))
    && (!area || area.contains(place.point))
    && (!kind || place.kind === kind)
    && (!kinds || kinds.includes(place.kind))
    && (!limitToNearby || proximity(place.point) <= nearbyRadius ** 2)
    && (!query.cuisine || cuisineTerms(place.cuisine).includes(query.cuisine)
      || namedAfter(place, query.cuisine)));
  const open = wantsHours ? openPlaces(matches, query) : matches;
  if (partialBrowse.has(candidates)) partialBrowse.add(open);
  return open;
}

const foodAndDrinkKinds = new Set<string>([...categories.food.kinds, ...categories.coffee.kinds, ...categories.bars.kinds, 'ice_cream', 'bakery']);

/** Whether a place to eat or drink says what it serves in its name, as "Golden Noodles" does. */
export function namedAfter(place: Pick<Place, 'name' | 'kind'>, cuisine: string) {
  const name = ` ${normalize(place.name)} `;
  return foodAndDrinkKinds.has(place.kind) && [cuisine, `${cuisine}s`].some((word) => name.includes(` ${word} `));
}

export function rankBrowsePlaces(query: BrowseQuery, center: Point, candidates: Place[],
  { spread, bounds, rating }: BrowseOptions = {}, limit = 12) {
  const proximity = proximityTo(center);
  const ranked = candidates.filter((place) => (!query.priceLevel || place.priceLevel === query.priceLevel)
    && (!query.minRating || (rating?.(place) ?? 0) >= query.minRating))
    .map((place) => ({ place, distance: proximity(place.point) }))
    .sort((a, b) => a.distance - b.distance);
  if (!spread) return ranked.slice(0, limit).map(({ place }) => place);

  const sampleSize = Math.min(limit, 12);
  const nearbyRadius = bounds ? Infinity : (2_400 / 111_195) ** 2;
  const separation = bounds ? proximity(bounds[0]) / 16 : (250 / 111_195) ** 2;
  const chosen = new Set<Place>();
  // Sample the surrounding neighbourhood before filling remaining slots from the closest cluster.
  for (const { place, distance } of ranked) {
    if (chosen.size === sampleSize || distance > nearbyRadius) break;
    const distanceToPlace = proximityTo(place.point);
    if ([...chosen].every((other) => distanceToPlace(other.point) >= separation)) chosen.add(place);
  }
  for (const { place } of ranked.slice(0, sampleSize)) {
    if (chosen.size === sampleSize) break;
    chosen.add(place);
  }
  const first = [...chosen].sort((a, b) => proximity(a.point) - proximity(b.point));
  if (first.length >= limit) return first;
  return first.concat(ranked.filter(({ place }) => !chosen.has(place)).slice(0, limit - first.length).map(({ place }) => place));
}

export async function nearbyPlaces(query: BrowseQuery, center: Point, options: BrowseOptions = {}) {
  return rankBrowsePlaces(query, center, await browseCandidates(query, center, options), options);
}

function parseCoordinatePart(part: string, axis: 'lat' | 'lon'): number | undefined {
  const s = part.trim();
  const limit = axis === 'lat' ? 90 : 180;
  const dirs = axis === 'lat' ? /^[NS]$/i : /^[EW]$/i;

  // Degrees, minutes, seconds: e.g. 41°24'12.2"N or 41° 24′ 12.2″ N
  const dms = s.match(/^([+-]?\d+(?:\.\d+)?)\s*°?\s*(?:(\d+(?:\.\d+)?)\s*['′]\s*(?:(\d+(?:\.\d+)?)\s*(?:["″]|'')?\s*)?)?([NSEW])?$/i);
  if (dms && (dms[2] !== undefined || dms[4] !== undefined || s.includes('°'))) {
    const rawDeg = Number(dms[1]);
    const min = dms[2] !== undefined ? Number(dms[2]) : 0;
    const sec = dms[3] !== undefined ? Number(dms[3]) : 0;
    const dir = dms[4]?.toUpperCase();
    if (dir && !dirs.test(dir)) return;
    if (dir && rawDeg < 0) return;
    if (min >= 60 || sec >= 60 || min < 0 || sec < 0) return;
    if (dms[2] !== undefined && !Number.isInteger(rawDeg)) return;
    if (dms[3] !== undefined && !Number.isInteger(min)) return;
    const sign = dir ? (dir === 'S' || dir === 'W' ? -1 : 1) : (rawDeg < 0 || s.startsWith('-') ? -1 : 1);
    const value = sign * (Math.abs(rawDeg) + min / 60 + sec / 3600);
    return Math.abs(value) <= limit ? value : undefined;
  }

  // Plain decimal degrees: e.g. 41.40338 or -114.063
  const dec = s.match(/^([+-]?\d+(?:\.\d+)?)$/);
  if (!dec) return;
  const value = Number(dec[1]);
  return Math.abs(value) <= limit ? value : undefined;
}

/** Parses decimal degrees, degrees-minutes-seconds (DMS), and degrees-decimal-minutes (DDM) coordinate strings. */
export function parseCoordinates(text: string): Place | undefined {
  const trimmed = text.trim();
  if (!trimmed) return;
  let latPart: string | undefined;
  let lonPart: string | undefined;
  const comma = trimmed.split(',');
  // Two decimals with only a space between them, as copied from a table. Whole numbers could be anything.
  const spaced = trimmed.match(/^([+-]?\d+\.\d+)\s+([+-]?\d+\.\d+)$/);
  if (comma.length === 2) {
    [latPart, lonPart] = comma;
  } else if (spaced) {
    [, latPart, lonPart] = spaced;
  } else {
    // Space-separated DMS/DDM or cardinal pair: split after N/S hemisphere letter.
    const hemi = trimmed.match(/^(.+?[NS])\s+(.+?[EW])$/i);
    if (!hemi) return;
    [, latPart, lonPart] = hemi;
  }
  const lat = parseCoordinatePart(latPart, 'lat');
  const lon = parseCoordinatePart(lonPart, 'lon');
  if (lat === undefined || lon === undefined) return;
  return pin([lon, lat]);
}

export function pin(point: Point, label = 'Dropped pin'): Place {
  return {
    id: 'pin:' + point.map((coordinate) => coordinate.toFixed(6)).join(','),
    name: label, point, kind: 'Coordinates',
  };
}
