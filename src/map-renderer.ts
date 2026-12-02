import type { FeatureCollection, LineString, Point as GeoJSONPoint } from 'geojson';
import type { Theme } from './map-style';
import { decodeLine } from './motis';
import type { Journey } from './motis';
import type { Place, Point } from './places';
import { osmFeature, poiPlaces } from './places';
import { poiIcon, poiStyle } from './poi-symbols';

export type MapClick = (point: Point, place?: Place) => void;
export type Vehicles = FeatureCollection<GeoJSONPoint>;

export interface MapView {
  center(): Point;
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

export const poiMarkerSize = 22;
export const poiOverlayZoom = 13.5;

type Viewport = {
  zoom: number;
  bounds: [number, number, number, number];
  width: number;
  height: number;
  project: (point: Point) => { x: number; y: number };
};

type Rect = { left: number; top: number; right: number; bottom: number };
type PositionedPlace = { place: Place; x: number; y: number };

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
  let places: Place[] = [];
  let loading = false;
  let loaded = false;
  let results: Place[] = [];
  let selected: Place | undefined;
  const catalogIds = new Map<string, string>();
  const markers = new Map<string, {
    place: Place; point: Point; marker: Marker; button: HTMLButtonElement; symbol: HTMLSpanElement; label: HTMLSpanElement;
  }>();
  const measure = document.createElement('canvas').getContext('2d');
  const placeKey = (place: Place) => osmFeature(place) ?? catalogIds.get(place.id) ?? place.id;

  function update() {
    const { zoom, bounds: [west, south, east, north], width, height, project } = viewport();
    if (zoom >= poiOverlayZoom && !loaded && !loading) {
      loading = true;
      void poiPlaces().then((data) => {
        places = data;
        for (const place of data) {
          if (place.osm) catalogIds.set(place.id, place.osm);
        }
        loaded = true;
        if (places.length) onReady?.();
        update();
      }).catch(() => {}).finally(() => { loading = false; });
    }
    const cells = new Map<string, PositionedPlace & { priority: number }>();
    if (zoom >= poiOverlayZoom) for (const place of places) {
      const [lon, lat] = place.point;
      if (lon < west || lon > east || lat < south || lat > north) continue;
      const minZoom = poiStyle(place.kind).zoom;
      if (zoom < minZoom) continue;
      const { x, y } = project(place.point);
      const size = 40;
      const key = Math.floor(x / size) + ':' + Math.floor(y / size);
      const distance = Math.hypot(x % size - size / 2, y % size - size / 2);
      const priority = minZoom + distance / 100;
      if ((cells.get(key)?.priority ?? Infinity) > priority) cells.set(key, { place, x, y, priority });
    }
    const inView = ({ x, y }: PositionedPlace) => x >= 0 && x <= width && y >= 0 && y <= height;
    const resultKeys = new Set(results.map(placeKey));
    const selectedKey = selected && placeKey(selected);
    const visible = new Map<string, PositionedPlace>();
    const space = screenSpace();
    function addVisible(pin: PositionedPlace, required = false) {
      const id = placeKey(pin.place);
      if (visible.has(id) || !inView(pin)) return;
      const { x, y } = pin;
      const rect = { left: x - 13, top: y - 13, right: x + 13, bottom: y + 13 };
      if (!required && !space.fits(rect)) return;
      visible.set(id, pin);
      space.add(rect);
    }
    for (const place of results) addVisible({ place, ...project(place.point) }, true);
    for (const pin of [...cells.values()].sort((a, b) => a.priority - b.priority)) addVisible(pin);

    const root = getComputedStyle(document.documentElement);
    const rem = Number.parseFloat(root.fontSize);
    if (measure) measure.font = '600 ' + rem * 0.875 + 'px ' + root.fontFamily;
    function labelSide({ place, x, y }: PositionedPlace) {
      const textWidth = measure?.measureText(place.name).width ?? place.name.length * 7;
      const maxWidth = rem * 10;
      const w = Math.ceil(Math.min(textWidth, maxWidth) + 6);
      const h = rem * (textWidth > maxWidth ? 2.5 : 1.25);
      const gap = 16;
      const positions = [
        { side: 'right', left: x + gap, top: y - h / 2 },
        { side: 'left', left: x - gap - w, top: y - h / 2 },
        { side: 'below', left: x - w / 2, top: y + gap },
        { side: 'above', left: x - w / 2, top: y - gap - h },
      ];
      for (const { side, left, top } of positions) {
        const rect = { left, top, right: left + w, bottom: top + h };
        if (left < 0 || top < 0 || rect.right > width || rect.bottom > height || !space.fits(rect)) continue;
        space.add(rect);
        return side;
      }
      return '';
    }
    const labels = new Map([...visible].map(([id, pin]) => [id, labelSide(pin)]));
    // A selected place outside the ordinary layout must not displace any nearby marks or labels.
    if (selected && selectedKey && !visible.has(selectedKey)) {
      const pin = { place: selected, ...project(selected.point) };
      if (inView(pin)) {
        visible.set(selectedKey, pin);
        labels.set(selectedKey, labelSide(pin));
      }
    }
    for (const [id, entry] of markers) {
      const pin = visible.get(id);
      if (!pin || pin.place.point[0] !== entry.point[0] || pin.place.point[1] !== entry.point[1]) {
        remove(entry.marker);
        markers.delete(id);
      }
    }
    for (const [id, { place }] of visible) {
      let entry = markers.get(id);
      if (!entry) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'poi-map-pin';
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
        entry.symbol.replaceChildren(poiIcon(place.kind));
        entry.button.style.setProperty('--poi-color', poiStyle(place.kind).color);
        entry.button.title = place.name;
        entry.button.setAttribute('aria-label', place.name);
        entry.label.textContent = place.name;
      }
      entry.place = selectedKey === id && selected ? selected : place;
      entry.button.dataset.label = labels.get(id) ?? '';
      entry.button.classList.toggle('result-map-pin', resultKeys.has(id));
      entry.button.classList.toggle('selected-map-pin', selectedKey === id);
      if (selectedKey === id) entry.button.setAttribute('aria-current', 'true');
      else entry.button.removeAttribute('aria-current');
    }
  }

  return {
    update,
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
  if (matchMedia('(max-width: 720px)').matches) {
    return {
      top: Math.min(170, map.height * 0.28),
      bottom: panel.height && panel.bottom < map.bottom ? map.bottom - panel.top + 24 : 86,
      left: 24, right: 24,
    };
  }
  return { top: 82, bottom: 56, left: panel.width ? panel.right - map.left + 24 : 48, right: 76 };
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
