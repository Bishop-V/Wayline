import type { FeatureCollection, LineString, Point as GeoJSONPoint } from 'geojson';
import type { Theme } from './map-style';
import { campusKinds } from './map-style';
import { decodeLine } from './motis';
import type { Journey } from './motis';
import type { Place, Point } from './places';
import { osmFeature, poiPlaces } from './places';
import { poiIcon, poiMinZoom, poiStyle } from './poi-symbols';

export type MapClick = (point: Point, place?: Place) => void;
export type Vehicles = FeatureCollection<GeoJSONPoint>;

export interface MapView {
  center(): Point;
  browseViewport(): { center: Point; zoom: number };
  fitPlaces(places: Place[]): void;
  zoomIn(): void;
  zoomOut(): void;
  reset(): void;
  showTrains(visible: boolean): void;
  setVehicles(data: Vehicles): void;
  setTheme(theme: Theme): void;
  setResultPins(places: Place[]): void;
  mark(point: Point, fly?: boolean, place?: Place): void;
  setRoute(journey?: Journey): void;
  whenReady(callback: () => void): void;
  onMoveEnd(callback: () => void): void;
}

export const browseMaxZoom = 13.5;

export const poiMarkerSize = 22;
export const poiOverlayZoom = 10.5;
const pinCollisionRadius = poiMarkerSize / 2 + 4;
const labelPadding = 3;
const labelGap = pinCollisionRadius + labelPadding;

type Viewport = {
  zoom: number;
  bounds: [number, number, number, number];
  width: number;
  height: number;
  project: (point: Point) => { x: number; y: number };
  labelCollides: (rect: Rect) => boolean;
};

type Rect = { left: number; top: number; right: number; bottom: number };
type PositionedPlace = { place: Place; x: number; y: number; offset?: Point };
type IndexedPlace = { place: Place; priority: number; order: number; key: string };
type PlaceLabel = { side: string; text: string };
type LabelLayout = { text: string; width: number; lines: number };
const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : undefined;
const pinAnchor: Point[] = [[0, 0]];
const pinDirections: Point[] = [[0, -1], [0, 1], [-1, 0], [1, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]];
const landmarkOffsets: Point[] = [...pinAnchor, ...pinDirections.map(([x, y]): Point => [x * 14, y * 14])];
const pinOffsets: Point[] = [...pinAnchor, ...[24, 36, 48].flatMap((distance) =>
  pinDirections.map(([x, y]): Point => [x * distance, y * distance]))];
