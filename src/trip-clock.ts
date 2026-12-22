// The clock for directions. Trip times use the clock where the trip starts: the region's own inside it, and the
// device's elsewhere, because Wayline doesn't know every city's time zone. Times follow the 12- or 24-hour setting.
import { zonedDateFormat } from './region-time';
import type { Point } from './places';

export type TripClock = {
  /** A time such as "9:30 a.m.", for an ISO date and time. */
  time(value: string): string;
  /** A start and end time, with dates when the trip ends on another day. */
  range(startTime: string, endTime: string): string;
  /** A moment as the trip's local date and time, in the form a datetime-local field takes (2026-12-22T09:30). */
  localDateTime(utc: number): string;
  /** The ISO instant for a local date and time on the trip's clock. Throws when there's no such time. */
  instant(local: string): string;
  /** Switches to the clock where a trip starts. */
  useZoneAt(point: Point): void;
  /** Formats times again, after the 12- or 24-hour setting changes. */
  refresh(): void;
};

export function createTripClock(zoneAt: (point: Point) => string, start: Point, use24h: () => boolean): TripClock {
  let zone = zoneAt(start);
  const clockFormat = (dated: boolean) => zonedDateFormat('en-CA', {
    ...(dated ? { month: 'short', day: 'numeric' } : {}),
    hour: 'numeric', minute: '2-digit', hourCycle: use24h() ? 'h23' : 'h12',
  }, zone);
  const dateFormat = () => zonedDateFormat('sv-SE', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }, zone);
  let clock = clockFormat(false);
  let datedClock = clockFormat(true);
  let localDate = dateFormat();
  const localDateTime = (utc: number) => localDate.format(utc).replace(' ', 'T');
  const time = (value: string) => clock.format(Date.parse(value));

  return {
    time,
    range(startTime, endTime) {
      const startAt = Date.parse(startTime);
      const endAt = Date.parse(endTime);
      if (localDateTime(startAt).slice(0, 10) !== localDateTime(endAt).slice(0, 10)) {
        return datedClock.format(startAt) + ' – ' + datedClock.format(endAt);
      }
      return time(startTime) + ' – ' + time(endTime);
    },
    localDateTime,
    instant(value) {
      const desired = Date.parse(value + ':00Z');
      if (!Number.isFinite(desired)) throw new Error('Choose a date and time.');
      let instant = desired;
      for (let attempt = 0; attempt < 3; attempt++) {
        const local = localDateTime(instant);
        if (local === value) return new Date(instant).toISOString();
        instant += desired - Date.parse(local + ':00Z');
      }
      throw new Error('Choose a valid date and time.');
    },
    useZoneAt(point) {
      const next = zoneAt(point);
      if (next === zone) return;
      zone = next;
      this.refresh();
    },
    refresh() {
      clock = clockFormat(false);
      datedClock = clockFormat(true);
      localDate = dateFormat();
    },
  };
}
