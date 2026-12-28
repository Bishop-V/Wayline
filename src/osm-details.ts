// Place details read live from OpenStreetMap, for places outside the prepared place catalog.
// The catalog is cut to the configured region, so this is what fills a place page anywhere else.
import { isNamedArea } from './place-description';
import { extractPracticalDetails } from './good-to-know';
import { loadElement } from './osm-api';
import type { Place } from './places';

const datePattern = /^\d{4}-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?$/;
const closedShop = new Set(['no', 'vacant', 'disused', 'abandoned']);

/** The most recent in-person check, from check_date and its older spellings (matches scripts/prepare-places.mjs). */
export function checkDateFromTags(tags: Record<string, string>) {
  return ['check_date', 'check_date:opening_hours', 'survey:date', 'survey_date']
    .flatMap((key) => tags[key]?.split(';') ?? []).map((value) => value.trim())
    .filter((value) => datePattern.test(value)).sort().at(-1);
}

/** Maps OpenStreetMap tags to the fields a place page shows, the same way the place catalog does. */
export function placeFieldsFromTags(tags: Record<string, string>, timestamp?: string | null): Partial<Place> {
  const fields: Partial<Place> = {};
  const set = <K extends keyof Place>(key: K, value: Place[K] | undefined | '') => {
    if (value !== undefined && value !== '') fields[key] = value;
  };
  // A street with two names has both in one tag, "8 Avenue SW;Stephen Avenue". The first is shown.
  const streetName = tags['addr:street']?.split(';').map((name) => name.trim()).find(Boolean);
  const street = [tags['addr:housenumber'], streetName].filter(Boolean).join(' ');
  const unit = tags['addr:unit'];
  const region = [tags['addr:province'] || tags['addr:state'], tags['addr:postcode']].filter(Boolean).join(' ');
  set('address', [street && unit ? street + ' #' + unit : street, tags['addr:city'], region].filter(Boolean).join(', '));
  if (street) {
    set('street', streetName);
    set('houseNumber', tags['addr:housenumber']);
  }
  set('phone', tags['contact:phone'] || tags.phone);
  set('website', tags['contact:website'] || tags.website);
  set('description', tags['description:en'] || tags.description);
  set('openingHours', tags.opening_hours);
  set('checkDate', checkDateFromTags(tags));
  if (typeof timestamp === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(timestamp)) fields.lastEdited = timestamp.slice(0, 10);
  set('wheelchair', tags.wheelchair);
  set('operator', tags.operator);
  set('network', tags.network);
  set('cuisine', tags.cuisine);
  const practicalDetails = extractPracticalDetails(tags);
  if (practicalDetails) fields.practicalDetails = practicalDetails;
  if (tags.amenity === 'place_of_worship') set('religion', tags.religion);
  if (/^Q\d+$/.test(tags.wikidata ?? '')) fields.wikidata = tags.wikidata;
  if (tags.shop && !closedShop.has(tags.shop)) fields.isShop = true;
  // A named bridge is a bridge, not a building, unless it is also tagged as something people visit (as in prepare-places.mjs).
  if ((tags.man_made === 'bridge' || tags.building === 'bridge')
    && !tags.tourism && !tags.amenity && !tags.shop && !tags.leisure) fields.kind = 'bridge';
  return fields;
}

/** The tags that say what a place is, the more telling first. */
const kindKeys = ['amenity', 'shop', 'tourism', 'leisure', 'historic', 'railway', 'highway', 'public_transport', 'aeroway', 'office', 'craft', 'place', 'natural'];

function linkedKind(tags: Record<string, string>) {
  const kind = kindKeys.map((key) => tags[key]).find((value) => value && value !== 'yes' && value !== 'no');
  // Country and state boundaries often carry no `place` tag, yet are areas: see place-description.ts.
  if (tags.boundary === 'aboriginal_lands') return tags.boundary;
  if (tags.boundary === 'administrative' && !(kind && isNamedArea({ kind }))) {
    // Level 2 is OpenStreetMap's level for a country.
    return tags.admin_level === '2' ? 'country' : 'administrative';
  }
  return kind ?? 'place';
}

/**
 * A named place read from OpenStreetMap alone, for a shared link to somewhere this site has no data for. A way or
 * relation has no single position in the answer, so it takes the one the link carries. Nothing when it can't be read.
 */
export async function liveOsmPlace(feature: string, linked?: Place['point']): Promise<Place | undefined> {
  try {
    const { tags, element } = await loadElement(feature);
    const node = [element.getAttribute('lon'), element.getAttribute('lat')];
    const point: Place['point'] | undefined = node[0] && node[1] ? [Number(node[0]), Number(node[1])] : linked;
    if (!tags.name || !point) return;
    const kind = linkedKind(tags);
    return { ...placeFieldsFromTags(tags, element.getAttribute('timestamp')), id: 'osm:' + feature, osm: feature, name: tags.name, kind, point };
  } catch {
    return;
  }
}

const cache = new Map<string, Promise<Partial<Place>>>();

/** Drops what was read of a feature, so the next look sees an edit. */
export const forgetOsmDetails = (feature: string) => { cache.delete(feature); };

/** Reads a feature's current tags from the OpenStreetMap API. Fails quietly to no details. */
export function liveOsmDetails(feature: string) {
  let request = cache.get(feature);
  if (!request) {
    request = loadElement(feature)
      .then(({ tags, element }) => placeFieldsFromTags(tags, element.getAttribute('timestamp')))
      .catch(() => {
        cache.delete(feature);
        return {};
      });
    if (cache.size >= 200) cache.clear();
    cache.set(feature, request);
  }
  return request;
}
