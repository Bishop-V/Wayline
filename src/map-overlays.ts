// The WebGL map's side of the Layers menu: satellite, labels, globe, terrain, transit, biking,
// Street photos coverage, wildfires, air quality and the travel time area. Everything here is added on top of
// whatever style is loaded, and added again after a theme change reloads the style.
import type { GeoJSONSource, LayerSpecification, Map as MapLibreMap, PointLike } from 'maplibre-gl';
import type { Feature, FeatureCollection, MultiPolygon, Point as GeoJSONPoint } from 'geojson';
import type { Theme } from './map-palette';
import { pinLayerIds } from './map-pin-layer';
import { airGrid, aqiBand, airQualityAt, defaultLayers, layerSources, sampleGrid, streetPhotoLink } from './map-layers';
import type { MapLayerState } from './map-layers';
import { isOverlay, overlay, overlayId as id, transitMetroFilter } from './map-overlay-style';
import type { OverlayName } from './map-overlay-style';
import { mainRoadsSource } from './map-style';
import { sideStreetsSource } from './side-streets';
import { streetTilesSource } from './street-tiles';
import { bikeParkingLayerIds, microDetailsSource } from './micro-details';
import { basemap } from './pmtiles-protocol';
import { onlineBasemap, showMapStatus } from './region';

const allPinsLayer = pinLayerIds[1];
/** Names the map draws that aren't the basemap's own but should follow the Labels box too. */
const extraLabelLayers = ['neighbourhood-centres', 'selected-place-title', allPinsLayer];
/** World-scale labels aligned to the globe surface so they don't overhang past the horizon into space. */
const globeHorizonLayers = ['places_country', 'water_label_ocean'];

/** True when zoomed in past continental scale outside a non-global basemap archive's bounds. */
export function isOutsideCoverage(
  [lon, lat]: readonly [number, number],
  zoom: number,
  [minLon, minLat, maxLon, maxLat]: readonly [number, number, number, number],
): boolean {
  if (zoom < 6 || maxLon - minLon >= 350) return false;
  return lon < minLon || lon > maxLon || lat < minLat || lat > maxLat;
}

function applyGlobeProjection(map: MapLibreMap, globe: boolean) {
  const type = globe ? 'globe' : 'mercator';
  if (map.getProjection()?.type !== type) map.setProjection({ type });
  map.getContainer?.()?.toggleAttribute('data-globe', globe);
  (map as { setSky?: (sky?: unknown) => void }).setSky?.(
    globe ? { 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 0.85, 5, 0.5, 7, 0] } : undefined,
  );
  for (const layer of globeHorizonLayers) {
    if (map.getLayer(layer)) map.setLayoutProperty(layer, 'text-pitch-alignment', globe ? 'map' : 'auto');
  }
}

export type TravelArea = FeatureCollection;
export type MapOverlays = {
  set(state: MapLayerState): void;
  setTravelTime(area?: TravelArea): void;
  setRailCoverage(coverage?: Feature<MultiPolygon>): void;
  /** True when the press landed on something a layer handles itself, like Street photos coverage. */
  click(point: PointLike): boolean;
};

