import { normalizeAddress, oneEdit } from './place-index-fields';
import { cuisineTerms, nameCandidates, normalize, osmFeature, placeDetails, proximityTo, searchPlaceIndex, withinPlaceBounds } from './places';
import type { BrowseQuery, Category, NearbySearchArea, Place, PlaceBounds, Point } from './places';
import region from '../config/region.json';
import { indexedAt } from './region';

const browseCategories = new Map<string, Category>([
  ['food', 'food'], ['restaurant', 'food'], ['restaurants', 'food'], ['fast food', 'food'],
  ['hotel', 'hotels'], ['hotels', 'hotels'], ['motel', 'hotels'], ['motels', 'hotels'],
  ['bar', 'bars'], ['bars', 'bars'], ['pub', 'bars'], ['pubs', 'bars'], ['bars and pubs', 'bars'],
  ['cafe', 'coffee'], ['cafes', 'coffee'], ['coffee', 'coffee'], ['coffee shop', 'coffee'], ['coffee shops', 'coffee'],
  ['park', 'parks'], ['parks', 'parks'], ['transit', 'transit'],
  ['things to do', 'sights'], ['attractions', 'sights'], ['tourist attractions', 'sights'], ['museum', 'museums'], ['museums', 'museums'],
  ['pharmacy', 'pharmacies'], ['pharmacies', 'pharmacies'], ['drugstore', 'pharmacies'], ['drug store', 'pharmacies'],
]);

type BrowseTerm = Pick<BrowseQuery, 'category' | 'kind' | 'cuisine'>;
const browseTerms = new Map<string, BrowseTerm>([...browseCategories].map(([name, category]) => [name, { category }]));
for (const [kind, names] of Object.entries({
  fuel: ['fuel', 'gas', 'gas station', 'gas stations', 'petrol', 'petrol station'],
  supermarket: ['groceries', 'grocery store', 'grocery stores'],
  books: ['bookstore', 'bookstores', 'book shop', 'book shops'],
  charging_station: ['ev charging', 'ev charger', 'ev chargers'],
  toilets: ['toilet', 'toilets', 'restroom', 'restrooms', 'washroom', 'washrooms'],
  fitness_centre: ['gym', 'gyms', 'fitness center', 'fitness centers'],
  veterinary: ['vet', 'vets'],
  library: ['library', 'libraries'],
  bank: ['bank', 'banks'],
  atm: ['atm', 'atms'],
  hospital: ['hospital', 'hospitals'],
  bakery: ['bakery', 'bakeries'],
  parking: ['car park', 'car parks', 'parkade', 'parkades'],
})) {
  for (const name of names) browseTerms.set(name, { kind });
}
browseTerms.set('pizza', { category: 'food', cuisine: 'pizza' });

/** The words for one cuisine: alone, and with "food" or "restaurant" after it. */
const cuisinePhrases = (cuisine: string) => [cuisine, cuisine + ' food', cuisine + ' restaurant', cuisine + ' restaurants'];

// Kinds of food people ask for anywhere. A site whose server lists places has no list of its own to learn them
// from. They count only as written: "vegas" is not a way to spell vegan. A word that is also a town, such as
// "sandwich", is left out.
const commonCuisines = new Map<string, BrowseTerm>(['vegan', 'vegetarian', 'sushi', 'ramen', 'noodle', 'burger',
  'seafood', 'donut', 'breakfast', 'chinese', 'french', 'greek', 'indian', 'italian', 'japanese',
  'korean', 'lebanese', 'mediterranean', 'mexican', 'portuguese', 'thai', 'vietnamese']
  .flatMap((cuisine) => cuisinePhrases(cuisine).map((term) => [term, { cuisine }])));
for (const cuisine of ['burger', 'noodle', 'donut']) commonCuisines.set(cuisine + 's', { cuisine });

function plural(value: string) {
  if (/[^aeiou]y$/.test(value)) return value.slice(0, -1) + 'ies';
  if (/(?:ch|sh|ss|x|z)$/.test(value)) return value + 'es';
  return value.endsWith('s') ? value : value + 's';
}