const placeCell = (coordinate: number) => Math.floor(coordinate * 20);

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
  if (single.width > rem * 13) {
    const maxWidth = rem * 8;
    let prefix = '';
    const characters = segmenter ? Array.from(segmenter.segment(line), ({ segment }) => segment) : line;
    for (const segment of characters) {
      if (width(prefix + segment + '…') > maxWidth) break;
      prefix += segment;
    }
    const lastSpace = prefix.lastIndexOf(' ');
    if (lastSpace >= prefix.length / 2) prefix = prefix.slice(0, lastSpace);
    const text = prefix.trimEnd() + '…';
    fitting.push({ text, width: width(text), lines: 1 });
  }
  return fitting;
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
  remove: (marker: Marker) => void,
  click: MapClick,
  onReady?: () => void,
) {
  let loading = false;
  let loaded = false;
  let results: Place[] = [];
  let selected: Place | undefined;
  let layoutPaused = false;
  let layoutTimer: number | undefined;
  let layoutZoom: number | undefined;
  const catalogIds = new Map<string, string>();
  const placeCells = new Map<string, IndexedPlace[]>();
  const markers = new Map<string, {
    place: Place; point: Point; marker: Marker; button: HTMLButtonElement; symbol: HTMLSpanElement; label: HTMLSpanElement;
    offset?: Point;
  }>();
  const measure = document.createElement('canvas').getContext('2d');
  const measuredLabels = new Map<string, LabelLayout[]>();
  let labelFont = '';
  const placeKey = (place: Place) => osmFeature(place) ?? catalogIds.get(place.id) ?? place.id;

  function pauseLayout() {
    window.clearTimeout(layoutTimer);
    layoutPaused = true;
  }

  function scheduleLayout() {
    // The markers follow the camera. Wait for label placement to settle before changing the overlay.
    pauseLayout();
    layoutTimer = window.setTimeout(() => {
      layoutPaused = false;
      update();
    }, 120);
  }

  function update() {
    const { zoom, bounds: [west, south, east, north], width, height, project, labelCollides } = viewport();
    const sameZoom = zoom === layoutZoom;
    layoutZoom = zoom;
    if (zoom >= poiOverlayZoom && !loaded && !loading) {
      loading = true;
      void poiPlaces().then((places) => {
        for (const [order, place] of places.entries()) {
          if (place.osm) catalogIds.set(place.id, place.osm);
          const [lon, lat] = place.point;
          const cell = placeCell(lon) + ':' + placeCell(lat);
          const entry = { place, order, priority: poiMinZoom(place), key: placeKey(place) };
          const bucket = placeCells.get(cell);
          if (bucket) bucket.push(entry);
          else placeCells.set(cell, [entry]);
        }
        loaded = true;
        if (places.length) onReady?.();
        if (!layoutPaused) update();
      }).catch(() => {}).finally(() => { loading = false; });
    }
    const candidates: (IndexedPlace & { x: number; y: number })[] = [];
    if (loaded && zoom >= poiOverlayZoom) {
      const right = placeCell(east);
      const top = placeCell(north);
      for (let x = placeCell(west); x <= right; x++) {
        for (let y = placeCell(south); y <= top; y++) {
          const bucket = placeCells.get(x + ':' + y);
          if (!bucket) continue;
          for (const entry of bucket) {
            if (zoom < entry.priority) continue;
            const [lon, lat] = entry.place.point;
            if (lon < west || lon > east || lat < south || lat > north) continue;
            candidates.push({ ...entry, ...project(entry.place.point) });
          }
        }
      }
    }
    if (!candidates.length && !results.length && !selected && !markers.size) return;
    const inView = ({ x, y }: PositionedPlace) => x >= 0 && x <= width && y >= 0 && y <= height;
    const resultKeys = new Set(results.map(placeKey));
    const selectedKey = selected && placeKey(selected);
    const visible = new Map<string, PositionedPlace>();
    const labels = new Map<string, PlaceLabel>();
    const space = screenSpace();
    const iconSpace = screenSpace();
    const overview = zoom < 13.5;
    const iconSpacing = zoom < 16 ? Math.max(18, 64 - (zoom - poiOverlayZoom) * 13) : 15;
    function addVisible(anchor: PositionedPlace, required = false) {
      const id = placeKey(anchor.place);
      if (visible.has(id) || !inView(anchor)) return;
      const radius = pinCollisionRadius;
      const offsets = required ? pinOffsets : overview || poiMinZoom(anchor.place) < 13 ? landmarkOffsets : pinAnchor;
      const previous = sameZoom ? markers.get(id)?.offset : undefined;
      const previousIndex = previous ? offsets.findIndex(([x, y]) => x === previous[0] && y === previous[1]) : -1;
      const placements = previousIndex > 0
        ? [offsets[previousIndex], ...offsets.slice(0, previousIndex), ...offsets.slice(previousIndex + 1)]
        : offsets;
      for (const [dx, dy] of placements) {
        const pin: PositionedPlace = { place: anchor.place, x: anchor.x + dx, y: anchor.y + dy, offset: [dx, dy] };
        const { x, y } = pin;
        const rect = { left: x - radius, top: y - radius, right: x + radius, bottom: y + radius };
        const spacing = { left: x - iconSpacing, top: y - iconSpacing, right: x + iconSpacing, bottom: y + iconSpacing };
        if (!inView(pin) || !space.fits(rect) || (!required && !iconSpace.fits(spacing)) || labelCollides(rect)) continue;
        if (overview && !required) {
          const label = placeLabel(pin);
          if (!label.side) continue;
          labels.set(id, label);
        }
        visible.set(id, pin);
        iconSpace.add(spacing);
        space.add(rect);
        return pin;
      }
    }
    const root = getComputedStyle(document.documentElement);
    const rem = Number.parseFloat(root.fontSize);
    const fontSize = rem * 0.8125;
    const font = `600 ${fontSize}px ${root.fontFamily}`;
    if (labelFont !== font) {
      labelFont = font;
      if (measure) measure.font = font;
      measuredLabels.clear();
    }
    const textWidth = (text: string) => measure?.measureText(text).width ?? text.length * fontSize * 0.6;
    const placedNames = new Map<string, PositionedPlace[]>();
    function placeLabel(pin: PositionedPlace, required = false): PlaceLabel {
      const { place, x, y } = pin;
      const hidden = { side: '', text: place.name };
      const nameKey = `${place.kind}:${place.name.toLowerCase()}`;
      const matching = placedNames.get(nameKey) ?? [];
      if (!required && matching.some((other) => Math.hypot(x - other.x, y - other.y) < 150)) return hidden;
      const gap = labelGap;
      const padding = labelPadding;
      const campus = campusKinds.includes(place.kind);
      const layoutKey = campus ? 'campus:' + place.name : place.name;
      let layouts = measuredLabels.get(layoutKey);
      if (!layouts) {
        layouts = labelLayouts(place.name, textWidth, rem, campus);
        if (measuredLabels.size >= 512) measuredLabels.clear();
        measuredLabels.set(layoutKey, layouts);
      }
      for (const layout of layouts) {
        const w = Math.ceil(layout.width);
        const h = layout.lines * rem;
        const positions = [
          { side: 'right', left: x + gap, top: y - h / 2 },
          { side: 'left', left: x - gap - w, top: y - h / 2 },
          { side: 'below', left: x - w / 2, top: y + gap },
          { side: 'above', left: x - w / 2, top: y - gap - h },
        ];
        const previousSide = markers.get(placeKey(place))?.button.dataset.label;
        const previousIndex = positions.findIndex(({ side }) => side === previousSide);
        if (previousIndex > 0) positions.unshift(...positions.splice(previousIndex, 1));
        for (const { side, left, top } of positions) {
          const rect = { left: left - padding, top: top - padding, right: left + w + padding, bottom: top + h + padding };
          if (rect.left < 0 || rect.top < 0 || rect.right > width || rect.bottom > height || !space.fits(rect) || labelCollides(rect)) continue;
          space.add(rect);
          matching.push(pin);
          placedNames.set(nameKey, matching);
          return { side, text: layout.text };
        }
      }
      return hidden;
    }
    function placeNewLabels() {
      for (const [id, pin] of visible) {
        if (!labels.has(id)) labels.set(id, placeLabel(pin, resultKeys.has(id)));
      }
    }
    for (const place of results) addVisible({ place, ...project(place.point) }, true);
    const ordered = candidates.sort((a, b) => a.priority - b.priority ||
      (sameZoom ? Number(markers.has(b.key)) - Number(markers.has(a.key)) : 0) ||
      Number(!!b.place.wikidata) - Number(!!a.place.wikidata) || a.order - b.order);
    if (overview) placeNewLabels();
    // Reserve space for landmark names before admitting street-level businesses and stops.
    for (const pin of ordered) if (pin.priority < 15) addVisible(pin);
    placeNewLabels();
    for (const pin of ordered) if (pin.place.campus) addVisible(pin);
    placeNewLabels();
    for (const pin of ordered) if (pin.priority >= 15 && !pin.place.campus) addVisible(pin);
    placeNewLabels();
    // A selected place outside the ordinary layout must not displace any nearby marks or labels.
    if (selected && selectedKey && !visible.has(selectedKey)) {
      const pin = addVisible({ place: selected, ...project(selected.point) }, true);
      if (pin) labels.set(selectedKey, placeLabel(pin, true));
    }
    for (const [id, entry] of markers) {
      const pin = visible.get(id);
      if (!pin || pin.place.point[0] !== entry.point[0] || pin.place.point[1] !== entry.point[1]) {
        remove(entry.marker);
        markers.delete(id);
      }
    }
    for (const [id, { place, offset }] of visible) {
      let entry = markers.get(id);
      if (!entry) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'poi-map-pin';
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
          if (current) click(current.point, current);
        });
        entry = { place, point: place.point, button, symbol, label, marker: add(place.point, button) };
        markers.set(id, entry);
      }
      if (!entry.label.textContent || entry.place.name !== place.name || entry.place.kind !== place.kind) {
        entry.symbol.replaceChildren(poiIcon(place.kind, place.campus));
        entry.button.style.setProperty('--poi-color', poiStyle(place.kind, place.campus).color);
        entry.button.title = place.name;
        entry.button.setAttribute('aria-label', place.name);
      }
      entry.place = selectedKey === id && selected ? selected : place;
      entry.offset = offset;
      const translate = offset && (offset[0] || offset[1]) ? `${offset[0]}px ${offset[1]}px` : '';
      if (entry.button.style.translate !== translate) entry.button.style.translate = translate;
      const label = labels.get(id)!;
      if (entry.label.textContent !== label.text) entry.label.textContent = label.text;
      if (entry.button.dataset.label !== label.side) entry.button.dataset.label = label.side;
      entry.button.classList.toggle('result-map-pin', resultKeys.has(id));
      entry.button.classList.toggle('selected-map-pin', selectedKey === id);
      if (selectedKey === id) entry.button.setAttribute('aria-current', 'true');
      else entry.button.removeAttribute('aria-current');
    }
  }

  return {
    pauseLayout,
    scheduleLayout,
    setResults(next: Place[]) {
      results = next;
      update();
    },
    select(place?: Place) {
      selected = place;
      update();
    },
  };
}

export function mapPadding() {
  const map = document.getElementById('map')!.getBoundingClientRect();
  const panel = document.getElementById('results-panel')!.getBoundingClientRect();
  const sidebarWidth = document.getElementById('map-sidebar')?.offsetWidth ?? 0;
  if (matchMedia('(max-width: 720px)').matches) {
    return {
      top: Math.min(170, map.height * 0.28),
      bottom: panel.height && panel.bottom < map.bottom ? map.bottom - panel.top + 24 : 86,
      left: sidebarWidth + 24, right: 24,
    };
  }
  return { top: 82, bottom: 56, left: panel.width ? panel.right - map.left + 24 : Math.max(48, sidebarWidth + 24), right: 76 };
}

export function mapOffset(): Point {
  const padding = mapPadding();
  return [(padding.left - padding.right) / 2, (padding.top - padding.bottom) / 2];
}

const routeColors: Record<string, string> = { WALK: '#77539c', BIKE: '#17765d', CAR: '#3269aa' };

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
