// What the Layers button and the "Map details" panel can show, like Google Maps' layers menu.
// The data sources live in config/map-layers.json, so a server can swap any of them for its own.
import settings from '../config/map-layers.json';
import contribute from '../config/contribute.json';
import type { FeatureCollection } from 'geojson';
import type { Point } from './places';
import { ServerProblem, ServerUnreachable, serverAirQuality, serverIsochrones, thisSite } from './server-api';

export type MapType = 'default' | 'satellite';
export type MapDetail = 'transit' | 'traffic' | 'biking' | 'terrain' | 'streetPhotos' | 'wildfires' | 'airQuality';
export type MapLayerState = { type: MapType; labels: boolean; globe: boolean } & Record<MapDetail, boolean>;

type Source = { credit: string; creditUrl: string };
export const layerSources = settings as {
  satellite: Source & { tiles: string; maxzoom: number; license?: string } | null;
  terrain: Source & { tiles: string; encoding: 'terrarium' | 'mapbox'; maxzoom: number } | null;
  wildfires: Source & { wms: string; layers: string } | null;
  airQuality: Source & { api: string } | null;
  traffic: (Source & { tiles: string }) | null;
};

const panoramax = (contribute as { panoramax?: { api?: string; viewer?: string } }).panoramax;
const panoramaxApi = panoramax?.api ? (panoramax.api.endsWith('/') ? panoramax.api : panoramax.api + '/') : undefined;
/** Panoramax's vector tiles of where its street-level pictures were taken (shown as the Street photos layer). */
export const streetPhotoTiles = panoramaxApi && panoramaxApi + 'api/map/{z}/{x}/{y}.mvt';
export const streetPhotoViewer = panoramax?.viewer;
export function streetPhotoLink(id: string) {
  if (!panoramax?.viewer || !/^[\w-]{8,64}$/.test(id)) return;
  const viewer = new URL(panoramax.viewer);
  viewer.hash = new URLSearchParams({ focus: 'pic', pic: id }).toString();
  return viewer.href;
}

export type LayerChoice = { id: MapDetail; label: string; icon: string; available: boolean; why?: string };
/** The details in Google's order. A detail with no data source here stays in the menu, greyed out, with the reason. */
export const detailChoices: LayerChoice[] = [
  { id: 'transit', label: 'Transit', icon: 'tram-front', available: true },
  { id: 'traffic', label: 'Traffic', icon: 'traffic-cone', available: !!layerSources.traffic,
    why: 'Live traffic needs a traffic data feed, and there is no free worldwide one yet.' },
  { id: 'biking', label: 'Biking', icon: 'bike', available: true },
  { id: 'terrain', label: 'Terrain', icon: 'mountain', available: !!layerSources.terrain },
  { id: 'streetPhotos', label: 'Street photos', icon: 'person-standing', available: !!streetPhotoTiles,
    why: 'Street-level pictures come from Panoramax, which this server has turned off.' },
  { id: 'wildfires', label: 'Wildfires', icon: 'flame', available: !!layerSources.wildfires },
  { id: 'airQuality', label: 'Air Quality', icon: 'wind', available: !!layerSources.airQuality },
];
/** The quick row that opens over the Layers button, as on Google Maps. */
export const quickChoices: MapDetail[] = ['terrain', 'traffic', 'transit', 'biking'];

export const defaultLayers: MapLayerState = {
  type: 'default', labels: true, globe: false,
  transit: false, traffic: false, biking: false, terrain: false, streetPhotos: false, wildfires: false, airQuality: false,
};

/** Reads saved choices, dropping anything this server can't show any more. */
export function readLayerState(raw: unknown): MapLayerState {
  const state = { ...defaultLayers };
  if (!raw || typeof raw !== 'object') return state;
  const saved = raw as Partial<Record<keyof MapLayerState, unknown>>;
  if (saved.type === 'satellite' && layerSources.satellite) state.type = 'satellite';
  if (typeof saved.labels === 'boolean') state.labels = saved.labels;
  if (typeof saved.globe === 'boolean') state.globe = saved.globe;
  for (const { id, available } of detailChoices) state[id] = available && saved[id] === true;
  // Street photos used to be saved under an older name; keep it on for anyone who had it on.
  if ((raw as Record<string, unknown>).streetView === true) state.streetPhotos = !!streetPhotoTiles;
  return state;
}

/** Changes one detail. Terrain only shows on the default map, so turning it on leaves satellite, as Google does. */
export function toggleDetail(state: MapLayerState, id: MapDetail): MapLayerState {
  const next = { ...state, [id]: !state[id] };
  if (id === 'terrain' && next.terrain) next.type = 'default';
  return next;
}
export function chooseType(state: MapLayerState, type: MapType): MapLayerState {
  return { ...state, type, terrain: type === 'satellite' ? false : state.terrain };
}

