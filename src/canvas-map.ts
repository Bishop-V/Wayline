import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { CenteredTextSymbolizer, labelRules, leafletLayer, LineSymbolizer, linear, paintRules, PolygonSymbolizer } from 'protomaps-leaflet';
import type { Filter, Labelers } from 'protomaps-leaflet';
import { PMTiles } from 'pmtiles';
import type { GeoJsonObject } from 'geojson';
import region from '../config/region.json';
import { buildingMinZoom, campusKinds, footpathMinZoom, mapPalette, neighbourhoodKinds } from './map-style';
import type { Theme } from './map-style';
import { browseMaxZoom, mapOffset, mapPadding, poiMarkerSize, poiOverlay, routeLines } from './map-renderer';
import type { MapClick, MapView } from './map-renderer';
import type { Point } from './places';
import { asset, showMapStatus } from './region';

const [west, south, east, north] = region.bounds;
const bounds = L.latLngBounds([south, west], [north, east]);
const center: L.LatLngTuple = [region.center[1], region.center[0]];
const defaultZoom = 13.4;
const latLng = ([lon, lat]: number[]): L.LatLngTuple => [lat, lon];
const neighbourhoodSize = linear([[12, 10], [14, 14], [16, 16]]);
const buildingOpacity = linear([[16, 0.4], [17, 0.76], [19, 0.94]]);
const footpathWidth = linear([[15, 0.5], [18, 1.35], [21, 3]]);
// Leaflet's 256 px zoom levels are one higher than MapLibre's 512 px levels.
const filterFootpaths = (filter?: Filter): Filter => (zoom, feature) =>
  (feature.props.kind !== 'path' || zoom >= footpathMinZoom + 1) && (filter?.(zoom, feature) ?? true);

