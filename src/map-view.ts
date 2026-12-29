import { drawVehicle, vehicleImage, vehicleLargest, vehicleMinZoom, vehicleSizes } from './vehicle-icons';
import { parkingLayerId } from './parking-start';
import { transitLinesMinZoom } from './map-overlay-style';
import 'maplibre-gl/dist/maplibre-gl.css';
import ScreenPoint from '@mapbox/point-geometry';
import { LngLat, LngLatBounds, Map, Marker } from 'maplibre-gl';
import { createScaleBar } from './map-scale';
import { onDistanceUnitsChange, resolveDistanceUnits, saveDistanceUnitPreference } from './distance-units';
import { distanceUnits } from './map-measure';
import type { ExpressionSpecification, FeatureIdentifier, GeoJSONSource, LngLatLike, MapGeoJSONFeature } from 'maplibre-gl';
import type { FeatureCollection, Point as GeoJSONPoint, MultiPolygon, Polygon } from 'geojson';
import region from '../config/region.json';
import { areaLabelHoverColor, filterKinds, mainRoadsSource, mapLanguage, mapStyle, neighbourhoodFilter } from './map-style';
import { sideStreetsSource } from './side-streets';
import { featureName } from './language';
import { asset, basemapArchive, mapBounds, mapMinZoom, onlineBasemap, showMapStatus } from './region';
import { railLineColor, railLinesOnce } from './rail-lines';
import { boundedPan, enableKeyboardPan } from './keyboard-pan';
import type { Theme } from './map-style';
import {
  arrangeRouteBadges, browseMaxZoom, inViewMargin, isLongMapPan, mapNavigationDurationMs, mapOffset, mapPadding, mapPanDurationMs,
  navigationPuck, otherRouteLines, routeChoiceBadges, routeLines, routeStopMarker, searchAreaFillOpacity, searchAreaStrokeWidth,
} from './map-renderer';
import { poiMarkerHeight, poiOverlayZoom } from './pin-placement';
import type { Journey } from './motis';
import type { MapClick, MapPlaceHover, MapView, MeasureEdit, RouteChoiceBadge, Vehicles } from './map-renderer';
import { measureLabelElement, measurePointElement } from './map-renderer';
import type { Place, Point } from './places';
import { areaBounds, areaOutlineColor, areaOutlineWidth, centredNeighbourhoods, neighbourhoodKinds } from './areas';
import type { MapArea } from './areas';
import { ensurePmtilesProtocol } from './pmtiles-protocol';
import { arrivalGeoJson } from './arrival';
import type { ArrivalGuidance } from './arrival';
import { indoorColors } from './indoor';
import type { IndoorPlan } from './indoor';
import { mapDetail } from './map-detail';
import { groundAreaImages, spotSignLayer } from './ground-areas';
import { mapDetailImages, mapDetailsAround, mapDetailsFetchZoom, mapDetailsSource } from './map-details';
import { attachMicroDetails } from './micro-details';
import { streetMarkingsAround, streetMarkingsFetchZoom, streetMarkingsSource } from './street-markings';
import { mapPinLayer } from './map-pin-layer';
import { tilePoiImages } from './poi-symbols';
import { locationZoom, tooFarToAnimate } from './start-view';
import type { StartView } from './start-view';
import { createMapOverlays } from './map-overlays';
import { serveStreetTiles, streetTilesSource } from './street-tiles';
import { serverPlacesArea } from './server-area';

const center: Point = onlineBasemap?.center ?? [region.center[0], region.center[1]];
const [west, south, east, north] = mapBounds;
const archiveBounds = new LngLatBounds([west, south], [east, north]);
const routeId = 'active-route';
const arrivalAreasId = 'arrival-areas';
const arrivalPointsId = 'arrival-points';
const areaId = 'selected-area-outline';
const searchAreaId = 'nearby-search-area';
const indoorRoomsId = 'indoor-rooms';
const indoorNamesId = 'indoor-names';
const indoorFacilitiesId = 'indoor-facilities';
const measureId = 'measure-path';
const emptyArea = { type: 'FeatureCollection' as const, features: [] };
const neighbourhoodLayer = 'places_subplace';
const centredNeighbourhoodLayer = 'neighbourhood-centres';
// Every place name on the map can be clicked: neighbourhoods, cities, provinces, states and countries.
const areaLabelLayers = [centredNeighbourhoodLayer, neighbourhoodLayer, 'places_locality', 'places_region', 'places_country'];
const selectedLabelSuffix = '-selected';
const noLabel: ExpressionSpecification = ['==', ['id'], -1];
const tilePoiLayer = 'pois';
const uncoveredPoiLayer = 'pois-outside-catalog';
const poiLayers = [tilePoiLayer, uncoveredPoiLayer];
const catalogArea: Polygon = {
  type: 'Polygon',
  coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]],
};