let indexedTerms: Promise<Map<string, BrowseTerm>> | undefined;
export function loadBrowseTerms() {
  indexedTerms ??= searchPlaceIndex().then((places) => {
    const terms = new Map(browseTerms);
    for (const kind of new Set(places.map((place) => place.kind))) {
      const name = normalize(kind);
      if (name.length < 3 || ['yes', 'no', 'other', 'unknown', 'vacant'].includes(name)) continue;
      for (const term of [name, plural(name)]) if (!terms.has(term)) terms.set(term, { kind });
    }
    for (const cuisine of new Set(places.flatMap((place) => cuisineTerms(place.cuisine)))) {
      for (const term of cuisinePhrases(cuisine)) {
        if (!terms.has(term)) terms.set(term, { cuisine });
      }
    }
    return terms;
  }).catch(() => {
    indexedTerms = undefined;
    return browseTerms;
  });
  return indexedTerms;
}

/**
 * Kinds of place to offer as searches while someone types: the words themselves when they name one ("coffee"), or else
 * the names they are the start of ("cof"), each kind once.
 */
export function suggestedSearches(input: string, terms: Map<string, BrowseTerm>, limit = 2) {
  const query = normalize(input);
  if (query.length < 3) return [];
  if (terms.has(query)) return [query];
  const meanings = new Set<string>();
  const found: string[] = [];
  for (const [term, { category, kind, cuisine }] of terms) {
    const meaning = [category, kind, cuisine].join(':');
    if (!term.startsWith(query) || meanings.has(meaning)) continue;
    meanings.add(meaning);
    found.push(term);
    if (found.length === limit) break;
  }
  return found;
}

function similarTerm(query: string, terms: Map<string, BrowseTerm>) {
  let match: BrowseTerm | undefined;
  for (const [term, candidate] of terms) {
    if (!oneEdit(query, term)) continue;
    if (match && (match.category !== candidate.category || match.kind !== candidate.kind || match.cuisine !== candidate.cuisine)) return;
    match = candidate;
  }
  return match;
}

/** Whether the words only name a kind of place with a letter put right, as "resturants" does, and "paris" (parks). */
export function isCorrectedTerm(input: string, terms: Map<string, BrowseTerm>) {
  const name = normalize(input);
  return !terms.has(name) && !commonCuisines.has(name) && Boolean(similarTerm(name, terms));
}

/** "24 hour pharmacy", "gas open 24 hours", "24/7 gym". */
const allDayWords = /\b(?:open\s+)?24(?:[\s-]*(?:h|hrs?|hours?)|\/7)\b/i;

export function parseBrowseQuery(input: string, terms = browseTerms): BrowseQuery | undefined {
  const openNow = /\bopen now\b/.test(normalize(input));
  const nearMe = /\bnear me\b/.test(normalize(input));
  const allDay = allDayWords.test(input);
  const query = input.replace(/\b(?:open\s+now|near\s+me)\b/gi, ' ').replace(allDayWords, ' ').trim();
  const location = /^(?:(.*?\S)\s+)?(?:near|in)\s+(.+)$/i.exec(query);
  const near = location && normalize(location[2]) ? location[2].trim() : undefined;
  const remaining = normalize(location ? location[1] ?? '' : query);
  const name = remaining.replace(/^open | open$/g, '');
  const term = terms.get(name) ?? commonCuisines.get(name) ?? similarTerm(name, terms);
  if (remaining && !term) return;
  if (!term && !openNow && !nearMe) return;
  return { ...term, ...(allDay ? { allDay } : {}), nearMe: nearMe && !near, openNow: openNow || remaining !== name, ...(near ? { near } : {}) };
}

const railKinds = new Set(['station', 'railway_station', 'tram_stop', 'light_rail']);
const busKinds = new Set(['stop', 'bus_stop', 'bus_station', 'platform', 'stop_position']);
// People also ask for a station by what their city calls its trains, which the region's settings name. "Metro" and
// "subway" stay out, as both are big store chains.
const localTrains: string[] = [(region.transit as { lightRail?: { network: string } } | undefined)?.lightRail?.network]
  .flatMap((name) => name ? [normalize(name)] : []);
