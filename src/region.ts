import region from '../config/region.json';
import type { Point } from './places';

/** West, south, east, north in degrees. */
export type Bounds = readonly [number, number, number, number];
/** A capability that a deployment provides only in some areas. */
export type Service = 'search' | 'routing' | 'transit';
export type CoverageArea = { id: string; name: string; bounds: Bounds; services: readonly Service[] };

const base = new URL(import.meta.env.BASE_URL, document.baseURI);

export const asset = (file: string) => new URL('maps/' + file, base).href;
export const basemapArchive = asset(import.meta.env.WAYLINE_ARCHIVE ?? region.archive);
/** A basemap served from an archive larger than the region, set by building with WAYLINE_BASEMAP. */
export const onlineBasemap = import.meta.env.WAYLINE_ONLINE_BASEMAP as {
  name: string;
  center: Point;
  zoom: number;
  minZoom: number;
  wrap: boolean;
} | null;
/** Motorways, trunk and primary roads for the zoomed-out map, when the server has built them. */
/** Whether this site was built for a Wayline server that serves its places through its API, with no place files under maps/. */
export const serverData = import.meta.env.WAYLINE_SERVER_DATA === true;
export const mainRoadsArchive = import.meta.env.WAYLINE_MAIN_ROADS ? asset(import.meta.env.WAYLINE_MAIN_ROADS as string) : undefined;
export const photoAsset = (file: string) => new URL('place-photos/' + file, base).href;

/** Where the basemap draws. The camera, pins, shared links and dropped pins use this extent. */
export const mapBounds = region.mapBounds as unknown as Bounds;
export const mapMinZoom = region.minZoom;
/** Where search, routing and transit services are available, independently of the map extent. */
export const coverage = region.coverage as unknown as readonly CoverageArea[];

const within = ([west, south, east, north]: Bounds, [lon, lat]: Point) =>
  lon >= west && lon <= east && lat >= south && lat <= north;

/** True when the basemap covers the point. A worldwide online basemap covers any point the map can show. */
export function onMap(point: Point) {
  if (onlineBasemap?.wrap) return Math.abs(point[0]) <= 180 && Math.abs(point[1]) <= 85.05112878;
  return within(mapBounds, point);
}

/** The coverage area that provides a service at the point, if any. */
export function coverageAt(point: Point, service: Service) {
  return coverage.find((area) => area.services.includes(service) && within(area.bounds, point));
}

/** True inside any of the configured region's coverage areas, where region-wide facts such as its province apply. */
export const inRegion = (point: Point) => coverage.some((area) => within(area.bounds, point));

/** The names of the areas that provide a service, for messages such as "within Calgary and Edmonton". */
export function coverageNames(service: Service) {
  const names = coverage.filter((area) => area.services.includes(service)).map((area) => area.name);
  return new Intl.ListFormat('en', { type: 'conjunction' }).format(names);
}

let statusTimer: number | undefined;

export function showMapStatus(text: string, options?: { dismissible?: boolean; autoHideMs?: number }) {
  const status = document.querySelector<HTMLElement>('#map-status');
  if (!status) return;
  window.clearTimeout(statusTimer);
  statusTimer = undefined;
  status.hidden = !text;
  if (!text) {
    status.replaceChildren();
    return;
  }
  const message = document.createElement('span');
  message.className = 'map-status-text';
  message.textContent = text;
  if (options?.dismissible) {
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'map-status-dismiss';
    close.setAttribute('aria-label', 'Dismiss message');
    close.textContent = '×';
    close.addEventListener('click', () => showMapStatus(''));
    status.replaceChildren(message, close);
  } else {
    status.replaceChildren(message);
  }
  if (options?.autoHideMs && options.autoHideMs > 0) {
    statusTimer = window.setTimeout(() => showMapStatus(''), options.autoHideMs);
  }
}