export function createMapOverlays(map: MapLibreMap, theme: () => Theme): MapOverlays {
  let state: MapLayerState = { ...defaultLayers };
  let travel: TravelArea | undefined;
  let railCoverage: Feature<MultiPolygon> | undefined;
  let air: FeatureCollection<GeoJSONPoint, { aqi: number; color: string; radius: number }> = { type: 'FeatureCollection', features: [] };
  // The text colours a layer had before satellite turned them white, so default can put them back.
  // Paint values of any shape go straight back in, so they are kept untyped.
  let originalText = new Map<string, { color: any; halo: any; haloWidth: any }>();
  let airRequest: AbortController | undefined;
  let archiveCoverage: readonly [number, number, number, number] | undefined;
  let outsideNoticeShown = false;

  if (onlineBasemap?.wrap) {
    void basemap().getHeader().then(({ minLon, minLat, maxLon, maxLat }) => {
      if (minLon < maxLon && minLat < maxLat) archiveCoverage = [minLon, minLat, maxLon, maxLat];
    }).catch(() => undefined);
  }

  const layers = () => map.getStyle()?.layers ?? [];
  const isBasemap = (layer: LayerSpecification) => 'source' in layer && !isOverlay(layer.id)
    && (layer.source === 'basemap' || layer.source === 'map-details' || layer.source === mainRoadsSource
      || layer.source === sideStreetsSource || layer.source === streetTilesSource || layer.source === microDetailsSource);
  const basemapSymbols = () => layers().filter((layer) => layer.type === 'symbol' && isBasemap(layer));
  const basemapShapes = () => layers().filter((layer) => layer.type !== 'symbol' && layer.type !== 'background' && isBasemap(layer));
  /**
   * The layer just above the basemap's shapes and the satellite pictures over them: anything drawn under it sits below
   * Wayline's own drawings and every label.
   */
  function aboveGround() {
    const list = layers();
    let last = -1;
    list.forEach((layer, index) => {
      if (layer.type !== 'symbol' && (isBasemap(layer) || layer.type === 'background' || layer.id === id('satellite'))) last = index;
    });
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
  /** Adds what a choice in the Layers menu draws, or takes it away. */
  function show(name: OverlayName, on: boolean) {
    const drawn = overlay(name, theme());
    if (!drawn) return;
    if (!on) {
      for (const { spec } of drawn.layers) if (map.getLayer(spec.id)) map.removeLayer(spec.id);
      if (drawn.source && map.getSource(drawn.source.id)) map.removeSource(drawn.source.id);
      return;
    }
    if (map.getLayer(drawn.layers[0].spec.id)) return;
    if (drawn.source) map.addSource(drawn.source.id, drawn.source.spec);
    const before = { land: firstWater() ?? aboveGround(), ground: aboveGround(), top: undefined };
    for (const { place, spec } of drawn.layers) map.addLayer(spec, before[place]);
  }

  function styleSatelliteText(layerId: string, on: boolean) {
    if (!map.getLayer(layerId)) return;
    if (!originalText.has(layerId)) {
      originalText.set(layerId, {
        color: map.getPaintProperty(layerId, 'text-color'),
        halo: map.getPaintProperty(layerId, 'text-halo-color'),
        haloWidth: map.getPaintProperty(layerId, 'text-halo-width'),
      });
    }
    const original = originalText.get(layerId)!;
    map.setPaintProperty(layerId, 'text-color', on ? '#ffffff' : original.color);
    map.setPaintProperty(layerId, 'text-halo-color', on ? 'rgba(0, 0, 0, 0.85)' : original.halo);
    map.setPaintProperty(layerId, 'text-halo-width', on ? 1.6 : original.haloWidth);
  }

  function applySatellite() {
    const on = state.type === 'satellite' && !!layerSources.satellite;
    for (const layer of basemapShapes()) setVisible(layer.id, !on);
    show('satellite', on);
    // On imagery, names (including POI pins and neighbourhoods) are white with a dark halo.
    for (const layer of basemapSymbols()) {
      if (layer.type === 'symbol' && layer.layout?.['text-field']) styleSatelliteText(layer.id, on);
    }
    for (const layer of extraLabelLayers) styleSatelliteText(layer, on);
    // The Labels box only applies to satellite, as on Google Maps.
    const labels = !on || state.labels;
    for (const layer of basemapSymbols()) setVisible(layer.id, labels);
    for (const layer of extraLabelLayers) setVisible(layer, labels);
  }

  function applyAirQuality() {
    show('airQuality', state.airQuality);
    if (!state.airQuality) { airRequest?.abort(); return; }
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
  function checkCoverageNotice() {
    if (!archiveCoverage || typeof map.getCenter !== 'function' || typeof map.getZoom !== 'function') return;
    const center = map.getCenter().wrap();
    const outside = isOutsideCoverage([center.lng, center.lat], map.getZoom(), archiveCoverage);
    if (outside && !outsideNoticeShown) {
      outsideNoticeShown = true;
      showMapStatus('Outside this server’s detailed map area.', { dismissible: true });
    } else if (!outside && outsideNoticeShown) {
      outsideNoticeShown = false;
      showMapStatus('');
    }
  }
  map.on('moveend', () => {
    if (state.airQuality) void loadAirQuality();
    checkCoverageNotice();
  });

  function applyTravelTime() {
    if (!travel) { remove('travel', ['travel-fill', 'travel-outline']); return; }
    const source = map.getSource(id('travel')) as GeoJSONSource | undefined;
    if (source) { source.setData(travel); return; }
    map.addSource(id('travel'), { type: 'geojson', data: travel });
    map.addLayer({ id: id('travel-fill'), type: 'fill', source: id('travel'), paint: { 'fill-color': '#4f7ee8', 'fill-opacity': 0.16 } }, aboveGround());
    map.addLayer({
      id: id('travel-outline'), type: 'line', source: id('travel'), layout: { 'line-join': 'round' },
      paint: { 'line-color': '#3367d6', 'line-width': 1.6, 'line-dasharray': [1.5, 2] },
    }, aboveGround());
  }

  function applyProjection() {
    applyGlobeProjection(map, state.globe);
  }

  function applyBiking() {
    show('biking', state.biking);
    if (!state.biking) for (const layer of bikeParkingLayerIds) setVisible(layer, false);
  }

  function applyTransitMask() {
    const layerId = id('transit-metro');
    if (!map.getLayer(layerId)) return;
    map.setFilter(layerId, railCoverage ? ['all', transitMetroFilter, ['!', ['within', railCoverage]]] : transitMetroFilter);
  }

  function apply() {
    if (!map.isStyleLoaded() && !map.getStyle()) return;
    show('terrain', state.terrain);
    applySatellite();
    show('transit', state.transit);
    applyTransitMask();
    applyBiking();
    show('streetPhotos', state.streetPhotos);
    show('wildfires', state.wildfires);
    applyAirQuality();
    applyTravelTime();
    applyProjection();
  }
  map.on('style.load', () => {
    originalText = new Map();
    apply();
  });
  // The pin layer comes back whenever its text size changes, so keep satellite label styling and visibility on it.
  map.on('styledata', () => {
    if (state.type !== 'satellite' || !layerSources.satellite) return;
    for (const layer of extraLabelLayers) {
      styleSatelliteText(layer, true);
      if (!state.labels) setVisible(layer, false);
    }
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
    setRailCoverage(coverage) {
      railCoverage = coverage;
      if (map.getStyle()) applyTransitMask();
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