export function createMap(theme: Theme, click: MapClick, hover: MapPlaceHover, startView?: StartView): MapView {
  let navigationMarker: Marker | undefined;
  ensurePmtilesProtocol();
  serveStreetTiles();
  const map = new Map({
    container: 'map',
    style: mapStyle(theme),
    center: startView?.center ?? center,
    zoom: startView?.zoom ?? onlineBasemap?.zoom ?? 12.4,
    minZoom: onlineBasemap?.minZoom ?? mapMinZoom,
    maxZoom: 19,
    maxBounds: onlineBasemap?.wrap ? undefined : archiveBounds,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
    renderWorldCopies: onlineBasemap?.wrap ?? false,
    // Phones with 3x screens draw over twice the pixels of 2x for no visible gain at map scale.
    pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
    // No cross-fade: while one ran, a zoom drew the names it was dropping over the ones it was adding.
    fadeDuration: 0,
    // The style is built in code and checked by tests, so skip validating it again on every load and theme switch.
    validateStyle: false,
    // Local PMTiles archives never expire; don't re-request tiles that are already cached.
    refreshExpiredTiles: false,
  });
  const canvas = map.getCanvas();
  let keyboardPanning = false;
  map.on('moveend', () => { keyboardPanning = false; });
  const removeKeyboardPan = enableKeyboardPan(canvas, (offset, duration, easeOut) => {
    const limited = onlineBasemap?.wrap || map.getBearing() || map.getPitch() ? offset : boundedPan(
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
  const locationDot = document.createElement('div');
  locationDot.className = 'location-marker';
  locationDot.setAttribute('role', 'img');
  locationDot.setAttribute('aria-label', 'Your location');
  const locationMarker = new Marker({ element: locationDot });
  /** The "Where I parked" pin, and what a tap on it does. */
  let parked: { point: Point; tap: () => boolean } | undefined;
  const start = new Marker({ color: '#285744', scale: 0.7 });
  const finish = new Marker({ color: '#bd593b', scale: 0.7 });
  let stopMarkers: Marker[] = [];
  let routeBadges: (RouteChoiceBadge & { marker: Marker })[] = [];
  const arrangeBadges = () => arrangeRouteBadges(routeBadges, (point) => map.project(point), (index, point) => routeBadges[index].marker.setLngLat(point));
  map.on('moveend', arrangeBadges);
  let routeData = routeLines();
  let otherRoutes = otherRouteLines([]);
  let routeChoices: Journey[] = [];
  let selectRoute: ((journey: Journey) => void) | undefined;
  let area: MapArea | undefined;
  let selectedLabel: number | undefined;
  let selectedLabelLayers: { id: string; source: string; kinds: string[] }[] = [];
  let searchArea: Polygon | undefined;
  let arrivalState: ArrivalGuidance | undefined;
  let indoor: IndoorPlan | undefined;
  let vehicles: Vehicles = { type: 'FeatureCollection', features: [] };
  let selectedVehicle: Vehicles = { type: 'FeatureCollection', features: [] };
  let vehicleHandlers: Parameters<NonNullable<MapView['onVehicle']>>[0] | undefined;
  let showTrains = false;
  let stopNames = false;
  // Where Wayline draws its own pins, once it has places: all of the map, or only this area.
  let pinArea: Polygon | MultiPolygon | 'everywhere' | undefined;
  let poiImages: ReturnType<typeof tilePoiImages> | undefined;
  let basemapLabels: Set<string> = new Set();
  let hoveredAreaLabel: FeatureIdentifier | undefined;
  let neighbourhoods: FeatureCollection<GeoJSONPoint, { name: string; kind: string }> = emptyArea;
  let measurePoints: Point[] = [];
  let measureClosed = false;
  let measureMarkers: Marker[] = [];
  let measureMarkerState = '';
  let measureLabelMarker: Marker | undefined;
  let measureEdit: MeasureEdit | undefined;
  const measurePath = (): FeatureCollection => {
    const features: FeatureCollection['features'] = [];
    if (measureClosed && measurePoints.length >= 3) {
      const ring = [...measurePoints, measurePoints[0]];
      features.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } });
      features.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: ring } });
    } else if (measurePoints.length > 1) {
      features.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: measurePoints } });
    }
    return { type: 'FeatureCollection', features };
  };

  function highlightAreaLabel(feature?: MapGeoJSONFeature) {
    const next = feature?.id === undefined ? undefined : {
      id: feature.id, source: feature.source, sourceLayer: feature.sourceLayer,
    };
    if (hoveredAreaLabel?.id === next?.id && hoveredAreaLabel?.source === next?.source) return;
    if (hoveredAreaLabel) map.removeFeatureState(hoveredAreaLabel, 'hover');
    hoveredAreaLabel = next;
    if (next) map.setFeatureState(next, { hover: true });
  }

  function featurePlace(feature?: MapGeoJSONFeature): Place | undefined {
    const label = featureName(feature?.properties, mapLanguage);
    if (feature?.geometry.type !== 'Point' || typeof label !== 'string') return;
    const [lon, lat] = feature.geometry.coordinates;
    return {
      id: `${feature.sourceLayer === 'pois' ? 'pois' : 'places'}:${feature.id ?? [label, lon.toFixed(5), lat.toFixed(5)].join(':')}`,
      name: label, point: [lon, lat], kind: String(feature.properties.kind || 'place'), source: 'map',
    };
  }

  function updateNeighbourhoodLabels() {
    const source = map.getSource(centredNeighbourhoodLayer) as GeoJSONSource | undefined;
    if (!source || !neighbourhoods.features.length) return;
    source.setData(neighbourhoods);
    map.setFilter(neighbourhoodLayer, ['all', neighbourhoodFilter,
      ['!', ['in', ['id'], ['literal', neighbourhoods.features.map(({ id }) => id!)]]]]);
    updateSelectedLabel();
  }

  void centredNeighbourhoods().then((labels) => {
    neighbourhoods = {
      type: 'FeatureCollection',
      features: [...labels].map(([id, { point, name, kind }]) => ({
        type: 'Feature', id, geometry: { type: 'Point', coordinates: point }, properties: { name, kind },
      })),
    };
    updateNeighbourhoodLabels();
  });

  // The map's own stop names, shown outside Wayline's place list, follow the same Bus stop names switch.
  let placeNames: unknown;
  function updateStopNames() {
    if (placeNames === undefined) return;
    const field = (stopNames ? placeNames : ['case', ['==', ['get', 'kind'], 'bus_stop'], '', placeNames]) as ExpressionSpecification;
    for (const layer of poiLayers) {
      if (map.getLayer(layer)) map.setLayoutProperty(layer, 'text-field', field);
    }
  }
  function updateBasemapPois() {
    if (!pinArea || map.getLayer(uncoveredPoiLayer)) return;
    const original = map.getStyle().layers.find((layer) => layer.id === tilePoiLayer);
    // Once done, the basemap's own pins stop at the zoom where Wayline's take over.
    if (original?.type !== 'symbol' || original.maxzoom === poiOverlayZoom) return;
    // Past the area Wayline has places for, the basemap's pins carry on.
    if (pinArea !== 'everywhere') {
      const outside: ExpressionSpecification = ['!', ['within', pinArea]];
      map.addLayer({
        ...original,
        id: uncoveredPoiLayer,
        minzoom: Math.max(original.minzoom ?? 0, poiOverlayZoom),
        filter: original.filter ? ['all', original.filter as ExpressionSpecification, outside] : outside,
      }, tilePoiLayer);
      basemapLabels.add(uncoveredPoiLayer);
    }
    map.setLayerZoomRange(tilePoiLayer, original.minzoom ?? 0, poiOverlayZoom);
  }
  function setArea(next?: MapArea) {
    if (area === next) return;
    area = next;
    (map.getSource(areaId) as GeoJSONSource | undefined)?.setData(area ?? emptyArea);
  }
  const poi = mapPinLayer(map, () => {
    const bounds = map.getBounds();
    const canvas = map.getCanvas();
    const moving = map.isMoving();
    const placement = map.style?.placement;
    return {
      zoom: map.getZoom(),
      moving,
      canReusePanBuffer: !map.getPitch() && !map.getBearing(),
      labelsReady: !moving && map.isStyleLoaded() === true && map.areTilesLoaded(),
      bounds: [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()],
      width: canvas.clientWidth,
      height: canvas.clientHeight,
      project: (point) => map.project(point),
      labelCollides: ({ left, top, right, bottom }) => {
        if (!basemapLabels.size) return false;
        // MapLibre 6 uses these same screen-space hits for symbol queries. Only
        // the layer IDs matter here, so avoid decoding features and evaluating paint.
        if (placement?.collisionIndex?.queryRenderedSymbols && placement.retainedQueryData) {
          const corner = new ScreenPoint(left, top);
          const hits = placement.collisionIndex.queryRenderedSymbols([corner, new ScreenPoint(right, top),
            new ScreenPoint(right, bottom), new ScreenPoint(left, bottom), corner]);
          let unknownBucket = false;
          for (const bucket in hits) {
            const data = placement.retainedQueryData[bucket];
            const layers = data?.featureIndex?.bucketLayerIDs?.[data.bucketIndex];
            if (!layers) unknownBucket = true;
            else if (layers.some((id) => basemapLabels.has(id))) return true;
          }
          if (!unknownBucket) return false;
        }
        return map.queryRenderedFeatures([[left, top], [right, bottom]], { layers: basemapLabels }).length > 0;
      },
      areaLabelIds: () => {
        const layers = shownAreaLabelLayers();
        return layers.length ? map.queryRenderedFeatures({ layers }).flatMap(({ id }) =>
          id == null ? [] : [`places:${id}`]) : [];
      },
    };
  }, click, hover, (fromServer) => {
    void (fromServer ? serverPlacesArea() : Promise.resolve(undefined)).then((served) => {
      pinArea = !fromServer ? catalogArea : served ? { type: 'MultiPolygon', coordinates: served } : 'everywhere';
      if (map.getLayer(tilePoiLayer)) updateBasemapPois();
    });
  });
  map.on('movestart', () => {
    poi.hoverAt();
    highlightAreaLabel();
    map.getCanvas().classList.remove('neighbourhood-hover');
    hover.hide();
  });
  map.on('move', poi.schedulePan);
  map.on('moveend', poi.scheduleLayout);
  map.on('idle', poi.scheduleLayout);

  function updateTrainLayer() {
    if (!map.getSource(routeId)) return;
    if (!map.getSource('rail-lines')) {
      if (!showTrains) return;
      map.addSource('rail-lines', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: 'rail-lines', type: 'line', source: 'rail-lines', minzoom: transitLinesMinZoom,
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          // A touch wider than the map's own metro lines, to cover the ones under it.
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.5, 13, 4.5, 16, 6],
          'line-color': railLineColor(theme === 'dark'),
        },
        // Under the map's names, which stay readable where a line runs beneath them.
      }, map.getStyle().layers.find((layer) => layer.type === 'symbol' && layer.source === 'basemap')?.id ?? 'active-route-outline');
      void railLinesOnce().then((lines) => {
        (map.getSource('rail-lines') as GeoJSONSource | undefined)?.setData(lines);
      }).catch(() => undefined);
    }
    map.setLayoutProperty('rail-lines', 'visibility', showTrains ? 'visible' : 'none');
  }

  function addRouteLayer() {
    map.addSource('alternative-routes', { type: 'geojson', data: otherRoutes });
    map.addLayer({
      id: 'alternative-routes', type: 'line', source: 'alternative-routes',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-width': 6, 'line-color': '#78849d', 'line-opacity': 0.8 },
    });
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
    map.addSource('selected-vehicle', { type: 'geojson', data: selectedVehicle });
    map.addLayer({
      id: 'selected-vehicle', type: 'circle', source: 'selected-vehicle',
      paint: { 'circle-color': '#245a8d', 'circle-opacity': 0.25, 'circle-stroke-color': '#245a8d', 'circle-stroke-width': 3,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 11, 16, 18, 18, 25] },
    });
    map.addSource('transit-vehicles', { type: 'geojson', data: vehicles });
    const vehicleSize: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], ...vehicleSizes.flat()] as
      unknown as ExpressionSpecification;
    for (const shape of ['bus', 'train'] as const) {
      if (!map.hasImage(vehicleImage(shape))) {
        // Drawn at the largest size they're shown at, so they stay sharp.
        const pixelRatio = map.getPixelRatio() * vehicleLargest;
        map.addImage(vehicleImage(shape), drawVehicle(shape, pixelRatio), { pixelRatio });
      }
    }
    // A vehicle with no known direction, or of a kind with no drawing, is a dot.
    map.addLayer({
      id: 'transit-vehicle-dots', type: 'circle', source: 'transit-vehicles', minzoom: vehicleMinZoom.train,
      filter: ['==', ['get', 'icon'], ''],
      paint: { 'circle-color': '#245a8d', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2, 'circle-radius': 6 },
    });
    map.addLayer({
      id: 'transit-vehicles', type: 'symbol', source: 'transit-vehicles', minzoom: vehicleMinZoom.train,
      filter: ['!=', ['get', 'icon'], ''],
      layout: {
        'icon-image': ['get', 'icon'], 'icon-rotate': ['get', 'bearing'], 'icon-rotation-alignment': 'map',
        'icon-size': vehicleSize, 'icon-allow-overlap': true,
        // Where two meet, the same one stays on top, so neither flickers as they move.
        'symbol-z-order': 'source',
      },
    });
    map.addLayer({
      id: 'transit-vehicle-labels', type: 'symbol', source: 'transit-vehicles', minzoom: vehicleMinZoom.train,
      layout: {
        'text-field': ['get', 'route'], 'text-font': ['Noto Sans Regular'], 'text-size': 12,
        'text-variable-anchor': ['left', 'right', 'top', 'bottom'],
        // Clear of the drawing, which lengthens toward street level.
        'text-radial-offset': ['interpolate', ['linear'], ['zoom'], 13, 1.1, 16, 1.6, 18, 2.3],
      },
      paint: { 'text-color': '#173e65', 'text-halo-color': '#fff', 'text-halo-width': 1.5 },
    });
    map.addLayer({
      id: 'selected-vehicle-icon', type: 'symbol', source: 'selected-vehicle', filter: ['!=', ['get', 'icon'], ''],
      layout: {
        'icon-image': ['get', 'icon'], 'icon-rotate': ['get', 'bearing'], 'icon-rotation-alignment': 'map',
        'icon-size': vehicleSize, 'icon-allow-overlap': true,
      },
    });
    leaveSelectedOut();
    updateTrainLayer();
  }
  /** The followed vehicle is drawn from its own reports, so the others' layers leave it out. */
  function leaveSelectedOut() {
    if (!map.getLayer('transit-vehicles')) return;
    const picked = selectedVehicle.features[0]?.properties?.id ?? '';
    for (const [layer, drawn] of [['transit-vehicle-dots', false], ['transit-vehicles', true]] as const) {
      map.setFilter(layer, ['all', [drawn ? '!=' : '==', ['get', 'icon'], ''], ['!=', ['get', 'id'], picked]]);
    }
    map.setFilter('transit-vehicle-labels', ['!=', ['get', 'id'], picked]);
  }
  // Traffic lights and parking load for the view as it nears street level, wherever the map is.
  let mapDetailsKey: string | undefined;
  let mapDetailsRequest = 0;
  function showMapDetails() {
    if (map.getZoom() < mapDetailsFetchZoom) return;
    const style = map.style;
    const request = ++mapDetailsRequest;
    const bounds = map.getBounds();
    void mapDetailsAround([bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()]).then(({ key, features }) => {
      if (request !== mapDetailsRequest || map.style !== style || key === mapDetailsKey) return;
      mapDetailsKey = key;
      (map.getSource(mapDetailsSource) as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features });
    });
  }
  map.on('moveend', showMapDetails);
  // Lane lines, turn arrows and crosswalks load the same way, closer in, from smaller cells.
  let streetMarkingsKey: string | undefined;
  let streetMarkingsRequest = 0;
  function showStreetMarkings() {
    if (map.getZoom() < streetMarkingsFetchZoom) return;
    const style = map.style;
    const request = ++streetMarkingsRequest;
    const bounds = map.getBounds();
    void streetMarkingsAround([bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()]).then(({ key, features }) => {
      if (request !== streetMarkingsRequest || map.style !== style || key === streetMarkingsKey) return;
      streetMarkingsKey = key;
      (map.getSource(streetMarkingsSource) as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features });
    });
  }
  map.on('moveend', showStreetMarkings);
  const loadMicroDetails = attachMicroDetails(map);
  // Made at the end of createMap, so its style.load handler runs after this one and its layers go in above Wayline's.
  let overlays: ReturnType<typeof createMapOverlays>;
  map.on('style.load', () => {
    const style = map.style;
    const tilePois = map.getStyle().layers.find((layer) => layer.id === tilePoiLayer);
    placeNames = tilePois?.type === 'symbol' ? tilePois.layout?.['text-field'] : undefined;
    updateStopNames();
    // Images are drawn at the map's own pixel density, so they stay sharp on 1x, 1.25x and 1.5x screens too.
    const pixelRatio = map.getPixelRatio();
    const details = mapDetailImages(theme, pixelRatio);
    for (const { id, image } of [...details.images, ...groundAreaImages(theme, pixelRatio)]) map.addImage(id, image, { pixelRatio });
    mapDetailsKey = undefined;
    showMapDetails();
    streetMarkingsKey = undefined;
    showStreetMarkings();
    loadMicroDetails(theme, pixelRatio);
    poiImages ??= tilePoiImages(pixelRatio);
    void poiImages.then((images) => {
      if (map.style !== style) return;
      const matches: string[] = [];
      for (const { kind, id, image } of images) {
        map.addImage(id, image, { pixelRatio });
        if (kind) matches.push(kind, id);
      }
      const icon: ExpressionSpecification = ['match', ['get', 'kind'], 'park', '', ...matches, 'wayline-poi-default'];
      for (const layer of poiLayers) {
        if (map.getLayer(layer)) map.setLayoutProperty(layer, 'icon-image', icon);
      }
    }).catch((error) => console.warn('Could not load Wayline POI pins', error));
    // The signs painted on parking spots and ground micro-details are part of the ground, not among the names and pins.
    const symbols = map.getStyle().layers.filter((layer) => layer.type === 'symbol').filter(({ id }) => id !== spotSignLayer && !id.startsWith('micro_'));
    const firstSymbol = symbols[0]?.id;
    basemapLabels = new Set(symbols.filter((layer) => layer.layout?.['text-field']).map((layer) => layer.id));
    const neighbourhood = symbols.find((layer) => layer.id === neighbourhoodLayer);
    if (neighbourhood) {
      basemapLabels.add(centredNeighbourhoodLayer);
      map.addSource(centredNeighbourhoodLayer, { type: 'geojson', data: emptyArea });
      map.addLayer({
        id: centredNeighbourhoodLayer, type: 'symbol', source: centredNeighbourhoodLayer,
        minzoom: neighbourhood.minzoom, paint: neighbourhood.paint,
        layout: { ...neighbourhood.layout, 'symbol-sort-key': 0 },
      }, neighbourhoodLayer);
      updateNeighbourhoodLabels();
    }
    updateBasemapPois();
    const searchColor = areaLabelHoverColor(theme);
    map.addSource(searchAreaId, { type: 'geojson', data: searchArea ?? emptyArea });
    map.addLayer({
      id: searchAreaId + '-fill', source: searchAreaId, type: 'fill',
      paint: { 'fill-color': searchColor, 'fill-opacity': searchAreaFillOpacity, 'fill-antialias': false },
    }, centredNeighbourhoodLayer);
    map.addLayer({
      id: searchAreaId + '-outline', source: searchAreaId, type: 'line',
      paint: { 'line-color': searchColor, 'line-width': searchAreaStrokeWidth, 'line-dasharray': [2, 2] },
    }, centredNeighbourhoodLayer);
    map.addSource(areaId, { type: 'geojson', data: area ?? emptyArea });
    map.addLayer({
      id: areaId, source: areaId, type: 'line',
      layout: { 'line-join': 'round' },
      paint: { 'line-color': areaOutlineColor, 'line-width': areaOutlineWidth, 'line-dasharray': [1.4, 1.4] },
    }, firstSymbol);
    const floor = indoorColors(theme);
    map.addSource(indoorRoomsId, { type: 'geojson', data: indoor?.spaces ?? emptyArea });
    map.addLayer({
      id: indoorRoomsId, source: indoorRoomsId, type: 'fill', minzoom: mapDetail.indoor,
      paint: { 'fill-color': ['case', ['==', ['get', 'use'], 'toilets'], floor.toilets, ['==', ['get', 'use'], 'stairs'], floor.shut,
        ['==', ['get', 'kind'], 'room'], floor.room, floor.hall] },
    }, firstSymbol);
    map.addLayer({
      id: indoorRoomsId + '-walls', source: indoorRoomsId, type: 'line', minzoom: mapDetail.indoor, filter: ['==', ['get', 'kind'], 'room'],
      paint: { 'line-color': floor.wall, 'line-width': 1.15 },
    }, firstSymbol);
    map.addSource(indoorNamesId, { type: 'geojson', data: indoor?.labels ?? emptyArea });
    map.addLayer({
      id: indoorNamesId, source: indoorNamesId, type: 'symbol', minzoom: mapDetail.indoorNames,
      layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-max-width': 10 },
      paint: { 'text-color': floor.ink, 'text-halo-color': floor.halo, 'text-halo-width': 1 },
    });
    map.addSource(indoorFacilitiesId, { type: 'geojson', data: indoor?.facilities ?? emptyArea });
    map.addLayer({
      id: indoorFacilitiesId, source: indoorFacilitiesId, type: 'symbol', minzoom: mapDetail.indoor,
      layout: {
        'icon-image': ['get', 'icon'], 'icon-padding': 1,
        // Restrooms are named once the view is closer still. A name with no room to draw leaves its badge.
        'text-field': ['step', ['zoom'], '', mapDetail.indoorNames + 0.25, ['coalesce', ['get', 'name'], '']],
        'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-anchor': 'top', 'text-offset': [0, 1.1], 'text-optional': true,
      },
      paint: { 'text-color': floor.ink, 'text-halo-color': floor.halo, 'text-halo-width': 1 },
    });
    addRouteLayer();
    const arrivalImages = (dark: boolean) => {
      const ratio = 2;
      const border = dark ? '#191a19' : '#ffffff';
      const drawBadge = (size: number, paint: (ctx: CanvasRenderingContext2D, center: number) => void) => {
        const canvasEl = document.createElement('canvas');
        canvasEl.width = size * ratio;
        canvasEl.height = size * ratio;
        const ctx = canvasEl.getContext('2d')!;
        ctx.scale(ratio, ratio);
        paint(ctx, size / 2);
        return ctx.getImageData(0, 0, canvasEl.width, canvasEl.height);
      };
      map.addImage('wayline-arrival-entrance-main', drawBadge(26, (ctx, c) => {
        ctx.beginPath();
        ctx.arc(c, c, 11, 0, Math.PI * 2);
        ctx.fillStyle = dark ? '#27a6b6' : '#007687';
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = border;
        ctx.stroke();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.strokeRect(c - 3.5, c - 4.5, 7, 9);
        ctx.beginPath();
        ctx.arc(c + 1.5, c, 0.9, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
      }), { pixelRatio: ratio });
      map.addImage('wayline-arrival-entrance-secondary', drawBadge(16, (ctx, c) => {
        ctx.beginPath();
        ctx.arc(c, c, 5.5, 0, Math.PI * 2);
        ctx.fillStyle = dark ? '#7ea3ad' : '#4a6870';
        ctx.fill();
        ctx.lineWidth = 1.8;
        ctx.strokeStyle = border;
        ctx.stroke();
      }), { pixelRatio: ratio });
      map.addImage('wayline-arrival-parking', drawBadge(22, (ctx, c) => {
        ctx.beginPath();
        ctx.arc(c, c, 9.5, 0, Math.PI * 2);
        ctx.fillStyle = dark ? '#4d88c7' : '#245a8d';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = border;
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 12px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('P', c, c + 0.6);
      }), { pixelRatio: ratio });
    };
    arrivalImages(theme === 'dark');
    const arrivalGeo = arrivalGeoJson(arrivalState);
    map.addSource(arrivalAreasId, { type: 'geojson', data: arrivalGeo.areas });
    map.addSource(arrivalPointsId, { type: 'geojson', data: arrivalGeo.points });
    map.addLayer({
      id: 'arrival-parking-fill', source: arrivalAreasId, type: 'fill',
      filter: ['==', ['get', 'kind'], 'parking'],
      paint: { 'fill-color': '#245a8d', 'fill-opacity': 0.14 },
    }, firstSymbol);
    map.addLayer({
      id: 'arrival-parking-outline', source: arrivalAreasId, type: 'line',
      filter: ['==', ['get', 'kind'], 'parking'],
      paint: { 'line-color': '#245a8d', 'line-width': 2, 'line-dasharray': [2, 2] },
    }, firstSymbol);
    map.addLayer({
      id: 'arrival-building-fill', source: arrivalAreasId, type: 'fill',
      filter: ['==', ['get', 'kind'], 'building'],
      paint: { 'fill-color': '#007687', 'fill-opacity': 0.16 },
    }, firstSymbol);
    map.addLayer({
      id: 'arrival-building-outline', source: arrivalAreasId, type: 'line',
      filter: ['==', ['get', 'kind'], 'building'],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': '#007687', 'line-width': 2.5 },
    }, firstSymbol);
    // Parking markers sit below basemap symbol layers with collision checking on, so labels take priority and never overlap.
    map.addLayer({
      id: 'arrival-parking-markers', source: arrivalPointsId, type: 'symbol',
      filter: ['==', ['get', 'kind'], 'parking'],
      layout: { 'icon-image': 'wayline-arrival-parking', 'icon-allow-overlap': false, 'icon-ignore-placement': false },
    }, firstSymbol);
    // Place pins sit above everything else, as page-element pins did before.
    poi.addLayers(theme);
    // A vehicle passes over a pin or stop beneath it. Line numbers stay below, giving way to place names.
    for (const id of ['selected-vehicle', 'transit-vehicle-dots', 'transit-vehicles', 'selected-vehicle-icon']) map.moveLayer(id);
    void drawParked();
    map.addLayer({
      id: 'arrival-entrance-markers', source: arrivalPointsId, type: 'symbol',
      filter: ['in', ['get', 'kind'], ['literal', ['entrance-main', 'entrance-secondary']]],
      layout: {
        'icon-image': ['match', ['get', 'kind'], 'entrance-main', 'wayline-arrival-entrance-main', 'wayline-arrival-entrance-secondary'],
        'icon-allow-overlap': true,
        'icon-ignore-placement': false,
        'symbol-sort-key': ['case', ['==', ['get', 'kind'], 'entrance-main'], 0, 1],
      },
    });
    // The measured path goes over the pins, as Google's does, so it is never hidden.
    map.addSource(measureId, { type: 'geojson', data: measurePath() });
    map.addLayer({
      id: measureId + '-fill', source: measureId, type: 'fill',
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: { 'fill-color': '#245a8d', 'fill-opacity': 0.16 },
    });
    map.addLayer({
      id: measureId + '-casing', source: measureId, type: 'line',
      filter: ['==', ['geometry-type'], 'LineString'],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': 5, 'line-opacity': 0.9 },
    });
    map.addLayer({
      id: measureId, source: measureId, type: 'line',
      filter: ['==', ['geometry-type'], 'LineString'],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#1f1f1f', 'line-width': 2.5 },
    });
    // The selected city or neighbourhood keeps the map's own name, as in Google Maps: the label is copied, in the
    // map's style and at the map's spot, to a layer above the pins, so the pins make way for it instead.
    const styleLayers = map.getStyle().layers;
    selectedLabelLayers = areaLabelLayers.flatMap((id) => {
      const layer = styleLayers.find((candidate) => candidate.id === id);
      const kinds = id === centredNeighbourhoodLayer ? neighbourhoodKinds : layer?.type === 'symbol' ? filterKinds(layer.filter) : undefined;
      if (layer?.type !== 'symbol' || !kinds) return [];
      const copy = { ...layer, id: id + selectedLabelSuffix, filter: noLabel, layout: { ...layer.layout, 'text-allow-overlap': true } };
      map.addLayer(copy);
      basemapLabels.add(copy.id);
      return [{ id: copy.id, source: id, kinds }];
    });
    updateSelectedLabel();
    poi.scheduleLayout();
  });
  // The selected place's copied name is clicked and hovered like the map's own.
  function shownAreaLabelLayers() {
    return [...areaLabelLayers, ...selectedLabelLayers.map(({ id }) => id)].filter((layer) => map.getLayer(layer));
  }
  function updateSelectedLabel() {
    for (const { id, source, kinds } of selectedLabelLayers) {
      if (!map.getLayer(id)) continue;
      // A neighbourhood drawn at its centre is left out of the map's own neighbourhood layer, so not copied from it.
      const centred = source === neighbourhoodLayer && neighbourhoods.features.some((feature) => feature.id === selectedLabel);
      map.setFilter(id, selectedLabel === undefined || centred ? noLabel
        : ['all', ['==', ['id'], selectedLabel], ['in', ['get', 'kind'], ['literal', kinds]]]);
    }
  }
  function setTitle(place?: Place) {
    const id = place && /^places:(\d+)$/.exec(place.id)?.[1];
    selectedLabel = id ? Number(id) : undefined;
    updateSelectedLabel();
  }
  /** The live vehicle within a finger's or a pointer's reach of a point, over whatever lies beneath it. */
  function vehicleAt([x, y]: [number, number]) {
    if (!map.getLayer('transit-vehicles') || document.documentElement.classList.contains('picking')) return;
    const reach = window.matchMedia('(pointer: coarse)').matches ? 22 : 12;
    const layers = ['transit-vehicle-dots', 'transit-vehicles'];
    const [found] = map.queryRenderedFeatures([[x - reach, y - reach], [x + reach, y + reach]], { layers });
    // The drawn feature is rounded to its tile; the one it was drawn from says exactly where it is.
    return found && vehicles.features.find(({ properties }) => properties?.id === found.properties.id);
  }
  async function drawParked() {
    if (!parked && !map.getSource(parkingLayerId)) return;
    const { showParkingPin } = await import('./parking-pin');
    // Before the style is in, its load handler draws the pin.
    if (map.getLayer('selected-vehicle')) showParkingPin(map, theme, parked?.point);
  }
  function parkingAt([x, y]: [number, number]) {
    if (!parked || !map.getLayer(parkingLayerId)) return false;
    return map.queryRenderedFeatures([[x - 4, y - 4], [x + 4, y + 4]], { layers: [parkingLayerId] }).length > 0;
  }
  function tapParking({ point, tap }: NonNullable<typeof parked>) {
    hover.hide();
    // Picking a stop or measuring, the pin is just the point it marks.
    if (!tap()) click(point);
  }
  const vehicleCard = document.createElement('div');
  vehicleCard.className = 'map-place-preview vehicle-preview';
  vehicleCard.hidden = true;
  map.getContainer().append(vehicleCard);
  function showVehicleCard(vehicle?: Vehicles['features'][number]) {
    vehicleCard.hidden = !vehicle || !vehicleHandlers;
    if (!vehicle || !vehicleHandlers) return;
    vehicleCard.textContent = vehicleHandlers.card(vehicle);
    const { x, y } = map.project(vehicle.geometry.coordinates as [number, number]);
    vehicleCard.style.left = x + 'px';
    vehicleCard.style.top = y + 'px';
  }
  map.on('movestart', () => showVehicleCard());
  // One pointer handler for pins and area names, so a pin's preview and an area's preview never fight.
  let pointerFrame: number | undefined;
  let pointer: [number, number] | undefined;
  function updatePointer() {
    pointerFrame = undefined;
    const vehicle = pointer && !map.isMoving() ? vehicleAt(pointer) : undefined;
    showVehicleCard(vehicle);
    const onParking = !!pointer && !map.isMoving() && parkingAt(pointer);
    const pin = pointer && !map.isMoving() && !vehicle && !onParking ? poi.hoverAt(pointer) : poi.hoverAt();
    const layers = pin || vehicle || onParking || !pointer ? [] : shownAreaLabelLayers();
    const feature = layers.length ? map.queryRenderedFeatures(pointer!, { layers })[0] : undefined;
    highlightAreaLabel(feature);
    map.getCanvas().classList.toggle('neighbourhood-hover', !!(pin || feature || vehicle || onParking));
    if (pin) { hover.locality(pin); return; }
    const place = featurePlace(feature);
    if (place?.kind === 'locality') {
      const { x, y } = map.project(place.point);
      const canvas = map.getCanvas().getBoundingClientRect();
      hover.locality({ place, anchor: new DOMRect(canvas.left + x, canvas.top + y - 9, 0, 18) });
    } else hover.locality();
  }
  map.on('mousemove', ({ point }) => {
    if (map.isMoving()) return;
    pointer = [point.x, point.y];
    pointerFrame ??= requestAnimationFrame(updatePointer);
  });
  map.getCanvas().addEventListener('mouseleave', () => {
    pointer = undefined;
    pointerFrame ??= requestAnimationFrame(updatePointer);
  });
  function labelAt(point: ScreenPoint) {
    const layers = [...poiLayers.filter((layer) => map.getLayer(layer)), ...shownAreaLabelLayers()];
    const features = layers.length ? map.queryRenderedFeatures(point, { layers }) : [];
    return featurePlace(features.find(feature => feature.sourceLayer === 'pois') ?? features[0]);
  }
  let pendingClick: number | undefined;
  const cancelPendingClick = () => {
    if (pendingClick !== undefined) {
      window.clearTimeout(pendingClick);
      pendingClick = undefined;
    }
  };
  map.on('dblclick', cancelPendingClick);
  map.on('movestart', cancelPendingClick);
  map.once('remove', cancelPendingClick);
  map.on('click', ({ lngLat, point, originalEvent }) => {
    cancelPendingClick();
    if (originalEvent.detail > 1) return;
    // A click on a measured point removes the point; it is not a click on the map.
    if ((originalEvent.target as Element | null)?.closest?.('.measure-point')) return;
    // Street photos coverage handles its own clicks, as Google Maps does with its street imagery.
    if (overlays.click(point)) return;
    const coordinate: Point = lngLat.wrap().toArray();
    const pinned = poi.placeAt(point);
    const vehicle = vehicleAt([point.x, point.y]);
    const onParking = parkingAt([point.x, point.y]) ? parked : undefined;
    const run = () => {
      pendingClick = undefined;
      if (onParking) {
        tapParking(onParking);
        return;
      }
      if (vehicle && vehicleHandlers?.click(vehicle)) {
        hover.hide();
        showVehicleCard();
        return;
      }
      if (pinned) {
        hover.hide();
        click(pinned.point, pinned);
        return;
      }
      if (selectRoute && map.getLayer('alternative-routes') && !document.documentElement.classList.contains('picking')) {
        const paths = map.queryRenderedFeatures([[point.x - 4, point.y - 4], [point.x + 4, point.y + 4]], {
          layers: ['active-route-color', 'alternative-routes'],
        });
        const hit = paths[0];
        const choice = hit?.layer.id === 'alternative-routes' && routeChoices[hit.properties.index];
        if (choice) { selectRoute(choice); return; }
      }
      click(coordinate, labelAt(point));
    };
    // Wait past a double-click gesture when double-click zoom is active, so zooming in near a POI never opens it.
    if (originalEvent.detail === 1 && !document.documentElement.classList.contains('picking')) {
      pendingClick = window.setTimeout(run, 220);
    } else {
      run();
    }
  });
  let basemapFailed = false;
  map.once('idle', () => { if (!basemapFailed) showMapStatus(''); });
  map.on('error', (event) => {
    // Without the zoomed-out highways the map still works, with the basemap's own main roads, and without the side
    // streets as it was before them. A street whose shapes didn't come is still drawn as a line.
    if ('sourceId' in event && (event.sourceId === mainRoadsSource || event.sourceId === sideStreetsSource || event.sourceId === streetTilesSource)) return;
    if (('sourceId' in event && event.sourceId === 'basemap') || /pmtiles|magic number|206|range.*request/i.test(event.error.message)) {
      basemapFailed = true;
      showMapStatus('Basemap unavailable. Run the data setup and use a host with byte-range support.');
    }
  });
  map.on('sourcedata', ({ sourceId, sourceDataType, tile }) => {
    if (basemapFailed && sourceId === 'basemap' && (sourceDataType === 'metadata' || tile?.state === 'loaded')) {
      basemapFailed = false;
      showMapStatus('');
    }
  });
  // Start in the unit the routing config uses, until someone clicks the bar.
  const scaleBar = createScaleBar(distanceUnits === 'miles' ? 'imperial' : 'metric', {
    read: () => (resolveDistanceUnits() === 'miles' ? 'imperial' : 'metric'),
    write: (units) => { saveDistanceUnitPreference(units === 'imperial' ? 'miles' : 'kilometers'); },
    subscribe: (listener) => { onDistanceUnitsChange((units) => listener(units === 'miles' ? 'imperial' : 'metric')); },
  });
  map.getContainer().append(scaleBar.element);
  function updateScaleBar() {
    const { clientWidth: width, clientHeight: height } = map.getContainer();
    const left = map.unproject([width / 2 - 50, height / 2]);
    const right = map.unproject([width / 2 + 50, height / 2]);
    scaleBar.update(left.distanceTo(right) / 100);
  }
  // Only once the map settles, so the bar jumps to its new size instead of creeping while you zoom.
  map.on('moveend', updateScaleBar);
  map.on('resize', updateScaleBar);
  map.once('load', updateScaleBar);
  updateScaleBar();

  function shouldAnimateTo(destination?: LngLatLike) {
    if (!destination) return true;
    return !isLongMapPan(
      map.getCenter().toArray(), LngLat.convert(destination).toArray(), map.getZoom(),
      canvas.clientWidth, canvas.clientHeight, onlineBasemap?.wrap,
    );
  }

  function centerOn(point: Point) {
    const currentZoom = map.getZoom();
    const zoom = Math.max(currentZoom, locationZoom);
    const canvas = map.getCanvas();
    const from = map.project(map.getCenter());
    const to = map.project(point);
    // From far away, go straight there, as if the map had opened there, rather than rushing across the map.
    const far = tooFarToAnimate(Math.hypot(to.x - from.x, to.y - from.y), Math.max(canvas.clientWidth, canvas.clientHeight), zoom - currentZoom);
    map.easeTo({
      center: point, zoom, offset: mapOffset(),
      duration: far ? 0 : zoom === currentZoom ? mapPanDurationMs : mapNavigationDurationMs,
    });
  }

  overlays = createMapOverlays(map, () => theme);

  return {
    setMapLayers: (state) => overlays.set(state),
    setTravelTime: (area) => overlays.setTravelTime(area),
    center(): Point { return map.getCenter().wrap().toArray(); },
    namedPlacesNearby() {
      const found = new globalThis.Map<string, Place>();
      for (const sourceLayer of ['pois', 'places']) {
        for (const feature of map.querySourceFeatures('basemap', { sourceLayer })) {
          const place = featurePlace(feature as MapGeoJSONFeature);
          if (place && !found.has(place.id)) found.set(place.id, place);
        }
      }
      return [...found.values()];
    },
    browseViewport() {
      const canvas = map.getCanvas();
      const padding = mapPadding();
      const [x, y] = mapOffset(padding);
      return {
        center: map.unproject([canvas.clientWidth / 2 + x, canvas.clientHeight / 2 + y]).toArray(), zoom: map.getZoom(),
        bounds: [map.unproject([padding.left, canvas.clientHeight - padding.bottom]).toArray(),
          map.unproject([canvas.clientWidth - padding.right, padding.top]).toArray()],
        mapBounds: [map.unproject([0, canvas.clientHeight]).toArray(), map.unproject([canvas.clientWidth, 0]).toArray()],
      };
    },
    fitPoints(points, onSettled) {
      const bounds = new LngLatBounds();
      for (const point of points) bounds.extend(point);
      const target = bounds.isEmpty() ? undefined : map.cameraForBounds(bounds, { padding: mapPadding(), maxZoom: browseMaxZoom });
      if (!target) { onSettled(); return; }
      map.stop();
      map.once('moveend', onSettled);
      map.easeTo({ ...target, animate: shouldAnimateTo(target.center), duration: mapNavigationDurationMs });
    },
    zoomIn() { map.zoomIn(); },
    zoomOut() { map.zoomOut(); }, zoomBounds() { return { min: map.getMinZoom(), max: map.getMaxZoom() }; },
    whenReady(callback) {
      if (map.loaded()) callback();
      else map.once('load', callback);
    },
    waitUntilIdle() {
      if (map.isStyleLoaded() && map.areTilesLoaded()) return Promise.resolve();
      return new Promise<void>((resolve) => map.once('idle', () => resolve()));
    },
    onMoveEnd(callback) { map.on('moveend', callback); },
    pointAt(x, y) { return map.unproject([x, y]).wrap().toArray(); },
    placeAt(x, y) {
      const point = new ScreenPoint(x, y);
      return poi.placeAt(point) ?? labelAt(point);
    },
    setMeasure(points, edit, options) {
      measurePoints = points;
      measureClosed = Boolean(options?.closed && points.length >= 3);
      measureEdit = edit;
      const state = `${points.length}:${measureClosed}`;
      if (measureMarkerState !== state) {
        measureMarkerState = state;
        measureMarkers.forEach((marker) => marker.remove());
        measureMarkers = points.map((point, index) => {
          const element = measurePointElement(index, points.length, () => measureEdit?.remove(index), {
            closed: measureClosed,
            close: () => measureEdit?.close?.(),
          });
          const marker = new Marker({ element, draggable: true }).setLngLat(point).addTo(map);
          marker.on('dragstart', () => { element.dataset.dragged = 'true'; });
          marker.on('dragend', () => setTimeout(() => delete element.dataset.dragged));
          marker.on('drag', () => measureEdit?.move(index, marker.getLngLat().wrap().toArray()));
          return marker;
        });
      } else points.forEach((point, index) => measureMarkers[index].setLngLat(point));
      const label = options?.label;
      if (label && points.length > 1) {
        const anchor = points[points.length - 1];
        if (measureLabelMarker) {
          measureLabelMarker.getElement().textContent = label;
          measureLabelMarker.setLngLat(anchor);
        } else {
          measureLabelMarker = new Marker({ element: measureLabelElement(label), anchor: 'left' }).setLngLat(anchor).addTo(map);
        }
      } else if (measureLabelMarker) {
        measureLabelMarker.remove();
        measureLabelMarker = undefined;
      }
      (map.getSource(measureId) as GeoJSONSource | undefined)?.setData(measurePath());
    },
    snapshot() {
      // WebGL clears its drawing after each frame, so read the picture while a fresh frame is still in place.
      return new Promise((resolve) => {
        // Where you parked stays out of a picture that leaves the screen.
        const show = (visible: boolean) => {
          if (map.getLayer(parkingLayerId)) map.setLayoutProperty(parkingLayerId, 'visibility', visible ? 'visible' : 'none');
        };
        show(false);
        map.once('render', () => {
          try { resolve(map.getCanvas().toDataURL('image/png')); } catch { resolve(undefined); }
          show(true);
        });
        map.triggerRepaint();
      });
    },
    reset() { map.easeTo({ center, zoom: 12.4 }); },
    showTrains(value: boolean) {
      showTrains = value;
      poi.setTransit(value);
      updateTrainLayer();
    },
    showStopNames(value: boolean) {
      stopNames = value;
      poi.setStopNames(value);
      updateStopNames();
    },
    setVehicles(data) {
      vehicles = data;
      (map.getSource('transit-vehicles') as GeoJSONSource | undefined)?.setData(vehicles);
    },
    onVehicle(handlers) { vehicleHandlers = handlers; },
    setSelectedVehicle(vehicle) {
      selectedVehicle = {
        type: 'FeatureCollection',
        features: vehicle ? [{
          type: 'Feature', geometry: { type: 'Point', coordinates: vehicle.location },
          properties: { id: vehicle.id, icon: vehicle.icon, bearing: vehicle.bearing },
        }] : [],
      };
      (map.getSource('selected-vehicle') as GeoJSONSource | undefined)?.setData(selectedVehicle);
      leaveSelectedOut();
    },
    setTheme(value: Theme) {
      theme = value;
      highlightAreaLabel();
      map.getCanvas().classList.remove('neighbourhood-hover');
      basemapLabels.clear();
      poi.hoverAt();
      map.setStyle(mapStyle(theme), { diff: false });
    },
    setResultPins: poi.setResults,
    setSavedPins: poi.setSaved,
    highlightPlace: poi.highlightPlace,
    pinAnchor: poi.pinAnchor,
    setSearchArea(next) {
      if (searchArea === next) return;
      searchArea = next;
      (map.getSource(searchAreaId) as GeoJSONSource | undefined)?.setData(next ?? emptyArea);
    },
    setIndoor(plan) {
      indoor = plan;
      (map.getSource(indoorRoomsId) as GeoJSONSource | undefined)?.setData(plan?.spaces ?? emptyArea);
      (map.getSource(indoorNamesId) as GeoJSONSource | undefined)?.setData(plan?.labels ?? emptyArea);
      (map.getSource(indoorFacilitiesId) as GeoJSONSource | undefined)?.setData(plan?.facilities ?? emptyArea);
      poi.setIndoorRooms(plan?.placeIds);
    },
    setParking(point, tap) {
      parked = point && { point, tap };
      poi.setReserved(point);
      void drawParked();
    },
    setLocation(point) {
      if (!point) { locationMarker.remove(); return; }
      locationMarker.setLngLat(point);
      if (!locationDot.isConnected) locationMarker.addTo(map);
    },
    centerOn,
    keepInView(point) {
      const canvas = map.getCanvas();
      const padding = mapPadding();
      const { x, y } = map.project(point);
      // Room for the pin standing above the place, and a little to spare at the sides.
      if (x >= padding.left + inViewMargin && x <= canvas.clientWidth - padding.right - inViewMargin &&
        y >= padding.top + poiMarkerHeight + inViewMargin && y <= canvas.clientHeight - padding.bottom - inViewMargin) return;
      map.easeTo({ center: point, zoom: map.getZoom(), offset: mapOffset(), duration: mapPanDurationMs });
    },
    jumpTo(targetCenter, targetZoom) {
      map.jumpTo({ center: targetCenter, zoom: targetZoom });
    },
    showAt(point, zoom) {
      map.easeTo({ center: point, zoom, offset: mapOffset(), duration: 0 });
    },
    showBounds([west, south, east, north]) {
      map.fitBounds([[west, south], [east, north]], { padding: mapPadding(), maxZoom: 12, animate: false });
    },
    mark(point: Point, fly = true, place) {
      setTitle();
      setArea();
      marker.remove();
      poi.select(place);
      if (!place) marker.setLngLat(point).addTo(map);
      if (fly) centerOn(point);
    },
    showArea(next, fly = true) {
      setTitle();
      marker.remove();
      poi.select();
      setArea(next);
      if (!fly) return;
      const target = map.cameraForBounds(areaBounds(next), { padding: mapPadding(22), maxZoom: 15 });
      if (target) map.easeTo({
        ...target, animate: shouldAnimateTo(target.center), duration: mapNavigationDurationMs,
      });
    },
    selectTitle: setTitle,
    clearMark() {
      setTitle();
      setArea();
      marker.remove();
      poi.select();
    },
    setRoute(journey, choices = [], select) {
      const fit = choices !== routeChoices;
      routeChoices = choices;
      selectRoute = select;
      routeData = routeLines(journey);
      otherRoutes = otherRouteLines(choices, journey);
      (map.getSource(routeId) as GeoJSONSource | undefined)?.setData(routeData);
      (map.getSource('alternative-routes') as GeoJSONSource | undefined)?.setData(otherRoutes);
      start.remove();
      finish.remove();
      stopMarkers.forEach((stop) => stop.remove());
      stopMarkers = [];
      const focusedBadge = routeBadges.find(({ button }) => button === document.activeElement)?.button.getAttribute('aria-label');
      routeBadges.forEach(({ marker }) => marker.remove());
      routeBadges = routeChoiceBadges(choices, journey, select)
        .map((badge) => ({ ...badge, marker: new Marker({ element: badge.button }).setLngLat(badge.points[0]).addTo(map) }));
      arrangeBadges();
      if (focusedBadge) routeBadges.find(({ button }) => button.getAttribute('aria-label') === focusedBadge)?.button.focus({ preventScroll: true });
      if (!routeData.features.length) return;
      setArea();
      setTitle();
      marker.remove();
      poi.select();
      const first = routeData.features[0].geometry.coordinates[0];
      const last = routeData.features.at(-1)!.geometry.coordinates.at(-1)!;
      start.setLngLat([first[0], first[1]]).addTo(map);
      finish.setLngLat([last[0], last[1]]).addTo(map);
      const stops = journey?.stops ?? [];
      stopMarkers = stops.map((stop) => new Marker({ element: routeStopMarker(stop) }).setLngLat(stop.point).addTo(map));
      if (fit) {
        const bounds = new LngLatBounds();
        for (const feature of [...routeData.features, ...otherRoutes.features]) {
          for (const [lon, lat] of feature.geometry.coordinates) bounds.extend([lon, lat]);
        }
        for (const stop of stops) bounds.extend(stop.point);
        map.fitBounds(bounds, { padding: mapPadding(), maxZoom: 16 });
      }
    },
    setNavigation(next) {
      if (!next) {
        if (!navigationMarker) return;
        navigationMarker.remove();
        navigationMarker = undefined;
        map.easeTo({ bearing: 0, pitch: 0, duration: mapNavigationDurationMs });
        return;
      }
      navigationMarker ??= new Marker({ element: navigationPuck(), rotationAlignment: 'map', pitchAlignment: 'map' })
        .setLngLat(next.point).addTo(map);
      navigationMarker.setLngLat(next.point).setRotation(next.bearing);
      if (!next.follow) return;
      // Heading-up view with the traveller in the lower third, leaving room to see the road ahead.
      map.easeTo({
        center: next.point, bearing: next.bearing, pitch: 45, zoom: Math.max(map.getZoom(), 16.5),
        offset: [0, canvas.clientHeight * 0.22], duration: 900, easing: (t) => t,
      });
    },
    setArrival(guidance) {
      arrivalState = guidance;
      const geo = arrivalGeoJson(guidance);
      (map.getSource(arrivalAreasId) as GeoJSONSource | undefined)?.setData(geo.areas);
      (map.getSource(arrivalPointsId) as GeoJSONSource | undefined)?.setData(geo.points);
    },
  };
}
