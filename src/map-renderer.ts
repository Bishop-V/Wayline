import type { FeatureCollection, LineString, Point as GeoJSONPoint, Polygon } from 'geojson';
import type { Theme } from './map-style';
import { campusKinds } from './map-style';
import { mapDetail } from './map-detail';
import { decodeLine } from './motis';
import type { Journey } from './motis';
import type { Place, PlaceBounds, Point } from './places';
import { osmFeature, poiPlaceIndex } from './places';
import { baseOsmReference, placeCell } from './place-index-fields';
import { poiIcon, poiLabelKey, poiMinZoom, poiPriority, poiStyle } from './poi-symbols';
import { areaDisplayGroups, isLocality } from './areas';
import type { MapArea } from './areas';
import type { IndoorPlan } from './indoor';

export type MapClick = (point: Point, place?: Place, keyboard?: boolean) => void;
export type MapPlaceHover = {
  show(place: Place, trigger: HTMLButtonElement, anchor: HTMLElement): void;
  leave(trigger: HTMLButtonElement): void;
  locality(place?: { place: Place; anchor: DOMRect }): void;
  hide(): void;
};
export type Vehicles = FeatureCollection<GeoJSONPoint>;
/** The traveller's position during turn-by-turn guidance. */
export type NavigationMarker = { point: Point; bearing: number; follow: boolean };

export interface MapView {
  center(): Point;
  browseViewport(): { center: Point; zoom: number; bounds: PlaceBounds };
  fitPoints(points: Point[], onSettled: () => void): void;
  zoomIn(): void;
  zoomOut(): void;
  reset(): void;
  showTrains(visible: boolean): void;
  setVehicles(data: Vehicles): void;
  setTheme(theme: Theme): void;
  setResultPins(places: Place[], emphasize?: boolean): void;
  setSearchArea(area?: Polygon): void;
  setIndoor(plan?: IndoorPlan): void;
  mark(point: Point, fly?: boolean, place?: Place): void;
  showArea(area: MapArea, fly?: boolean): void;
  clearMark(): void;
  setRoute(journey?: Journey, choices?: Journey[], select?: (journey: Journey) => void): void;
  setNavigation(marker?: NavigationMarker): void;
  whenReady(callback: () => void): void;
  onMoveEnd(callback: () => void): void;
}

export const browseMaxZoom = 13.5;
export const mapNavigationDurationMs = 850;
export const mapPanDurationMs = 420;
export const searchAreaFillOpacity = 0.10;
export const searchAreaStrokeWidth = 1.6;

export const poiMarkerSize = 26;
export const poiMarkerHeight = 31;
export const poiOverlayZoom = 10.5;
const pinPadding = 4;
const pinHeadCenter = 13;
const pinHalfWidth = poiMarkerSize / 2 + pinPadding;
const minPinSpacing = 46;
const panLayoutInterval = 100;
const minPanBuffer = 96;
const maxPanBuffer = 192;
const poiLayoutCacheSize = 96;
const poiCellCacheSize = 256;
const poiLayoutZoomSteps = 4;
const labelPadding = 3;
const labelGap = pinPadding + labelPadding;
const parkKinds = new Set(['park', 'nature_reserve', 'national_park']);

type Viewport = {
  zoom: number;
  moving: boolean;
  bounds: [number, number, number, number];
  width: number;
  height: number;
  project: (point: Point) => { x: number; y: number };
  labelCollides: (rect: Rect) => boolean;
  areaLabelIds: () => string[];
};

type Rect = { left: number; top: number; right: number; bottom: number };
function pinBounds(x: number, y: number): Rect {
  return { left: x - pinHalfWidth, top: y - poiMarkerHeight - pinPadding, right: x + pinHalfWidth, bottom: y + pinPadding };
}
type PositionedPlace = { place: Place; x: number; y: number };
type IndexedPlace = { place: Place; minZoom: number; priority: number; order: number };
type PlaceLabel = { side: string; text: string; bounds?: Rect };
type PlacedPoi = PositionedPlace & { id: string; label: PlaceLabel };

