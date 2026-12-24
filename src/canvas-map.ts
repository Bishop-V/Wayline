import L from 'leaflet';
import { createScaleBar } from './map-scale';
import { onDistanceUnitsChange, resolveDistanceUnits, saveDistanceUnitPreference } from './distance-units';
import { distanceUnits } from './map-measure';
import 'leaflet/dist/leaflet.css';
import MapboxPoint from '@mapbox/point-geometry';
import { CenteredTextSymbolizer, CircleSymbolizer, GeomType, GroupSymbolizer, labelRules, leafletLayer, LineLabelSymbolizer, LineSymbolizer, linear, OffsetTextSymbolizer, paintRules, PolygonSymbolizer } from 'protomaps-leaflet';
import type { Feature as TileFeature, PmtilesSource, Label, LabelRule, Labelers, PaintRule, View } from 'protomaps-leaflet';
import type { Feature, FeatureCollection, GeoJsonObject, Geometry } from 'geojson';
import region from '../config/region.json';
import { labelPriority, leafletZoomOffset, localRoadBand, mapDetail, roadBands, roadLabelSpacing, roadWidth, widthAt } from './map-detail';
import { areaLabelHoverColor, campusKinds, mainRoadsMaxZoom, mainRoadsSource, mapLanguage, mapPalette, overviewHighwayZoom } from './map-style';
import { featureName } from './language';
import { adminAreaKinds, areaBounds, areaOutlineColor, areaOutlineWidth, centredNeighbourhoods, neighbourhoodKinds } from './areas';
import type { Theme } from './map-style';
import type { ArrivalGuidance } from './arrival';
import { arrangeRouteBadges, browseMaxZoom, inViewMargin, isLongMapPan, mapNavigationDurationMs, mapOffset, mapPadding, mapPanDurationMs, navigationPuck, otherRouteLines, poiMarkerHeight, poiMarkerSize, poiOverlay, poiOverlayZoom, routeChoiceBadges, routeLines, routeStopMarker, searchAreaFillOpacity, searchAreaStrokeWidth } from './map-renderer';
import type { Journey } from './motis';
import { indoorColors } from './indoor';
import { drawRestroom, mapDetailColors, mapDetailsAround, mapDetailsFetchZoom, mapDetailZoom, parkingEdgeStops, restroomSize, trafficSignalSize } from './map-details';
import type { MapClick, MapPlaceHover, MapView, MeasureEdit, RouteChoiceBadge } from './map-renderer';
import { measureLabelElement, measurePointElement } from './map-renderer';
import type { Place, Point } from './places';
import { Basemap } from './offline-map';
import { asset, basemapArchive, coverageAt, mainRoadsArchive, mapBounds, mapMinZoom, onlineBasemap, showMapStatus } from './region';
import { sparseView } from './canvas-basemap';
import { loadRailLines } from './rail-lines';
import { boundedPan, enableKeyboardPan } from './keyboard-pan';
import { shortStreetName } from './street-names';
import { locationZoom, tooFarToAnimate } from './start-view';
import type { StartView } from './start-view';
import { layerSources } from './map-layers';

const [west, south, east, north] = mapBounds;

/** A rail line's own colour from OpenStreetMap's `colour` tag, when it is a hex colour. */
function lineColour(properties?: { colour?: unknown } | null) {
  const colour = typeof properties?.colour === 'string' ? properties.colour.trim() : '';
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(colour) ? colour : undefined;
}
const bounds = L.latLngBounds([south, west], [north, east]);
const latLng = ([lon, lat]: number[]): L.LatLngTuple => [lat, lon];
/** Label names in the map's language, then English, then as mapped. */
const labelNames = [`name:${mapLanguage}`, 'name:en', 'name'];
const center = latLng(onlineBasemap?.center ?? region.center);
const defaultZoom = onlineBasemap ? onlineBasemap.zoom + leafletZoomOffset : 13.4;
const neighbourhoodSize = linear([[12, 10], [14, 14], [16, 16]]);
const buildingOpacity = linear([[mapDetail.building + leafletZoomOffset, 0], [mapDetail.building + 0.5 + leafletZoomOffset, 0.85], [19, 0.95]]);
/** Trunk roads always draw as highways, and primary roads do too when zoomed out, as on the WebGL map. */
const drawsAsHighway = (detail: unknown, mapZoom: number) => detail === 'trunk' || (detail === 'primary' && mapZoom <= overviewHighwayZoom);
const footpathWidth = linear([[15, 0.5], [18, 1.35], [21, 3]]);
const majorRoadLabelSpacing = linear([
  [11 + leafletZoomOffset, roadLabelSpacing.major.overview],
  [14 + leafletZoomOffset, roadLabelSpacing.major.detail],
]);

/**
 * Road names draw shortened the way Google Maps writes them ("53 St NW"), as on the MapLibre map. A name in the
 * map's own language, when that isn't English, stays whole, as the street words are English.
 */
function withShortStreetLabel(symbolizer: LineLabelSymbolizer) {
  const { text } = symbolizer;
  const get = text.get.bind(text);
  text.get = (zoom, feature) => {
    const name = get(zoom, feature);
    const own = mapLanguage !== 'en' && typeof feature.props[`name:${mapLanguage}`] === 'string';
    return name && !own ? shortStreetName(name) : name;
  };
  return symbolizer;
}

type BasemapLabel = { id?: number; name: string; kind: string; sourceLayer?: 'pois'; drawHighlight?: (context: CanvasRenderingContext2D) => void };

