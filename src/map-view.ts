import 'maplibre-gl/dist/maplibre-gl.css';
import { LngLatBounds, Map, Marker, ScaleControl, addProtocol, setWorkerUrl } from 'maplibre-gl';
import type { GeoJSONSource } from 'maplibre-gl';
import type { MultiPolygon, Polygon } from 'geojson';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { Protocol } from 'pmtiles';
import region from '../config/region.json';
import { areaLabelHoverColor, mapStyle } from './map-style';
import { asset, showMapStatus } from './region';
import { boundedPan, enableKeyboardPan } from './keyboard-pan';
import type { Theme } from './map-style';
import { browseMaxZoom, mapNavigationDurationMs, mapOffset, mapPadding, mapPanDurationMs, poiOverlay, poiOverlayZoom, routeLines, routeStopMarker, searchAreaFillOpacity, searchAreaStrokeWidth } from './map-renderer';
import type { MapClick, MapPlaceHover, MapView, Vehicles } from './map-renderer';
import type { Point } from './places';
import { areaBounds, areaDimGeometry, areaDimOpacity, areaOutlineColor, areaOutlineWidth } from './areas';
import type { MapArea } from './areas';

const center: Point = [region.center[0], region.center[1]];
const [west, south, east, north] = region.bounds;
const archiveBounds = new LngLatBounds([west, south], [east, north]);
const routeId = 'active-route';
const areaId = 'selected-area-outline';
const areaDimId = 'selected-area-dim';
const searchAreaId = 'nearby-search-area';
const emptyArea = { type: 'FeatureCollection' as const, features: [] };
const neighbourhoodLayer = 'places_subplace';
const areaLabelLayers = [neighbourhoodLayer, 'places_locality'];
const areaLabelSource = { source: 'basemap', sourceLayer: 'places' };

