import type { FeatureCollection, LineString, Point as GeoJSONPoint, Polygon } from 'geojson';
import type { Theme } from './map-style';
import { campusKinds } from './map-style';
import { mapDetail } from './map-detail';
import { decodeLine } from './motis';
import type { Journey } from './motis';
import type { Place, PlaceBounds, Point } from './places';
import { osmFeature, poiPlaceIndex } from './places';
import { baseOsmReference, placeCell } from './place-index-fields';
import { earlyKinds, earlyKindsZoom, glyphIcon, hasKindLine, innerAreaKinds, innerAreaLabelScale, poiLabelKey, poiMinZoom, poiPinSymbol, poiPriority, poiSymbol, resultDotSvg, resultPinColors } from './poi-symbols';
import type { SavedMark } from './saved-lists';
import placeSubtitles from './place-subtitles.json';
import { areaDisplayGroups, isLocality } from './areas';
import type { MapArea } from './areas';
import type { ArrivalGuidance } from './arrival';
import type { IndoorPlan } from './indoor';
import type { MapLayerState } from './map-layers';
import { playPinMotion, selectionMotion } from './pin-animation';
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
  reset(): void;
  showTrains(visible: boolean): void;
  /** Bus stop names are off unless the person turns them on in the Layers menu. */
  showStopNames(visible: boolean): void;
  setVehicles(data: Vehicles): void;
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
  centerOn(point: Point): void;
  /**
   * Leaves the map where it is when a point is already in the part the side panels leave uncovered, and otherwise
   * pans it into view at the same zoom. Picking a search result uses this, so the map never zooms in on it.
   */
  keepInView(point: Point): void;
  jumpTo?(center: Point, zoom: number): void;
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

export const poiMarkerSize = 26;
export const poiMarkerHeight = 31;
export const poiOverlayZoom = 10.5;
const pinPadding = 4;
export const pinHeadCenter = 13;
const pinHalfWidth = poiMarkerSize / 2 + pinPadding;
const minPinSpacing = 46;
const panLayoutInterval = 100;
const minPanBuffer = 96;
const maxPanBuffer = 192;
const poiLayoutCacheSize = 96;
const poiCellCacheSize = 256;
const poiLayoutZoomSteps = 4;
const labelPadding = 3;
export const labelGap = pinPadding + labelPadding;
/**
 * How far a search result's small red dot sits below where a pin's head would be. The dot is centred on the place,
 * so placement lays it out as a pin standing this much lower, and the renderers move the drawing down to match.
 */
export const resultDotDrop = poiMarkerHeight - pinHeadCenter;
/** Room kept round a result dot: its radius and white edge, and a pixel to spare. */
const resultDotRadius = 7;
/**
 * True for a search result drawn as a red pin with its category's icon: one of several results, not the selected
 * place, and with room for a pin. A result without room is a small red dot instead (`PinFrame.dotKeys`).
 */
export function isResultPin(id: string, frame: Pick<PinFrame, 'resultKeys' | 'selectedKey' | 'dotKeys'>) {
  return frame.resultKeys.size > 1 && frame.resultKeys.has(id) && id !== frame.selectedKey && !frame.dotKeys.has(id);
}
const parkKinds = new Set(['park', 'nature_reserve', 'national_park', 'garden', 'dog_park']);
/**
 * A park mapped as an area, and Indigenous lands, are just their name until selected, as on Google Maps.
 * One mapped as a single point keeps its pin. OSM ways and relations are areas; nodes are points.
 */
