// Distances for the map's "Measure distance" tool, like Google Maps: a path of clicked points and its total length.
import { defaultDistanceUnits, resolveDistanceUnits } from './distance-units';
import type { ResolvedDistanceUnits } from './distance-units';
import type { Point } from './places';

export type DistanceUnits = ResolvedDistanceUnits;

const earthRadius = 6_371_008.8;
const metresPerMile = 1609.344;
const metresPerFoot = 0.3048;

/** The great-circle distance between two points, in metres. */
export function distanceBetween([lon1, lat1]: Point, [lon2, lat2]: Point) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * earthRadius * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** The length of a path through the points, in metres (including the closing edge when closed). */
export function pathLength(points: readonly Point[], closed = false) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += distanceBetween(points[i - 1], points[i]);
  if (closed && points.length >= 3) total += distanceBetween(points[points.length - 1], points[0]);
  return total;
}

/**
 * The geodesic area enclosed by a closed ring of points, in square metres (Chamberlain-Duquette spherical excess).
 * Returns 0 when fewer than 3 points are given.
 */
export function polygonArea(points: readonly Point[]) {
  if (points.length < 3) return 0;
  const rad = Math.PI / 180;
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const [lon1, lat1] = points[i];
    const [lon2, lat2] = points[(i + 1) % points.length];
    let dLon = (lon2 - lon1) * rad;
    if (dLon > Math.PI) dLon -= 2 * Math.PI;
    else if (dLon < -Math.PI) dLon += 2 * Math.PI;
    sum += dLon * (2 + Math.sin(lat1 * rad) + Math.sin(lat2 * rad));
  }
  return Math.abs((sum * earthRadius * earthRadius) / 2);
}

/** The default unit Wayline's routes use, from the server's routing settings. */
export const distanceUnits: DistanceUnits = defaultDistanceUnits;

const twoPlaces = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const squareMetresPerFoot = metresPerFoot * metresPerFoot;
const squareFeetPerMile = 5280 * 5280;

function metric(metres: number) {
  return metres < 1000 ? whole.format(metres) + ' m' : twoPlaces.format(metres / 1000) + ' km';
}
function imperial(metres: number) {
  // Short paths read better in feet, up to a thousand of them.
  return metres < 1000 * metresPerFoot ? whole.format(metres / metresPerFoot) + ' ft' : twoPlaces.format(metres / metresPerMile) + ' mi';
}
function metricArea(squareMetres: number) {
  return squareMetres < 1_000_000
    ? twoPlaces.format(squareMetres) + ' m²'
    : twoPlaces.format(squareMetres / 1_000_000) + ' km²';
}
function imperialArea(squareMetres: number) {
  const squareFeet = squareMetres / squareMetresPerFoot;
  return squareFeet < squareFeetPerMile
    ? twoPlaces.format(squareFeet) + ' ft²'
    : twoPlaces.format(squareFeet / squareFeetPerMile) + ' mi²';
}

/** "1.23 km (0.76 mi)": the chosen unit first, then the other one, as Google Maps shows a measured path. */
export function formatMeasuredDistance(metres: number, units: DistanceUnits = resolveDistanceUnits()) {
  const [first, second] = units === 'miles' ? [imperial, metric] : [metric, imperial];
  return `${first(metres)} (${second(metres)})`;
}

/** Short label for the running total pill beside the last measured point on the map. */
export function formatShortMeasuredDistance(metres: number, units: DistanceUnits = resolveDistanceUnits()) {
  return units === 'miles' ? imperial(metres) : metric(metres);
}

/** "25,314.89 m² (272,487.21 ft²)": the chosen unit first, then the other one, when a measured loop is closed. */
export function formatMeasuredArea(squareMetres: number, units: DistanceUnits = resolveDistanceUnits()) {
  const [first, second] = units === 'miles' ? [imperialArea, metricArea] : [metricArea, imperialArea];
  return `${first(squareMetres)} (${second(squareMetres)})`;
}

/** Google Maps' six-decimal "latitude, longitude", for the menu's first line and the clipboard. */
export function formatCoordinates([lon, lat]: Point) {
  return lat.toFixed(6) + ', ' + lon.toFixed(6);
}
