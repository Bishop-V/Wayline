// Countries, provinces, states and cities outside Wayline's own area data. Their boundary is looked up from
// OpenStreetMap by where the map's label sits and what kind of label it is, never by its name, so it works for
// any place in the world. Requests are anonymous and only run when someone selects one of these labels.
import type { MultiPolygon, Polygon } from 'geojson';
import type { MapArea } from './areas';
import type { Place, PlaceOverview } from './places';
import { apiHeaders, wikidataApi } from './wikimedia-auth';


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

/**
 * The OSM lookup for a place's boundary. A place that already knows its OSM area is looked up by that id;
 * a map label is looked up by where it sits and what kind of label it is. Nothing for kinds that have no boundary.
 */
export function boundaryLookup(place: Pick<Place, 'kind' | 'point' | 'osm'>): { url: URL; types?: string[] } | undefined {
  const lookup = lookups[place.kind] ?? (place.kind === 'aboriginal_lands' ? indigenous : undefined);
  if (!lookup) return;
  const area = /^(way|relation)\/(\d+)$/.exec(place.osm ?? '');
  if (area) {
    const url = new URL('lookup', nominatim);
    url.search = new URLSearchParams({
      format: 'geojson', osm_ids: (area[1] === 'way' ? 'W' : 'R') + area[2],
      polygon_geojson: '1', polygon_threshold: String(lookup.simplify), extratags: '1', 'accept-language': 'en',
    }).toString();
    return { url };
  }
  if (!lookup.types.length) return;
  const url = new URL('reverse', nominatim);
  url.search = new URLSearchParams({
    format: 'geojson', lat: String(place.point[1]), lon: String(place.point[0]), zoom: String(lookup.zoom),
    polygon_geojson: '1', polygon_threshold: String(lookup.simplify), extratags: '1', 'accept-language': 'en',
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

const remoteAreas = new Map<string, Promise<MapArea | undefined>>();

/** The boundary of the country, province, state or city under a map label, from OpenStreetMap. */
export function remoteArea(place: Place) {
  const lookup = boundaryLookup(place);
  if (!lookup) return Promise.resolve(undefined);
  const key = lookup.url.href;
  let area = remoteAreas.get(key);
  if (!area) {
    area = fetch(lookup.url, { credentials: 'omit' })
      .then((response) => response.ok ? response.json() : undefined)
      .then((body) => body ? boundaryArea(place, lookup.types, body) : undefined)
      .catch(() => undefined);
    remoteAreas.set(key, area);
    void area.then((found) => { if (!found) remoteAreas.delete(key); });
  }
  return area;
}

const wikiOptions = { credentials: 'omit', referrerPolicy: 'no-referrer', headers: apiHeaders() } as const;

/** A short live description for a place linked to Wikidata, from English Wikipedia or else Wikidata itself. */
export async function liveOverview(wikidata?: string): Promise<PlaceOverview | undefined> {
  if (!wikidata || !/^Q\d+$/.test(wikidata)) return;
  const url = new URL(wikidataApi);
  url.search = new URLSearchParams({
    action: 'wbgetentities', ids: wikidata, props: 'descriptions|sitelinks', languages: 'en', sitefilter: 'enwiki',
    format: 'json', origin: '*',
  }).toString();
  const response = await fetch(url, wikiOptions);
  if (!response.ok) return;
  const entity = (await response.json() as {
    entities?: Record<string, { descriptions?: { en?: { value?: string } }; sitelinks?: { enwiki?: { title?: string } } }>;
  }).entities?.[wikidata];
  const title = entity?.sitelinks?.enwiki?.title;
  if (title) {
    const page = encodeURIComponent(title.replaceAll(' ', '_'));
    const summary = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${page}`, wikiOptions)
      .then((reply) => reply.ok ? reply.json() as Promise<{ extract?: string }> : undefined).catch(() => undefined);
    if (summary?.extract?.trim()) return { project: 'Wikipedia', url: `https://en.wikipedia.org/wiki/${page}`, text: summary.extract.trim() };
  }
  const description = entity?.descriptions?.en?.value?.trim();
  if (description) {
    const text = description[0].toUpperCase() + description.slice(1) + '.';
    return { project: 'Wikidata', url: `https://www.wikidata.org/wiki/${wikidata}`, text };
  }
}
