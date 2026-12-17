// The WebGL map's side of the Layers menu: satellite, labels, globe, terrain, transit, biking,
// Street photos coverage, wildfires, air quality and the travel time area. Everything here is added on top of
// whatever style is loaded, and added again after a theme change reloads the style.
import type { ExpressionSpecification, GeoJSONSource, LayerSpecification, Map as MapLibreMap, PointLike } from 'maplibre-gl';
import type { Feature, FeatureCollection, Point as GeoJSONPoint } from 'geojson';
import type { Theme } from './map-palette';
import { pinLayerIds } from './map-pin-layer';
import {
  aqiBand, airQualityAt, defaultLayers, layerSources, sampleGrid, streetPhotoLink, streetPhotoTiles, wildfireTiles,
} from './map-layers';
import type { MapLayerState } from './map-layers';
import { mainRoadsSource } from './map-style';

const prefix = 'wayline-layer-';
const id = (name: string) => prefix + name;
const empty: FeatureCollection = { type: 'FeatureCollection', features: [] };
const allPinsLayer = pinLayerIds[1];
/** Names the map draws that aren't the basemap's own but should follow the Labels box too. */
const extraLabelLayers = ['neighbourhood-centres', 'selected-place-title', allPinsLayer];

export type TravelArea = FeatureCollection;
export type MapOverlays = {
  set(state: MapLayerState): void;
  setTravelTime(area?: TravelArea): void;
  /** True when the press landed on something a layer handles itself, like Street photos coverage. */
  click(point: PointLike): boolean;
};

