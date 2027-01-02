// What the rest of the app may ask of the map (MapView), and small pieces its drawing shares: how far to pan, the room
// the panels leave, route lines and measuring points. The map itself is in map-view.ts, its pins in pin-placement.ts.
import type { FeatureCollection, LineString, Point as GeoJSONPoint, Polygon } from 'geojson';
import type { Theme } from './map-style';
import { formatModeTime } from './mode-times';
import { decodeLine } from './motis';
import type { Journey } from './motis';
import type { Place, PlaceBounds, Point } from './places';
import type { SavedMark } from './saved-lists';
import type { MapArea } from './areas';
import type { ArrivalGuidance } from './arrival';
import type { IndoorPlan } from './indoor';
import type { MapLayerState } from './map-layers';
import { labelSpots, placeLabels } from './route-badges';

export type MapClick = (point: Point, place?: Place, keyboard?: boolean) => void;
export type MapPlaceHover = {
  show(place: Place, trigger: HTMLButtonElement, anchor: HTMLElement): void;
  /**
   * Shows a place's card at its map pin while the pointer rests on its row in a results list. `anchor` gives the
   * pin's rectangle on the page, or nothing when the pin isn't in view, and then no card shows.
   */
  row(place: Place, trigger: HTMLElement, anchor: () => DOMRect | undefined): void;
  leave(trigger: HTMLElement): void;
  locality(place?: { place: Place; anchor: DOMRect }): void;
  hide(): void;
};
export type Vehicles = FeatureCollection<GeoJSONPoint>;
/** The traveller's position during turn-by-turn guidance. */
export type NavigationMarker = { point: Point; bearing: number; follow: boolean };
/** How the measure tool's points respond: dragging moves one, clicking removes it or closes the area at point 1. */
export type MeasureEdit = { move(index: number, point: Point): void; remove(index: number): void; close?(): void };
/** Optional display state for the measure tool: closed polygon fill and running total label on the map. */
export type MeasureOptions = { closed?: boolean; label?: string };

export interface MapView {
  center(): Point;
  waitUntilIdle?(): Promise<void>;
  /**
   * What the person can see: the centre and bounds of the part the side panels leave uncovered, and
   * mapBounds, the whole map including what sits behind the panels.
   */
  browseViewport(): { center: Point; zoom: number; bounds: PlaceBounds; mapBounds: PlaceBounds };
  /** Named places in the basemap tiles loaded around the view, for searching where no place index reaches. */
  namedPlacesNearby?(): Place[];
  fitPoints(points: Point[], onSettled: () => void): void;
  zoomIn(): void;
  zoomOut(): void;
  zoomBounds?(): { min: number; max: number };
  reset(): void;
  showTrains(visible: boolean): void;
  /** Bus stops are named in the transit view, unless the person turns that off in the Layers menu. */
  showStopNames(visible: boolean): void;
  setVehicles(data: Vehicles): void;
  /** Hovering and clicking live vehicles. `click` answers false to leave the click to the map. */
  onVehicle?(handlers: { card: (vehicle: Vehicles['features'][number]) => string; click: (vehicle: Vehicles['features'][number]) => boolean }): void;
  /** Draws the vehicle being followed, ringed, at any zoom, or removes it. */
  setSelectedVehicle?(vehicle?: { id: string; location: Point; icon: string; bearing: number }): void;
  setTheme(theme: Theme): void;
  setResultPins(places: Place[], emphasize?: boolean): void;
  /** Places on lists shown on the map; their pins take the list's icon and colour. */
  setSavedPins(places: { place: Place; mark: SavedMark }[]): void;
  /** Highlights a place's map pin while its row in a results list is hovered or focused. */
  highlightPlace?(place?: Place): void;
  /** Where a place's pin is on the page, when it shows in the part of the map the side panels leave uncovered. */
  pinAnchor?(place: Place): DOMRect | undefined;
  setSearchArea(area?: Polygon): void;
  setIndoor(plan?: IndoorPlan): void;
  setLocation(point?: Point): void;
  /** The "Where I parked" pin; without a point it goes away. A tap calls `tap`, and false makes it a tap on the map. */
  setParking?(point: Point | undefined, tap: () => boolean): void;
  centerOn(point: Point): void;
  /**
   * Leaves the map where it is when a point is already in the part the side panels leave uncovered, and otherwise
   * pans it into view at the same zoom. Picking a search result uses this, so the map never zooms in on it.
   */
  keepInView(point: Point): void;
  jumpTo?(center: Point, zoom: number): void;
  /** Goes to a spot at a zoom, in the middle of the part the side panels leave uncovered. */
  showAt?(point: Point, zoom: number): void;
  /** Frames a box of west, south, east and north at once, with no animation. */
  showBounds?(bounds: readonly [number, number, number, number]): void;
  mark(point: Point, fly?: boolean, place?: Place): void;
  showArea(area: MapArea, fly?: boolean): void;
  clearMark(): void;
  /**
   * Keeps a selected city, town or neighbourhood's name on the map, as Google Maps does, after mark, showArea or
   * clearMark (each of which takes it away). Without one the map's own label can vanish once the map zooms in.
   */
  selectTitle(place?: Place): void;
  setRoute(journey?: Journey, choices?: Journey[], select?: (journey: Journey) => void): void;
  setNavigation(marker?: NavigationMarker): void;
  setArrival?(guidance?: ArrivalGuidance): void;
  whenReady(callback: () => void): void;
  onMoveEnd(callback: () => void): void;
  /** The map point under a pixel of the map container. */
  pointAt(x: number, y: number): Point;
  /** The place pin or map label under a pixel of the map container, if any. */
  placeAt(x: number, y: number): Place | undefined;
  /** Draws the measure tool's path (and optional closed area + label), or removes it when there are no points. */
  setMeasure(points: Point[], edit?: MeasureEdit, options?: MeasureOptions): void;
  /** What the Layers menu shows: map type, labels, globe and map details. */
  setMapLayers?(state: MapLayerState): void;
  /** The area reachable in the chosen travel time, or nothing to take it away. */
  setTravelTime?(area?: FeatureCollection): void;
  /** A picture of the map as drawn now, for printing, when the renderer can make one. */
  snapshot(): Promise<string | undefined>;
}