const explicitIntents = [
  { words: new RegExp(`\\b(?:${['station', 'stn', 'lrt', 'tram', ...localTrains].join('|')})\\b`), keyword: 'station', kinds: railKinds },
  { words: /\b(?:parking|parkade)\b/, keyword: 'parking', kinds: new Set(['parking']) },
  { words: /\b(?:bookstore|book shop|bookshop)\b/, keyword: 'bookstore', kinds: new Set(['books']) },
  { words: /\b(?:bus|stop|platform)\b/, keyword: 'stop', kinds: busKinds },
];

type Field = { value: string; words: string[] };
const field = (value: string): Field => ({ value, words: value.split(' ') });
type SearchFields = { names: Field[]; address: Field[] };
const fields = new WeakMap<Place, SearchFields>();

function searchFields(place: Place) {
  let cached = fields.get(place);
  if (cached) return cached;
  const names = [place.name, ...(place.aliases ?? [])].map((name) => field(normalize(name)));
  // A place found beyond the region's index also answers to its name with its town or province, as in
  // "Waterfront Station Vancouver" or "Robson Street Vancouver".
  if (place.source === 'world' && place.area) {
    for (const part of place.area.split(',')) names.push(field(normalize(place.name + ' ' + part)));
    names.push(field(normalize(place.name + ' ' + place.area.replace(/,/g, ' '))));
  }
  const address = [];
  if (place.houseNumber && place.street) {
    const street = normalizeAddress(place.street);
    const full = `${normalize(place.houseNumber)} ${street}`;
    address.push(field(full), field(`${street} ${normalize(place.houseNumber)}`));
    if (place.area) address.push(field(`${full} ${normalize(place.area)}`));
  } else if (place.address) address.push(field(normalizeAddress(place.address)));
  cached = { names, address };
  fields.set(place, cached);
  return cached;
}

/** Whether a name has the typed words side by side and in order, as "Stanley Park Drive" has "stanley pa". */
const hasPhrase = (query: Field, candidate: Field) => (' ' + candidate.value).includes(' ' + query.value);

// Every query word must match. Weaker rules only decide ties within a text tier. A name with the words apart or in
// another order comes after those with the phrase as typed: "stanley park" isn't first of all a Lord Stanley by a park.
function matchTier(query: Field, candidate: Field) {
  if (candidate.value === query.value) return 0;
  if (query.words.every((word) => candidate.words.includes(word))) return hasPhrase(query, candidate) ? 1 : 1.5;
  if (query.words.every((word) => candidate.words.some((token) => token.startsWith(word)))) return hasPhrase(query, candidate) ? 2 : 2.5;
  if (query.words.every((word) => candidate.value.includes(word))) return 3;
  const misspelled = query.words.filter((word) => !candidate.words.includes(word));
  if (misspelled.length === 1 && candidate.words.some((token) => oneEdit(misspelled[0], token))) return 4;
  return Infinity;
}

/**
 * Whether a place is found by a courier it handles, such as a shop that takes in parcels: every word typed is in
 * the courier's name, the place's own or where it is, and at least one is the courier's.
 */
function courierMatch(query: Field, place: Place) {
  if (!place.couriers?.length) return false;
  const couriers = normalize(place.couriers.map(({ name }) => name).join(' ')).split(' ');
  const other = normalize(`${place.name} ${place.area ?? ''} ${place.street ?? ''}`).split(' ');
  const starts = (words: string[], word: string) => words.some((token) => token.startsWith(word));
  return query.words.some((word) => starts(couriers, word))
    && query.words.every((word) => starts(couriers, word) || starts(other, word));
}

/**
 * The line saying why a place that isn't called what was searched for is listed: what it does for the courier
 * that was. Nothing for a place found by its own name, or a search that names none of its couriers.
 */
export function courierNote(input: string, place: Place) {
  if (!place.couriers?.length) return;
  const words = normalize(input).split(' ');
  const names = normalize([place.name, ...(place.aliases ?? [])].join(' ')).split(' ');
  for (const { name, drop_off: dropOff, pickup } of place.couriers) {
    const first = normalize(name).split(' ')[0];
    const typed = words.find((word) => word === first || (word.length >= 3 && first.startsWith(word)));
    if (!typed || names.some((token) => token.startsWith(typed))) continue;
    const service = dropOff && pickup ? 'drop-off and pickup' : dropOff ? 'drop-off' : pickup ? 'pickup' : 'partner';
    return `${name} ${service}`;
  }
}