export async function createCanvasMap(theme: Theme, click: MapClick): Promise<MapView> {
  if (!document.createElement('canvas').getContext('2d')) throw new Error('Canvas rendering is unavailable.');
  const archive = asset(region.archive);
  await new PMTiles(archive).getHeader();

  const map = L.map('map', {
    center, zoom: defaultZoom,
    minZoom: 10, maxZoom: 20, zoomSnap: 0.25, maxBounds: bounds, maxBoundsViscosity: 1,
    zoomControl: false, attributionControl: false, preferCanvas: true, fadeAnimation: false,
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
  let basemap: (L.GridLayer & { labelers?: Labelers }) | undefined;
  const container = map.getContainer();
  const poi = poiOverlay(() => {
    const bounds = map.getBounds();
    const size = map.getSize();
    // Protomaps indexes the labels in world pixels at the integer tile zoom.
    const zoom = map.getZoom();
    const tileZoom = Math.round(zoom);
    const labels = basemap?.labelers?.getIndex(tileZoom);
    const origin = map.getPixelOrigin().add(map.containerPointToLayerPoint([0, 0]));
    const scale = map.getZoomScale(tileZoom, zoom);
    return {
      zoom: zoom - 1,
      bounds: [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()],
      width: size.x,
      height: size.y,
      project: (point) => map.latLngToContainerPoint(latLng(point)),
      labelCollides: ({ left, top, right, bottom }) => labels?.bboxCollides({
        minX: (origin.x + left) * scale, minY: (origin.y + top) * scale,
        maxX: (origin.x + right) * scale, maxY: (origin.y + bottom) * scale,
      }, Infinity) ?? false,
    };
  }, (point, button) => {
    L.DomEvent.disableClickPropagation(button);
    const size = poiMarkerSize;
    const icon = L.divIcon({ className: 'place-marker', html: button, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
    return L.marker(latLng(point), { icon, keyboard: false }).addTo(map);
  }, (marker) => marker.remove(), click);
  let moving = false;
  function settleLayout() {
    if (!moving && !basemap?.isLoading()) poi.scheduleLayout();
  }
  map.on('movestart', () => {
    moving = true;
    poi.pauseLayout();
  });
  map.on('moveend', () => {
    moving = false;
    settleLayout();
  });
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

  let trainData: Promise<GeoJsonObject> | undefined;
  let trainsVisible = false;
  function setTheme(value: Theme) {
    const palette = mapPalette(value);
    const labels = labelRules(palette, 'en');
    for (const rule of labels) {
      if (rule.dataLayer === 'roads') rule.filter = filterFootpaths(rule.filter);
    }
    labels.unshift({
      dataLayer: 'places',
      filter: (_zoom, feature) => neighbourhoodKinds.includes(String(feature.props.kind)),
      sort: (a, b) => Number(a.sort_key ?? a.min_zoom ?? 0) - Number(b.sort_key ?? b.min_zoom ?? 0),
      symbolizer: new CenteredTextSymbolizer({
        labelProps: ['name'], font: (zoom) => `600 ${neighbourhoodSize(zoom)}px sans-serif`,
        textTransform: 'uppercase', maxLineChars: 25,
        fill: palette.subplace_label, stroke: palette.subplace_label_halo, width: 1,
      }),
    });
    const paint = paintRules(palette);
    // The default Canvas rules use the same colour for every road class.
    for (const rule of paint) {
      const { symbolizer } = rule;
      if (rule.dataLayer === 'landuse' && symbolizer instanceof PolygonSymbolizer && symbolizer.fill.get(0) === palette.school) {
        rule.symbolizer = new PolygonSymbolizer({
          fill: (_zoom, feature) => campusKinds.includes(String(feature?.props.kind)) ? palette.campus : palette.school,
          stroke: palette.campusEdge,
          width: (_zoom, feature) => campusKinds.includes(String(feature?.props.kind)) ? 0.75 : 0,
        });
      }
      if (rule.dataLayer === 'buildings') {
        rule.minzoom = buildingMinZoom + 1;
        rule.symbolizer = new PolygonSymbolizer({ fill: palette.buildings, stroke: palette.buildingEdge, width: 0.75, opacity: buildingOpacity });
      }
      if (rule.dataLayer !== 'roads' || !(symbolizer instanceof LineSymbolizer) ||
        symbolizer.color.get(0) !== palette.major) continue;
      rule.filter = filterFootpaths(rule.filter);
      rule.symbolizer = new LineSymbolizer({
        width: (zoom, feature) => feature?.props.kind === 'path' ? footpathWidth(zoom) : symbolizer.width.get(zoom, feature),
        color: (_zoom, feature) => {
          switch (feature?.props.kind) {
            case 'highway': return palette.highway;
            case 'major_road': return palette.major;
            case 'minor_road': return palette.minor_b;
            case 'path': return palette.footpath;
            default: return palette.other;
          }
        },
      });
    }
    poi.pauseLayout();
    container.style.backgroundColor = palette.background;
    basemap?.remove();
    const layer = leafletLayer({
      url: archive, bounds, noWrap: true, maxDataZoom: region.maxZoom, maxZoom: 20,
      paintRules: paint, labelRules: labels,
      backgroundColor: palette.background, devicePixelRatio: Math.min(window.devicePixelRatio || 1, 2),
    });
    if (!(layer instanceof L.GridLayer)) throw new Error('The 2D tile layer did not initialize.');
    const tileSize = layer.getTileSize();
    layer.on('tileload', ({ tile }: L.TileEvent) => {
      // Overlap rendered canvases by one pixel to cover fractional zoom seams.
      tile.style.width = `${tileSize.x + 1}px`;
      tile.style.height = `${tileSize.y + 1}px`;
    });
    basemap = layer.on('loading', poi.pauseLayout).on('load', settleLayout).once('load', () => showMapStatus(''));
    basemap.addTo(map);
  }
  map.on('click', ({ latlng }: L.LeafletMouseEvent) => click([latlng.lng, latlng.lat]));
  setTheme(theme);

  return {
    center(): Point {
      const point = map.getCenter();
      return [point.lng, point.lat];
    },
    browseViewport() {
      const point = map.containerPointToLatLng(map.getSize().divideBy(2).add(L.point(mapOffset())));
      return { center: [point.lng, point.lat], zoom: map.getZoom() - 1 };
    },
    fitPlaces(places) {
      if (!places.length) return;
      const padding = mapPadding();
      map.fitBounds(L.latLngBounds(places.map((place) => latLng(place.point))), {
        paddingTopLeft: [padding.left, padding.top], paddingBottomRight: [padding.right, padding.bottom],
        maxZoom: Math.min(map.getZoom(), browseMaxZoom + 1), animate: false,
      });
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
