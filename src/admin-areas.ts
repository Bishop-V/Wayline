// Countries, provinces, states and cities outside Wayline's own area data. Their boundary is looked up from
// OpenStreetMap by where the map's label sits and what kind of label it is, never by its name, so it works for
// any place in the world. Requests are anonymous and only run when someone selects one of these labels.
import type { MultiPolygon, Polygon } from 'geojson';
import type { MapArea } from './areas';
import { normalize } from './place-index-fields';
import type { Place, PlaceOverview } from './places';
import { serverArea, serverSearch, thisSite } from './server-api';
import type { AreaDetails } from './server-api';
import { apiHeaders, wikidataApi } from './wikimedia-auth';
import { lookupTimeLimit, timeLimit } from './time-limit';
import { acceptLanguage, visitorLanguage } from './language';


const nominatim = 'https://nominatim.openstreetmap.org/';
type Lookup = { zoom: number; types: string[]; simplify: number };
const country: Lookup = { zoom: 3, types: ['country'], simplify: 0.02 };
const region: Lookup = { zoom: 5, types: ['state', 'province', 'region', 'territory'], simplify: 0.005 };
const city: Lookup = { zoom: 10, types: ['city', 'town', 'village', 'municipality', 'hamlet'], simplify: 0.0005 };
const neighbourhood: Lookup = { zoom: 14, types: ['suburb', 'neighbourhood', 'quarter', 'city_district', 'borough'], simplify: 0.0002 };
const lookups: Record<string, Lookup> = {
  country, region, state: region, province: region,
  locality: city, city, town: city, village: city, hamlet: city,
  suburb: neighbourhood, neighbourhood, quarter: neighbourhood, macrohood: neighbourhood,
};

const indigenous: Lookup = { zoom: 10, types: [], simplify: 0.0005 };
// A boundary of no stated level, so it is only ever looked up by its OSM id.
const administrative: Lookup = { zoom: 5, types: [], simplify: 0.005 };

/**
 * The OSM lookup for a place's boundary. A place that already knows its OSM area is looked up by that id;
 * a map label is looked up by where it sits and what kind of label it is. Nothing for kinds that have no boundary.
 */
export function boundaryLookup(place: Pick<Place, 'kind' | 'point' | 'osm'>): { url: URL; types?: string[] } | undefined {
  const lookup = lookups[place.kind] ?? (place.kind === 'aboriginal_lands' ? indigenous
    : place.kind === 'administrative' ? administrative : undefined);
  if (!lookup) return;
  const area = /^(way|relation)\/(\d+)$/.exec(place.osm ?? '');
  if (area) {
    const url = new URL('lookup', nominatim);
    url.search = new URLSearchParams({
      format: 'geojson', osm_ids: (area[1] === 'way' ? 'W' : 'R') + area[2],
      polygon_geojson: '1', polygon_threshold: String(lookup.simplify), extratags: '1', 'accept-language': acceptLanguage(),
    }).toString();
    return { url };
  }
  if (!lookup.types.length) return;
  const url = new URL('reverse', nominatim);
  url.search = new URLSearchParams({
    format: 'geojson', lat: String(place.point[1]), lon: String(place.point[0]), zoom: String(lookup.zoom),
    polygon_geojson: '1', polygon_threshold: String(lookup.simplify), extratags: '1', 'accept-language': acceptLanguage(),
  }).toString();
  return { url, types: lookup.types };
}

type NominatimFeature = {
  bbox?: number[];
  geometry?: { type: string };
  properties?: { osm_type?: string; osm_id?: number; addresstype?: string; type?: string; extratags?: Record<string, string> };
};

/** Turns the lookup's answer into an area, if it is the right kind of place and has an outline. */
export function boundaryArea(place: Place, types: string[] | undefined, body: { features?: NominatimFeature[] }): MapArea | undefined {
  const feature = body.features?.[0];
  const properties = feature?.properties;
  const geometry = feature?.geometry;
  if (!properties || !geometry || (geometry.type !== 'Polygon' && geometry.type !== 'MultiPolygon')) return;
  if (types && !types.includes(properties.addresstype ?? '') && !types.includes(properties.type ?? '')) return;
  const [west, south, east, north] = feature.bbox ?? [];
  if (![west, south, east, north].every(Number.isFinite)) return;
  const type = ({ R: 'relation', W: 'way', N: 'node' } as Record<string, string>)[properties.osm_type ?? '']
    ?? properties.osm_type;
  const osm = type && properties.osm_id ? `${type}/${properties.osm_id}` : place.osm ?? place.id;
  const wikidata = /^Q\d+$/.test(properties.extratags?.wikidata ?? '') ? properties.extratags!.wikidata : place.wikidata;
  return {
    type: 'Feature',
    geometry: geometry as Polygon | MultiPolygon,
    bbox: [west, south, east, north],
    properties: { osm, place: { ...place, osm, wikidata }, labelPoint: place.point },
  };
}

/** Whether a point is inside a GeoJSON multipolygon, holes left out. */
export function insideOutline([lon, lat]: readonly number[], polygons: number[][][][]) {
  const inRing = (ring: number[][]) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
  return polygons.some(([outer, ...holes]) => outer && inRing(outer) && !holes.some(inRing));
}