export const browseMaxZoom = 13.5;
export const mapNavigationDurationMs = 850;
export const mapPanDurationMs = 420;
/** Pixels a picked result keeps from the edges of the uncovered map before the map pans to bring it into view. */
export const inViewMargin = 16;
export const searchAreaFillOpacity = 0.10;
export const searchAreaStrokeWidth = 1.6;

export const mercatorX = (longitude: number) => (longitude + 180) / 360;
export const mercatorY = (latitude: number) => {
  const radians = Math.max(-85.05112878, Math.min(85.05112878, latitude)) * Math.PI / 180;
  return (1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2;
};

export function isLongMapPan(from: Point, to: Point, zoom: number, width: number, height: number, wrap = false) {
  const worldSize = 512 * 2 ** zoom;
  const difference = mercatorX(to[0]) - mercatorX(from[0]);
  const horizontal = wrap ? difference - Math.round(difference) : difference;
  return Math.abs(horizontal) * worldSize > width
    || Math.abs(mercatorY(to[1]) - mercatorY(from[1])) * worldSize > height;
}

/** Where an element comes to rest on the page, also while it's still sliding in (`translate`). */
function restingBox(element: HTMLElement) {
  const { left, top, width, height } = element.getBoundingClientRect();
  const [x = 0, y = 0] = getComputedStyle(element).translate.split(' ').map((part) => parseFloat(part) || 0);
  return new DOMRect(left - x, top - y, width, height);
}

export function mapPadding(extra = 0) {
  const mapElement = document.getElementById('map');
  const panelElement = document.getElementById('results-panel');
  if (!mapElement || !panelElement) {
    return { top: 44 + extra, bottom: 32 + extra, left: 20 + extra, right: 20 + extra };
  }
  const map = mapElement.getBoundingClientRect();
  const panel = restingBox(panelElement);
  const sidebarWidth = document.getElementById('map-sidebar')?.offsetWidth ?? 0;
  if (matchMedia('(max-width: 600px)').matches) {
    const routeAtTop = panel.height > 0 && document.getElementById('app')?.hasAttribute('data-directions-open');
    return {
      top: (routeAtTop ? panel.bottom - map.top + 16 : Math.min(170, map.height * 0.28)) + extra,
      bottom: (!routeAtTop && panel.height && panel.top > map.top && panel.bottom <= map.bottom ? map.bottom - panel.top + 24 : 86) + extra,
      left: sidebarWidth + 24 + extra, right: 24 + extra,
    };
  }
  return { top: 82 + extra, bottom: 56 + extra,
    left: (panel.width ? panel.right - map.left + 24 : Math.max(48, sidebarWidth + 24)) + extra, right: 76 + extra };
}

/** True when the middle of a rectangle on the page is in the part of the map the side panels leave uncovered. */
export function inUncoveredMap(rect: DOMRect) {
  const mapElement = document.getElementById('map');
  if (!mapElement) return false;
  const map = mapElement.getBoundingClientRect();
  const padding = mapPadding();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  return x >= map.left + padding.left && x <= map.right - padding.right && y >= map.top + padding.top && y <= map.bottom - padding.bottom;
}

export function mapOffset(padding = mapPadding()): Point {
  return [(padding.left - padding.right) / 2, (padding.top - padding.bottom) / 2];
}

const routeColors: Record<string, string> = { WALK: '#77539c', BIKE: '#17765d', CAR: '#3269aa' };

export function routeStopMarker(stop: NonNullable<Journey['stops']>[number]) {
  const marker = document.createElement('span');
  marker.className = 'route-stop-marker';
  marker.textContent = String(stop.number);
  marker.title = 'Stop ' + stop.number + ' · ' + stop.name;
  marker.setAttribute('role', 'img');
  marker.setAttribute('aria-label', marker.title);
  return marker;
}

export function routeLines(journey?: Journey): FeatureCollection<LineString, { color: string }> {
  return {
    type: 'FeatureCollection',
    features: (journey?.legs ?? []).flatMap((leg) => {
      const coordinates = decodeLine(leg.legGeometry);
      if (coordinates.length < 2) return [];
      return [{
        type: 'Feature',
        geometry: { type: 'LineString', coordinates },
        properties: { color: routeColors[leg.mode] ?? '#ad4c35' },
      }];
    }),
  };
}

export function otherRouteLines(choices: Journey[], active?: Journey): FeatureCollection<LineString, { index: number }> {
  return {
    type: 'FeatureCollection',
    features: choices.flatMap((journey, index) => journey === active ? [] : routeLines(journey).features.map((feature) => ({
      ...feature, properties: { index },
    }))),
  };
}

export type RouteChoiceBadge = { points: Point[]; button: HTMLButtonElement };

/** The travel-time labels for the route choices, each with the places along its route it may sit. */
export function routeChoiceBadges(choices: Journey[], active: Journey | undefined, select?: (journey: Journey) => void): RouteChoiceBadge[] {
  if (!select || choices.length < 2) return [];
  const lines = choices.map((journey) => routeLines(journey).features.map((feature) => feature.geometry.coordinates));
  return labelSpots(lines, active ? choices.indexOf(active) : 0).map(({ index, points }) => {
    const journey = choices[index];
    const button = document.createElement('button');
    button.className = 'route-choice-badge';
    button.type = 'button';
    button.textContent = formatModeTime(journey.duration);
    button.setAttribute('aria-label', 'Show route ' + (index + 1) + ', ' + button.textContent);
    button.setAttribute('aria-pressed', String(journey === active));
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      select(journey);
    });
    return { points, button };
  });
}