const mercatorX = (longitude: number) => (longitude + 180) / 360;
const mercatorY = (latitude: number) => {
  const radians = Math.max(-85.05112878, Math.min(85.05112878, latitude)) * Math.PI / 180;
  return (1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2;
};
const longitudeAt = (x: number) => x * 360 - 180;
const latitudeAt = (y: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI;
const chunkPriority = (column: number, row: number) => (column & 1) + 2 * (row & 1);

function translatedBounds(rect: Rect, x: number, y: number): Rect {
  return { left: rect.left + x, top: rect.top + y, right: rect.right + x, bottom: rect.bottom + y };
}
type LabelLayout = { text: string; width: number; lines: number };
const svgNamespace = 'http://www.w3.org/2000/svg';

function pinSymbol(place: Place) {
  const frame = document.createElementNS(svgNamespace, 'svg');
  frame.setAttribute('viewBox', '0 0 30 36');
  frame.setAttribute('aria-hidden', 'true');
  const outline = document.createElementNS(svgNamespace, 'path');
  outline.setAttribute('class', 'map-pin-outline');
  outline.setAttribute('d', 'M13.8 33.7C9.6 29.8 2 21.9 2 14.5a13 13 0 1 1 26 0c0 7.4-7.6 15.3-11.8 19.2a1.7 1.7 0 0 1-2.4 0Z');
  const center = document.createElementNS(svgNamespace, 'circle');
  center.setAttribute('class', 'map-pin-selection-dot');
  center.setAttribute('cx', '15');
  center.setAttribute('cy', '14.5');
  center.setAttribute('r', '4.5');
  const glyph = poiIcon(place);
  glyph.setAttribute('x', '7');
  glyph.setAttribute('y', '6.5');
  glyph.setAttribute('width', '16');
  glyph.setAttribute('height', '16');
  frame.append(outline, center, glyph);
  if (place.kind === 'parking') {
    const badge = document.createElementNS(svgNamespace, 'circle');
    badge.setAttribute('class', 'parking-pin-badge');
    badge.setAttribute('cx', '15');
    badge.setAttribute('cy', '14.5');
    badge.setAttribute('r', '10');
    frame.insertBefore(badge, glyph);
  }
  if (place.kind === 'bus_stop') {
    const badge = document.createElementNS(svgNamespace, 'rect');
    badge.setAttribute('class', 'bus-stop-badge');
    badge.setAttribute('x', '4.5');
    badge.setAttribute('y', '4');
    badge.setAttribute('width', '21');
    badge.setAttribute('height', '21');
    badge.setAttribute('rx', '5');
    frame.insertBefore(badge, glyph);
  }
  return frame;
}

function labelLayouts(name: string, width: (text: string) => number, rem: number, campus: boolean) {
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
  const fitting = layouts.filter((layout): layout is LabelLayout => !!layout && layout.width <= rem * 13);
  return campus ? fitting.slice(0, 1) : fitting;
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

export function poiOverlay<Marker>(
  viewport: () => Viewport,
  add: (point: Point, element: HTMLButtonElement) => Marker,
  move: (marker: Marker, point: Point) => void,
  remove: (marker: Marker) => void,
  click: MapClick,
  hover: MapPlaceHover,
  onReady?: () => void,
) {
  let loading = false;
  let placeIndex: Awaited<ReturnType<typeof poiPlaceIndex>> | undefined;
  let results: Place[] = [];
  let emphasizeResults = false;
  let selected: Place | undefined;
  let indoorRooms: ReadonlySet<string> | undefined;
  let layoutFrame: number | undefined;
  let panTimer: number | undefined;
  let lastLayoutAttempt = -Infinity;
  let layoutZoom: number | undefined;
  let groupsWithAreaLabels = new Set<string>();
  const placeCells = new Map<string, IndexedPlace[]>();
  const tileLayouts = new Map<string, PlacedPoi[]>();
  const markers = new Map<string, {
    place: Place; point: Point; marker: Marker; button: HTMLButtonElement; symbol: HTMLSpanElement;
    label: HTMLSpanElement; layout: PlaceLabel;
  }>();
  const measure = document.createElement('canvas').getContext('2d');
  const measuredLabels = new Map<string, LabelLayout[]>();
  let labelFont = '';
  let rem = 16;
  const placeKey = (place: Place) => osmFeature(place) ?? baseOsmReference(place.id) ?? place.id;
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
    const font = `600 ${rem * 0.8125}px ${root.fontFamily}`;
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
            .filter(({ place }) => !isLocality(place))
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

  function makeLayout(zoom: number, labelCollides: Viewport['labelCollides'],
    groupsWithAreaLabels: Set<string>, resultKeys = new Set<string>(), selectedKey?: string) {
    const textWidth = (text: string) => measure?.measureText(text).width ?? text.length * rem * 0.4875;
    const placedGroups = new Set<string>();
    const visible = new Map<string, PositionedPlace>();
    const labels = new Map<string, PlaceLabel>();
    const space = screenSpace();
    const iconSpace = screenSpace();
    const overview = zoom < 13.5;
    const isRequired = (id: string) => resultKeys.has(id) || id === selectedKey;
    const isCampus = (place: Place) => campusKinds.includes(place.kind);
    const iconSpacing = Math.max(minPinSpacing / 2, 64 - (zoom - poiOverlayZoom) * 11.5);
    function pinSpacing(x: number, y: number, radius: number) {
      const headY = y - poiMarkerHeight + pinHeadCenter;
      return { left: x - radius, top: headY - radius, right: x + radius, bottom: headY + radius };
    }
    function addVisible(pin: PositionedPlace, required = false) {
      const { x, y, place } = pin;
      const id = placeKey(place);
      if (visible.has(id)) return;
      const group = displayGroups.get(id);
      if (group && (placedGroups.has(group) || (!required && groupsWithAreaLabels.has(group)))) return;
      const campus = isCampus(place);
      const park = parkKinds.has(place.kind);
      if (id !== selectedKey && (park || (campus && zoom >= mapDetail.campusTitle))) {
        const title = placeLabel(pin, required, true);
        if (title.side) {
          visible.set(id, pin);
          if (group) placedGroups.add(group);
          labels.set(id, title);
          return;
        }
        if (park) return;
      }
      // Keep each pin on its coordinates and reserve space in priority order.
      const rect = pinBounds(x, y);
      const radius = required ? minPinSpacing / 2 : iconSpacing;
      const spacing = pinSpacing(x, y, radius);
      if (!space.fits(rect) || !iconSpace.fits(spacing) || (!required && labelCollides(rect))) return;
      if (campus || overview || id === selectedKey || poiPriority(place, poiMinZoom(place)) === 0) {
        const label = placeLabel(pin, required);
        if (!label.side && !required && (campus || overview)) return;
        labels.set(id, label);
      }
      visible.set(id, pin);
      if (group) placedGroups.add(group);
      iconSpace.add(spacing);
      space.add(rect);
    }
    const placedNames = new Map<string, PositionedPlace[]>();
    function placeLabel(pin: PositionedPlace, required = false, centered = false): PlaceLabel {
      const { place, x, y } = pin;
      const hidden = { side: '', text: place.name };
      const id = placeKey(place);
      const group = displayGroups.get(id);
      if (group && groupsWithAreaLabels.has(group) && id !== selectedKey) return hidden;
      const nameKey = poiLabelKey(place);
      const matching = placedNames.get(nameKey) ?? [];
      if (!required && matching.some((other) => Math.hypot(x - other.x, y - other.y) < 150)) return hidden;
      const padding = labelPadding;
      const campus = isCampus(place);
      const layoutKey = campus ? 'campus:' + place.name : place.name;
      let layouts = measuredLabels.get(layoutKey);
      if (!layouts) {
        layouts = labelLayouts(place.name, textWidth, rem, campus);
        const shortName = campus ? place.name.match(/\(([A-Z][A-Z0-9&]{1,9})\)$/)?.[1] : undefined;
        if (shortName) layouts.push({ text: shortName, width: textWidth(shortName), lines: 1 });
        if (measuredLabels.size >= 512) measuredLabels.clear();
        measuredLabels.set(layoutKey, layouts);
      }
      for (const layout of layouts) {
        const w = Math.ceil(layout.width);
        const h = layout.lines * rem;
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
          if (id !== selectedKey && !(required && centered) && labelCollides(rect)) continue;
          space.add(rect);
          matching.push(pin);
          placedNames.set(nameKey, matching);
          const bounds = { left: rect.left - x, top: rect.top - y, right: rect.right - x, bottom: rect.bottom - y };
          return { side, text: layout.text, bounds };
        }
      }
      return hidden;
    }
    function placeNewLabels() {
      for (const [id, pin] of visible) {
        if (!labels.has(id)) labels.set(id, placeLabel(pin, isRequired(id)));
      }
    }
    function reserve(pin: PlacedPoi) {
      const { id, label, place, x, y } = pin;
      const group = displayGroups.get(id);
      if (group) placedGroups.add(group);
      if (label.side !== 'center') {
        space.add(pinBounds(x, y));
        iconSpace.add(pinSpacing(x, y, iconSpacing));
      }
      if (!label.bounds) return;
      space.add(translatedBounds(label.bounds, x, y));
      const key = poiLabelKey(place);
      const matching = placedNames.get(key);
      if (matching) matching.push(pin);
      else placedNames.set(key, [pin]);
    }

    function keep(pin: PlacedPoi) {
      reserve(pin);
      visible.set(pin.id, pin);
      labels.set(pin.id, pin.label);
    }

    return { addVisible, keep, labels, placeNewLabels, reserve, space, visible };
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
      const layout = makeLayout(zoom, () => false, new Set());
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
    const { zoom, moving, bounds: [westEdge, southEdge, eastEdge, northEdge], width, height, project, labelCollides, areaLabelIds } = viewport();
    if (!width || !height) return;
    const panning = panFrame || moving;
    // Keep the current pins through an animated zoom, then lay out the final band.
    if (panning && zoom !== layoutZoom) return;
    layoutZoom = zoom;
    if (zoom >= poiOverlayZoom && !placeIndex && !loading) {
      loading = true;
      void poiPlaceIndex().then((index) => {
        placeIndex = index;
        if (index.hasPlaces) onReady?.();
        scheduleLayout();
      }).catch(() => {}).finally(() => { loading = false; });
    }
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
    const inBuffer = ({ x, y }: PositionedPlace) => x >= -buffer && x <= width + buffer && y >= -buffer && y <= height + buffer;
    const foreground = makeLayout(zoom, labelCollides, groupsWithAreaLabels, resultKeys, selectedKey);
    const required = selected ? [selected, ...results] : results;
    const newRequired: PositionedPlace[] = [];
    for (const place of required) {
      const pin = { place, ...project(place.point) };
      if (!inBuffer(pin)) continue;
      const id = placeKey(place);
      const previous = panning ? markers.get(id)?.layout : undefined;
      if (previous) foreground.keep({ ...pin, id, label: previous });
      else newRequired.push(pin);
    }
    for (const pin of newRequired) foreground.addVisible(pin, true);
    foreground.placeNewLabels();
    const { visible, labels } = foreground;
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
            const group = displayGroups.get(id);
            if (id === selectedKey || resultKeys.has(id) || (group && groupsWithAreaLabels.has(group))) continue;
            if (indoorRooms?.has(id)) continue;
            const pin = { place, ...project(place.point) };
            if (!inBuffer(pin)) continue;
            const previous = panning ? markers.get(id)?.layout : undefined;
            if (previous) {
              visible.set(id, pin);
              labels.set(id, previous);
              continue;
            }
            if (!foreground.space.fits(pinBounds(pin.x, pin.y))) continue;
            const bounds = label.bounds && translatedBounds(label.bounds, pin.x, pin.y);
            // Basemap labels may change with the viewport. Hide conflicting text without swapping the POI.
            const fittedLabel = bounds && (!foreground.space.fits(bounds) || labelCollides(bounds))
              ? { side: '', text: label.text } : label;
            visible.set(id, pin);
            labels.set(id, fittedLabel);
          }
        }
      }
    }
    for (const [id, entry] of markers) {
      if (!visible.has(id)) {
        hover.leave(entry.button);
        remove(entry.marker);
        markers.delete(id);
      }
    }
    for (const [id, { place, x, y }] of visible) {
      const layout = labels.get(id)!;
      let entry = markers.get(id);
      if (!entry) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'poi-map-pin';
        button.style.setProperty('--poi-pin-width', `${poiMarkerSize}px`);
        button.style.setProperty('--poi-pin-height', `${poiMarkerHeight}px`);
        button.style.setProperty('--poi-pin-head', `${pinHeadCenter}px`);
        button.style.setProperty('--poi-label-gap', `${labelGap}px`);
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
      if (!entry.symbol.firstChild || entry.place.kind !== place.kind || entry.place.campus !== place.campus
        || entry.place.religion !== place.religion) {
        entry.symbol.replaceChildren(pinSymbol(place));
        entry.button.style.setProperty('--poi-color', poiStyle(place.kind, place.campus).color);
        entry.button.classList.toggle('parking-map-pin', place.kind === 'parking');
        entry.button.classList.toggle('bus-stop-map-pin', place.kind === 'bus_stop');
      }
      if (entry.button.getAttribute('aria-label') !== place.name) entry.button.setAttribute('aria-label', place.name);
      const tabIndex = x >= 0 && x <= width && y >= 0 && y <= height ? 0 : -1;
      if (entry.button.tabIndex !== tabIndex) entry.button.tabIndex = tabIndex;
      entry.place = place;
      entry.layout = layout;
      if (entry.label.textContent !== layout.text) entry.label.textContent = layout.text;
      if (entry.button.dataset.label !== layout.side) entry.button.dataset.label = layout.side;
      entry.button.classList.toggle('result-map-pin', resultKeys.has(id));
      entry.button.classList.toggle('highlighted-result-map-pin', emphasizeResults && resultKeys.has(id));
      highlightPin(entry.button, selectedKey === id);
    }
  }

  function highlightPin(button: HTMLButtonElement, highlighted: boolean) {
    button.classList.toggle('selected-map-pin', highlighted);
    if (highlighted) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }

  return {
    scheduleLayout,
    schedulePan,
    setIndoorRooms(places?: ReadonlySet<string>) {
      indoorRooms = places;
      scheduleLayout();
    },
    setResults(next: Place[], emphasize = false) {
      results = next.filter((place) => !isLocality(place));
      emphasizeResults = emphasize;
      scheduleLayout();
    },
    select(place?: Place) {
      const previous = selected && markers.get(placeKey(selected));
      selected = place;
      if (previous) highlightPin(previous.button, false);
      const next = place && markers.get(placeKey(place));
      if (next) highlightPin(next.button, true);
      scheduleLayout();
    },
  };
}

export function mapPadding(extra = 0) {
  const map = document.getElementById('map')!.getBoundingClientRect();
  const panel = document.getElementById('results-panel')!.getBoundingClientRect();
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

export function mapOffset(): Point {
  const padding = mapPadding();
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

export function routeChoiceBadges(choices: Journey[], active: Journey | undefined, select?: (journey: Journey) => void) {
  if (!select || choices.length < 2) return [];
  return choices.flatMap((journey, index) => {
    const lines = routeLines(journey).features.map((feature) => feature.geometry.coordinates);
    const points = lines.reduce((longest, line) => line.length > longest.length ? line : longest, []);
    if (!points.length) return [];
    const [lon, lat] = points[Math.floor(points.length * (0.28 + index * 0.095))];
    const point: Point = [lon, lat];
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
    return [{ point, button }];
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