/** Turns an area from this site's Wayline server into the selected area, if it has an outline. */
export function serverBoundaryArea(place: Place, details: AreaDetails): MapArea | undefined {
  const polygons = details.outline?.coordinates;
  if (!polygons?.length) return;
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const polygon of polygons) {
    for (const [lon, lat] of polygon[0] ?? []) {
      west = Math.min(west, lon); east = Math.max(east, lon);
      south = Math.min(south, lat); north = Math.max(north, lat);
    }
  }
  if (![west, south, east, north].every(Number.isFinite)) return;
  const [, type, id] = /^osm:(way|relation):(\d+)$/.exec(details.id) ?? [];
  const osm = type ? `${type}/${id}` : place.osm ?? place.id;
  const wikidata = details.wikidata && /^Q\d+$/.test(details.wikidata) ? details.wikidata : place.wikidata;
  return {
    type: 'Feature',
    geometry: { type: 'MultiPolygon', coordinates: polygons },
    bbox: [west, south, east, north],
    properties: { osm, place: { ...place, osm, wikidata }, labelPoint: place.point },
  };
}

/**
 * The area's outline from this site's Wayline server. A place that knows its OSM area is asked for by that id; a map
 * label is matched by name among the server's areas near it, and only kept when the label sits inside the outline,
 * so a namesake elsewhere is never picked. Nothing when the server lacks it or can't be reached.
 */
export async function serverAreaFor(place: Place, server: string | URL = thisSite()): Promise<MapArea | undefined> {
  if (!boundaryLookup(place)) return;
  const signal = AbortSignal.timeout(8000);
  try {
    const known = /^(way|relation)\/(\d+)$/.exec(place.osm ?? '');
    if (known) return serverBoundaryArea(place, await serverArea(server, `osm:${known[1]}:${known[2]}`, { signal }));
    const name = normalize(place.name);
    if (!name) return;
    const [lon, lat] = place.point;
    const { results } = await serverSearch(server, { q: place.name, lat: String(lat), lon: String(lon), limit: '5' }, { signal });
    for (const result of results) {
      if (result.type !== 'area' || normalize(result.name) !== name) continue;
      const details = await serverArea(server, result.id, { signal });
      if (details.outline && insideOutline(place.point, details.outline.coordinates)) return serverBoundaryArea(place, details);
    }
  } catch {
    return;
  }
}

const remoteAreas = new Map<string, Promise<MapArea | undefined>>();

/**
 * The boundary of the country, province, state or city under a map label: from this site's Wayline server when it
 * has it, or else from OpenStreetMap.
 */
export function remoteArea(place: Place) {
  const lookup = boundaryLookup(place);
  if (!lookup) return Promise.resolve(undefined);
  const key = lookup.url.href;
  let area = remoteAreas.get(key);
  if (!area) {
    area = serverAreaFor(place)
      .then((found) => found ?? fetch(lookup.url, { credentials: 'omit', signal: timeLimit(lookupTimeLimit) })
        .then((response) => response.ok ? response.json() : undefined)
        .then((body) => body ? boundaryArea(place, lookup.types, body) : undefined))
      .catch(() => undefined);
    remoteAreas.set(key, area);
    void area.then((found) => { if (!found) remoteAreas.delete(key); });
  }
  return area;
}

const wikiOptions = { credentials: 'omit', referrerPolicy: 'no-referrer', headers: apiHeaders() } as const;

/**
 * A short live description for a place linked to Wikidata, from Wikipedia in the visitor's language, English
 * Wikipedia, or else Wikidata itself.
 */
export async function liveOverview(wikidata?: string, language = visitorLanguage()): Promise<PlaceOverview | undefined> {
  if (!wikidata || !/^Q\d+$/.test(wikidata)) return;
  const languages = [...new Set([language, 'en'])];
  const url = new URL(wikidataApi);
  url.search = new URLSearchParams({
    action: 'wbgetentities', ids: wikidata, props: 'descriptions|sitelinks', languages: languages.join('|'),
    sitefilter: languages.map((code) => code + 'wiki').join('|'), format: 'json', origin: '*',
  }).toString();
  const response = await fetch(url, { ...wikiOptions, signal: timeLimit(lookupTimeLimit) });
  if (!response.ok) return;
  const entity = (await response.json() as {
    entities?: Record<string, { descriptions?: Record<string, { value?: string }>; sitelinks?: Record<string, { title?: string }> }>;
  }).entities?.[wikidata];
  for (const code of languages) {
    const title = entity?.sitelinks?.[code + 'wiki']?.title;
    if (!title) continue;
    const page = encodeURIComponent(title.replaceAll(' ', '_'));
    const summary = await fetch(`https://${code}.wikipedia.org/api/rest_v1/page/summary/${page}`, { ...wikiOptions, signal: timeLimit(lookupTimeLimit) })
      .then((reply) => reply.ok ? reply.json() as Promise<{ extract?: string }> : undefined).catch(() => undefined);
    if (summary?.extract?.trim()) return { project: 'Wikipedia', url: `https://${code}.wikipedia.org/wiki/${page}`, text: summary.extract.trim() };
  }
  const description = languages.map((code) => entity?.descriptions?.[code]?.value?.trim()).find(Boolean);
  if (description) {
    const text = description[0].toUpperCase() + description.slice(1) + '.';
    return { project: 'Wikidata', url: `https://www.wikidata.org/wiki/${wikidata}`, text };
  }
}