/** Moves each label to where it covers no other at the map's current zoom, and hides one with no room. */
export function arrangeRouteBadges(
  badges: readonly RouteChoiceBadge[], project: (point: Point) => { x: number; y: number }, move: (index: number, point: Point) => void,
) {
  for (const { button } of badges) button.hidden = false;
  const places = placeLabels(badges.map(({ points, button }) => ({
    points, size: { width: button.offsetWidth || 64, height: button.offsetHeight || 30 },
  })), project);
  places.forEach((point, index) => {
    badges[index].button.hidden = !point;
    if (point) move(index, point);
  });
}

export function navigationPuck() {
  const puck = document.createElement('div');
  puck.className = 'nav-puck';
  puck.innerHTML = '<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="14"/><path d="M16 6.5 23 24l-7-3.6L9 24Z"/></svg>';
  puck.setAttribute('role', 'img');
  puck.setAttribute('aria-label', 'Your position');
  return puck;
}

/** One point of the measured path: drag it to move it, click it to remove it (or click point 1 with 3+ points to close the area). */
export function measurePointElement(
  index: number,
  count: number,
  remove: () => void,
  options?: { closed?: boolean; close?: () => void },
) {
  const canClose = !options?.closed && index === 0 && count >= 3 && Boolean(options?.close);
  const point = document.createElement('button');
  point.type = 'button';
  point.className = 'measure-point';
  if (index === count - 1) point.classList.add('measure-point-last');
  if (canClose) point.classList.add('measure-point-closeable');
  point.title = canClose ? 'Drag to change, click to close area' : 'Drag to change, click to remove';
  point.setAttribute(
    'aria-label',
    canClose ? 'Close measured area at point 1' : `Remove point ${index + 1} of the measured path`,
  );
  point.addEventListener('click', (event) => {
    event.stopPropagation();
    // Letting go after a drag also clicks; that moves the point, it doesn't remove or close it.
    if (point.dataset.dragged) { delete point.dataset.dragged; return; }
    if (canClose) options?.close?.();
    else remove();
  });
  return point;
}

/** Floating distance label rendered beside the last point of an active measurement. */
export function measureLabelElement(text: string) {
  const label = document.createElement('div');
  label.className = 'measure-map-label';
  label.setAttribute('aria-hidden', 'true');
  label.textContent = text;
  return label;
}