/** The XYZ tile under a point, for the Layers button's picture of the other map type. */
export function tileAt([lon, lat]: Point, zoom: number) {
  const z = Math.max(0, Math.min(18, Math.round(zoom)));
  const n = 2 ** z;
  const rad = Math.max(-85.05, Math.min(85.05, lat)) * Math.PI / 180;
  const x = Math.min(n - 1, Math.max(0, Math.floor((lon + 180) / 360 * n)));
  const y = Math.min(n - 1, Math.max(0, Math.floor((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2 * n)));
  return { z, x, y };
}
export function tileUrl(template: string, tile: { z: number; x: number; y: number }) {
  return template.replace('{z}', String(tile.z)).replace('{x}', String(tile.x)).replace('{y}', String(tile.y));
}
/** A satellite picture of where the map is, a few zooms out, for the Layers button. */
export function satellitePreview(center: Point, zoom: number) {
  const source = layerSources.satellite;
  if (!source) return;
  return tileUrl(source.tiles, tileAt(center, Math.min(source.maxzoom, Math.max(1, zoom - 3))));
}

/** The WMS address for fire hotspots, as a MapLibre tile template. */
export function wildfireTiles() {
  const source = layerSources.wildfires;
  if (!source) return;
  const params = new URLSearchParams({
    SERVICE: 'WMS', REQUEST: 'GetMap', VERSION: '1.1.1', LAYERS: source.layers, STYLES: '',
    FORMAT: 'image/png', TRANSPARENT: 'true', SRS: 'EPSG:3857', WIDTH: '256', HEIGHT: '256',
  });
  // MapLibre fills in {bbox-epsg-3857}; URLSearchParams would escape its braces.
  return source.wms + '?' + params + '&BBOX={bbox-epsg-3857}';
}

export type AqiScale = 'european' | 'us';
type AqiBand = { max: number; label: string; color: string };
const europeanCountries = new Set([
  'AD', 'AL', 'AT', 'AX', 'BA', 'BE', 'BG', 'BY', 'CH', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FO', 'FR', 'GB',
  'GE', 'GG', 'GI', 'GR', 'HR', 'HU', 'IE', 'IM', 'IS', 'IT', 'JE', 'LI', 'LT', 'LU', 'LV', 'MC', 'MD', 'ME', 'MK',
  'MT', 'NL', 'NO', 'PL', 'PT', 'RO', 'RS', 'RU', 'SE', 'SI', 'SJ', 'SK', 'SM', 'TR', 'UA', 'VA', 'XK',
]);
// The country borders are large, so they load the first time the air quality layer needs them.
let countryCoder: Promise<typeof import('@rapideditor/country-coder')> | undefined;
function loadCountryCoder() {
  countryCoder ??= import('@rapideditor/country-coder').catch((error: unknown) => {
    countryCoder = undefined;
    throw error;
  });
  return countryCoder;
}

/** The AQI scale used at a point: European in Europe, US elsewhere and whenever the borders can't be loaded. */
export async function aqiScaleAt(point: Point): Promise<AqiScale> {
  try {
    const { iso1A2Code } = await loadCountryCoder();
    const country = iso1A2Code([point[0], point[1]]);
    return country && europeanCountries.has(country) ? 'european' : 'us';
  } catch {
    return 'us';
  }
}

// Air quality: a grid of readings over the view, coloured on the local AQI scale.
export const aqiBands: Record<AqiScale, AqiBand[]> = {
  european: [
    { max: 20, label: 'Good', color: '#34a853' },
    { max: 40, label: 'Fair', color: '#f9c74f' },
    { max: 60, label: 'Moderate', color: '#f8961e' },
    { max: 80, label: 'Poor', color: '#e63946' },
    { max: 100, label: 'Very poor', color: '#8e44ad' },
    { max: Infinity, label: 'Extremely poor', color: '#7a1f2b' },
  ],
  us: [
    { max: 50, label: 'Good', color: '#34a853' },
    { max: 100, label: 'Moderate', color: '#f9c74f' },
    { max: 150, label: 'Unhealthy for sensitive groups', color: '#f8961e' },
    { max: 200, label: 'Unhealthy', color: '#e63946' },
    { max: 300, label: 'Very unhealthy', color: '#8e44ad' },
    { max: Infinity, label: 'Hazardous', color: '#7a1f2b' },
  ],
};
export const aqiBand = (aqi: number, scale: AqiScale = 'us') => aqiBands[scale].find((band) => aqi <= band.max)!;

/** Points spread across a view (west, south, east, north), at most `columns` by `rows`. */
export function sampleGrid([west, south, east, north]: readonly [number, number, number, number], columns = 6, rows = 4): Point[] {
  const points: Point[] = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const lon = west + (east - west) * (column + 0.5) / columns;
      const lat = south + (north - south) * (row + 0.5) / rows;
      points.push([((lon + 540) % 360) - 180, Math.max(-85, Math.min(85, lat))]);
    }
  }
  return points;
}

/** Air quality is modelled over areas this wide or wider, so readings closer together would only repeat one number. */
const airCellKm = 25;

