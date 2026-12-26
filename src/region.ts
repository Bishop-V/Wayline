import region from '../config/region.json';
import { timeZoneAt } from './region-time';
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
/** The side streets for city zoom, when the server has built them. */
export const sideStreetsArchive = import.meta.env.WAYLINE_SIDE_STREETS ? asset(import.meta.env.WAYLINE_SIDE_STREETS as string) : undefined;
export const photoAsset = (file: string) => new URL('place-photos/' + file, base).href;

/** Where the basemap draws. The camera, pins, shared links and dropped pins use this extent. */
export const mapBounds = region.mapBounds as unknown as Bounds;
export const mapMinZoom = region.minZoom;
const builtInCoverage = region.coverage as unknown as readonly CoverageArea[];

const within = ([west, south, east, north]: Bounds, [lon, lat]: Point) =>
  lon >= west && lon <= east && lat >= south && lat <= north;

/** True when the basemap covers the point. A worldwide online basemap covers any point the map can show. */
export function onMap(point: Point) {
  if (onlineBasemap?.wrap) return Math.abs(point[0]) <= 180 && Math.abs(point[1]) <= 85.05112878;
  return within(mapBounds, point);
}

/** A GeoJSON MultiPolygon's coordinates: polygons, each an outer ring and any holes in it. */
type Polygons = readonly (readonly (readonly (readonly number[])[])[])[];
type Stated = { polygons: Polygons } | undefined;
/** What a Wayline server says it covers, as `/meta` states it. */
export type ServerCoverage = {
  coverage?: { coordinates: Polygons } | null;
  module_coverage?: Record<string, { coordinates: Polygons }>;
};

const services: readonly Service[] = ['search', 'routing', 'transit'];
/**
 * A site built for a Wayline server takes its coverage from that server, never from the region file built into it.
 * Nothing stated is no limit, which is also all that's known before the server has answered.
 */
let fromServer: Partial<Record<Service, Stated>> | undefined = serverData ? {} : undefined;
const serverAreas = new Map<Service, CoverageArea>();

/** Takes the coverage from what the server says of itself. */
export function useServerCoverage(server: ServerCoverage) {
  fromServer = Object.fromEntries(services.map((service) => {
    const stated = server.module_coverage?.[service] ?? server.coverage;
    return [service, stated ? { polygons: stated.coordinates } : undefined];
  }));
}

/**
 * The box around what a Wayline server states it covers, for where the map opens before anything else is known.
 * Undefined when the server states nothing, or what it states spans most of the way around the world.
 */
export function coveredBounds(): Bounds | undefined {
  const points = fromServer?.search?.polygons.flatMap(([outer]) => outer);
  if (!points?.length) return;
  let [west, south, east, north] = [180, 90, -180, -90];
  for (const [lon, lat] of points) {
    [west, south, east, north] = [Math.min(west, lon), Math.min(south, lat), Math.max(east, lon), Math.max(north, lat)];
  }
  return east - west <= 180 ? [west, south, east, north] : undefined;
}

/** Whether a point is inside a ring, by how many of its edges a line east of the point crosses. */
function inRing([lon, lat]: Point, ring: readonly (readonly number[])[]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[j];
    if ((y1 > lat) !== (y2 > lat) && lon < x1 + ((lat - y1) / (y2 - y1)) * (x2 - x1)) inside = !inside;
  }
  return inside;
}

/** Inside a polygon's outer ring and none of its holes. */
const inPolygons = (point: Point, polygons: Polygons) => polygons.some(([outer, ...holes]) =>
  inRing(point, outer) && !holes.some((hole) => inRing(point, hole)));

/**
 * The coverage area that provides a service at the point, if any. A server that states no coverage provides it
 * everywhere, and the server itself refuses what it can't do.
 */
export function coverageAt(point: Point, service: Service): CoverageArea | undefined {
  if (!fromServer) return builtInCoverage.find((area) => area.services.includes(service) && within(area.bounds, point));
  const stated = fromServer[service];
  if (stated && !inPolygons(point, stated.polygons)) return;
  // One area for each service, so that two stops inside it are seen to be in the same one.
  let area = serverAreas.get(service);
  if (!area) {
    area = { id: 'server', name: 'this server’s area', bounds: [-180, -90, 180, 90], services: [service] };
    serverAreas.set(service, area);
  }
  return area;
}

/**
 * Whether this server's own index is known to cover the point, so that its answers there stand for the worldwide
 * geocoder's too. Unlike `coverageAt`, it takes a stated area: a server that states none may hold very little.
 */
export function indexedAt(point: Point) {
  if (!fromServer) return Boolean(coverageAt(point, 'search'));
  const stated = fromServer.search;
  return Boolean(stated && inPolygons(point, stated.polygons));
}

/**
 * True inside the built-in region's coverage, where its region-wide facts such as its province apply. A server's
 * places say their own area, so a site built for one has no such facts.
 */
export const inRegion = (point: Point) => !fromServer && builtInCoverage.some((area) => within(area.bounds, point));

/** The names of the built-in areas that provide a service, or undefined when the server says what is covered. */
export function coverageNames(service: Service) {
  if (fromServer) return;
  const names = builtInCoverage.filter((area) => area.services.includes(service)).map((area) => area.name);
  return new Intl.ListFormat('en', { type: 'conjunction' }).format(names);
}

/**
 * What to call the clock that a stop's departure times are on, when the stop is in the built-in region and shares
 * its time zone. A server's site has no built-in region to name.
 */
export const regionClockLabel = (point: Point) =>
  inRegion(point) && timeZoneAt(point) === region.timeZone ? region.name + ' time' : undefined;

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