function importance(place: Place) {
  if (['college', 'university', 'locality', 'city', 'town'].includes(place.kind)) return 0;
  if (railKinds.has(place.kind) || ['hospital', 'mall', 'airport', 'aerodrome'].includes(place.kind)) return 1;
  if (place.campus || ['school', 'library', 'park', 'museum'].includes(place.kind)) return 2;
  // A car park is seldom what its campus or shopping centre's name means, unless the search says parking.
  if (busKinds.has(place.kind) || ['building', 'parking'].includes(place.kind)) return 4;
  return 3;
}

/** How near a landmark a place of its name has borrowed it, as a bike rental or a shop outside does. */
const borrowedReachMetres = 500;

/** Whether `other` is a lesser place beside `place`, a landmark, that has borrowed its name: a rental, say, or a shop. */
function lendsItsName(place: Place, other: Place) {
  return place.kind === 'attraction' && other.kind !== 'attraction' && importance(other) >= 3
    && normalize(other.name) === normalize(place.name)
    && metres(proximityTo(place.point)(other.point)) <= borrowedReachMetres;
}

/** Moves each landmark ahead of the namesakes that were listed before it, usually for being nearer. */
function landmarksFirst<T>(listed: T[], borrowed: (landmark: T, other: T) => boolean) {
  const ordered = [...listed];
  for (const item of listed) {
    const from = ordered.indexOf(item);
    const to = ordered.findIndex((other) => borrowed(item, other));
    if (to >= 0 && to < from) ordered.splice(to, 0, ...ordered.splice(from, 1));
  }
  return ordered;
}

type Ranked = { place: Place; tier: number; reach: number; intent: number; prominence: number; distance: number };
const compare = (a: Ranked, b: Ranked) => a.tier - b.tier || a.reach - b.reach || a.intent - b.intent
  || a.prominence - b.prominence || a.distance - b.distance
  || a.place.name.localeCompare(b.place.name, 'en') || a.place.id.localeCompare(b.place.id, 'en');

// The region's own records know a place best, then its transit geocoder, then the worldwide geocoder.
const sourceOrder = (place: Place) => place.source === 'world' ? 2 : place.source === 'motis' ? 1 : 0;

function mergeDuplicates(a: Place, b: Place) {
  const [preferred, other] = sourceOrder(b) < sourceOrder(a) ? [b, a] : [a, b];
  return {
    ...other, ...preferred,
    street: preferred.street ?? other.street,
    houseNumber: preferred.houseNumber ?? other.houseNumber,
    address: preferred.address ?? other.address,
    area: preferred.area ?? other.area,
    reviewSnippet: preferred.reviewSnippet ?? other.reviewSnippet,
    aliases: [...new Set([...(preferred.aliases ?? []), ...(other.aliases ?? [])])],
    stopIds: [...new Set([...(preferred.stopIds ?? []), ...(other.stopIds ?? [])])],
  };
}

/**
 * The house number of an address typed number first ("12 Main Street") or street first ("Bahnhofstrasse 12", as
 * much of Europe writes it), or nothing when the text doesn't read as an address.
 */
export function typedHouseNumber(normalized: string) {
  return normalized.match(/^(\d+[a-z]?) .*[a-z]/)?.[1] ?? normalized.match(/[a-z].* (\d+[a-z]?)$/)?.[1];
}

