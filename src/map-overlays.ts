// The WebGL map's side of the Layers menu: satellite, labels, globe, terrain, transit, biking,
// Street photos coverage, wildfires, air quality and the travel time area. Everything here is added on top of
// whatever style is loaded, and added again after a theme change reloads the style.
import type { GeoJSONSource, LayerSpecification, Map as MapLibreMap, PointLike } from 'maplibre-gl';
import type { Feature, FeatureCollection, Point as GeoJSONPoint } from 'geojson';
import type { Theme } from './map-palette';
import { pinLayerIds } from './map-pin-layer';
import { airGrid, aqiBand, airQualityAt, defaultLayers, layerSources, sampleGrid, streetPhotoLink } from './map-layers';
import type { MapLayerState } from './map-layers';
import { isOverlay, overlay, overlayId as id } from './map-overlay-style';
import type { OverlayName } from './map-overlay-style';
import { mainRoadsSource } from './map-style';
import { sideStreetsSource } from './side-streets';
import { streetTilesSource } from './street-tiles';
import { bikeParkingLayerIds, microDetailsSource } from './micro-details';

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
  let appliedSatellite: boolean | undefined;
  let appliedLabels: boolean | undefined;
  let appliedAirQuality = false;

  const isBasemap = (layer: LayerSpecification) => 'source' in layer && !isOverlay(layer.id)
    && (layer.source === 'basemap' || layer.source === 'map-details' || layer.source === mainRoadsSource
      || layer.source === sideStreetsSource || layer.source === streetTilesSource || layer.source === microDetailsSource);
  const basemapSymbols = (list: LayerSpecification[]) => list.filter((layer) => layer.type === 'symbol' && isBasemap(layer));
  const basemapShapes = (list: LayerSpecification[]) => list.filter((layer) => layer.type !== 'symbol' && layer.type !== 'background' && isBasemap(layer));
  /**
   * The layer just above the basemap's shapes and the satellite pictures over them: anything drawn under it sits below
   * Wayline's own drawings and every label.
   */
  function aboveGround(list: LayerSpecification[]) {
    let last = -1;
    list.forEach((layer, index) => {
      if (layer.type !== 'symbol' && (isBasemap(layer) || layer.type === 'background' || layer.id === id('satellite'))) last = index;
    });
    return list[last + 1]?.id;
  }
  const firstWater = (list: LayerSpecification[]) => list.find((layer) => layer.id.startsWith('water'))?.id;

  function setVisible(layer: string, visible: boolean) {
    if (!map.getLayer(layer)) return;
    const value = visible ? 'visible' : 'none';
    if ((map.getLayoutProperty(layer, 'visibility') ?? 'visible') !== value) map.setLayoutProperty(layer, 'visibility', value);
  }
  function remove(name: string, layerNames: string[]) {
    for (const layer of layerNames) if (map.getLayer(id(layer))) map.removeLayer(id(layer));
    if (map.getSource(id(name))) map.removeSource(id(name));
  }
  /** Adds what a choice in the Layers menu draws, or takes it away. */
  function show(name: OverlayName, on: boolean, styleLayers: LayerSpecification[]) {
    const drawn = overlay(name, theme());
    if (!drawn) return;
    if (!on) {
      for (const { spec } of drawn.layers) if (map.getLayer(spec.id)) map.removeLayer(spec.id);
      if (drawn.source && map.getSource(drawn.source.id)) map.removeSource(drawn.source.id);
      return;
    }
    if (map.getLayer(drawn.layers[0].spec.id)) return;
    if (drawn.source) map.addSource(drawn.source.id, drawn.source.spec);
    let cachedAbove: string | undefined | null = null;
    let cachedWater: string | undefined | null = null;
    const getAbove = () => (cachedAbove === null ? (cachedAbove = aboveGround(styleLayers)) : cachedAbove);
    const getWater = () => (cachedWater === null ? (cachedWater = firstWater(styleLayers)) : cachedWater);
    for (const { place, spec } of drawn.layers) {
      const before = place === 'land' ? getWater() ?? getAbove() : place === 'ground' ? getAbove() : undefined;
      map.addLayer(spec, before);
    }
  }

  function applySatellite(styleLayers: LayerSpecification[]) {
    const on = state.type === 'satellite' && !!layerSources.satellite;
    const labels = !on || state.labels;
    if (appliedSatellite !== on) {
      appliedSatellite = on;
      for (const layer of basemapShapes(styleLayers)) setVisible(layer.id, !on);
      show('satellite', on, styleLayers);
      // On imagery, names are white with a dark halo, as on Google's satellite map.
      for (const layer of basemapSymbols(styleLayers)) {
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
    }
    // The Labels box only applies to satellite, as on Google Maps.
    if (appliedLabels !== labels) {
      appliedLabels = labels;
      for (const layer of basemapSymbols(styleLayers)) setVisible(layer.id, labels);
      for (const layer of extraLabelLayers) setVisible(layer, labels);
    }
  }

  function applyAirQuality(styleLayers: LayerSpecification[]) {
    show('airQuality', state.airQuality, styleLayers);
    if (!state.airQuality) {
      appliedAirQuality = false;
      airRequest?.abort();
      return;
    }
    if (appliedAirQuality) return;
    appliedAirQuality = true;
    // The last readings, until the new ones arrive.
    (map.getSource(id('air')) as GeoJSONSource | undefined)?.setData(air);
    void loadAirQuality();
  }
  async function loadAirQuality() {
    if (!state.airQuality) return;
    airRequest?.abort();
    const controller = new AbortController();
    airRequest = controller;
    const view = map.getBounds();
    const bounds = [view.getWest(), view.getSouth(), view.getEast(), view.getNorth()] as const;
    const { clientWidth: width, clientHeight: height } = map.getCanvas();
    const { columns, rows } = airGrid(bounds, width, height);
    const radius = Math.min(width / columns, height / rows) * 0.6;
    try {
      const readings = await airQualityAt(sampleGrid(bounds, columns, rows), controller.signal);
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

  function applyTravelTime(styleLayers: LayerSpecification[]) {
    if (!travel) { remove('travel', ['travel-fill', 'travel-outline']); return; }
    const source = map.getSource(id('travel')) as GeoJSONSource | undefined;
    if (source) { source.setData(travel); return; }
    const before = aboveGround(styleLayers);
    map.addSource(id('travel'), { type: 'geojson', data: travel });
    map.addLayer({ id: id('travel-fill'), type: 'fill', source: id('travel'), paint: { 'fill-color': '#4f7ee8', 'fill-opacity': 0.16 } }, before);
    map.addLayer({
      id: id('travel-outline'), type: 'line', source: id('travel'), layout: { 'line-join': 'round' },
      paint: { 'line-color': '#3367d6', 'line-width': 1.6, 'line-dasharray': [1.5, 2] },
    }, before);
  }

  function applyProjection() {
    const type = state.globe ? 'globe' : 'mercator';
    if (map.getProjection()?.type !== type) map.setProjection({ type });
  }

  function applyBiking(styleLayers: LayerSpecification[]) {
    show('biking', state.biking, styleLayers);
    const satelliteOn = state.type === 'satellite' && !!layerSources.satellite;
    const labels = !satelliteOn || state.labels;
    for (const layerId of bikeParkingLayerIds) {
      if (!state.biking) {
        setVisible(layerId, false);
        continue;
      }
      const spec = styleLayers.find((layer) => layer.id === layerId);
      setVisible(layerId, spec?.type === 'symbol' ? labels : !satelliteOn);
    }
  }

  function apply(styleLayers = map.getStyle()?.layers) {
    if (!map.isStyleLoaded() && !styleLayers) return;
    const list = styleLayers ?? [];
    show('terrain', state.terrain, list);
    applySatellite(list);
    show('transit', state.transit, list);
    applyBiking(list);
    show('streetPhotos', state.streetPhotos, list);
    show('wildfires', state.wildfires, list);
    applyAirQuality(list);
    applyTravelTime(list);
    applyProjection();
  }
  map.on('style.load', () => {
    originalText = new Map();
    appliedSatellite = undefined;
    appliedLabels = undefined;
    appliedAirQuality = false;
    apply();
  });
  // The pin layer comes back whenever its text size changes, so keep the Labels choice on it.
  map.on('styledata', () => {
    if (state.type === 'satellite' && !state.labels) for (const layer of extraLabelLayers) setVisible(layer, false);
  });

  return {
    set(next) {
      state = next;
      const style = map.style ? map.getStyle() : undefined;
      if (style) apply(style.layers);
    },
    setTravelTime(area) {
      travel = area;
      const style = map.getStyle();
      if (style) applyTravelTime(style.layers ?? []);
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
