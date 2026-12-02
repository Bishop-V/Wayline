import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { labelRules, leafletLayer, paintRules } from 'protomaps-leaflet';
import { PMTiles } from 'pmtiles';
import type { GeoJsonObject } from 'geojson';
import region from '../config/region.json';
import { mapPalette } from './map-style';
import type { Theme } from './map-style';
import { mapOffset, mapPadding, poiMarkerSize, poiOverlay, routeLines } from './map-renderer';
import type { MapClick, MapView } from './map-renderer';
import type { Point } from './places';
import { asset, showMapStatus } from './region';

const [west, south, east, north] = region.bounds;
const bounds = L.latLngBounds([south, west], [north, east]);
const center: L.LatLngTuple = [region.center[1], region.center[0]];
const defaultZoom = 13.4;
const latLng = ([lon, lat]: number[]): L.LatLngTuple => [lat, lon];

export async function createCanvasMap(theme: Theme, click: MapClick): Promise<MapView> {
  if (!document.createElement('canvas').getContext('2d')) throw new Error('Canvas rendering is unavailable.');
  const archive = asset(region.archive);
  await new PMTiles(archive).getHeader();

  const map = L.map('map', {
    center, zoom: defaultZoom,
    minZoom: 10, maxZoom: 20, zoomSnap: 0.25, maxBounds: bounds, maxBoundsViscosity: 1,
    zoomControl: false, attributionControl: false, preferCanvas: true,
  });
  L.control.scale({ imperial: false, maxWidth: 80 }).addTo(map);
  map.createPane('train-lines').style.zIndex = '350';
  const trains = L.geoJSON(undefined, {
    pane: 'train-lines',
    style: (feature) => ({
      color: feature?.properties.route_short_name === '201' ? '#ba2f50' : '#255b9f',
      weight: 4, opacity: 0.9, interactive: false,
    }),
  });
  const outline = L.geoJSON(undefined, { style: { color: '#fff', weight: 8, interactive: false } }).addTo(map);
  const route = L.geoJSON(undefined, {
    style: (feature) => ({ color: feature?.properties.color, weight: 5, interactive: false }),
  }).addTo(map);
  const poi = poiOverlay(() => {
    const bounds = map.getBounds();
    const size = map.getSize();
    return {
      zoom: map.getZoom() - 1,
      bounds: [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()],
      width: size.x,
      height: size.y,
      project: (point) => map.latLngToContainerPoint(latLng(point)),
    };
  }, (point, button) => {
    L.DomEvent.disableClickPropagation(button);
    const size = poiMarkerSize;
    const icon = L.divIcon({ className: 'place-marker', html: button, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
    return L.marker(latLng(point), { icon, keyboard: false }).addTo(map);
  }, (marker) => marker.remove(), click);
  map.on('moveend', poi.update);
  const mark = (color: string) => L.circleMarker(center, {
    radius: 6, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1, interactive: false,
  });
  const marker = mark('#bd593b');
  const start = mark('#285744');
  const finish = mark('#bd593b');
  const vehicles = L.geoJSON(undefined, {
    pointToLayer: (feature, point) => {
      const vehicle = L.circleMarker(point, { radius: 5, color: '#fff', weight: 2, fillColor: '#245a8d', fillOpacity: 1 });
      const routeName = feature.properties?.route;
      if (typeof routeName === 'string' && routeName) {
        const label = document.createElement('span');
        label.textContent = routeName;
        vehicle.bindTooltip(label);
      }
      return vehicle;
    },
  }).addTo(map);

  let basemap: L.GridLayer | undefined;
  let trainData: Promise<GeoJsonObject> | undefined;
  let trainsVisible = false;
  function setTheme(value: Theme) {
    const palette = mapPalette(value);
    map.getContainer().style.backgroundColor = palette.background;
    basemap?.remove();
    const layer = leafletLayer({
      url: archive, bounds, noWrap: true, maxDataZoom: region.maxZoom, maxZoom: 20,
      paintRules: paintRules(palette), labelRules: labelRules(palette, 'en'),
      backgroundColor: palette.background, devicePixelRatio: Math.min(window.devicePixelRatio || 1, 2),
    });
    if (!(layer instanceof L.GridLayer)) throw new Error('The 2D tile layer did not initialize.');
    const tileSize = layer.getTileSize();
    layer.on('tileload', ({ tile }: L.TileEvent) => {
      // Overlap rendered canvases by one pixel to cover fractional zoom seams.
      tile.style.width = `${tileSize.x + 1}px`;
      tile.style.height = `${tileSize.y + 1}px`;
    });
    basemap = layer.once('load', () => showMapStatus('')).addTo(map);
  }
  map.on('click', ({ latlng }: L.LeafletMouseEvent) => click([latlng.lng, latlng.lat]));
  setTheme(theme);

  return {
    center(): Point {
      const point = map.getCenter();
      return [point.lng, point.lat];
    },
    zoomIn() { map.zoomIn(); },
    zoomOut() { map.zoomOut(); },
    reset() { map.setView(center, defaultZoom); },
    whenReady(callback) { map.whenReady(callback); },
    onMoveEnd(callback) { map.on('moveend', callback); },
    setTheme,
    showTrains(visible) {
      trainsVisible = visible;
      if (!visible) { trains.remove(); return; }
      trainData ??= fetch(asset('ctrain.geojson')).then(async (response) => {
        if (!response.ok) throw new Error('CTrain lines are unavailable.');
        return response.json() as Promise<GeoJsonObject>;
      }).catch((error) => {
        trainData = undefined;
        throw error;
      });
      void trainData.then((data) => {
        if (trainsVisible) trains.clearLayers().addData(data).addTo(map);
      }).catch(() => {
        if (trainsVisible) showMapStatus('CTrain lines are unavailable.');
      });
    },
    setVehicles(data) { vehicles.clearLayers().addData(data); },
    setResultPins: poi.setResults,
    mark(point, fly = true, place) {
      const location = latLng(point);
      marker.remove();
      poi.select(place);
      if (!place) marker.setLatLng(location).addTo(map);
      if (fly) {
        const zoom = Math.max(map.getZoom(), 15.5);
        map.setView(map.unproject(map.project(location, zoom).subtract(L.point(mapOffset())), zoom), zoom);
      }
    },
    setRoute(journey) {
      const data = routeLines(journey);
      outline.clearLayers().addData(data);
      route.clearLayers().addData(data);
      start.remove();
      finish.remove();
      if (!data.features.length) return;
      marker.remove();
      poi.select();
      start.setLatLng(latLng(data.features[0].geometry.coordinates[0])).addTo(map);
      finish.setLatLng(latLng(data.features.at(-1)!.geometry.coordinates.at(-1)!)).addTo(map);
      const padding = mapPadding();
      map.fitBounds(route.getBounds(), {
        paddingTopLeft: [padding.left, padding.top],
        paddingBottomRight: [padding.right, padding.bottom], maxZoom: 17,
      });
    },
  };
}