function rankMatches(input: string, center: Point, places: Place[]) {
  const query = field(normalize(input));
  if (!query.value) return [];
  const intent = explicitIntents.find(({ words }) => words.test(query.value));
  const distanceTo = proximityTo(center);
  const houseNumber = typedHouseNumber(query.value);
  const addressQuery = houseNumber ? field(normalizeAddress(input)) : undefined;
  // Seen from inside the indexed region, its own places come before same-named ones elsewhere; seen from anywhere
  // else, nearness decides, as the region then has nothing nearby to prefer.
  const fromIndex = indexedAt(center);
  const ranked = new Map<string, Ranked>();
  for (const place of places) {
    // Inside the indexed region its own index and geocoder already answer, so the worldwide one adds nothing there.
    if (place.source === 'world' && indexedAt(place.point)) continue;
    const osm = osmFeature(place);
    const { names, address } = searchFields(place);
    const matchesIntent = intent?.kinds.has(place.kind);
    let tier = Math.min(...names.map((name) => matchTier(query, name)));
    if (intent && matchesIntent && tier > 1) {
      tier = Math.min(tier, ...names.map((name) => matchTier(query, field(`${name.value} ${intent.keyword}`))));
    }
    if (addressQuery) {
      if (place.kind === 'address' && place.houseNumber && normalize(place.houseNumber) !== houseNumber) continue;
      tier = Math.min(tier, ...address.map((value) => matchTier(addressQuery, value)));
    }
    // The worldwide geocoder matches names more loosely (other spellings and languages), so keep what it found last.
    if (!Number.isFinite(tier) && place.source === 'world') tier = 5;
    // Ranked with the places that have the word in their name, as though twice as far off as it is.
    const byCourier = !Number.isFinite(tier) && courierMatch(query, place);
    if (byCourier) tier = 1;
    // Review-matched server results stay below name/courier matches (tiers 0-3) and above loose worldwide matches (5).
    if (!Number.isFinite(tier) && !byCourier && place.reviewSnippet) tier = 4;
    if (!Number.isFinite(tier)) continue;
    const reach = Number(fromIndex && place.source === 'world');
    const intentPenalty = addressQuery ? Number(place.kind !== 'address') : Number(Boolean(intent && !matchesIntent));
    const result = { place, tier, reach, intent: intentPenalty, prominence: importance(place),
      // The distance is squared, so four times it is twice as far.
      distance: distanceTo(place.point) * (byCourier ? 4 : 1) };
    const key = osm ?? place.id;
    const existing = ranked.get(key);
    if (existing) {
      const best = compare(result, existing) < 0 ? result : existing;
      ranked.set(key, { ...best, place: mergeDuplicates(best.place, best === result ? existing.place : result.place) });
    } else ranked.set(key, result);
  }
  // Only among places that match the search as well as each other.
  return landmarksFirst([...ranked.values()].sort(compare), (landmark, other) => landmark.tier === other.tier
    && landmark.reach === other.reach && landmark.intent === other.intent && lendsItsName(landmark.place, other.place));
}

/**
 * Suggestions with the names that begin with what was typed first, the best known of them leading, as someone typing
 * "water" is likelier to want Waterfront Station than a Blue Water Cafe. Ahead of those come places called exactly that,
 * and ahead of all a town, region or country called that, or a station called that with or without the word "station",
 * unless the places here with that name are somewhere else. The rest, and other places found beyond the area, keep the
 * order they came in. A name repeated at the same spot, such as a station's entrances, is listed once.
 */
export function orderSuggestions(input: string, places: Place[], limit: number) {
  const query = normalize(input);
  const kept: Place[] = [];
  const here = places.filter((place) => place.source !== 'world' && normalize(place.name).startsWith(query));
  const exactly = here.filter((place) => normalize(place.name) === query);
  const beside = ({ point }: Place, others: Place[]) => !others.length
    || others.some((other) => metres(proximityTo(other.point)(point)) <= nearbyReachMetres);
  const leads = (place: Place) => {
    if (place.source !== 'world') return false;
    const name = normalize(place.name);
    // A result of the server's with no kind of its own is a town or a larger area ("locality").
    if (place.kind === 'locality') return name === query && beside(place, exactly);
    return railKinds.has(place.kind) && [name, name + ' station'].includes(query) && beside(place, here);
  };
  const order = (place: Place) => leads(place) ? -10 : !here.includes(place) ? Infinity
    : importance(place) - (exactly.includes(place) ? 5 : 0);
  const sorted = places.map((item) => ({ place: item, order: order(item) }))
    .sort((a, b) => a.order === b.order ? 0 : a.order - b.order).map(({ place }) => place);
  for (const place of landmarksFirst(sorted, lendsItsName)) {
    if (kept.some((other) => normalize(other.name) === normalize(place.name)
      && metres(proximityTo(other.point)(place.point)) < 150)) continue;
    kept.push(place);
  }
  return kept.slice(0, limit);
}