function canvasLabels(
  theme: Theme, palette: ReturnType<typeof mapPalette>, labelsByDraw: WeakMap<Label['draw'], BasemapLabel>,
  neighbourhoods: Awaited<ReturnType<typeof centredNeighbourhoods>>, project: (point: Point, zoom: number) => MapboxPoint,
  catalogCovers: (point: MapboxPoint, zoom: number) => boolean,
) {
  const hoverColor = areaLabelHoverColor(theme);
  // Zoomed out, protomaps-leaflet draws each city and town as a dot with its name beside it. Wayline centres the name
  // on the place with no dot, as on Google Maps and as the WebGL map does.
  const placeText = (fill: string) => new CenteredTextSymbolizer({
    labelProps: labelNames, fill, stroke: palette.city_label_halo, width: 1, lineHeight: 1.5,
    font: (_zoom, feature) => `${Number(feature?.props.min_zoom ?? 99) <= 5 ? 600 : 400} 12px sans-serif`,
  });
  const withoutDots = (rules: LabelRule[], fill: string) => rules.map((rule) =>
    rule.dataLayer === 'places' && rule.symbolizer instanceof GroupSymbolizer ? { ...rule, symbolizer: placeText(fill) } : rule);
  const highlightedRules = withoutDots(labelRules({ ...palette, city_label: hoverColor }, mapLanguage), hoverColor);
  const ranked: { rule: LabelRule; priority: number; highlight?: LabelRule['symbolizer'] }[] = withoutDots(labelRules(palette, mapLanguage), palette.city_label)
    .flatMap((rule, index) => rule.dataLayer === 'roads' ? [] : [{
      rule, priority: rule.dataLayer === 'places' ? labelPriority.locality : labelPriority.water,
      highlight: rule.dataLayer === 'places' ? highlightedRules[index].symbolizer : undefined,
    }]);
  const neighbourhoodText = (fill: string) => new CenteredTextSymbolizer({
    labelProps: ['name'], font: (zoom) => `600 ${neighbourhoodSize(zoom)}px sans-serif`,
    textTransform: 'uppercase', maxLineChars: 25,
    fill, stroke: palette.subplace_label_halo, width: 1,
  });
  ranked.push({ priority: labelPriority.neighbourhood, highlight: neighbourhoodText(hoverColor), rule: {
    dataLayer: 'places',
    minzoom: mapDetail.neighbourhood + leafletZoomOffset,
    filter: (_zoom, feature) => neighbourhoodKinds.includes(String(feature.props.kind)),
    sort: (a, b) => Number(a.sort_key ?? a.min_zoom ?? 0) - Number(b.sort_key ?? b.min_zoom ?? 0),
    symbolizer: neighbourhoodText(palette.subplace_label),
  } });
  const poiLabel = new GroupSymbolizer([
    new CircleSymbolizer({ radius: 3.5, fill: palette.city_label, stroke: palette.city_label_halo, width: 1.5 }),
    new OffsetTextSymbolizer({
      labelProps: labelNames, font: '500 11px sans-serif', offsetX: 7,
      fill: palette.city_label, stroke: palette.city_label_halo, width: 2,
    }),
  ]);
  ranked.push({ priority: labelPriority.landmark, rule: {
    dataLayer: 'pois',
    sort: (a, b) => Number(a.min_zoom ?? 24) - Number(b.min_zoom ?? 24),
    filter(zoom, feature) {
      const { kind, min_zoom: minimum } = feature.props;
      return feature.geomType === GeomType.Point && kind !== 'building'
        && typeof minimum === 'number' && zoom - leafletZoomOffset >= minimum;
    },
    symbolizer: {
      place(layout, geom, feature) {
        const name = featureName(feature.props, mapLanguage);
        const point = geom[0]?.[0];
        if (!point || typeof name !== 'string' || !name || catalogCovers(point, layout.zoom)) return;
        const labels = poiLabel.place(layout, geom, feature);
        labels?.forEach(({ draw }) => labelsByDraw.set(draw, {
          id: 'id' in feature && typeof feature.id === 'number' ? feature.id : undefined,
          name, kind: String(feature.props.kind || 'place'), sourceLayer: 'pois',
        }));
        return labels;
      },
    },
  } });
  const roadLabel = (priority: number, minzoom: number, filter: LabelRule['filter']) => {
    const major = priority <= labelPriority.arterial;
    ranked.push({ priority, rule: {
      dataLayer: 'roads', minzoom: minzoom + leafletZoomOffset, filter,
      sort: (a, b) => Number(a.min_zoom ?? 0) - Number(b.min_zoom ?? 0),
      symbolizer: withShortStreetLabel(new LineLabelSymbolizer({
        labelProps: labelNames, font: '400 12px sans-serif',
        fill: major ? palette.roads_label_major : palette.roads_label_minor,
        stroke: major ? palette.roads_label_major_halo : palette.roads_label_minor_halo,
        width: 2, repeatDistance: major ? majorRoadLabelSpacing : 325,
      })),
    } });
  };
  roadLabel(labelPriority.highway, 11, (_zoom, feature) => feature.props.kind === 'highway');
  roadLabel(labelPriority.arterial, 11, (_zoom, feature) => feature.props.kind === 'major_road');
  for (const [priority, band] of [
    [labelPriority.localStreet, roadBands.local], [labelPriority.trail, roadBands.trail], [labelPriority.access, roadBands.access],
  ] as const) {
    roadLabel(priority, band.labelZoom, (_zoom, { props }) => localRoadBand(props.kind, props.kind_detail, props.name) === band);
  }
  return ranked.sort((a, b) => a.priority - b.priority).map<LabelRule>(({ rule, highlight }) => {
    if (rule.dataLayer !== 'places') return rule;
    return {
      ...rule,
      symbolizer: {
        place(layout, geom, feature) {
          const { name, kind } = feature.props;
          const id = 'id' in feature && typeof feature.id === 'number' ? feature.id : undefined;
          const centre = id === undefined ? undefined : neighbourhoods.get(id);
          const anchors = centre ? [[project(centre.point, layout.zoom)]] : geom;
          const labels = rule.symbolizer.place(layout, anchors, feature);
          if (typeof name === 'string' && typeof kind === 'string' && (kind === 'locality' || neighbourhoodKinds.includes(kind) || adminAreaKinds.includes(kind))) {
            // Protomaps keeps the draw callback when it indexes a visible label.
            labels?.forEach((label, index) => {
              const drawHighlight = highlight &&
                ((context: CanvasRenderingContext2D) => highlight.place(layout, anchors, feature)?.[index]?.draw(context));
              labelsByDraw.set(label.draw, { id, name, kind, drawHighlight });
            });
          }
          return labels;
        },
      },
    };
  });
}