/** How many readings to ask for across and down a map view, at most one per 180 px. Up close, one covers the whole view. */
export function airGrid([west, south, east, north]: readonly [number, number, number, number], width: number, height: number) {
  const kmPerDegree = 111.32;
  const cellsAcross = (east - west) * kmPerDegree * Math.cos((south + north) / 2 * Math.PI / 180) / airCellKm;
  const cellsDown = (north - south) * kmPerDegree / airCellKm;
  const count = (pixels: number, most: number, cells: number) =>
    Math.max(1, Math.min(Math.max(2, Math.min(most, Math.round(pixels / 180))), Math.round(cells)));
  return { columns: count(width, 7, cellsAcross), rows: count(height, 6, cellsDown) };
}

export type AirReading = { point: Point; aqi: number; scale: AqiScale };
type AirIndexes = { european_aqi?: number | null; us_aqi?: number | null };
/**
 * Current AQI at each point, using the European scale in Europe and US scale elsewhere. Asks
 * this site's Wayline server, which rounds positions before the provider sees them; until every
 * site runs it, falls back to the provider in `config/map-layers.json`.
 */
export async function airQualityAt(points: Point[], signal?: AbortSignal, server: string | URL = thisSite()): Promise<AirReading[]> {
  if (!layerSources.airQuality || !points.length) return [];
  let indexes: AirIndexes[];
  try {
    indexes = (await serverAirQuality(server, points, { signal })).readings;
  } catch (error) {
    if (signal?.aborted) throw error;
    indexes = await providerAirQuality(points, signal);
  }
  const scales = await Promise.all(points.map(aqiScaleAt));
  return points.flatMap((point, index) => {
    const scale = scales[index];
    const aqi = indexes[index]?.[scale === 'european' ? 'european_aqi' : 'us_aqi'];
    return typeof aqi === 'number' && Number.isFinite(aqi) ? [{ point, aqi: Math.round(aqi), scale }] : [];
  });
}

async function providerAirQuality(points: Point[], signal?: AbortSignal): Promise<AirIndexes[]> {
  const url = new URL(layerSources.airQuality!.api);
  url.search = new URLSearchParams({
    latitude: points.map(([, lat]) => lat.toFixed(3)).join(','),
    longitude: points.map(([lon]) => lon.toFixed(3)).join(','),
    current: 'european_aqi,us_aqi',
  }).toString();
  const response = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!response.ok) throw new Error('Air quality is unavailable right now.');
  const body = await response.json() as unknown;
  const list = (Array.isArray(body) ? body : [body]) as { current?: Record<string, unknown> }[];
  return list.map((entry) => ({
    european_aqi: typeof entry?.current?.european_aqi === 'number' ? entry.current.european_aqi : null,
    us_aqi: typeof entry?.current?.us_aqi === 'number' ? entry.current.us_aqi : null,
  }));
}

// Travel time: the area reachable from a place, from Valhalla's isochrone service.
export type TravelMode = 'WALK' | 'CAR';
export type TravelMinutes = 15 | 30;
export const travelCosting: Record<TravelMode, string> = { WALK: 'pedestrian', CAR: 'auto' };
export function isochroneRequest([lon, lat]: Point, mode: TravelMode, minutes: TravelMinutes) {
  return {
    locations: [{ lat, lon }],
    costing: travelCosting[mode],
    contours: [{ time: minutes }],
    polygons: true,
    denoise: 0.6,
    generalize: mode === 'CAR' ? 120 : 30,
  };
}

/**
 * Fetches a travel time polygon from the Wayline server (`/api/wayline/v1/isochrones`), falling
 * back to the legacy `/api/valhalla/isochrone` proxy when the server has no routing module.
 */
export async function fetchTravelTimeArea(
  point: Point,
  mode: TravelMode,
  minutes: TravelMinutes,
  signal?: AbortSignal,
  fetchImpl?: typeof fetch,
): Promise<FeatureCollection> {
  const site = thisSite();
  try {
    const answer = await serverIsochrones(
      site,
      { mode: mode === 'WALK' ? 'walk' : 'drive', center: point, minutes: [minutes] },
      { signal, fetch: fetchImpl },
    );
    return { type: 'FeatureCollection', features: answer.features as unknown as FeatureCollection['features'] };
  } catch (error) {
    if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) throw error;
    if (error instanceof ServerProblem) {
      if (error.slug === 'outside-coverage' || error.slug === 'no-route') throw new Error('outside');
      if (error.slug !== 'not-found' && error.slug !== 'module-disabled') throw new Error('unavailable');
    } else if (!(error instanceof ServerUnreachable)) {
      throw error;
    }
  }
  const send = fetchImpl ?? fetch;
  const response = await send(new URL('api/valhalla/isochrone', site), {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(isochroneRequest(point, mode, minutes)),
  });
  const type = response.headers.get('content-type') ?? '';
  if (!response.ok || !type.includes('json')) throw new Error(response.status === 400 ? 'outside' : 'unavailable');
  return await response.json() as FeatureCollection;
}

/** True when the regional rail-line legend should be shown for the current map centre. */
export function showRegionalTransitLegend(transitOn: boolean, hasLines: boolean, inTransitCoverage: boolean): boolean {
  return transitOn && hasLines && inTransitCoverage;
}
