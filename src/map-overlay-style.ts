// What each choice in the Layers menu draws, as plain style sources and layers. The web map adds them as they are
// turned on (map-overlays.ts), and the phone apps' styles carry all of them hidden (scripts/native-style.mjs).
import type { ExpressionSpecification, LayerSpecification, SourceSpecification } from 'maplibre-gl';
import type { Theme } from './map-palette';
import { layerSources, streetPhotoTiles, wildfireTiles } from './map-layers';

const prefix = 'wayline-layer-';
export const overlayId = (name: string) => prefix + name;
export const isOverlay = (layer: string) => layer.startsWith(prefix);

export type OverlayName = 'satellite' | 'terrain' | 'transit' | 'biking' | 'streetPhotos' | 'wildfires' | 'airQuality';
/** Under the water, on the ground above the basemap's shapes and satellite pictures, or over everything. */
export type OverlayPlace = 'land' | 'ground' | 'top';
export type Overlay = {
  source?: { id: string; spec: SourceSpecification };
  layers: { place: OverlayPlace; spec: LayerSpecification }[];
};

const credit = ({ credit, creditUrl }: { credit: string; creditUrl: string }) =>
  `<a href="${creditUrl}" target="_blank" rel="noopener noreferrer">${credit}</a>`;

/** Nothing when this site has no source for the layer. */
export function overlay(name: OverlayName, theme: Theme): Overlay | undefined {
  switch (name) {
    case 'satellite': return satellite();
    case 'terrain': return terrain(theme === 'dark');
    case 'transit': return transit(theme === 'dark');
    case 'biking': return biking();
    case 'streetPhotos': return streetPhotos();
    case 'wildfires': return wildfires();
    case 'airQuality': return airQuality();
  }
}

function satellite(): Overlay | undefined {
  const source = layerSources.satellite;
  if (!source) return;
  const id = overlayId('satellite');
  return {
    source: { id, spec: { type: 'raster', tiles: [source.tiles], tileSize: 256, maxzoom: source.maxzoom, attribution: credit(source) } },
    layers: [{ place: 'ground', spec: { id, type: 'raster', source: id, paint: { 'raster-fade-duration': 150 } } }],
  };
}

function terrain(dark: boolean): Overlay | undefined {
  const source = layerSources.terrain;
  if (!source) return;
  const id = overlayId('terrain');
  return {
    source: { id, spec: {
      type: 'raster-dem', tiles: [source.tiles], tileSize: 256, maxzoom: source.maxzoom, encoding: source.encoding, attribution: credit(source),
    } },
    layers: [{ place: 'land', spec: {
      id: overlayId('hillshade'), type: 'hillshade', source: id,
      paint: {
        'hillshade-exaggeration': ['interpolate', ['linear'], ['zoom'], 3, 0.55, 10, 0.4, 15, 0.25],
        'hillshade-shadow-color': dark ? '#000000' : '#5a6b5d',
        'hillshade-highlight-color': dark ? '#3a3f45' : '#ffffff',
        'hillshade-accent-color': dark ? '#111111' : '#6e7f72',
      },
    } }],
  };
}

/** From a city's own zoom. Any further out, the lines bunch into a blot over its name. */
export const transitLinesMinZoom = 10;

