import region from '../config/region.json';

type Point = readonly [number, number];
type Bounds = readonly [number, number, number, number];
type Area = { bounds: Bounds; timeZone?: string };

const fixed = (region as { fixedTimeZone?: { from: string; id: string } }).fixedTimeZone;
const fixedTimeStarts = fixed ? Date.parse(fixed.from) : Infinity;
const areas = region.coverage as unknown as readonly Area[];
const within = ([west, south, east, north]: Bounds, [lon, lat]: Point) =>
  lon >= west && lon <= east && lat >= south && lat <= north;

/**
 * The time zone at a point, where Wayline knows it: inside the configured region's coverage areas.
 * Elsewhere this is undefined, and callers show times without claiming a local clock.
 */
export function timeZoneAt(point: Point): string | undefined {
  const area = areas.find((candidate) => within(candidate.bounds, point));
  return area ? area.timeZone ?? region.timeZone : undefined;
}

/** The device's own time zone, for trips and times outside the configured region. */
export const deviceTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** A date formatter for one time zone (the region's by default). */
export function zonedDateFormat(locale: string, options: Omit<Intl.DateTimeFormatOptions, 'timeZone'>, timeZone = region.timeZone) {
  const historical = new Intl.DateTimeFormat(locale, { ...options, timeZone });
  // The region can name a fixed offset that replaces its zone's rules from a date, such as permanent
  // Alberta Time, for devices whose time zone database still has the older rules.
  if (!fixed || timeZone !== region.timeZone) {
    return { format: (timestamp: number) => historical.format(timestamp), formatToParts: (timestamp: number) => historical.formatToParts(timestamp) };
  }
  const current = new Intl.DateTimeFormat(locale, { ...options, timeZone: fixed.id });
  const formatter = (timestamp: number) => timestamp >= fixedTimeStarts ? current : historical;
  return {
    format: (timestamp: number) => formatter(timestamp).format(timestamp),
    formatToParts: (timestamp: number) => formatter(timestamp).formatToParts(timestamp),
  };
}

export const regionalDateFormat = (locale: string, options: Omit<Intl.DateTimeFormatOptions, 'timeZone'>) =>
  zonedDateFormat(locale, options);