function rankPlaces(input: string, center: Point, places: Place[], limit: number) {
  return rankMatches(input, center, places).slice(0, limit).map(({ place }) => place);
}

/** How far from the view a place in the server's own region still counts as near, when the view is outside it. */
const nearbyReachMetres = 50_000;

/**
 * The results a search may move the map to. When the best one is near, a namesake in another city is listed but the map
 * doesn't zoom out to it, unless it was in view already. Seen from outside the region this server indexes, its own
 * far-off places are only there because the server has nothing nearer, so the map doesn't go to them either.
 */
export function placesToFrame(center: Point, places: Place[], view?: PlaceBounds) {
  const distanceTo = proximityTo(center);
  const near = ({ point }: Place) => metres(distanceTo(point)) <= nearbyReachMetres;
  const candidates = indexedAt(center) ? places
    : places.filter((place) => place.source === 'world' || !indexedAt(place.point) || near(place));
  if (!candidates.length || !near(candidates[0])) return candidates;
  return candidates.filter((place) => near(place) || (view && withinPlaceBounds(place.point, view)));
}

const withoutThe = (value: string) => value.replace(/^the /, '');
const metres = (squared: number) => Math.sqrt(squared) * 111_195;

/**
 * The one place a submitted search means, as Google Maps opens a place straight away instead of listing results.
 * That's a place whose name, or another name it's known by, is exactly what was typed. Several places with that
 * name close together, such as a chain's branches, keep the list; a namesake far away doesn't count against a near one.
 */
export function directMatch(input: string, center: Point, places: Place[]) {
  const query = withoutThe(normalize(input));
  if (!query) return;
  const distanceTo = proximityTo(center);
  const exact: { place: Place; distance: number }[] = [];
  for (const place of places) {
    if (place.kind === 'Coordinates' || place.id.startsWith('pin:')) continue;
    const { names, address } = searchFields(place);
    const named = names.some((name) => withoutThe(name.value) === query);
    const addressed = /^\d/.test(query) && address.some((value) => value.value === normalizeAddress(input));
    if (!named && !addressed) continue;
    const point = place.point;
    // The same stop or station from two sources, or a pair of platforms, is one place.
    if (exact.some((other) => metres(proximityTo(other.place.point)(point)) < 150)) continue;
    exact.push({ place, distance: metres(distanceTo(point)) });
  }
  if (exact.length === 1) return exact[0].place;
  if (!exact.length) return;
  exact.sort((a, b) => a.distance - b.distance);
  const [nearest, next] = exact;
  return next.distance >= 3 * nearest.distance && next.distance - nearest.distance >= 25_000 ? nearest.place : undefined;
}

const longestWord = (value: string) => value.split(' ').reduce((best, word) => word.length > best.length ? word : best, '');

export async function searchPlaces(query: string, center: Point, remote: Place[] = [], limit = 12, area?: PlaceBounds | NearbySearchArea) {
  const normalized = normalize(query);
  if (!normalized) return [];
  const address = Boolean(typedHouseNumber(normalized));
  const anchor = longestWord(normalized);
  const addressAnchor = address && longestWord(normalizeAddress(query));
  const intent = explicitIntents.find(({ words }) => words.test(normalized));
  // An intent can append a synthetic keyword. Use another token as the anchor when possible.
  const nameAnchor = intent ? longestWord(normalized.split(' ').filter((word) =>
    !intent.keyword.includes(word) && !oneEdit(word, intent.keyword)).join(' ')) : anchor;
  const anchors = nameAnchor ? [...new Set(addressAnchor ? [nameAnchor, addressAnchor] : [nameAnchor])] : [];
  const [local, enriched] = await Promise.all([
    nameCandidates(anchors).catch(() => []),
    Promise.all(remote.map(async (place) => {
      const known = await placeDetails(place, false);
      return known.name === place.name ? known : { ...known, aliases: [...(known.aliases ?? []), place.name] };
    })),
  ]);
  const candidates = enriched.length ? [...local, ...enriched] : local;
  const relevant = area ? candidates.filter(({ point }) =>
    Array.isArray(area) ? withinPlaceBounds(point, area) : area.contains(point)) : candidates;
  return rankPlaces(query, center, relevant, limit);
}