function transit(dark: boolean): Overlay {
  const metro: ExpressionSpecification = ['in', ['get', 'kind_detail'], ['literal', ['subway', 'light_rail', 'tram', 'monorail', 'funicular']]];
  const metroColor: ExpressionSpecification = ['match', ['get', 'kind_detail'],
    'subway', '#3c6bd8', 'light_rail', '#d13f52', 'tram', '#1d9a6c', 'monorail', '#8e56c2', '#c06a1d'];
  const width = (low: number, high: number): ExpressionSpecification => ['interpolate', ['exponential', 1.5], ['zoom'], 8, low, 16, high];
  const rail = { type: 'line', source: 'basemap', 'source-layer': 'roads', minzoom: transitLinesMinZoom } as const;
  return { layers: [
    { place: 'ground', spec: {
      id: overlayId('transit-casing'), ...rail,
      filter: ['all', ['==', ['get', 'kind'], 'rail'], metro], layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': width(2.2, 7), 'line-opacity': 0.9 },
    } },
    { place: 'ground', spec: {
      id: overlayId('transit-rail'), ...rail,
      // Yards and sidings are left out until close in, and drawn faintest there.
      filter: ['all', ['==', ['get', 'kind'], 'rail'], ['!', metro], ['step', ['zoom'], ['!', ['has', 'service']], 14, true]],
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': dark ? '#68717f' : '#a6adb8', 'line-width': width(0.6, 1.8),
        'line-opacity': ['case', ['has', 'service'], 0.5, 1],
      },
    } },
    { place: 'ground', spec: {
      id: overlayId('transit-metro'), ...rail,
      filter: ['all', ['==', ['get', 'kind'], 'rail'], metro], layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': metroColor, 'line-width': width(1.6, 5) },
    } },
  ] };
}

function biking(): Overlay {
  return { layers: [{ place: 'ground', spec: {
    id: overlayId('biking'), type: 'line', source: 'basemap', 'source-layer': 'roads', minzoom: 10,
    filter: ['==', ['get', 'kind_detail'], 'cycleway'], layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#1e7b34', 'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 10, 1, 16, 3.5, 19, 7] },
  } }] };
}

export const streetPhotoCredit = { credit: 'Street-level pictures from Panoramax', creditUrl: 'https://panoramax.fr/' };

function streetPhotos(): Overlay | undefined {
  if (!streetPhotoTiles) return;
  const id = overlayId('street-photos');
  return {
    source: { id, spec: { type: 'vector', tiles: [streetPhotoTiles], minzoom: 0, maxzoom: 15, attribution: credit(streetPhotoCredit) } },
    layers: [
      { place: 'top', spec: {
        id: overlayId('street-photos-lines'), type: 'line', source: id, 'source-layer': 'sequences',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#4aa3f0', 'line-opacity': 0.8, 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 1.5, 14, 3, 18, 6] },
      } },
      { place: 'top', spec: {
        id: overlayId('street-photos-points'), type: 'circle', source: id, 'source-layer': 'pictures', minzoom: 15,
        paint: { 'circle-color': '#1a73e8', 'circle-radius': 4, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1.5 },
      } },
    ],
  };
}

function wildfires(): Overlay | undefined {
  const tiles = wildfireTiles();
  if (!tiles) return;
  const id = overlayId('wildfires');
  return {
    source: { id, spec: { type: 'raster', tiles: [tiles], tileSize: 256, attribution: credit(layerSources.wildfires!) } },
    layers: [{ place: 'top', spec: { id, type: 'raster', source: id, paint: { 'raster-opacity': 0.95 } } }],
  };
}

/** The readings come later, as points with `aqi`, `color` and `radius`. */
function airQuality(): Overlay | undefined {
  if (!layerSources.airQuality) return;
  const id = overlayId('air');
  return {
    source: { id, spec: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } } },
    layers: [
      { place: 'ground', spec: {
        id: overlayId('air-glow'), type: 'circle', source: id,
        paint: { 'circle-color': ['get', 'color'], 'circle-opacity': 0.35, 'circle-blur': 0.9, 'circle-radius': ['get', 'radius'] },
      } },
      { place: 'top', spec: {
        id: overlayId('air-values'), type: 'symbol', source: id,
        // The padding covers the coloured ring too, so map names make way for the whole number.
        layout: { 'text-field': ['to-string', ['get', 'aqi']], 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'text-allow-overlap': true, 'text-padding': 8 },
        paint: { 'text-color': '#ffffff', 'text-halo-color': ['get', 'color'], 'text-halo-width': 6 },
      } },
    ],
  };
}
