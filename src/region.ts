import region from '../config/region.json';
import type { Point } from './places';

const base = new URL(import.meta.env.BASE_URL, document.baseURI);
const [west, south, east, north] = region.bounds;

export const asset = (file: string) => new URL('maps/' + file, base).href;
export const basemapArchive = asset(import.meta.env.WAYLINE_ARCHIVE ?? region.archive);
export const onlineBasemap = import.meta.env.WAYLINE_ONLINE_BASEMAP as {
  name: string;
  center: Point;
  zoom: number;
  minZoom: number;
  wrap: boolean;
} | null;
export const photoAsset = (file: string) => new URL('place-photos/' + file, base).href;

export function supportedPoint([lon, lat]: Point) {
  return lon >= west && lon <= east && lat >= south && lat <= north;
}

export function basemapPoint(point: Point) {
  if (!onlineBasemap) return supportedPoint(point);
  const [lon, lat] = point;
  return Math.abs(lon) <= 180 && Math.abs(lat) <= 85.05112878;
}

export function showMapStatus(text: string) {
  const status = document.querySelector<HTMLElement>('#map-status')!;
  status.textContent = text;
  status.hidden = !text;
}
