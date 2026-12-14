import type { Point } from './places';
import { onMap } from './region';

/** Where the map first opens, in MapLibre zoom levels. */
export type StartView = { center: Point; zoom: number };

/** The zoom the map opens at, and moves to, for the person's own location. */
export const locationZoom = 14.5;

const viewKey = 'wayline:last-view';
const locationKey = 'wayline:last-location';

function read(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; }
}

function write(key: string, value: unknown) {
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch { /* Storage is optional, as in private browsing. */ }
}

const isPoint = (value: unknown): value is Point => Array.isArray(value) && value.length === 2
  && value.every((part) => typeof part === 'number' && Number.isFinite(part));

/** The view the person last left the map at on this device, if it's still on the map. */
export function savedView(): StartView | undefined {
  const value = read(viewKey) as Partial<StartView> | null;
  if (!value || !isPoint(value.center) || typeof value.zoom !== 'number' || !onMap(value.center)) return;
  return { center: value.center, zoom: value.zoom };
}

export function saveView(center: Point, zoom: number) {
  write(viewKey, { center: center.map((part) => Math.round(part * 1e5) / 1e5), zoom: Math.round(zoom * 100) / 100 });
}

/** The person's last known position on this device. It's kept only while location is allowed. */
export function savedLocation(): Point | undefined {
  const value = read(locationKey);
  return isPoint(value) && onMap(value) ? value : undefined;
}

export function saveLocation(point?: Point) {
  // About 100 m is enough to open the map in the right place.
  write(locationKey, point && point.map((part) => Math.round(part * 1e3) / 1e3));
}

/**
 * Where to open the map, as Google Maps does: at the person's last known position when location is allowed,
 * otherwise where they last left the map, otherwise the map's own default (undefined).
 */
export function startView(locationAllowed: boolean): StartView | undefined {
  const location = locationAllowed ? savedLocation() : undefined;
  if (location) return { center: location, zoom: locationZoom };
  return savedView();
}

/**
 * Whether moving the camera from one view to another is too far to animate. A long fly, or a zoom from a
 * continent down to streets, reads as a jarring rush, so far moves jump straight there instead.
 * distancePx is how far the target is from the view's centre, in screen pixels at the current zoom.
 */
export function tooFarToAnimate(distancePx: number, viewportPx: number, zoomChange: number) {
  return Math.abs(zoomChange) > 3 || distancePx > viewportPx * 1.5;
}
