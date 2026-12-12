// Distances for the map's "Measure distance" tool, like Google Maps: a path of clicked points and its total length.
import routing from '../config/routing.json';
import type { Point } from './places';

export type DistanceUnits = 'kilometers' | 'miles';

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

/** The length of a path through the points, in metres. */
export function pathLength(points: readonly Point[]) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += distanceBetween(points[i - 1], points[i]);
  return total;
}

/** The unit Wayline's routes use, from the server's routing settings. */
export const distanceUnits: DistanceUnits = (routing.valhalla as { units?: string }).units === 'miles' ? 'miles' : 'kilometers';

const twoPlaces = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

function metric(metres: number) {
  return metres < 1000 ? whole.format(metres) + ' m' : twoPlaces.format(metres / 1000) + ' km';
}
function imperial(metres: number) {
  // Short paths read better in feet, up to a thousand of them.
  return metres < 1000 * metresPerFoot ? whole.format(metres / metresPerFoot) + ' ft' : twoPlaces.format(metres / metresPerMile) + ' mi';
}

/** "1.23 km (0.76 mi)": the chosen unit first, then the other one, as Google Maps shows a measured path. */
export function formatMeasuredDistance(metres: number, units: DistanceUnits = distanceUnits) {
  const [first, second] = units === 'miles' ? [imperial, metric] : [metric, imperial];
  return `${first(metres)} (${second(metres)})`;
}

/** Google Maps' six-decimal "latitude, longitude", for the menu's first line and the clipboard. */
export function formatCoordinates([lon, lat]: Point) {
  return lat.toFixed(6) + ', ' + lon.toFixed(6);
}
