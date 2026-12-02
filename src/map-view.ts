import 'maplibre-gl/dist/maplibre-gl.css';
import { LngLatBounds, Map, Marker, ScaleControl, addProtocol, setWorkerUrl } from 'maplibre-gl';
import type { GeoJSONSource } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { Protocol } from 'pmtiles';
import region from '../config/region.json';
import { mapStyle } from './map-style';
import { asset, showMapStatus } from './region';
import type { Theme } from './map-style';
import { browseMaxZoom, mapOffset, mapPadding, poiOverlay, poiOverlayZoom, routeLines } from './map-renderer';
import type { MapClick, MapView, Vehicles } from './map-renderer';
import type { Point } from './places';

const center: Point = [region.center[0], region.center[1]];
const [west, south, east, north] = region.bounds;
const archiveBounds = new LngLatBounds([west, south], [east, north]);
const routeId = 'active-route';

export function createMap(theme: Theme, click: MapClick): MapView {
  setWorkerUrl(workerUrl);
  const protocol = new Protocol();
  addProtocol('pmtiles', protocol.tile);
  const map = new Map({
    container: 'map',
    style: mapStyle(theme),
    center,
    zoom: 12.4,
    minZoom: 9.1,
    maxZoom: 19,
    maxBounds: archiveBounds,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
    renderWorldCopies: false,
  });
  const marker = new Marker({ color: '#bd593b' });
  const start = new Marker({ color: '#285744', scale: 0.7 });
  const finish = new Marker({ color: '#bd593b', scale: 0.7 });
  let routeData = routeLines();
  let vehicles: Vehicles = { type: 'FeatureCollection', features: [] };
  let showTrains = false;
  let hasPlaceOverlay = false;
  let basemapLabels: Set<string> = new Set();

  function updateBasemapPois() {
    if (hasPlaceOverlay && map.getLayer('pois')) map.setLayerZoomRange('pois', 0, poiOverlayZoom);
  }
  const poi = poiOverlay(() => {
    const bounds = map.getBounds();
    const canvas = map.getCanvas();
    return {
      zoom: map.getZoom(),
      bounds: [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()],
      width: canvas.clientWidth,
      height: canvas.clientHeight,
      project: (point) => map.project(point),
      labelCollides: ({ left, top, right, bottom }) => basemapLabels.size > 0 &&
        map.queryRenderedFeatures([[left, top], [right, bottom]], { layers: basemapLabels }).length > 0,
    };
  }, (point, element) => new Marker({ element }).setLngLat(point).addTo(map), (marker) => marker.remove(), click, () => {
    hasPlaceOverlay = true;
    updateBasemapPois();
  });
  map.on('movestart', poi.pauseLayout);
  map.on('idle', poi.scheduleLayout);

  function updateTrainLayer() {
    if (!map.getSource(routeId)) return;
    if (!map.getSource('ctrain')) {
      if (!showTrains) return;
      map.addSource('ctrain', { type: 'geojson', data: asset('ctrain.geojson') });
      map.addLayer({
        id: 'ctrain-line', type: 'line', source: 'ctrain',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2, 14, 4],
          'line-color': ['match', ['get', 'route_short_name'], '201', '#ba2f50', '202', '#255b9f', '#784c78'],
          'line-opacity': 0.9,
        },
      }, 'active-route-outline');
    }
    map.setLayoutProperty('ctrain-line', 'visibility', showTrains ? 'visible' : 'none');
  }

  function addRouteLayer() {
    map.addSource(routeId, { type: 'geojson', data: routeData });
    map.addLayer({
      id: 'active-route-outline', type: 'line', source: routeId,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-width': 8, 'line-color': '#ffffff', 'line-opacity': 0.92 },
    });
    map.addLayer({
      id: 'active-route-color', type: 'line', source: routeId,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-width': 5, 'line-color': ['get', 'color'] },
    });
    map.addSource('transit-vehicles', { type: 'geojson', data: vehicles });
    map.addLayer({
      id: 'transit-vehicles', type: 'circle', source: 'transit-vehicles',
      paint: {
        'circle-color': '#245a8d', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 4, 14, 7],
      },
    });
    map.addLayer({
      id: 'transit-vehicle-labels', type: 'symbol', source: 'transit-vehicles', minzoom: 13,
      layout: { 'text-field': ['get', 'route'], 'text-font': ['Noto Sans Regular'], 'text-anchor': 'top', 'text-offset': [0, 0.65], 'text-size': 12 },
      paint: { 'text-color': '#173e65', 'text-halo-color': '#fff', 'text-halo-width': 1.5 },
    });
    updateTrainLayer();
  }
  map.on('style.load', () => {
    basemapLabels = new Set(map.getStyle().layers.filter((layer) => layer.type === 'symbol' && layer.layout?.['text-field']).map((layer) => layer.id));
    updateBasemapPois();
    addRouteLayer();
  });
  map.on('click', ({ lngLat, point }) => {
    const coordinate: Point = [lngLat.lng, lngLat.lat];
    if (!map.getLayer('pois')) { click(coordinate); return; }
    const feature = map.queryRenderedFeatures(point, { layers: ['pois'] })[0];
    const label = feature?.properties['name:en'] || feature?.properties.name;
    if (feature?.geometry.type !== 'Point' || typeof label !== 'string') { click(coordinate); return; }
    const [lon, lat] = feature.geometry.coordinates;
    click(coordinate, {
      id: 'pois:' + (feature.id ?? [label, lon.toFixed(5), lat.toFixed(5)].join(':')),
      name: label, point: [lon, lat], kind: String(feature.properties.kind || 'place'), source: 'map',
    });
  });
  map.once('idle', () => showMapStatus(''));
  map.on('error', ({ error }) => {
    if (/pmtiles|magic number|206|range.*request/i.test(error.message)) {
      showMapStatus('Basemap unavailable. Run the data setup and use a host with byte-range support.');
    }
  });
  map.addControl(new ScaleControl({ unit: 'metric', maxWidth: 80 }), 'bottom-left');

  return {
    center(): Point { return map.getCenter().toArray(); },
    browseViewport() {
      const [x, y] = mapOffset();
      const canvas = map.getCanvas();
      return { center: map.unproject([canvas.clientWidth / 2 + x, canvas.clientHeight / 2 + y]).toArray(), zoom: map.getZoom() };
    },
    fitPlaces(places) {
      const bounds = new LngLatBounds();
      for (const place of places) bounds.extend(place.point);
      if (!bounds.isEmpty()) map.fitBounds(bounds, { padding: mapPadding(), maxZoom: Math.min(map.getZoom(), browseMaxZoom), animate: false });
    },
    zoomIn() { map.zoomIn(); },
    zoomOut() { map.zoomOut(); },
    whenReady(callback) {
      if (map.loaded()) callback();
      else map.once('load', callback);
    },
    onMoveEnd(callback) { map.on('moveend', callback); },
    reset() { map.easeTo({ center, zoom: 12.4 }); },
    showTrains(value: boolean) { showTrains = value; updateTrainLayer(); },
    setVehicles(data) {
      vehicles = data;
      (map.getSource('transit-vehicles') as GeoJSONSource | undefined)?.setData(vehicles);
    },
    setTheme(value: Theme) {
      poi.pauseLayout();
      basemapLabels.clear();
      map.setStyle(mapStyle(value), { diff: false });
    },
    setResultPins: poi.setResults,
    mark(point: Point, fly = true, place) {
      marker.remove();
      poi.select(place);
      if (!place) marker.setLngLat(point).addTo(map);
      if (fly) map.easeTo({ center: point, zoom: Math.max(map.getZoom(), 14.5), offset: mapOffset() });
    },
    setRoute(journey) {
      routeData = routeLines(journey);
      (map.getSource(routeId) as GeoJSONSource | undefined)?.setData(routeData);
      start.remove();
      finish.remove();
      if (!routeData.features.length) return;
      marker.remove();
      poi.select();
      const bounds = new LngLatBounds();
      for (const feature of routeData.features) {
        for (const [lon, lat] of feature.geometry.coordinates) bounds.extend([lon, lat]);
      }
      const first = routeData.features[0].geometry.coordinates[0];
      const last = routeData.features.at(-1)!.geometry.coordinates.at(-1)!;
      start.setLngLat([first[0], first[1]]).addTo(map);
      finish.setLngLat([last[0], last[1]]).addTo(map);
      map.fitBounds(bounds, { padding: mapPadding(), maxZoom: 16 });
    },
  };
}