export function createMap(theme: Theme, click: MapClick, hover: MapPlaceHover): MapView {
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
  const canvas = map.getCanvas();
  let keyboardPanning = false;
  map.on('moveend', () => { keyboardPanning = false; });
  const removeKeyboardPan = enableKeyboardPan(canvas, (offset, duration, easeOut) => {
    const limited = map.getBearing() || map.getPitch() ? offset : boundedPan(
      offset, canvas.clientWidth, canvas.clientHeight,
      map.project([west, north]), map.project([east, south]),
    );
    const distance = Math.hypot(...limited);
    if (distance < 0.5) return false;
    map.panBy(limited, {
      duration: duration * distance / Math.hypot(...offset),
      easing: easeOut ? (t) => t * (2 - t) : (t) => t,
    });
    keyboardPanning = map.isMoving();
    return true;
  }, () => { if (keyboardPanning) map.stop(); });
  map.once('remove', removeKeyboardPan);
  const marker = new Marker({ color: '#bd593b' });
  const start = new Marker({ color: '#285744', scale: 0.7 });
  const finish = new Marker({ color: '#bd593b', scale: 0.7 });
  let stopMarkers: Marker[] = [];
  let routeData = routeLines();
  let area: MapArea | undefined;
  let areaDim: MultiPolygon | undefined;
  let searchArea: Polygon | undefined;
  let vehicles: Vehicles = { type: 'FeatureCollection', features: [] };
  let showTrains = false;
  let hasPlaceOverlay = false;
  let basemapLabels: Set<string> = new Set();
  let hoveredAreaLabel: string | number | undefined;

  function highlightAreaLabel(id?: string | number) {
    if (hoveredAreaLabel === id) return;
    if (hoveredAreaLabel !== undefined) map.removeFeatureState({ ...areaLabelSource, id: hoveredAreaLabel }, 'hover');
    hoveredAreaLabel = id;
    if (id !== undefined) map.setFeatureState({ ...areaLabelSource, id }, { hover: true });
  }

  function updateBasemapPois() {
    if (hasPlaceOverlay && map.getLayer('pois')) map.setLayerZoomRange('pois', 0, poiOverlayZoom);
  }
  function setArea(next?: MapArea) {
    if (area === next) return;
    area = next;
    areaDim = next && areaDimGeometry(next);
    (map.getSource(areaId) as GeoJSONSource | undefined)?.setData(area ?? emptyArea);
    (map.getSource(areaDimId) as GeoJSONSource | undefined)?.setData(areaDim ?? emptyArea);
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
      areaLabelIds: () => {
        const layers = areaLabelLayers.filter((layer) => map.getLayer(layer));
        return layers.length ? map.queryRenderedFeatures({ layers }).flatMap(({ id }) =>
          id == null ? [] : [`places:${id}`]) : [];
      },
    };
  }, (point, element) => new Marker({ element, anchor: 'bottom', subpixelPositioning: true }).setLngLat(point).addTo(map),
  (marker, point) => marker.setLngLat(point), (marker) => marker.remove(), click, hover, () => {
    hasPlaceOverlay = true;
    updateBasemapPois();
  });
  map.on('movestart', () => {
    highlightAreaLabel();
    map.getCanvas().classList.remove('neighbourhood-hover');
    hover.hide();
  });
  map.on('move', poi.schedulePan);
  map.on('moveend', poi.scheduleLayout);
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
    const symbols = map.getStyle().layers.filter((layer) => layer.type === 'symbol');
    const firstSymbol = symbols[0]?.id;
    basemapLabels = new Set(symbols.filter((layer) => layer.layout?.['text-field']).map((layer) => layer.id));
    updateBasemapPois();
    const searchColor = areaLabelHoverColor(theme);
    map.addSource(searchAreaId, { type: 'geojson', data: searchArea ?? emptyArea });
    map.addLayer({
      id: searchAreaId + '-fill', source: searchAreaId, type: 'fill',
      paint: { 'fill-color': searchColor, 'fill-opacity': searchAreaFillOpacity, 'fill-antialias': false },
    }, neighbourhoodLayer);
    map.addLayer({
      id: searchAreaId + '-outline', source: searchAreaId, type: 'line',
      paint: { 'line-color': searchColor, 'line-width': searchAreaStrokeWidth, 'line-dasharray': [2, 2] },
    }, neighbourhoodLayer);
    map.addSource(areaId, { type: 'geojson', data: area ?? emptyArea });
    map.addLayer({
      id: areaId, source: areaId, type: 'line',
      layout: { 'line-join': 'round' },
      paint: { 'line-color': areaOutlineColor, 'line-width': areaOutlineWidth, 'line-dasharray': [1.4, 1.4] },
    }, firstSymbol);
    map.addSource(areaDimId, { type: 'geojson', data: areaDim ?? emptyArea });
    map.addLayer({
      id: areaDimId, source: areaDimId, type: 'fill',
      paint: { 'fill-color': '#000', 'fill-opacity': areaDimOpacity, 'fill-antialias': false },
    });
    addRouteLayer();
    poi.scheduleLayout();
  });
  map.on('mousemove', areaLabelLayers, ({ features }) => {
    if (map.isMoving()) return;
    map.getCanvas().classList.add('neighbourhood-hover');
    highlightAreaLabel(features?.[0]?.id);
  });
  map.on('mouseleave', areaLabelLayers, () => {
    highlightAreaLabel();
    map.getCanvas().classList.remove('neighbourhood-hover');
  });
  map.on('click', ({ lngLat, point }) => {
    const coordinate: Point = [lngLat.lng, lngLat.lat];
    const layers = ['pois', ...areaLabelLayers].filter(layer => map.getLayer(layer));
    const features = layers.length ? map.queryRenderedFeatures(point, { layers }) : [];
    const feature = features.find(feature => feature.layer.id === 'pois') ?? features[0];
    const label = feature?.properties['name:en'] || feature?.properties.name;
    if (feature?.geometry.type !== 'Point' || typeof label !== 'string') { click(coordinate); return; }
    const [lon, lat] = feature.geometry.coordinates;
    click(coordinate, {
      id: `${feature.layer.id === 'pois' ? 'pois' : 'places'}:${feature.id ?? [label, lon.toFixed(5), lat.toFixed(5)].join(':')}`,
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
      const padding = mapPadding();
      return {
        center: map.unproject([canvas.clientWidth / 2 + x, canvas.clientHeight / 2 + y]).toArray(), zoom: map.getZoom(),
        bounds: [map.unproject([padding.left, canvas.clientHeight - padding.bottom]).toArray(),
          map.unproject([canvas.clientWidth - padding.right, padding.top]).toArray()],
      };
    },
    fitPoints(points, onSettled) {
      const bounds = new LngLatBounds();
      for (const point of points) bounds.extend(point);
      const target = bounds.isEmpty() ? undefined : map.cameraForBounds(bounds, { padding: mapPadding(), maxZoom: browseMaxZoom });
      if (!target) { onSettled(); return; }
      map.stop();
      map.once('moveend', onSettled);
      map.easeTo({ ...target, duration: mapNavigationDurationMs });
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
      theme = value;
      highlightAreaLabel();
      map.getCanvas().classList.remove('neighbourhood-hover');
      basemapLabels.clear();
      map.setStyle(mapStyle(value), { diff: false });
    },
    setResultPins: poi.setResults,
    setSearchArea(next) {
      if (searchArea === next) return;
      searchArea = next;
      (map.getSource(searchAreaId) as GeoJSONSource | undefined)?.setData(next ?? emptyArea);
    },
    mark(point: Point, fly = true, place) {
      setArea();
      marker.remove();
      poi.select(place);
      if (!place) marker.setLngLat(point).addTo(map);
      if (fly) {
        const currentZoom = map.getZoom();
        const zoom = Math.max(currentZoom, 14.5);
        map.easeTo({
          center: point, zoom, offset: mapOffset(),
          duration: zoom === currentZoom ? mapPanDurationMs : mapNavigationDurationMs,
        });
      }
    },
    showArea(next, fly = true) {
      marker.remove();
      poi.select();
      setArea(next);
      if (fly) map.fitBounds(areaBounds(next), {
        padding: mapPadding(22), maxZoom: 15, duration: mapNavigationDurationMs, linear: true,
      });
    },
    clearMark() {
      setArea();
      marker.remove();
      poi.select();
    },
    setRoute(journey) {
      routeData = routeLines(journey);
      (map.getSource(routeId) as GeoJSONSource | undefined)?.setData(routeData);
      start.remove();
      finish.remove();
      stopMarkers.forEach((stop) => stop.remove());
      stopMarkers = [];
      if (!routeData.features.length) return;
      setArea();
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
      stopMarkers = (journey?.stops ?? []).map((stop) => {
        bounds.extend(stop.point);
        return new Marker({ element: routeStopMarker(stop) }).setLngLat(stop.point).addTo(map);
      });
      map.fitBounds(bounds, { padding: mapPadding(), maxZoom: 16 });
    },
  };
}