export function createMapOverlays(map: MapLibreMap, theme: () => Theme): MapOverlays {
  let state: MapLayerState = { ...defaultLayers };
  let travel: TravelArea | undefined;
  let air: FeatureCollection<GeoJSONPoint, { aqi: number; color: string; radius: number }> = { type: 'FeatureCollection', features: [] };
  // The text colours a layer had before satellite turned them white, so default can put them back.
  // Paint values of any shape go straight back in, so they are kept untyped.
  let originalText = new Map<string, { color: any; halo: any; haloWidth: any }>();
  let airRequest: AbortController | undefined;

  const layers = () => map.getStyle()?.layers ?? [];
  const isBasemap = (layer: LayerSpecification) => 'source' in layer
    && (layer.source === 'basemap' || layer.source === 'map-details' || layer.source === mainRoadsSource);
  const basemapSymbols = () => layers().filter((layer) => layer.type === 'symbol' && isBasemap(layer));
  const basemapShapes = () => layers().filter((layer) => layer.type !== 'symbol' && layer.type !== 'background' && isBasemap(layer));
  /** The layer just above the basemap's shapes: anything drawn under it sits below Wayline's own drawings and every label. */
  function aboveBasemap() {
    const list = layers();
    let last = -1;
    list.forEach((layer, index) => { if (layer.type !== 'symbol' && (isBasemap(layer) || layer.type === 'background')) last = index; });
    return list[last + 1]?.id;
  }
  const firstWater = () => layers().find((layer) => layer.id.startsWith('water'))?.id;

  function setVisible(layer: string, visible: boolean) {
    if (!map.getLayer(layer)) return;
    const value = visible ? 'visible' : 'none';
    if ((map.getLayoutProperty(layer, 'visibility') ?? 'visible') !== value) map.setLayoutProperty(layer, 'visibility', value);
  }
  function remove(name: string, layerNames: string[]) {
    for (const layer of layerNames) if (map.getLayer(id(layer))) map.removeLayer(id(layer));
    if (map.getSource(id(name))) map.removeSource(id(name));
  }

  function applySatellite() {
    const source = layerSources.satellite;
    const on = state.type === 'satellite' && !!source;
    for (const layer of basemapShapes()) setVisible(layer.id, !on);
    if (!on) { remove('satellite', ['satellite']); }
    else if (!map.getSource(id('satellite'))) {
      map.addSource(id('satellite'), {
        type: 'raster', tiles: [source.tiles], tileSize: 256, maxzoom: source.maxzoom,
        attribution: `<a href="${source.creditUrl}" target="_blank" rel="noopener noreferrer">${source.credit}</a>`,
      });
      map.addLayer({ id: id('satellite'), type: 'raster', source: id('satellite'), paint: { 'raster-fade-duration': 150 } }, aboveBasemap());
    }
    // On imagery, names are white with a dark halo, as on Google's satellite map.
    for (const layer of basemapSymbols()) {
      if (layer.type !== 'symbol' || !layer.layout?.['text-field']) continue;
      if (!originalText.has(layer.id)) originalText.set(layer.id, {
        color: map.getPaintProperty(layer.id, 'text-color'),
        halo: map.getPaintProperty(layer.id, 'text-halo-color'),
        haloWidth: map.getPaintProperty(layer.id, 'text-halo-width'),
      });
      const original = originalText.get(layer.id)!;
      map.setPaintProperty(layer.id, 'text-color', on ? '#ffffff' : original.color);
      map.setPaintProperty(layer.id, 'text-halo-color', on ? 'rgba(0, 0, 0, 0.8)' : original.halo);
      map.setPaintProperty(layer.id, 'text-halo-width', on ? 1.4 : original.haloWidth);
    }
    // The Labels box only applies to satellite, as on Google Maps.
    const labels = !on || state.labels;
    for (const layer of basemapSymbols()) setVisible(layer.id, labels);
    for (const layer of extraLabelLayers) setVisible(layer, labels);
  }

  function applyTerrain() {
    const source = layerSources.terrain;
    if (!state.terrain || !source) { remove('terrain', ['hillshade']); return; }
    if (map.getSource(id('terrain'))) return;
    map.addSource(id('terrain'), {
      type: 'raster-dem', tiles: [source.tiles], tileSize: 256, maxzoom: source.maxzoom, encoding: source.encoding,
      attribution: `<a href="${source.creditUrl}" target="_blank" rel="noopener noreferrer">${source.credit}</a>`,
    });
    const dark = theme() === 'dark';
    map.addLayer({
      id: id('hillshade'), type: 'hillshade', source: id('terrain'),
      paint: {
        'hillshade-exaggeration': ['interpolate', ['linear'], ['zoom'], 3, 0.55, 10, 0.4, 15, 0.25],
        'hillshade-shadow-color': dark ? '#000000' : '#5a6b5d',
        'hillshade-highlight-color': dark ? '#3a3f45' : '#ffffff',
        'hillshade-accent-color': dark ? '#111111' : '#6e7f72',
      },
    }, firstWater() ?? aboveBasemap());
  }

  function applyTransit() {
    const names = ['transit-casing', 'transit-rail', 'transit-metro'];
    if (!state.transit) { for (const name of names) if (map.getLayer(id(name))) map.removeLayer(id(name)); return; }
    if (map.getLayer(id('transit-metro'))) return;
    const before = aboveBasemap();
    const metro: ExpressionSpecification = ['in', ['get', 'kind_detail'], ['literal', ['subway', 'light_rail', 'tram', 'monorail', 'funicular']]];
    const metroColor: ExpressionSpecification = ['match', ['get', 'kind_detail'],
      'subway', '#3c6bd8', 'light_rail', '#d13f52', 'tram', '#1d9a6c', 'monorail', '#8e56c2', '#c06a1d'];
    const width = (low: number, high: number): ExpressionSpecification => ['interpolate', ['exponential', 1.5], ['zoom'], 8, low, 16, high];
    map.addLayer({
      id: id('transit-casing'), type: 'line', source: 'basemap', 'source-layer': 'roads', minzoom: 7,
      filter: ['==', ['get', 'kind'], 'rail'], layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': width(2.2, 7), 'line-opacity': 0.9 },
    }, before);
    map.addLayer({
      id: id('transit-rail'), type: 'line', source: 'basemap', 'source-layer': 'roads', minzoom: 7,
      filter: ['all', ['==', ['get', 'kind'], 'rail'], ['!', metro]], layout: { 'line-join': 'round' },
      paint: { 'line-color': '#5f6368', 'line-width': width(1.2, 4) },
    }, before);
    map.addLayer({
      id: id('transit-metro'), type: 'line', source: 'basemap', 'source-layer': 'roads', minzoom: 7,
      filter: ['all', ['==', ['get', 'kind'], 'rail'], metro], layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': metroColor, 'line-width': width(1.6, 5) },
    }, before);
  }

  function applyBiking() {
    if (!state.biking) { if (map.getLayer(id('biking'))) map.removeLayer(id('biking')); return; }
    if (map.getLayer(id('biking'))) return;
    map.addLayer({
      id: id('biking'), type: 'line', source: 'basemap', 'source-layer': 'roads', minzoom: 10,
      filter: ['==', ['get', 'kind_detail'], 'cycleway'], layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#1e7b34', 'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 10, 1, 16, 3.5, 19, 7] },
    }, aboveBasemap());
  }

  function applyStreetPhotos() {
    if (!state.streetPhotos || !streetPhotoTiles) { remove('street-photos', ['street-photos-lines', 'street-photos-points']); return; }
    if (map.getSource(id('street-photos'))) return;
    map.addSource(id('street-photos'), {
      type: 'vector', tiles: [streetPhotoTiles], minzoom: 0, maxzoom: 15,
      attribution: '<a href="https://panoramax.fr/" target="_blank" rel="noopener noreferrer">Street-level pictures from Panoramax</a>',
    });
    map.addLayer({
      id: id('street-photos-lines'), type: 'line', source: id('street-photos'), 'source-layer': 'sequences',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#4aa3f0', 'line-opacity': 0.8, 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 1.5, 14, 3, 18, 6] },
    });
    map.addLayer({
      id: id('street-photos-points'), type: 'circle', source: id('street-photos'), 'source-layer': 'pictures', minzoom: 15,
      paint: { 'circle-color': '#1a73e8', 'circle-radius': 4, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1.5 },
    });
  }

  function applyWildfires() {
    const tiles = wildfireTiles();
    if (!state.wildfires || !tiles) { remove('wildfires', ['wildfires']); return; }
    if (map.getSource(id('wildfires'))) return;
    const source = layerSources.wildfires!;
    map.addSource(id('wildfires'), {
      type: 'raster', tiles: [tiles], tileSize: 256,
      attribution: `<a href="${source.creditUrl}" target="_blank" rel="noopener noreferrer">${source.credit}</a>`,
    });
    map.addLayer({ id: id('wildfires'), type: 'raster', source: id('wildfires'), paint: { 'raster-opacity': 0.95 } });
  }

  function applyAirQuality() {
    if (!state.airQuality) {
      airRequest?.abort();
      remove('air', ['air-glow', 'air-values']);
      return;
    }
    if (!map.getSource(id('air'))) {
      map.addSource(id('air'), { type: 'geojson', data: air });
      map.addLayer({
        id: id('air-glow'), type: 'circle', source: id('air'),
        paint: { 'circle-color': ['get', 'color'], 'circle-opacity': 0.35, 'circle-blur': 0.9, 'circle-radius': ['get', 'radius'] },
      }, aboveBasemap());
      map.addLayer({
        id: id('air-values'), type: 'symbol', source: id('air'),
        layout: { 'text-field': ['to-string', ['get', 'aqi']], 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'text-allow-overlap': true },
        paint: { 'text-color': '#ffffff', 'text-halo-color': ['get', 'color'], 'text-halo-width': 6 },
      });
    }
    void loadAirQuality();
  }
  async function loadAirQuality() {
    if (!state.airQuality) return;
    airRequest?.abort();
    const controller = new AbortController();
    airRequest = controller;
    const bounds = map.getBounds();
    const { clientWidth: width, clientHeight: height } = map.getCanvas();
    const columns = Math.max(2, Math.min(7, Math.round(width / 180)));
    const rows = Math.max(2, Math.min(6, Math.round(height / 180)));
    const radius = Math.min(width / columns, height / rows) * 0.6;
    try {
      const readings = await airQualityAt(sampleGrid([bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()], columns, rows), controller.signal);
      if (controller.signal.aborted) return;
      air = {
        type: 'FeatureCollection',
        features: readings.map(({ point, aqi, scale }): Feature<GeoJSONPoint, { aqi: number; color: string; radius: number }> => ({
          type: 'Feature', geometry: { type: 'Point', coordinates: point }, properties: { aqi, color: aqiBand(aqi, scale).color, radius },
        })),
      };
      (map.getSource(id('air')) as GeoJSONSource | undefined)?.setData(air);
    } catch (error) {
      if (!controller.signal.aborted) console.warn('Wayline could not load air quality', error);
    }
  }
  map.on('moveend', () => { if (state.airQuality) void loadAirQuality(); });

  function applyTravelTime() {
    if (!travel) { remove('travel', ['travel-fill', 'travel-outline']); return; }
    const source = map.getSource(id('travel')) as GeoJSONSource | undefined;
    if (source) { source.setData(travel); return; }
    map.addSource(id('travel'), { type: 'geojson', data: travel });
    map.addLayer({ id: id('travel-fill'), type: 'fill', source: id('travel'), paint: { 'fill-color': '#4f7ee8', 'fill-opacity': 0.16 } }, aboveBasemap());
    map.addLayer({
      id: id('travel-outline'), type: 'line', source: id('travel'), layout: { 'line-join': 'round' },
      paint: { 'line-color': '#3367d6', 'line-width': 1.6, 'line-dasharray': [1.5, 2] },
    }, aboveBasemap());
  }

  function applyProjection() {
    const type = state.globe ? 'globe' : 'mercator';
    if (map.getProjection()?.type !== type) map.setProjection({ type });
  }

  function apply() {
    if (!map.isStyleLoaded() && !map.getStyle()) return;
    applyTerrain();
    applySatellite();
    applyTransit();
    applyBiking();
    applyStreetPhotos();
    applyWildfires();
    applyAirQuality();
    applyTravelTime();
    applyProjection();
  }
  map.on('style.load', () => {
    originalText = new Map();
    apply();
  });
  // The pin layer comes back whenever its text size changes, so keep the Labels choice on it.
  map.on('styledata', () => {
    if (state.type === 'satellite' && !state.labels) for (const layer of extraLabelLayers) setVisible(layer, false);
  });

  return {
    set(next) {
      state = next;
      if (map.style && map.getStyle()) apply();
    },
    setTravelTime(area) {
      travel = area;
      if (map.getStyle()) applyTravelTime();
    },
    click(point) {
      if (!state.streetPhotos) return false;
      const layers = [id('street-photos-points'), id('street-photos-lines')].filter((layer) => map.getLayer(layer));
      if (!layers.length) return false;
      const [x, y] = Array.isArray(point) ? point : [point.x, point.y];
      const hit = map.queryRenderedFeatures([[x - 6, y - 6], [x + 6, y + 6]], { layers })[0];
      if (!hit) return false;
      const url = hit.layer.id === id('street-photos-points') ? streetPhotoLink(String(hit.properties.id ?? '')) : undefined;
      if (url) window.open(url, '_blank', 'noopener,noreferrer');
      // A line seen from further out: go closer, where each picture can be picked.
      else map.easeTo({ center: map.unproject([x, y]), zoom: Math.max(map.getZoom() + 2, 16) });
      return true;
    },
  };
}