export async function createCanvasMap(theme: Theme, click: MapClick, hover: MapPlaceHover, startView?: StartView): Promise<MapView> {
  let navigationMarker: L.Marker | undefined;
  if (!document.createElement('canvas').getContext('2d')) throw new Error('Canvas rendering is unavailable.');
  // protomaps-leaflet has a PMTiles of its own, with the same methods.
  const archive = new Basemap(basemapArchive) as unknown as PmtilesSource['p'];
  const [header, neighbourhoods] = await Promise.all([archive.getHeader(), centredNeighbourhoods()]);

  const map = L.map('map', {
    center: startView ? latLng(startView.center) : center, zoom: startView ? startView.zoom + leafletZoomOffset : defaultZoom,
    minZoom: onlineBasemap ? onlineBasemap.minZoom + leafletZoomOffset : Math.floor(mapMinZoom + leafletZoomOffset), maxZoom: 20, zoomSnap: 0.25,
    maxBounds: onlineBasemap?.wrap ? undefined : bounds, maxBoundsViscosity: 1,
    worldCopyJump: onlineBasemap?.wrap ?? false,
    zoomControl: false, attributionControl: false, preferCanvas: true, fadeAnimation: false,
  });
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  // Given a target, a pan longer than the map itself jumps straight there instead of animating.
  function navigationAnimation(durationMs = mapNavigationDurationMs, target?: L.LatLng) {
    const from = map.getCenter();
    const { x: width, y: height } = map.getSize();
    return {
      animate: !reducedMotion.matches && !(target && isLongMapPan(
        [from.lng, from.lat], [target.lng, target.lat], map.getZoom() - leafletZoomOffset, width, height,
      )),
      duration: durationMs / 1000,
    };
  }

  function boundsNavigation(bounds: L.LatLngBounds) {
    const sw = map.project(bounds.getSouthWest());
    const ne = map.project(bounds.getNorthEast());
    return navigationAnimation(mapNavigationDurationMs, map.unproject(sw.add(ne).divideBy(2)));
  }

  // Start in the unit the routing config uses, until someone clicks the bar.
  const scaleBar = createScaleBar(distanceUnits === 'miles' ? 'imperial' : 'metric', {
    read: () => (resolveDistanceUnits() === 'miles' ? 'imperial' : 'metric'),
    write: (units) => { saveDistanceUnitPreference(units === 'imperial' ? 'miles' : 'kilometers'); },
    subscribe: (listener) => { onDistanceUnitsChange((units) => listener(units === 'miles' ? 'imperial' : 'metric')); },
  });
  map.getContainer().append(scaleBar.element);
  function updateScaleBar() {
    const { x, y } = map.getSize();
    if (!x || !y) return;
    const left = map.containerPointToLatLng([x / 2 - 50, y / 2]);
    const right = map.containerPointToLatLng([x / 2 + 50, y / 2]);
    scaleBar.update(map.distance(left, right) / 100);
  }
  // Only once the map settles, so the bar jumps to its new size instead of creeping while you zoom.
  map.on('moveend resize', updateScaleBar);
  map.whenReady(updateScaleBar);
  map.createPane('train-lines').style.zIndex = '350';
  map.createPane('selected-area-outline').style.zIndex = '220';
  map.createPane('indoor-rooms').style.zIndex = '225';
  map.createPane('indoor-names').style.zIndex = '235';
  map.createPane('basemap-labels').style.zIndex = '230';
  map.createPane('map-details').style.zIndex = '210';
  map.createPane('traffic-signals').style.zIndex = '228';
  // The measured line sits above the pins but never takes their clicks: its canvas covers the whole map, so without
  // this a click on a pin landed on the map and dropped a measure point or a pin there.
  const measurePath = map.createPane('measure-path');
  measurePath.style.zIndex = '640';
  measurePath.style.pointerEvents = 'none';
  map.createPane('measure-points').style.zIndex = '650';
  // The Layers menu: satellite pictures over the drawn map and under every name, and the travel time area.
  map.createPane('satellite').style.zIndex = '215';
  map.createPane('travel-time').style.zIndex = '218';
  let satellite: L.TileLayer | undefined;
  const travelArea = L.geoJSON(undefined, {
    pane: 'travel-time', interactive: false,
    style: () => ({ color: '#3367d6', weight: 1.6, dashArray: '2 3', fillColor: '#4f7ee8', fillOpacity: 0.16 }),
  }).addTo(map);
  const trains = L.geoJSON(undefined, {
    pane: 'train-lines',
    style: (feature) => ({
      color: lineColour(feature?.properties) ?? (feature?.properties.route_short_name === '201' ? '#ba2f50' : '#255b9f'),
      weight: 4, opacity: 0.9, interactive: false,
    }),
  });
  const searchArea = L.geoJSON(undefined, {
    interactive: false,
    style: () => ({ color: areaLabelHoverColor(theme), weight: searchAreaStrokeWidth, dashArray: '3.2 3.2', fillOpacity: searchAreaFillOpacity }),
  }).addTo(map);
  const indoorStyle: L.StyleFunction = (feature) => {
    const color = indoorColors(theme);
    const room = feature?.properties.kind === 'room';
    return { stroke: room, color: color.wall, weight: 1.15, fillColor: room ? color.room : color.hall, fillOpacity: 1 };
  };
  const indoorRooms = L.geoJSON(undefined, { pane: 'indoor-rooms', interactive: false, style: indoorStyle }).addTo(map);
  const indoorNames = L.layerGroup().addTo(map);
  let routeChoices: Journey[] = [];
  let selectRoute: ((journey: Journey) => void) | undefined;
  const routeBadges = L.layerGroup().addTo(map);
  let badges: RouteChoiceBadge[] = [];
  let badgeMarkers: L.Marker[] = [];
  const arrangeBadges = () => arrangeRouteBadges(badges, (point) => map.latLngToContainerPoint(latLng(point)),
    (index, point) => badgeMarkers[index].setLatLng(latLng(point)));
  map.on('moveend', arrangeBadges);
  const otherRoutes = L.geoJSON(undefined, {
    style: { color: '#78849d', weight: 6, opacity: 0.8 },
    onEachFeature(feature, layer) {
      layer.on('click', (event: L.LeafletMouseEvent) => {
        if (!selectRoute || document.documentElement.classList.contains('picking')) return;
        const journey = routeChoices[feature.properties.index];
        if (!journey) return;
        L.DomEvent.stopPropagation(event);
        selectRoute(journey);
      });
    },
  }).addTo(map);
  const outline = L.geoJSON(undefined, { style: { color: '#fff', weight: 8, interactive: false } }).addTo(map);
  const areaOutline = L.geoJSON(undefined, {
    pane: 'selected-area-outline', interactive: false,
    style: { color: areaOutlineColor, weight: areaOutlineWidth, dashArray: '3.5 3.5', fill: false },
  }).addTo(map);
  function clearSelectedArea() {
    areaOutline.clearLayers();
  }
  const route = L.geoJSON(undefined, {
    style: (feature) => ({ color: feature?.properties.color, weight: 5, interactive: false }),
  }).addTo(map);
  let basemap: L.GridLayer | undefined;
  let basemapLabels: (L.GridLayer & { labelers?: Labelers } & Pick<ReturnType<typeof leafletLayer>, 'clearLayout' | 'rerenderTiles'>) | undefined;
  let tileViews: Map<string, View> | undefined;
  const container = map.getContainer();
  let keyboardPanning = false;
  map.on('moveend', () => { keyboardPanning = false; });
  const removeKeyboardPan = enableKeyboardPan(container, (offset, duration, easeOut) => {
    const size = map.getSize();
    const northwest = map.latLngToContainerPoint(bounds.getNorthWest());
    const southeast = map.latLngToContainerPoint(bounds.getSouthEast());
    const limited = onlineBasemap?.wrap ? offset : boundedPan(offset, size.x, size.y, northwest, southeast);
    const distance = Math.hypot(...limited);
    if (distance < 1) return false;
    const target = map.containerPointToLatLng(size.divideBy(2).add(L.point(limited)));
    map.panTo(target, {
      animate: duration > 0, duration: duration * distance / Math.hypot(...offset) / 1000,
      easeLinearity: easeOut ? 0.5 : 1,
    });
    keyboardPanning = duration > 0;
    return true;
  }, () => { if (keyboardPanning) map.stop(); });
  map.once('unload', removeKeyboardPan);
  const labelsByDraw = new WeakMap<Label['draw'], BasemapLabel>();
  const areaHighlight = document.createElement('canvas');
  areaHighlight.className = 'area-label-highlight';
  areaHighlight.hidden = true;
  map.createPane('area-label-highlight').append(areaHighlight);
  const highlightContext = areaHighlight.getContext('2d');

  function labelViewport() {
    // Protomaps indexes the labels in world pixels at the integer tile zoom.
    const zoom = map.getZoom();
    const tileZoom = Math.round(zoom);
    const origin = map.getPixelOrigin().add(map.containerPointToLayerPoint([0, 0]));
    const scale = map.getZoomScale(tileZoom, zoom);
    return { tileZoom, labels: basemapLabels?.labelers?.getIndex(tileZoom), origin, scale };
  }
  function basemapLabelAt(point: L.Point) {
    const { tileZoom, labels, origin, scale } = labelViewport();
    if (!labels) return;
    const { x, y } = origin.add(point).multiplyBy(scale);
    for (const label of labels.searchBbox({ minX: x, minY: y, maxX: x, maxY: y }, Infinity)) {
      const place = labelsByDraw.get(label.draw);
      if (place) {
        const anchor = L.point(label.anchor.x, label.anchor.y);
        return { place, label, origin, scale, point: map.unproject(anchor, tileZoom) };
      }
    }
  }
  function labelPlace({ place, point }: NonNullable<ReturnType<typeof basemapLabelAt>>): Place {
    const { lng, lat } = point.wrap();
    return {
      id: (place.sourceLayer ?? 'places') + ':' + (place.id ?? [place.name, lng.toFixed(5), lat.toFixed(5)].join(':')),
      name: place.name, kind: place.kind, point: [lng, lat], source: 'map',
    };
  }
  let hoveredLabel: NonNullable<ReturnType<typeof basemapLabelAt>>['label'] | undefined;
  function highlightAreaLabel(match?: NonNullable<ReturnType<typeof basemapLabelAt>>) {
    container.classList.toggle('neighbourhood-hover', Boolean(match));
    if (hoveredLabel === match?.label) return;
    hoveredLabel = match?.label;
    const draw = match?.place.drawHighlight;
    areaHighlight.hidden = !draw;
    if (!match || !draw || !highlightContext) return;

    const { label, origin, scale } = match;
    const margin = 3;
    const left = Math.floor(Math.min(...label.bboxes.map(box => box.minX)) / scale) - margin;
    const top = Math.floor(Math.min(...label.bboxes.map(box => box.minY)) / scale) - margin;
    const width = Math.ceil(Math.max(...label.bboxes.map(box => box.maxX)) / scale) - left + margin;
    const height = Math.ceil(Math.max(...label.bboxes.map(box => box.maxY)) / scale) - top + margin;
    L.DomUtil.setPosition(areaHighlight, map.containerPointToLayerPoint(L.point(left, top).subtract(origin)));
    areaHighlight.style.width = width + 'px';
    areaHighlight.style.height = height + 'px';
    const density = Math.min(window.devicePixelRatio || 1, 2);
    areaHighlight.width = Math.ceil(width * density);
    areaHighlight.height = Math.ceil(height * density);
    highlightContext.scale(density, density);
    highlightContext.translate(label.anchor.x / scale - left, label.anchor.y / scale - top);
    highlightContext.scale(1 / scale, 1 / scale);
    draw(highlightContext);
  }
  let moving = false;
  let hasPlaceOverlay = false;
  const poi = poiOverlay(() => {
    const bounds = map.getBounds();
    const size = map.getSize();
    const { labels, origin, scale } = labelViewport();
    return {
      zoom: map.getZoom() - leafletZoomOffset,
      moving,
      canReusePanBuffer: true,
      labelsReady: !basemapLabels?.isLoading(),
      bounds: [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()],
      width: size.x,
      height: size.y,
      project: (point) => map.latLngToContainerPoint(latLng(point)),
      labelCollides: ({ left, top, right, bottom }) => labels?.bboxCollides({
        minX: (origin.x + left) * scale, minY: (origin.y + top) * scale,
        maxX: (origin.x + right) * scale, maxY: (origin.y + bottom) * scale,
      }, Infinity) ?? false,
      // Map labels are drawn into the tiles, under the page-element pins, so they can't make way for a pin's name.
      basemapYields: false,
      areaLabelIds: () => Array.from(labels?.searchBbox({
        minX: origin.x * scale, minY: origin.y * scale,
        maxX: (origin.x + size.x) * scale, maxY: (origin.y + size.y) * scale,
      }, Infinity) ?? []).flatMap((label) => {
        const match = labelsByDraw.get(label.draw);
        return match?.sourceLayer === 'pois' || match?.id == null ? [] : [`places:${match.id}`];
      }),
    };
  }, (point, button) => {
    L.DomEvent.disableClickPropagation(button);
    const icon = L.divIcon({
      className: 'place-marker', html: button,
      iconSize: [poiMarkerSize, poiMarkerHeight], iconAnchor: [poiMarkerSize / 2, poiMarkerHeight],
    });
    return L.marker(latLng(point), { icon, keyboard: false }).addTo(map);
  }, (marker, point) => marker.setLatLng(latLng(point)), (marker) => marker.remove(), click, hover, () => {
    hasPlaceOverlay = true;
    basemapLabels?.clearLayout();
    basemapLabels?.rerenderTiles();
  });
  map.on('movestart', () => {
    moving = true;
    highlightAreaLabel();
    hover.hide();
  });
  map.on('move', poi.schedulePan);
  map.on('moveend', () => {
    moving = false;
    poi.scheduleLayout();
  });
  const mark = (color: string) => L.circleMarker(center, {
    radius: 6, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1, interactive: false,
  });
  const marker = mark('#bd593b');
  const locationDot = document.createElement('span');
  locationDot.className = 'location-marker';
  locationDot.setAttribute('role', 'img');
  locationDot.setAttribute('aria-label', 'Your location');
  const locationMarker = L.marker(center, {
    icon: L.divIcon({ className: '', html: locationDot, iconSize: [14, 14] }),
    interactive: false, keyboard: false, zIndexOffset: 100001,
  });
  const start = mark('#285744');
  const finish = mark('#bd593b');
  const stopMarkers = L.layerGroup().addTo(map);
  const arrivalLayer = L.layerGroup().addTo(map);
  let arrivalState: ArrivalGuidance | undefined;
  function renderArrival() {
    arrivalLayer.clearLayers();
    if (!arrivalState) return;
    if (arrivalState.building) {
      L.polygon(arrivalState.building.map(latLng), {
        color: '#007687', weight: 2.5, fillColor: '#007687', fillOpacity: 0.16, interactive: false,
      }).addTo(arrivalLayer);
    }
    const { labels, origin, scale } = labelViewport();
    const parkedRects: { left: number; top: number; right: number; bottom: number }[] = [];
    for (const lot of arrivalState.parking) {
      if (lot.polygon) {
        L.polygon(lot.polygon.map(latLng), {
          color: '#245a8d', weight: 2, dashArray: '4 4', fillColor: '#245a8d', fillOpacity: 0.14, interactive: false,
        }).addTo(arrivalLayer);
      }
      const pt = map.latLngToContainerPoint(latLng(lot.point));
      const half = 12;
      const box = { left: pt.x - half, top: pt.y - half, right: pt.x + half, bottom: pt.y + half };
      const hitsBasemap = labels?.bboxCollides({
        minX: (origin.x + box.left) * scale, minY: (origin.y + box.top) * scale,
        maxX: (origin.x + box.right) * scale, maxY: (origin.y + box.bottom) * scale,
      }, Infinity) ?? false;
      const hitsOther = parkedRects.some((r) => box.left < r.right && box.right > r.left && box.top < r.bottom && box.bottom > r.top);
      if (hitsBasemap || hitsOther) continue;
      parkedRects.push(box);
      const badge = document.createElement('span');
      badge.className = 'arrival-parking-marker';
      badge.textContent = 'P';
      badge.setAttribute('aria-label', lot.name ? `Parking: ${lot.name}` : 'Public parking');
      L.marker(latLng(lot.point), {
        icon: L.divIcon({ className: '', html: badge, iconSize: [22, 22], iconAnchor: [11, 11] }),
        interactive: false, keyboard: false, zIndexOffset: 600,
      }).addTo(arrivalLayer);
    }
    for (const entrance of arrivalState.entrances) {
      const main = entrance.kind === 'main';
      const el = document.createElement('span');
      el.className = main ? 'arrival-entrance-marker arrival-entrance-main' : 'arrival-entrance-marker arrival-entrance-secondary';
      el.setAttribute('aria-label', entrance.label || (main ? 'Main entrance' : 'Entrance'));
      const size = main ? 22 : 13;
      L.marker(latLng(entrance.point), {
        icon: L.divIcon({ className: '', html: el, iconSize: [size, size], iconAnchor: [size / 2, size / 2] }),
        interactive: false, keyboard: false, zIndexOffset: main ? 950 : 900,
      }).addTo(arrivalLayer);
    }
  }
  map.on('moveend', renderArrival);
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

  // Parking and traffic lights: Leaflet draws only the ones near the view, since a city holds tens of thousands.
  type DetailFeature = { feature: Feature<Geometry, { detail: string }>; bounds: L.LatLngBounds };
  let mapDetails: DetailFeature[] = [];
  let mapDetailsKey: string | undefined;
  let mapDetailsRequest = 0;
  const detailRenderer = L.canvas({ pane: 'map-details', padding: 0.3 });
  const signalIcon = () => {
    const colors = mapDetailColors(theme);
    const { width, height } = trafficSignalSize;
    const lights = ['#ea4335', '#fbbc04', '#34a853'].map((color, index) =>
      `<circle cx="${width / 2}" cy="${4 + index * 3.5}" r="1.3" fill="${color}"/>`).join('');
    return L.divIcon({
      className: 'traffic-signal-marker', iconSize: [width, height],
      html: `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true">`
        + `<rect x="0.25" y="0.25" width="${width - 0.5}" height="${height - 0.5}" rx="${(width - 0.5) / 2}" fill="${colors.signalCase}"/>`
        + `<rect x="1.25" y="1.25" width="${width - 2.5}" height="${height - 2.5}" rx="${(width - 2.5) / 2}" fill="${colors.signalBody}"/>`
        + lights + '</svg>',
    });
  };
  const restroomIcon = () => {
    const canvas = document.createElement('canvas');
    const density = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = canvas.height = Math.round(restroomSize * density);
    const context = canvas.getContext('2d');
    if (context) {
      context.scale(density, density);
      drawRestroom(context, theme);
    }
    return L.icon({ iconUrl: canvas.toDataURL(), iconSize: [restroomSize, restroomSize], className: 'restroom-marker' });
  };
  const detailLayer = L.geoJSON(undefined, {
    pane: 'map-details', interactive: false,
    style: (feature) => {
      const colors = mapDetailColors(theme);
      const zoom = map.getZoom() - leafletZoomOffset;
      return feature?.properties.detail === 'parking_aisle'
        ? { renderer: detailRenderer, color: colors.aisle, weight: widthAt(roadWidth.service, zoom), lineCap: 'round', lineJoin: 'round', opacity: 1 }
        // Without a hatching pattern in Leaflet, a light see-through fill keeps buildings in the lot visible.
        : { renderer: detailRenderer, color: colors.parking, weight: widthAt(parkingEdgeStops, zoom), opacity: 1, fillColor: colors.parking, fillOpacity: 0.8 };
    },
    pointToLayer: (feature, point) => L.marker(point, {
      pane: 'traffic-signals', icon: feature.properties.detail === 'toilets' ? restroomIcon() : signalIcon(), interactive: false, keyboard: false,
    }),
  }).addTo(map);
  function detailBounds(geometry: Geometry) {
    const points: number[][] = geometry.type === 'Point' ? [geometry.coordinates]
      : geometry.type === 'LineString' ? geometry.coordinates
        : geometry.type === 'Polygon' ? geometry.coordinates[0]
          : geometry.type === 'MultiPolygon' ? geometry.coordinates.flatMap(([outer]) => outer) : [];
    return L.latLngBounds(points.map(latLng));
  }
  function updateMapDetails() {
    const zoom = map.getZoom() - leafletZoomOffset;
    if (zoom < mapDetailsFetchZoom) { detailLayer.clearLayers(); return; }
    const around = map.getBounds().pad(0.3);
    const request = ++mapDetailsRequest;
    void mapDetailsAround([around.getWest(), around.getSouth(), around.getEast(), around.getNorth()]).then(({ key, features }) => {
      if (key !== mapDetailsKey) {
        mapDetailsKey = key;
        mapDetails = features.map((feature) => ({ feature, bounds: detailBounds(feature.geometry) }));
      }
      return mapDetails;
    }).then((details) => {
      if (request !== mapDetailsRequest) return;
      const zoom = map.getZoom() - leafletZoomOffset;
      const view = map.getBounds().pad(0.3);
      const shown = details.filter(({ feature: { properties: { detail } }, bounds }) => view.intersects(bounds) && zoom >= (
        detail === 'traffic_signals' ? mapDetailZoom.trafficSignal : detail === 'toilets' ? mapDetailZoom.restroom
          : detail === 'parking_aisle' ? mapDetailZoom.parkingAisle : mapDetailZoom.parking));
      detailLayer.clearLayers().addData({ type: 'FeatureCollection', features: shown.map(({ feature }) => feature) } as FeatureCollection);
    });
  }
  map.on('moveend', updateMapDetails);

  let trainData: Promise<GeoJsonObject> | undefined;
  let trainsVisible = false;
  function setTheme(value: Theme) {
    theme = value;
    searchArea.resetStyle();
    highlightAreaLabel();
    const palette = mapPalette(value);
    const labels = canvasLabels(value, palette, labelsByDraw, neighbourhoods, (point, zoom) => {
      const { x, y } = map.project(latLng(point), zoom);
      return new MapboxPoint(x, y);
    }, (point, zoom) => {
      if (!hasPlaceOverlay || zoom - leafletZoomOffset < poiOverlayZoom) return false;
      const { lng, lat } = map.unproject(L.point(point.x, point.y), zoom).wrap();
      return coverageAt([lng, lat], 'search') !== undefined;
    });
    const paint = paintRules(palette);
    let casing: PaintRule | undefined;
    let roadRule: PaintRule | undefined;
    const roadRules: PaintRule[] = [];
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
      if (rule.dataLayer === 'landuse' && symbolizer instanceof PolygonSymbolizer) {
        if (symbolizer.fill.get(0) === palette.industrial) rule.minzoom = mapDetail.industrial + leafletZoomOffset;
        if (symbolizer.fill.get(0) === palette.pedestrian) rule.minzoom = mapDetail.pedestrianArea + leafletZoomOffset;
      }
      if (rule.dataLayer === 'buildings') {
        rule.minzoom = mapDetail.building + leafletZoomOffset;
        rule.filter = (zoom, { props }) => props.kind === 'building' ||
          (props.kind === 'building_part' && zoom >= mapDetail.buildingPart + leafletZoomOffset);
        rule.symbolizer = new PolygonSymbolizer({ fill: palette.buildings, stroke: palette.buildingEdge, width: 0.75, opacity: buildingOpacity });
      }
      if (rule.dataLayer === 'roads' && symbolizer instanceof LineSymbolizer && symbolizer.color.get(0) === palette.railway) {
        rule.minzoom = mapDetail.rail + leafletZoomOffset;
      }
      if (rule.dataLayer !== 'roads' || !(symbolizer instanceof LineSymbolizer) ||
        symbolizer.color.get(0) !== palette.major) continue;
      const filter = rule.filter;
      rule.filter = (zoom, feature) => {
        if (!filter?.(zoom, feature)) return false;
        const { kind, kind_detail: detail } = feature.props;
        if (kind === 'path' && (detail === 'corridor' || detail === 'pier')) return false;
        const band = localRoadBand(kind, detail, feature.props.name);
        return !band || zoom >= band.zoom + leafletZoomOffset;
      };
      const fillWidth = (zoom: number, feature?: TileFeature) => {
        const { kind, kind_detail: detail, is_link: link } = feature?.props ?? {};
        const mapZoom = zoom - leafletZoomOffset;
        if (kind === 'path') return footpathWidth(zoom);
        if (localRoadBand(kind, detail) === roadBands.access) return widthAt(roadWidth.service, mapZoom);
        if (link) return symbolizer.width.get(zoom, feature);
        if (kind === 'highway' || (kind === 'major_road' && drawsAsHighway(detail, mapZoom))) return widthAt(roadWidth.highway, mapZoom);
        if (kind === 'major_road') return widthAt(detail === 'primary' ? roadWidth.primary : roadWidth.major, mapZoom);
        if (kind === 'minor_road') return widthAt(roadWidth.local, mapZoom);
        return symbolizer.width.get(zoom, feature);
      };
      rule.symbolizer = new LineSymbolizer({
        // Round ends and bends let roads meet as one smooth shape, as on the WebGL map.
        lineCap: 'round',
        lineJoin: 'round',
        width: fillWidth,
        color: (zoom, feature) => {
          switch (feature?.props.kind) {
            case 'highway': return palette.highway;
            case 'major_road': return drawsAsHighway(feature?.props.kind_detail, zoom - leafletZoomOffset) ? palette.highway : palette.major;
            case 'minor_road': return feature?.props.kind_detail === 'service' ? palette.minor_service : palette.minor_b;
            case 'path': return palette.footpath;
            default: return palette.other;
          }
        },
      });
      // A grey edge under every street, as on the WebGL map, so white main roads and light local streets stand
      // out from the land. One edge rule under all road fills lets crossings merge into one shape.
      casing = {
        dataLayer: 'roads',
        filter: (zoom, feature) => {
          // Every road rule, not only the last one found (highways), so main roads get their edge too.
          if (!roadRules.some((road) => road.filter?.(zoom, feature))) return false;
          const { kind, kind_detail: detail } = feature.props;
          if (kind === 'highway' || kind === 'major_road') return true;
          return kind === 'minor_road' && detail !== 'service' && zoom - leafletZoomOffset >= 12.5;
        },
        symbolizer: new LineSymbolizer({
          lineCap: 'round',
          lineJoin: 'round',
          width: (zoom, feature) => fillWidth(zoom, feature) + 2,
          color: (zoom, feature) => {
            const { kind, kind_detail: detail, is_link: link } = feature?.props ?? {};
            if (link) return palette.link_casing;
            if (kind === 'highway' || (kind === 'major_road' && drawsAsHighway(detail, zoom - leafletZoomOffset))) return palette.highway_casing_late;
            return kind === 'major_road' ? palette.major_casing_late : palette.minor_casing;
          },
        }),
      };
      roadRule = rule;
      roadRules.push(rule);
    }
    // Under the first road fill, so the edge sits below every road it outlines.
    if (casing && roadRule) paint.splice(paint.indexOf(roadRules[0]), 0, casing);
    if (casing && roadRule && mainRoadsArchive) {
      // Zoomed out, highways and main roads come from the main roads archive, as on the WebGL map: the basemap's
      // zoomed-out tiles keep only motorways. Tiles draw at whole zooms, so the handover is at a whole zoom too.
      const overview = (zoom: number) => zoom - leafletZoomOffset < overviewHighwayZoom;
      const mainRoad = (feature: TileFeature) => feature.props.kind === 'highway' || feature.props.kind === 'major_road';
      for (const rule of [casing, ...roadRules]) {
        const { filter } = rule;
        rule.filter = (zoom, feature) => !(overview(zoom) && mainRoad(feature)) && (filter?.(zoom, feature) ?? true);
      }
      const fromArchive = (rule: PaintRule): PaintRule => ({
        dataLayer: 'roads', dataSource: mainRoadsSource, symbolizer: rule.symbolizer,
        filter: (zoom, feature) => overview(zoom) && mainRoad(feature),
      });
      paint.splice(paint.indexOf(roadRule) + 1, 0, fromArchive(roadRule));
      paint.splice(paint.indexOf(casing) + 1, 0, fromArchive(casing));
    }
    container.style.backgroundColor = palette.background;
    indoorRooms.setStyle(indoorStyle);
    basemap?.remove();
    basemapLabels?.remove();
    const tileOptions = {
      sources: {
        '': { url: archive, maxDataZoom: header.maxZoom },
        ...(mainRoadsArchive ? { [mainRoadsSource]: { url: mainRoadsArchive, maxDataZoom: mainRoadsMaxZoom } } : {}),
      },
      bounds: onlineBasemap?.wrap ? undefined : bounds, noWrap: !onlineBasemap?.wrap,
      maxZoom: 20,
      devicePixelRatio: Math.min(window.devicePixelRatio || 1, 2),
    };
    const geometry = leafletLayer({ ...tileOptions, paintRules: paint, backgroundColor: palette.background });
    const text = leafletLayer({ ...tileOptions, pane: 'basemap-labels', labelRules: labels });
    // Decoded vector geometry is independent of the paint and label palettes.
    if (!tileViews) {
      tileViews = geometry.views;
      if (onlineBasemap?.wrap) geometry.views.set('', sparseView(archive, header.maxZoom));
    }
    geometry.views = text.views = tileViews;
    if (!(geometry instanceof L.GridLayer) || !(text instanceof L.GridLayer)) throw new Error('The 2D tile layers did not initialize.');
    for (const layer of [geometry, text]) {
      const tileSize = layer.getTileSize();
      layer.on('tileload', ({ tile }: L.TileEvent) => {
        // Overlap rendered canvases by one pixel to cover fractional zoom seams.
        tile.style.width = `${tileSize.x + 1}px`;
        tile.style.height = `${tileSize.y + 1}px`;
      });
    }
    basemap = geometry.addTo(map);
    text.on('load', () => {
      if (!moving) poi.scheduleLayout();
    }).once('load', () => showMapStatus('')).addTo(map);
    basemapLabels = text;
    poi.scheduleLayout();
    updateMapDetails();
  }
  map.on('mousemove', ({ containerPoint }: L.LeafletMouseEvent) => {
    const match = moving ? undefined : basemapLabelAt(containerPoint);
    highlightAreaLabel(match);
    if (match?.place.kind === 'locality') {
      const { x, y } = map.latLngToContainerPoint(match.point);
      const { left, top } = container.getBoundingClientRect();
      hover.locality({ place: labelPlace(match), anchor: new DOMRect(left + x, top + y - 9, 0, 18) });
    } else hover.locality();
  });
  map.on('mouseout', () => {
    highlightAreaLabel();
    hover.locality();
  });
  map.on('click', ({ latlng, containerPoint }: L.LeafletMouseEvent) => {
    const { lng, lat } = latlng.wrap();
    const coordinate: Point = [lng, lat];
    const match = basemapLabelAt(containerPoint);
    click(coordinate, match && labelPlace(match));
  });
  setTheme(theme);

  const measureArea = L.polygon([], { pane: 'measure-path', color: '#245a8d', weight: 0, fillColor: '#245a8d', fillOpacity: 0.16, interactive: false }).addTo(map);
  const measureLine = L.layerGroup([
    L.polyline([], { pane: 'measure-path', color: '#ffffff', weight: 5, opacity: 0.9, interactive: false }),
    L.polyline([], { pane: 'measure-path', color: '#1f1f1f', weight: 2.5, interactive: false }),
  ]).addTo(map);
  let measureMarkers: L.Marker[] = [];
  let measureMarkerState = '';
  let measureLabelMarker: L.Marker | undefined;
  let measureEdit: MeasureEdit | undefined;

  function centerOn(point: Point) {
    const currentZoom = map.getZoom();
    const zoom = Math.max(currentZoom, locationZoom + leafletZoomOffset);
    const target = map.unproject(map.project(latLng(point), zoom).subtract(L.point(mapOffset())), zoom);
    const size = map.getSize();
    const distance = map.latLngToContainerPoint(latLng(point)).distanceTo(size.divideBy(2));
    // From far away, go straight there, as if the map had opened there, rather than rushing across the map.
    if (tooFarToAnimate(distance, Math.max(size.x, size.y), zoom - currentZoom)) map.setView(target, zoom, { animate: false });
    else if (zoom === currentZoom) map.panTo(target, navigationAnimation(mapPanDurationMs));
    else map.flyTo(target, zoom, navigationAnimation());
  }

  return {
    setMapLayers(state) {
      const source = layerSources.satellite;
      const on = state.type === 'satellite' && !!source;
      if (on && !satellite) {
        satellite = L.tileLayer(source.tiles, {
          pane: 'satellite', maxNativeZoom: source.maxzoom, maxZoom: 20,
          attribution: source.credit, noWrap: !onlineBasemap?.wrap,
        }).addTo(map);
      } else if (!on && satellite) {
        satellite.remove();
        satellite = undefined;
      }
      // Only satellite can hide its names, as on Google Maps. The 2D map can't draw terrain, transit or the other details.
      map.getPane('basemap-labels')!.style.display = on && !state.labels ? 'none' : '';
    },
    setTravelTime(area) {
      travelArea.clearLayers();
      if (area) travelArea.addData(area);
    },
    center(): Point {
      const point = map.getCenter();
      return [point.lng, point.lat];
    },
    browseViewport() {
      const size = map.getSize();
      const padding = mapPadding();
      const point = map.containerPointToLatLng(size.divideBy(2).add(L.point(mapOffset(padding))));
      const sw = map.containerPointToLatLng([padding.left, size.y - padding.bottom]);
      const ne = map.containerPointToLatLng([size.x - padding.right, padding.top]);
      const mapSw = map.containerPointToLatLng([0, size.y]);
      const mapNe = map.containerPointToLatLng([size.x, 0]);
      return {
        center: [point.lng, point.lat], zoom: map.getZoom() - leafletZoomOffset, bounds: [[sw.lng, sw.lat], [ne.lng, ne.lat]],
        mapBounds: [[mapSw.lng, mapSw.lat], [mapNe.lng, mapNe.lat]],
      };
    },
    fitPoints(points, onSettled) {
      if (!points.length) { onSettled(); return; }
      const padding = mapPadding();
      const bounds = L.latLngBounds(points.map(latLng));
      const options = {
        paddingTopLeft: [padding.left, padding.top], paddingBottomRight: [padding.right, padding.bottom],
        maxZoom: browseMaxZoom + leafletZoomOffset,
        ...boundsNavigation(bounds),
      } satisfies L.FitBoundsOptions;
      if (options.animate && L.Browser.any3d) {
        // An interrupted pan can emit moveend before the new flight starts.
        map.once('movestart', () => map.once('moveend', onSettled));
        map.flyToBounds(bounds, options);
      } else {
        map.fitBounds(bounds, { ...options, animate: false });
        onSettled();
      }
    },
    zoomIn() { map.zoomIn(); },
    zoomOut() { map.zoomOut(); },
    reset() { map.setView(center, defaultZoom); },
    keepInView(point) {
      const size = map.getSize();
      const padding = mapPadding();
      const { x, y } = map.latLngToContainerPoint(latLng(point));
      // Room for the pin standing above the place, and a little to spare at the sides.
      if (x >= padding.left + inViewMargin && x <= size.x - padding.right - inViewMargin &&
        y >= padding.top + poiMarkerHeight + inViewMargin && y <= size.y - padding.bottom - inViewMargin) return;
      const zoom = map.getZoom();
      const target = map.unproject(map.project(latLng(point), zoom).subtract(L.point(mapOffset())), zoom);
      map.panTo(target, navigationAnimation(mapPanDurationMs));
    },
    jumpTo(targetCenter, targetZoom) { map.setView(latLng(targetCenter), targetZoom + leafletZoomOffset, { animate: false }); },
    whenReady(callback) { map.whenReady(callback); },
    onMoveEnd(callback) { map.on('moveend', callback); },
    setTheme,
    showStopNames: poi.setStopNames,
    showTrains(visible) {
      trainsVisible = visible;
      if (!visible) { trains.remove(); return; }
      trainData ??= (loadRailLines() as Promise<GeoJsonObject>).catch((error) => {
        trainData = undefined;
        throw error;
      });
      void trainData.then((data) => {
        if (trainsVisible) trains.clearLayers().addData(data).addTo(map);
      }).catch(() => {
        if (trainsVisible) showMapStatus('Light rail lines are unavailable.');
      });
    },
    setVehicles(data) { vehicles.clearLayers().addData(data); },
    setResultPins: poi.setResults,
    pinAnchor: poi.pinAnchor,
    setSavedPins: poi.setSaved,
    setSearchArea(area) {
      searchArea.clearLayers();
      if (area) searchArea.addData(area);
    },
    setIndoor(plan) {
      indoorRooms.clearLayers();
      indoorNames.clearLayers();
      if (plan) {
        indoorRooms.addData(plan.spaces);
        for (const { geometry: { coordinates: [lon, lat] }, properties: { name } } of plan.labels.features) {
          const label = document.createElement('span');
          label.textContent = name;
          const icon = L.divIcon({ className: 'indoor-map-label', html: label, iconSize: [0, 0] });
          L.marker([lat, lon], { pane: 'indoor-names', icon, interactive: false, keyboard: false }).addTo(indoorNames);
        }
      }
      poi.setIndoorRooms(plan?.placeIds);
    },
    setLocation(point) {
      if (point) locationMarker.setLatLng(latLng(point)).addTo(map);
      else locationMarker.remove();
    },
    centerOn,
    pointAt(x, y) {
      const { lng, lat } = map.containerPointToLatLng([x, y]).wrap();
      return [lng, lat];
    },
    placeAt(x, y) {
      const match = basemapLabelAt(L.point(x, y));
      return match && labelPlace(match);
    },
    setMeasure(points, edit, options) {
      measureEdit = edit;
      const closed = Boolean(options?.closed && points.length >= 3);
      const ring = closed ? [...points, points[0]] : points;
      const path = ring.length > 1 ? ring.map(latLng) : [];
      measureArea.setLatLngs(closed ? points.map(latLng) : []);
      measureLine.eachLayer((line) => (line as L.Polyline).setLatLngs(path));
      const state = `${points.length}:${closed}`;
      if (measureMarkerState !== state) {
        measureMarkerState = state;
        measureMarkers.forEach((marker) => marker.remove());
        measureMarkers = points.map((point, index) => {
          const element = measurePointElement(index, points.length, () => measureEdit?.remove(index), {
            closed,
            close: () => measureEdit?.close?.(),
          });
          const marker = L.marker(latLng(point), {
            pane: 'measure-points', draggable: true, keyboard: false,
            icon: L.divIcon({ className: '', html: element, iconSize: [12, 12] }),
          }).addTo(map);
          marker.on('dragstart', () => { element.dataset.dragged = 'true'; });
          marker.on('dragend', () => setTimeout(() => delete element.dataset.dragged));
          marker.on('drag', () => {
            const { lng, lat } = marker.getLatLng().wrap();
            measureEdit?.move(index, [lng, lat]);
          });
          return marker;
        });
      } else points.forEach((point, index) => measureMarkers[index].setLatLng(latLng(point)));
      const label = options?.label;
      if (label && points.length > 1) {
        const anchor = latLng(points[points.length - 1]);
        const icon = L.divIcon({ className: '', html: measureLabelElement(label), iconSize: [0, 0] });
        if (measureLabelMarker) measureLabelMarker.setLatLng(anchor).setIcon(icon);
        else measureLabelMarker = L.marker(anchor, { pane: 'measure-points', interactive: false, keyboard: false, icon }).addTo(map);
      } else if (measureLabelMarker) {
        measureLabelMarker.remove();
        measureLabelMarker = undefined;
      }
    },
    snapshot() {
      // The 2D map is many tile canvases: paint them, pane by pane, into one picture.
      const box = container.getBoundingClientRect();
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const picture = document.createElement('canvas');
      picture.width = Math.round(box.width * ratio);
      picture.height = Math.round(box.height * ratio);
      const context = picture.getContext('2d');
      if (!context) return Promise.resolve(undefined);
      context.fillStyle = getComputedStyle(container).backgroundColor;
      context.fillRect(0, 0, picture.width, picture.height);
      const depth = (canvas: Element) => Number(getComputedStyle(canvas.closest('.leaflet-pane') ?? canvas).zIndex) || 0;
      const layers = [...container.querySelectorAll('canvas')].map((canvas) => ({ canvas, depth: depth(canvas) }))
        .sort((a, b) => a.depth - b.depth);
      try {
        for (const { canvas } of layers) {
          const rect = canvas.getBoundingClientRect();
          if (!rect.width || !rect.height) continue;
          context.drawImage(canvas, (rect.left - box.left) * ratio, (rect.top - box.top) * ratio, rect.width * ratio, rect.height * ratio);
        }
        return Promise.resolve(picture.toDataURL('image/png'));
      } catch {
        return Promise.resolve(undefined);
      }
    },
    mark(point, fly = true, place) {
      clearSelectedArea();
      const location = latLng(point);
      marker.remove();
      poi.select(place);
      if (!place) marker.setLatLng(location).addTo(map);
      if (fly) centerOn(point);
    },
    showArea(area, fly = true) {
      marker.remove();
      poi.select();
      clearSelectedArea();
      areaOutline.addData(area);
      if (!fly) return;
      const [sw, ne] = areaBounds(area);
      const padding = mapPadding(22);
      const bounds = L.latLngBounds(latLng(sw), latLng(ne));
      map.flyToBounds(bounds, {
        maxZoom: 15 + leafletZoomOffset,
        paddingTopLeft: [padding.left, padding.top], paddingBottomRight: [padding.right, padding.bottom],
        ...boundsNavigation(bounds),
      });
    },
    // The map's own label for a selected city or neighbourhood stays as it is, as in Google Maps. Here map labels
    // are drawn into the tiles and pin names never cover them, so there is nothing to keep on top.
    selectTitle() {},
    clearMark() {
      clearSelectedArea();
      marker.remove();
      poi.select();
    },
    setRoute(journey, choices = [], select) {
      const fit = choices !== routeChoices;
      routeChoices = choices;
      selectRoute = select;
      const data = routeLines(journey);
      otherRoutes.clearLayers().addData(otherRouteLines(choices, journey));
      outline.clearLayers().addData(data);
      route.clearLayers().addData(data);
      start.remove();
      finish.remove();
      stopMarkers.clearLayers();
      badges = routeChoiceBadges(choices, journey, select);
      badgeMarkers = [];
      const focused = document.activeElement?.closest('.route-choice-badge')?.getAttribute('aria-label');
      routeBadges.clearLayers();
      for (const { points, button } of badges) {
        const icon = L.divIcon({ className: 'route-choice-leaflet-icon', html: button, iconSize: [0, 0] });
        badgeMarkers.push(L.marker(latLng(points[0]), { icon, keyboard: false }).addTo(routeBadges));
        if (focused === button.getAttribute('aria-label')) button.focus({ preventScroll: true });
      }
      arrangeBadges();
      if (!data.features.length) return;
      clearSelectedArea();
      marker.remove();
      poi.select();
      start.setLatLng(latLng(data.features[0].geometry.coordinates[0])).addTo(map);
      finish.setLatLng(latLng(data.features.at(-1)!.geometry.coordinates.at(-1)!)).addTo(map);
      const routeBounds = route.getBounds();
      const otherBounds = otherRoutes.getBounds();
      if (otherBounds.isValid()) routeBounds.extend(otherBounds);
      for (const stop of journey?.stops ?? []) {
        const point = latLng(stop.point);
        routeBounds.extend(point);
        const icon = L.divIcon({ className: '', html: routeStopMarker(stop), iconSize: [23, 23] });
        L.marker(point, { icon, interactive: false, keyboard: false }).addTo(stopMarkers);
      }
      const padding = mapPadding();
      if (fit) map.fitBounds(routeBounds, {
        paddingTopLeft: [padding.left, padding.top],
        paddingBottomRight: [padding.right, padding.bottom], maxZoom: 17,
      });
    },
    setNavigation(next) {
      if (!next) {
        navigationMarker?.remove();
        navigationMarker = undefined;
        return;
      }
      if (!navigationMarker) {
        const puck = navigationPuck();
        navigationMarker = L.marker(latLng(next.point), {
          icon: L.divIcon({ className: 'nav-puck-leaflet', html: puck, iconSize: [32, 32] }),
          interactive: false, keyboard: false, zIndexOffset: 1000,
        }).addTo(map);
      }
      navigationMarker.setLatLng(latLng(next.point));
      navigationMarker.getElement()?.querySelector<HTMLElement>('.nav-puck')?.style.setProperty('rotate', next.bearing + 'deg');
      if (next.follow) map.setView(latLng(next.point), Math.max(map.getZoom(), 16 + leafletZoomOffset), { animate: true });
    },
    setArrival(guidance) {
      arrivalState = guidance;
      renderArrival();
    },
  };
}