export const isParkArea = (place: Pick<Place, 'kind' | 'osm' | 'areaM2'>) => place.kind === 'aboriginal_lands' ||
  (parkKinds.has(place.kind) && (place.areaM2 != null || /^(way|relation)\//.test(place.osm ?? '')));
const stopKinds = new Set(['bus_stop', 'stop', 'stop_position']);

/** One finished layout: the pins to show, in screen pixels, for a renderer to draw. */
export type PinFrame = {
  pins: PlacedPoi[];
  width: number;
  height: number;
  rem: number;
  panning: boolean;
  resultKeys: Set<string>;
  /** Results drawn as a small red dot because a pin didn't fit; their `y` is already moved down onto the place. */
  dotKeys: Set<string>;
  selectedKey?: string;
  emphasize: boolean;
  /** How pins of places on lists shown on the map look, by place key. */
  savedMarks: ReadonlyMap<string, SavedMark>;
};
/** What a renderer last drew for one place, which the next layout builds on. */
type DrawnPin = {
  place: Place; point: Point; layout: PlaceLabel; selected: boolean; result: boolean; dot: boolean; inView: boolean;
};

export type PoiViewport = {
  zoom: number;
  moving: boolean;
  canReusePanBuffer: boolean;
  labelsReady: boolean;
  bounds: [number, number, number, number];
  width: number;
  height: number;
  project: (point: Point) => { x: number; y: number };
  labelCollides: (rect: Rect) => boolean;
  /**
   * True when the map hides its own labels where a pin's name is drawn, as the WebGL map does for its pin layer.
   * The 2D backup map draws its labels into tiles that can't make way, so there pin names must avoid them instead.
   */
  basemapYields: boolean;
  areaLabelIds: () => string[];
};

export type Rect = { left: number; top: number; right: number; bottom: number };
function pinBounds(x: number, y: number): Rect {
  return { left: x - pinHalfWidth, top: y - poiMarkerHeight - pinPadding, right: x + pinHalfWidth, bottom: y + pinPadding };
}
type PositionedPlace = { place: Place; x: number; y: number };
type IndexedPlace = { place: Place; minZoom: number; priority: number; order: number };
/** A pin's name as drawn, with an optional smaller second line saying what kind of place it is ("Florist"). */
/** `scale` is set when the name is drawn smaller than other place names: an inner area's name on its ground. */
export type PlaceLabel = { side: string; text: string; detail?: string; scale?: number; bounds?: Rect };
export type PlacedPoi = PositionedPlace & { id: string; label: PlaceLabel };

const mercatorX = (longitude: number) => (longitude + 180) / 360;
const mercatorY = (latitude: number) => {
  const radians = Math.max(-85.05112878, Math.min(85.05112878, latitude)) * Math.PI / 180;
  return (1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2;
};
const longitudeAt = (x: number) => x * 360 - 180;
const latitudeAt = (y: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI;
const chunkPriority = (column: number, row: number) => (column & 1) + 2 * (row & 1);

export function isLongMapPan(from: Point, to: Point, zoom: number, width: number, height: number, wrap = false) {
  const worldSize = 512 * 2 ** zoom;
  const difference = mercatorX(to[0]) - mercatorX(from[0]);
  const horizontal = wrap ? difference - Math.round(difference) : difference;
  return Math.abs(horizontal) * worldSize > width
    || Math.abs(mercatorY(to[1]) - mercatorY(from[1])) * worldSize > height;
}

function translatedBounds(rect: Rect, x: number, y: number): Rect {
  return { left: rect.left + x, top: rect.top + y, right: rect.right + x, bottom: rect.bottom + y };
}
type LabelLayout = { text: string; width: number; lines: number };
/** The widest a line of a place's name gets, in rem: about Google Maps' width, so long names wrap and then end in "…". */
export const placeLineLimit = 9.5;

export function labelLayouts(name: string, width: (text: string) => number, rem: number, campus: boolean) {
  const line = name.trim().replace(/\s+/g, ' ');
  const single = { text: line, width: width(line), lines: 1 };
  const words = line.split(' ');
  if (campus && single.width > rem * 10) {
    const lines = [words[0]];
    for (const word of words.slice(1)) {
      const last = lines.length - 1;
      const joined = lines[last] + ' ' + word;
      if (width(joined) > rem * 10) lines.push(word);
      else lines[last] = joined;
    }
    const widest = Math.max(...lines.map(width));
    if (lines.length <= 4 && widest <= rem * 13) return [{ text: lines.join('\n'), width: widest, lines: lines.length }];
  }
  let wrapped: LabelLayout | undefined;
  for (let i = 1; i < words.length; i++) {
    const first = words.slice(0, i).join(' ');
    const second = words.slice(i).join(' ');
    const widest = Math.max(width(first), width(second));
    if (!wrapped || widest < wrapped.width) wrapped = { text: first + '\n' + second, width: widest, lines: 2 };
  }
  const layouts = single.width <= rem * 9 ? [single, wrapped] : [wrapped, single];
  // Like Google Maps, a place name keeps to two short lines; campus titles over their grounds may run wider.
  const lineLimit = campus ? rem * 13 : placeLineLimit * rem;
  const fitting = layouts.filter((layout): layout is LabelLayout => !!layout && layout.width <= lineLimit);
  if (campus) return fitting.slice(0, 1);
  // A longer name is cut short at the end of its second line with an ellipsis rather than left out.
  const short = truncatedLayout(words, width, rem * placeLineLimit);
  if (short && !fitting.some((layout) => layout.lines === 2 && layout.width <= rem * 9.5)) fitting.push(short);
  return fitting;
}

/** The name filled into two lines of at most `limit` pixels, the second ending in an ellipsis. */
function truncatedLayout(words: string[], width: (text: string) => number, limit: number): LabelLayout | undefined {
  const clip = (text: string) => {
    let cut = text;
    while (cut && width(cut.trimEnd() + '…') > limit) cut = cut.slice(0, -1);
    return cut.trimEnd().replace(/[\s|,;:·–-]+$/u, '') + '…';
  };
  let first = '';
  let index = 0;
  for (; index < words.length; index++) {
    const joined = first ? first + ' ' + words[index] : words[index];
    if (width(joined) > limit) break;
    first = joined;
  }
  if (!first) return { text: clip(words.join(' ')), width: limit, lines: 1 };
  const rest = words.slice(index).join(' ');
  if (!rest || width(rest) <= limit) return;
  const second = clip(rest);
  return { text: first + '\n' + second, width: Math.max(width(first), width(second)), lines: 2 };
}

const detailScale = 0.85;
// Kinds whose name says enough, or whose kind would only repeat the pin: these get no second line.
const plainKinds = new Set(['building', 'yes', 'shop', 'office', 'company', 'commercial', 'place', 'vacant', 'unknown',
  'park', 'parking', 'bus_stop', 'stop', 'stop_position', 'platform', 'station', 'tram_stop', 'locality']);
const subtitleNames = placeSubtitles as { kinds: Record<string, string>; shops: string[]; cuisines: Record<string, string> };
const subtitleShops = new Set(subtitleNames.shops);
const servesFood = new Set(['restaurant', 'fast_food', 'food_court', 'cafe', 'ice_cream', 'bar', 'pub', 'biergarten', 'bakery']);
const plainCuisines = new Set(['regional', 'local', 'other', 'yes', 'no']);
const words = (value: string) => value.replaceAll('_', ' ').replace(/^./, (first) => first.toUpperCase());

/**
 * What kind of place this is, for the small line under its name, as Google Maps shows from its zoom 18:
 * the cuisine for places to eat ("Pizza", "Chinese"), otherwise the kind ("Convenience store").
 * Like Google, it shows for food, shops and hotels, and even when the name says the same ("Pizza Hut", "Pizza").
 */
export function placeDetail(place: Pick<Place, 'kind' | 'name' | 'campus' | 'cuisine'>) {
  const kind = place.kind.split(';')[0].trim();
  if (place.campus || plainKinds.has(kind) || kind.includes(':') || !/^[a-z][a-z0-9_-]*$/.test(kind)) return;
  if (!hasKindLine(kind) && !subtitleShops.has(kind)) return;
  if (servesFood.has(kind)) {
    for (const cuisine of place.cuisine?.split(';') ?? []) {
      const value = cuisine.trim().toLowerCase().replaceAll(' ', '_');
      if (!value || plainCuisines.has(value)) continue;
      const name = subtitleNames.cuisines[value] ?? (/^[a-z][a-z_-]*$/.test(value) ? words(value) : undefined);
      if (name) return name;
    }
  }
  return subtitleNames.kinds[kind] ?? words(kind);
}

function screenSpace() {
  const buckets = new Map<string, Rect[]>();
  const size = 48;
  function cells(rect: Rect) {
    const keys = [];
    for (let x = Math.floor(rect.left / size); x <= Math.floor(rect.right / size); x++) {
      for (let y = Math.floor(rect.top / size); y <= Math.floor(rect.bottom / size); y++) keys.push(x + ':' + y);
    }
    return keys;
  }
  return {
    add(rect: Rect) {
      for (const key of cells(rect)) {
        const bucket = buckets.get(key);
        if (bucket) bucket.push(rect);
        else buckets.set(key, [rect]);
      }
    },
    fits(rect: Rect) {
      return cells(rect).every((key) => !buckets.get(key)?.some((other) =>
        rect.left < other.right && rect.right > other.left && rect.top < other.bottom && rect.bottom > other.top));
    },
  };
}

export const poiPlaceKey = (place: Place) => osmFeature(place) ?? baseOsmReference(place.id) ?? place.id;

/** Chooses which place pins and labels fit the view, then hands each finished layout to `draw`. */
export function poiPlacement(viewport: () => PoiViewport, draw: (frame: PinFrame) => void, onReady?: () => void) {
  let loading = false;
  let placeIndex: Awaited<ReturnType<typeof poiPlaceIndex>> | undefined;
  let results: Place[] = [];
  let saved: { place: Place; mark: SavedMark }[] = [];
  let savedMarks = new Map<string, SavedMark>();
  let emphasizeResults = false;
  let selected: Place | undefined;
  let indoorRooms: ReadonlySet<string> | undefined;
  let stopNames = false;
  let layoutFrame: number | undefined;
  let panTimer: number | undefined;
  let lastLayoutAttempt = -Infinity;
  let layoutZoom: number | undefined;
  let panCoverage: PlaceBounds | undefined;
  let groupsWithAreaLabels = new Set<string>();
  const carriedPins = new Set<string>();
  const placeCells = new Map<string, IndexedPlace[]>();
  const tileLayouts = new Map<string, PlacedPoi[]>();
  let markers = new Map<string, DrawnPin>();
  const measure = document.createElement('canvas').getContext('2d');
  const measuredLabels = new Map<string, LabelLayout[]>();
  let labelFont = '';
  let rem = 16;
  const placeKey = poiPlaceKey;
  let displayGroups = new Map<string, string>();
  void areaDisplayGroups().then((groups) => {
    displayGroups = groups;
    if (groups.size) {
      tileLayouts.clear();
      scheduleLayout();
    }
  });

  function scheduleLayout() {
    window.clearTimeout(panTimer);
    panTimer = undefined;
    layoutFrame ??= requestAnimationFrame(() => {
      layoutFrame = undefined;
      update(false);
    });
  }

  function schedulePan() {
    if (layoutFrame !== undefined || panTimer !== undefined) return;
    panTimer = window.setTimeout(() => {
      panTimer = undefined;
      update(true);
    }, Math.max(0, panLayoutInterval - (performance.now() - lastLayoutAttempt)));
  }

  function refreshLabelMetrics() {
    const root = getComputedStyle(document.documentElement);
    rem = Number.parseFloat(root.fontSize);
    const font = `500 ${rem * 0.8125}px ${root.fontFamily}`;
    if (labelFont !== font) {
      labelFont = font;
      if (measure) measure.font = font;
      measuredLabels.clear();
      tileLayouts.clear();
    }
  }

  function placesInBounds(west: number, south: number, east: number, north: number, zoom: number) {
    const candidates: IndexedPlace[] = [];
    if (!placeIndex) return candidates;
    const right = placeCell(east);
    const top = placeCell(north);
    for (let x = placeCell(west); x <= right; x++) {
      for (let y = placeCell(south); y <= top; y++) {
        const cell = x + ':' + y;
        let bucket = placeCells.get(cell);
        if (!bucket) {
          bucket = placeIndex.cell(cell)
            .filter(({ place }) => !isLocality(place) && (place.kind !== 'building' || place.campus))
            .map(({ place, order }) => {
              const minZoom = poiMinZoom(place);
              return { place, order, minZoom, priority: poiPriority(place, minZoom) };
            });
          if (bucket.length) {
            if (placeCells.size >= poiCellCacheSize) placeCells.delete(placeCells.keys().next().value!);
            placeCells.set(cell, bucket);
          }
        }
        for (const entry of bucket) {
          const [lon, lat] = entry.place.point;
          if (zoom >= entry.minZoom && lon >= west && lon <= east && lat >= south && lat <= north) candidates.push(entry);
        }
      }
    }
    return candidates.sort((a, b) => a.priority - b.priority || a.minZoom - b.minZoom ||
      Number(!!b.place.wikidata) - Number(!!a.place.wikidata) || a.order - b.order);
  }

  function makeLayout(zoom: number, labelCollides: PoiViewport['labelCollides'], basemapYields: boolean,
    groupsWithAreaLabels: Set<string>, resultKeys = new Set<string>(), selectedKey?: string) {
    const textWidth = (text: string) => measure?.measureText(text).width ?? text.length * rem * 0.4875;
    const placedGroups = new Set<string>();
    const visible = new Map<string, PositionedPlace>();
    const labels = new Map<string, PlaceLabel>();
    const space = screenSpace();
    const iconSpace = screenSpace();
    // Result dots laid so far: later result pins keep off them, though other dots may touch them.
    const dotSpace = screenSpace();
    const dotRects: Rect[] = [];
    const dots = new Set<string>();
    const overview = zoom < 13.5;
    const isRequired = (id: string) => resultKeys.has(id) || id === selectedKey;
    const isCampus = (place: Place) => campusKinds.includes(place.kind);
    const iconSpacing = Math.max(minPinSpacing / 2, 64 - (zoom - poiOverlayZoom) * 11.5);
    function pinSpacing(x: number, y: number, radius: number) {
      const headY = y - poiMarkerHeight + pinHeadCenter;
      return { left: x - radius, top: headY - radius, right: x + radius, bottom: headY + radius };
    }
    function canPlace(id: string, required = false) {
      const group = displayGroups.get(id);
      return !visible.has(id) && (!group || (!placedGroups.has(group) && (required || !groupsWithAreaLabels.has(group))));
    }
    /**
     * Shows a pin if it has room. A required pin (a result or the selected place) may sit on the map's own labels;
     * one that must avoid them, such as a saved place, is still placed before other places but never covers a label.
     */
    function addVisible(pin: PositionedPlace, required = false, avoidLabels = !required) {
      const { x, y, place } = pin;
      const id = placeKey(place);
      if (!canPlace(id, required)) return false;
      const group = displayGroups.get(id);
      const campus = isCampus(place);
      const park = isParkArea(place);
      // A park or campus is named on its ground instead of a pin, unless it is saved: then its list's pin shows.
      if (id !== selectedKey && !savedMarks.has(id) && (park || (campus && zoom >= mapDetail.campusTitle))) {
        const title = placeLabel(pin, required, true);
        if (title.side) {
          visible.set(id, pin);
          if (group) placedGroups.add(group);
          labels.set(id, title);
          return true;
        }
        if (park) return false;
      }
      // Keep each pin on its coordinates and reserve space in priority order.
      const rect = pinBounds(x, y);
      const radius = required ? minPinSpacing / 2 : iconSpacing;
      const spacing = pinSpacing(x, y, radius);
      if (!space.fits(rect) || !iconSpace.fits(spacing) || !dotSpace.fits(rect) || (avoidLabels && labelCollides(rect))) return false;
      if (campus || overview || id === selectedKey || poiPriority(place, poiMinZoom(place)) === 0) {
        const label = placeLabel(pin, required);
        if (!label.side && !required && (campus || overview)) return false;
        labels.set(id, label);
      }
      visible.set(id, pin);
      if (group) placedGroups.add(group);
      iconSpace.add(spacing);
      space.add(rect);
      return true;
    }
    function dotBounds(x: number, y: number): Rect {
      const headY = y - poiMarkerHeight + pinHeadCenter;
      return { left: x - resultDotRadius, top: headY - resultDotRadius, right: x + resultDotRadius, bottom: headY + resultDotRadius };
    }
    /**
     * A result with no room for a pin shows as a small red dot, laid out as a pin standing `resultDotDrop` lower so
     * the dot lands on the place. Results go in ranked order, so a dot keeps lower-ranked results' pins off it. Dots
     * may touch one another, as Google's do, but never cover a pin; `finishDots` then keeps names and other pins off.
     */
    function addDot(pin: PositionedPlace) {
      const id = placeKey(pin.place);
      const rect = dotBounds(pin.x, pin.y);
      if (!canPlace(id, true) || !space.fits(rect)) return false;
      visible.set(id, pin);
      labels.set(id, { side: '', text: pin.place.name });
      const group = displayGroups.get(id);
      if (group) placedGroups.add(group);
      dotSpace.add(rect);
      dotRects.push(rect);
      dots.add(id);
      return true;
    }
    function finishDots() {
      for (const rect of dotRects.splice(0)) space.add(rect);
      return dots;
    }
    const placedNames = new Map<string, PositionedPlace[]>();
    function hasNearbyName({ place, x, y }: PositionedPlace) {
      return placedNames.get(poiLabelKey(place))?.some((other) => Math.hypot(x - other.x, y - other.y) < 150);
    }

    function reserveLabel(pin: PositionedPlace, bounds: Rect) {
      space.add(bounds);
      const key = poiLabelKey(pin.place);
      const matching = placedNames.get(key);
      if (matching) matching.push(pin);
      else placedNames.set(key, [pin]);
    }

    function fitLabel(pin: PositionedPlace, required: boolean, centered: boolean, checkBasemap: boolean): PlaceLabel {
      const { place, x, y } = pin;
      const hidden = { side: '', text: place.name };
      const id = placeKey(place);
      const group = displayGroups.get(id);
      if (group && groupsWithAreaLabels.has(group) && id !== selectedKey) return hidden;
      // Stops show as pins alone unless stop names are turned on; the selected stop and search results keep theirs.
      if (!stopNames && stopKinds.has(place.kind) && id !== selectedKey && !resultKeys.has(id)) return hidden;
      if (!required && hasNearbyName(pin)) return hidden;
      const padding = labelPadding;
      const campus = isCampus(place);
      // An off-leash area or playground titled on its ground reads smaller than the park around it.
      const scale = centered && innerAreaKinds.has(place.kind) ? innerAreaLabelScale : 1;
      const layoutKey = campus ? 'campus:' + place.name : scale !== 1 ? `${scale}:${place.name}` : place.name;
      let layouts = measuredLabels.get(layoutKey);
      if (!layouts) {
        layouts = labelLayouts(place.name, (text) => textWidth(text) * scale, rem * scale, campus);
        const shortName = campus ? place.name.match(/\(([A-Z][A-Z0-9&]{1,9})\)$/)?.[1] : undefined;
        if (shortName) layouts.push({ text: shortName, width: textWidth(shortName), lines: 1 });
        if (measuredLabels.size >= 512) measuredLabels.clear();
        measuredLabels.set(layoutKey, layouts);
      }
      const detail = zoom >= mapDetail.placeCategory && !campus && !centered ? placeDetail(place) : undefined;
      const options: (LabelLayout & { detail?: string })[] = detail
        ? [...layouts.map((layout) => ({ ...layout, detail, width: Math.max(layout.width, textWidth(detail) * detailScale),
          lines: layout.lines + detailScale })), ...layouts]
        : layouts;
      for (const layout of options) {
        const w = Math.ceil(layout.width);
        const h = layout.lines * rem * scale;
        const top = y - poiMarkerHeight;
        const sideTop = top + pinHeadCenter - h / 2;
        const sideOffset = poiMarkerSize / 2 + labelGap;
        const positions = centered ? [{ side: 'center', left: x - w / 2, top: y - h / 2 }] : [
          { side: 'right', left: x + sideOffset, top: sideTop },
          { side: 'left', left: x - sideOffset - w, top: sideTop },
          { side: 'below', left: x - w / 2, top: y + labelGap },
          { side: 'above', left: x - w / 2, top: top - labelGap - h },
        ];
        for (const { side, left, top } of positions) {
          const rect = { left: left - padding, top: top - padding, right: left + w + padding, bottom: top + h + padding };
          if (!space.fits(rect)) continue;
          if (checkBasemap && labelCollides(rect)) continue;
          reserveLabel(pin, rect);
          const bounds = { left: rect.left - x, top: rect.top - y, right: rect.right - x, bottom: rect.bottom - y };
          return { side, text: layout.text, ...(layout.detail ? { detail: layout.detail } : {}),
            ...(scale !== 1 ? { scale } : {}), bounds };
        }
      }
      return hidden;
    }

    function placeLabel(pin: PositionedPlace, required = false, centered = false, overBasemap = false): PlaceLabel {
      const id = placeKey(pin.place);
      const selected = id === selectedKey;
      // Where the map hides its own labels under pin names, some names may go over them. Where it can't, a name
      // never covers a map label: the selected place still gets one, but only once every free spot is taken.
      if (basemapYields) return fitLabel(pin, required, centered, !(overBasemap || selected || (required && centered)));
      const label = fitLabel(pin, required, centered, true);
      return label.side || !selected ? label : fitLabel(pin, required, centered, false);
    }
    function placeNewLabels() {
      for (const [id, pin] of visible) {
        if (!labels.has(id)) labels.set(id, placeLabel(pin, isRequired(id)));
      }
    }

    function keepLabel(pin: PlacedPoi, label = pin.label) {
      const { id, x, y } = pin;
      if (!label.bounds || hasNearbyName(pin)) return false;
      const bounds = translatedBounds(label.bounds, x, y);
      if (!space.fits(bounds) || labelCollides(bounds)) return false;
      reserveLabel(pin, bounds);
      labels.set(id, label);
      return true;
    }

    function placeSettledPins(pins: PlacedPoi[], keepExisting: boolean, carried = false) {
      function keepExistingLabel(pin: PlacedPoi) {
        const entry = keepExisting ? markers.get(pin.id) : undefined;
        return entry && entry.place.name === pin.place.name && !entry.selected &&
          (entry.layout.side === 'center') === (pin.label.side === 'center') && keepLabel(pin, entry.layout);
      }
      function positionLabel(pin: PlacedPoi, centered = false) {
        const label = placeLabel(pin, false, centered);
        return label.side || !carried || !pin.label.side ? label : placeLabel(pin, false, centered, true);
      }
      function showPin(pin: PlacedPoi) {
        const group = displayGroups.get(pin.id);
        if (group) placedGroups.add(group);
        visible.set(pin.id, pin);
      }
      const pending: PlacedPoi[] = [];
      for (const pin of pins) {
        if (pin.label.side === 'center' || !canPlace(pin.id)) continue;
        const bounds = pinBounds(pin.x, pin.y);
        if (!space.fits(bounds)) continue;
        space.add(bounds);
        showPin(pin);
        pending.push(pin);
      }
      for (const pin of pins) {
        if (pin.label.side !== 'center' || !canPlace(pin.id)) continue;
        if (!keepExistingLabel(pin) && !keepLabel(pin)) {
          const label = positionLabel(pin, true);
          if (!label.side) {
            if (isParkArea(pin.place)) continue;
            const bounds = pinBounds(pin.x, pin.y);
            if (!space.fits(bounds)) continue;
            space.add(bounds);
          }
          labels.set(pin.id, label);
        }
        showPin(pin);
      }
      // Reserve existing names before trying cached positions and alternatives.
      const unlabelled = pending.filter((pin) => !keepExistingLabel(pin)).filter((pin) => !keepLabel(pin));
      for (const pin of unlabelled) labels.set(pin.id, carried && !pin.label.side ? pin.label : positionLabel(pin));
    }

    function reserve(pin: PlacedPoi) {
      const { id, label, place, x, y } = pin;
      const group = displayGroups.get(id);
      if (group) placedGroups.add(group);
      if (label.side !== 'center') {
        space.add(pinBounds(x, y));
        iconSpace.add(pinSpacing(x, y, iconSpacing));
      }
      if (label.bounds) reserveLabel(pin, translatedBounds(label.bounds, x, y));
    }

    function keep(pin: PlacedPoi) {
      reserve(pin);
      visible.set(pin.id, pin);
      labels.set(pin.id, pin.label);
    }

    return { addDot, addVisible, finishDots, canPlace, keep, labels, placeNewLabels, placeSettledPins, reserve, space, visible };
  }

  function tileLayout(zoom: number, size: number, scale: number, column: number, row: number): PlacedPoi[] {
    const key = `${zoom}:${column}:${row}`;
    const cached = tileLayouts.get(key);
    if (cached) {
      tileLayouts.delete(key);
      tileLayouts.set(key, cached);
      return cached;
    }
    const left = column * size;
    const top = row * size;
    const candidates = placesInBounds(longitudeAt(left / scale), latitudeAt((top + size) / scale),
      longitudeAt((left + size) / scale), latitudeAt(top / scale), zoom);
    const pins: PlacedPoi[] = [];
    if (candidates.length) {
      const layout = makeLayout(zoom, () => false, true, new Set());
      // Adjacent tiles use different priorities. Reserve earlier neighbors before laying out this tile.
      // Dependency depth is at most three, even across tile boundaries.
      const priority = chunkPriority(column, row);
      for (let x = Math.max(0, column - 1); x <= column + 1 && x * size < scale; x++) {
        for (let y = Math.max(0, row - 1); y <= row + 1 && y * size < scale; y++) {
          if (chunkPriority(x, y) >= priority) continue;
          for (const neighbor of tileLayout(zoom, size, scale, x, y)) layout.reserve(neighbor);
        }
      }
      let priorityGroup = candidates[0].priority;
      for (const entry of candidates) {
        const x = mercatorX(entry.place.point[0]) * scale;
        const y = mercatorY(entry.place.point[1]) * scale;
        if (Math.floor(x / size) !== column || Math.floor(y / size) !== row) continue;
        if (priorityGroup !== entry.priority) layout.placeNewLabels();
        priorityGroup = entry.priority;
        layout.addVisible({ place: entry.place, x, y });
      }
      layout.placeNewLabels();
      for (const [id, pin] of layout.visible) pins.push({ ...pin, id, label: layout.labels.get(id)! });
    }
    if (tileLayouts.size >= poiLayoutCacheSize) tileLayouts.delete(tileLayouts.keys().next().value!);
    tileLayouts.set(key, pins);
    return pins;
  }

  function update(panFrame: boolean) {
    lastLayoutAttempt = performance.now();
    const { zoom, moving, canReusePanBuffer, labelsReady, bounds: [westEdge, southEdge, eastEdge, northEdge], width, height, project, labelCollides, basemapYields, areaLabelIds } = viewport();
    if (!width || !height) return;
    const panning = panFrame || moving || !labelsReady;
    const sameZoom = zoom === layoutZoom;
    const zoomedOut = layoutZoom !== undefined && zoom < layoutZoom;
    // Keep the current pins while zooming in (where pins move apart), but immediately
    // re-lay out on zoom-out or once the camera stops moving so labels never pile up while tiles load.
    if (panning && !sameZoom && !zoomedOut && moving) return;
    // The renderer moves existing markers on every frame. Refill the strip
    // when a pan has consumed half of it. Explicit updates always run.
    if (panFrame && sameZoom && canReusePanBuffer && panCoverage &&
      westEdge >= panCoverage[0][0] && southEdge >= panCoverage[0][1] &&
      eastEdge <= panCoverage[1][0] && northEdge <= panCoverage[1][1]) return;
    // Keep the earliest visible pins first, and leave the offscreen buffer out of promotion.
    if (zoomedOut) carriedPins.clear();
    if (layoutZoom !== undefined && zoom > layoutZoom) {
      for (const [id, { inView, selected, result }] of markers) {
        if (inView && !selected && !result) carriedPins.add(id);
      }
    }
    layoutZoom = zoom;
    if (zoom >= poiOverlayZoom && !placeIndex && !loading) {
      loading = true;
      void poiPlaceIndex().then((index) => {
        placeIndex = index;
        if (index.hasPlaces) onReady?.();
        // Pins from the server arrive a grid cell at a time.
        let ready = index.hasPlaces;
        index.subscribe?.(() => {
          if (!ready && index.hasPlaces) {
            ready = true;
            onReady?.();
          }
          // Layouts made while these places were still on their way lack them.
          placeCells.clear();
          tileLayouts.clear();
          scheduleLayout();
        });
        scheduleLayout();
      }).catch(() => {}).finally(() => { loading = false; });
    }
    const previousFont = labelFont;
    refreshLabelMetrics();
    const resultKeys = new Set(results.map(placeKey));
    const selectedKey = selected && placeKey(selected);
    if (!panning) {
      groupsWithAreaLabels = new Set(displayGroups.size
        ? areaLabelIds().map((id) => displayGroups.get(id)).filter((group): group is string => group !== undefined)
        : []);
    }
    const buffer = Math.max(minPanBuffer, Math.min(maxPanBuffer, width * 0.16));
    const longitudeBuffer = (eastEdge - westEdge) * buffer / width;
    const latitudeBuffer = (northEdge - southEdge) * buffer / height;
    const west = westEdge - longitudeBuffer;
    const south = southEdge - latitudeBuffer;
    const east = eastEdge + longitudeBuffer;
    const north = northEdge + latitudeBuffer;
    panCoverage = canReusePanBuffer ? [
      [westEdge - longitudeBuffer / 2, southEdge - latitudeBuffer / 2],
      [eastEdge + longitudeBuffer / 2, northEdge + latitudeBuffer / 2],
    ] : undefined;
    if (placeIndex && zoom >= poiOverlayZoom) {
      placeIndex.want?.([[west, south], [east, north]], zoom, zoom < earlyKindsZoom ? earlyKinds : undefined);
    }
    const inBuffer = ({ x, y }: PositionedPlace) => x >= -buffer && x <= width + buffer && y >= -buffer && y <= height + buffer;
    const foreground = makeLayout(zoom, labelCollides, basemapYields, groupsWithAreaLabels, resultKeys, selectedKey);
    // The selected place first, then results in their ranked order, so the best results get the pins.
    const required = selected ? [selected, ...results] : results;
    const severalResults = resultKeys.size > 1;
    const newRequired: PositionedPlace[] = [];
    // A small red dot is centred on the place, so it is laid out as a pin standing lower down.
    const dotPin = (pin: PositionedPlace) => ({ ...pin, y: pin.y + resultDotDrop });
    for (const place of required) {
      const id = placeKey(place);
      const pin = { place, ...project(place.point) };
      if (!inBuffer(pin)) continue;
      const previous = panning && sameZoom ? markers.get(id) : undefined;
      if (previous && previous.selected === (id === selectedKey) && (!previous.dot || severalResults)) {
        // While panning, a result keeps the pin or dot it had, so nothing swaps under the pointer.
        if (previous.dot) foreground.addDot(dotPin(pin));
        else foreground.keep({ ...pin, id, label: previous.layout });
      } else {
        newRequired.push(pin);
      }
    }
    for (const pin of newRequired) {
      const id = placeKey(pin.place);
      if (!foreground.addVisible(pin, true) && severalResults && id !== selectedKey && foreground.canPlace(id, true)) {
        foreground.addDot(dotPin(pin));
      }
    }
    // Dots before names, so every result shows: a name finds room round the dots, but a dot has nowhere else to go.
    const dotKeys = foreground.finishDots();
    // Places on lists shown on the map come next, ahead of other places, from the zoom other place pins show at, but
    // never over a map label. Zoomed out further they wait, unless one is selected or a search result.
    for (const { place } of zoom < poiOverlayZoom ? [] : saved) {
      const id = placeKey(place);
      if (id === selectedKey || resultKeys.has(id) || !foreground.canPlace(id)) continue;
      const pin = { place, ...project(place.point) };
      if (!inBuffer(pin)) continue;
      const previous = panning && sameZoom ? markers.get(id) : undefined;
      if (previous && !previous.selected && !previous.result) {
        const bounds = previous.layout.bounds && translatedBounds(previous.layout.bounds, pin.x, pin.y);
        if ((!bounds || foreground.space.fits(bounds)) && foreground.space.fits(pinBounds(pin.x, pin.y))) {
          foreground.keep({ ...pin, id, label: previous.layout });
          continue;
        }
      }
      foreground.addVisible(pin, true, true);
    }
    foreground.placeNewLabels();
    const { visible, labels } = foreground;
    const isOrdinaryPin = (id: string) => id !== selectedKey && !resultKeys.has(id) && !savedMarks.has(id) && !indoorRooms?.has(id);
    const carried: PlacedPoi[] = [];
    for (const id of carriedPins) {
      const previous = markers.get(id);
      if (!previous || zoom < poiOverlayZoom) {
        carriedPins.delete(id);
        continue;
      }
      const pin = { place: previous.place, ...project(previous.point) };
      if (!inBuffer(pin)) carriedPins.delete(id);
      else if (isOrdinaryPin(id)) {
        const nowCentered = zoom >= mapDetail.campusTitle && campusKinds.includes(previous.place.kind);
        const label = nowCentered && previous.layout.side !== 'center'
          ? { side: 'center', text: previous.layout.text }
          : previous.layout;
        carried.push({ ...pin, id, label });
      }
    }
    foreground.placeSettledPins(carried, false, true);
    const pendingPins: PlacedPoi[] = [];
    if (placeIndex && zoom >= poiOverlayZoom) {
      const band = Math.floor(zoom * poiLayoutZoomSteps) / poiLayoutZoomSteps;
      const scale = 512 * 2 ** band;
      // A label fits entirely within one tile or its immediate neighbors.
      const size = Math.max(512, Math.ceil(28 * rem + 64));
      const right = Math.min(Math.floor(mercatorX(east) * scale / size), Math.ceil(scale / size) - 1);
      const bottom = Math.min(Math.floor(mercatorY(south) * scale / size), Math.ceil(scale / size) - 1);
      for (let column = Math.max(0, Math.floor(mercatorX(west) * scale / size)); column <= right; column++) {
        for (let row = Math.max(0, Math.floor(mercatorY(north) * scale / size)); row <= bottom; row++) {
          for (const { id, place, label } of tileLayout(band, size, scale, column, row)) {
            if (!isOrdinaryPin(id) || !foreground.canPlace(id)) continue;
            const pin = { place, ...project(place.point) };
            if (!inBuffer(pin)) continue;
            const previous = panning && sameZoom ? markers.get(id) : undefined;
            if (previous && !previous.selected) {
              const bounds = previous.layout.bounds && translatedBounds(previous.layout.bounds, pin.x, pin.y);
              if ((!bounds || foreground.space.fits(bounds)) &&
                (previous.layout.side === 'center' || foreground.space.fits(pinBounds(pin.x, pin.y)))) {
                foreground.keep({ ...pin, id, label: previous.layout });
                continue;
              }
            }
            pendingPins.push({ ...pin, id, label });
          }
        }
      }
    }
    if (panning) {
      for (const pin of pendingPins) {
        if (!foreground.canPlace(pin.id)) continue;
        const { place, x, y } = pin;
        let { label } = pin;
        const bounds = label.bounds && translatedBounds(label.bounds, x, y);
        if (bounds && (!foreground.space.fits(bounds) || labelCollides(bounds))) {
          if (isParkArea(place)) continue;
          label = { side: '', text: label.text };
        }
        if (label.side === 'center' || foreground.space.fits(pinBounds(x, y))) foreground.keep({ ...pin, label });
      }
    } else {
      // Pins already on screen keep their place before newcomers are fitted around them, so a pan or a
      // finished tile load never swaps one pin for its neighbour or moves a name to the other side.
      const shown = (pin: PlacedPoi) => markers.has(pin.id) ? 0 : 1;
      pendingPins.sort((a, b) => shown(a) - shown(b));
      foreground.placeSettledPins(pendingPins, sameZoom && previousFont === labelFont);
    }
    const pins: PlacedPoi[] = [];
    const drawn = new Map<string, DrawnPin>();
    for (const [id, { place, x, y }] of visible) {
      const label = labels.get(id)!;
      pins.push({ place, x, y, id, label });
      drawn.set(id, {
        place, point: place.point, layout: label, selected: id === selectedKey, result: resultKeys.has(id),
        dot: dotKeys.has(id), inView: x >= 0 && x <= width && y >= 0 && y <= height,
      });
    }
    markers = drawn;
    draw({ pins, width, height, rem, panning, resultKeys, dotKeys, selectedKey, emphasize: emphasizeResults, savedMarks });
  }

  return {
    scheduleLayout,
    schedulePan,
    setIndoorRooms(places?: ReadonlySet<string>) {
      indoorRooms = places;
      scheduleLayout();
    },
    setStopNames(visible: boolean) {
      if (stopNames === visible) return;
      stopNames = visible;
      // Forget earlier layouts so every stop's name is placed or dropped afresh.
      tileLayouts.clear();
      carriedPins.clear();
      markers = new Map();
      scheduleLayout();
    },
    setResults(next: Place[], emphasize = false) {
      results = next.filter((place) => !isLocality(place));
      emphasizeResults = emphasize;
      scheduleLayout();
    },
    select(place?: Place) {
      selected = place;
      scheduleLayout();
    },
    /** Places on lists shown on the map, with the look their pins take. */
    setSaved(next: { place: Place; mark: SavedMark }[]) {
      saved = next.filter(({ place }) => !isLocality(place));
      savedMarks = new Map(saved.map(({ place, mark }) => [placeKey(place), mark]));
      carriedPins.clear();
      scheduleLayout();
    },
  };
}

/** Place pins as page elements over the map, used by the 2D backup map. */
export function poiOverlay<Marker>(
  viewport: () => PoiViewport,
  add: (point: Point, element: HTMLButtonElement) => Marker,
  move: (marker: Marker, point: Point) => void,
  remove: (marker: Marker) => void,
  click: MapClick,
  hover: MapPlaceHover,
  onReady?: () => void,
) {
  const markers = new Map<string, {
    place: Place; point: Point; marker: Marker; button: HTMLButtonElement; symbol: HTMLSpanElement;
    label: HTMLSpanElement; layout: PlaceLabel; mark?: string;
  }>();

  const motion = selectionMotion();

  function drawMarkers(frame: PinFrame) {
    const { pins, width, height, resultKeys, dotKeys, selectedKey, emphasize: emphasizeResults, savedMarks } = frame;
    const { enter, leave } = motion({ pins, width, height, selectedKey });
    const visible = new Map(pins.map((pin) => [pin.id, pin]));
    for (const [id, entry] of markers) {
      if (!visible.has(id)) {
        hover.leave(entry.button);
        remove(entry.marker);
        markers.delete(id);
      }
    }
    for (const [id, { place, x, y, label: layout }] of visible) {
      let entry = markers.get(id);
      if (!entry) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'poi-map-pin';
        button.style.setProperty('--poi-pin-width', `${poiMarkerSize}px`);
        button.style.setProperty('--poi-pin-height', `${poiMarkerHeight}px`);
        button.style.setProperty('--poi-pin-head', `${pinHeadCenter}px`);
        button.style.setProperty('--poi-label-gap', `${labelGap}px`);
        button.style.setProperty('--result-dot-drop', `${resultDotDrop}px`);
        const symbol = document.createElement('span');
        symbol.className = 'map-pin-symbol';
        const label = document.createElement('span');
        label.className = 'map-pin-label';
        label.setAttribute('aria-hidden', 'true');
        button.append(symbol, label);
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          const current = markers.get(id)?.place;
          if (current) {
            hover.hide();
            click(current.point, current, event.detail === 0);
          }
        });
        button.addEventListener('pointerenter', (event) => {
          const current = markers.get(id)?.place;
          if (event.pointerType === 'touch' || !current) return;
          hover.show(current, button, label.matches(':hover') || button.dataset.label === 'center' ? label : button);
        });
        button.addEventListener('pointerleave', () => hover.leave(button));
        entry = { place, point: place.point, button, symbol, label, layout, marker: add(place.point, button) };
        markers.set(id, entry);
      }
      if (place.point[0] !== entry.point[0] || place.point[1] !== entry.point[1]) {
        move(entry.marker, place.point);
        entry.point = place.point;
      }
      const dot = dotKeys.has(id);
      const red = isResultPin(id, frame);
      const mark = dot || red ? undefined : savedMarks.get(id);
      if (!entry.symbol.firstChild || entry.place.kind !== place.kind || entry.place.campus !== place.campus
        || entry.place.religion !== place.religion || entry.button.classList.contains('result-dot-map-pin') !== dot
        || entry.button.classList.contains('red-result-map-pin') !== red || entry.mark !== mark?.key) {
        entry.mark = mark?.key;
        entry.button.classList.toggle('result-dot-map-pin', dot);
        entry.button.classList.toggle('red-result-map-pin', red);
        entry.button.classList.toggle('saved-map-pin', Boolean(mark));
        entry.symbol.replaceChildren(dot ? resultDotSvg() : mark ? poiPinSymbol({ kind: 'saved' }, glyphIcon(mark.glyph)) : poiPinSymbol(place));
        // A result pin is red whatever kind of place it is, with its category's icon, as on Google Maps.
        entry.button.style.setProperty('--poi-color', red ? resultPinColors.fill : mark?.color ?? poiSymbol(place.kind, place.campus).color);
        entry.button.classList.toggle('parking-map-pin', !red && !mark && place.kind === 'parking');
        entry.button.classList.toggle('bus-stop-map-pin', !red && !mark && place.kind === 'bus_stop');
      }
      if (entry.button.getAttribute('aria-label') !== place.name) entry.button.setAttribute('aria-label', place.name);
      const tabIndex = x >= 0 && x <= width && y >= 0 && y <= height ? 0 : -1;
      if (entry.button.tabIndex !== tabIndex) entry.button.tabIndex = tabIndex;
      entry.place = place;
      entry.layout = layout;
      if (entry.label.dataset.text !== layout.text || entry.label.dataset.detail !== (layout.detail ?? '')) {
        entry.label.dataset.text = layout.text;
        entry.label.dataset.detail = layout.detail ?? '';
        const detail = layout.detail ? document.createElement('small') : undefined;
        if (detail) detail.textContent = layout.detail!;
        entry.label.replaceChildren(layout.text, ...(detail ? [detail] : []));
      }
      if (entry.button.dataset.label !== layout.side) entry.button.dataset.label = layout.side;
      const labelScale = layout.side === 'center' && layout.scale ? String(layout.scale) : '';
      if (entry.button.style.getPropertyValue('--label-scale') !== labelScale) {
        if (labelScale) entry.button.style.setProperty('--label-scale', labelScale);
        else entry.button.style.removeProperty('--label-scale');
      }
      entry.button.classList.toggle('result-map-pin', resultKeys.has(id));
      entry.button.classList.toggle('highlighted-result-map-pin', emphasizeResults && resultKeys.has(id));
      highlightPin(entry.button, selectedKey === id);
    }
    // The red pin grows in on the place just picked and shrinks away on the one let go (pin-animation.ts).
    const leaving = leave && markers.get(leave.key);
    if (leaving) playPinMotion(leaving.button, 'leave');
    const entering = enter && markers.get(enter.key);
    if (entering) playPinMotion(entering.button, 'enter');
  }

  function highlightPin(button: HTMLButtonElement, highlighted: boolean) {
    if (highlighted === button.hasAttribute('aria-current')) return;
    button.classList.toggle('selected-map-pin', highlighted);
    if (highlighted) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }

  const placement = poiPlacement(viewport, drawMarkers, onReady);
  return {
    scheduleLayout: placement.scheduleLayout,
    schedulePan: placement.schedulePan,
    setIndoorRooms: placement.setIndoorRooms,
    setStopNames: placement.setStopNames,
    setResults: placement.setResults,
    select: placement.select,
    /** Where a place's pin is on the page, when it is drawn and in view. */
    pinAnchor(place: Place) {
      const entry = markers.get(poiPlaceKey(place));
      if (!entry || entry.button.tabIndex !== 0) return;
      const rect = entry.button.getBoundingClientRect();
      return inUncoveredMap(rect) ? rect : undefined;
    },
    setSaved: placement.setSaved,
  };
}

export function mapPadding(extra = 0) {
  const mapElement = document.getElementById('map');
  const panelElement = document.getElementById('results-panel');
  if (!mapElement || !panelElement) {
    return { top: 44 + extra, bottom: 32 + extra, left: 20 + extra, right: 20 + extra };
  }
  const map = mapElement.getBoundingClientRect();
  const panel = panelElement.getBoundingClientRect();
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
    button.textContent = Math.max(1, Math.round(journey.duration / 60)) + ' min';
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

