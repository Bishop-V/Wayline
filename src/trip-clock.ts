// The clock for directions. Trip times use the clock where the trip starts: the region's own inside it, and the
// device's elsewhere, because Wayline doesn't know every city's time zone. Times follow the 12- or 24-hour setting.
import { zonedDateFormat } from './region-time';
import type { Point } from './places';

/** The time zones a start and an end are shown in, where they're known. */
export type TimeZones = readonly [start?: string | null, end?: string | null];
/** Draws one time, or a start and an end. */
export type RenderTime = (start: string, end?: string, className?: string, zones?: TimeZones) => HTMLTimeElement;

export type TripClock = {
  /** A time such as "9:30 a.m.", for an ISO date and time. In a `zone` with another clock, it's named: "10:30 a.m. CST". */
  time(value: string, zone?: string | null): string;
  /** The time on the clock in a zone, without naming it: what a town page shows as the town's own time. */
  timeIn(value: string, zone: string): string;
  /** A start and end time, with dates when the trip ends on another day, and both zones named when their clocks differ. */
  range(startTime: string, endTime: string, zones?: TimeZones): string;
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
  const clockFormat = (dated: boolean, inZone = zone, named = false) => zonedDateFormat('en-CA', {
    ...(dated ? { month: 'short', day: 'numeric' } : {}),
    hour: 'numeric', minute: '2-digit', hourCycle: use24h() ? 'h23' : 'h12',
    ...(named ? { timeZoneName: 'short' } : {}),
  }, inZone);
  const dateFormat = (inZone = zone) => zonedDateFormat('sv-SE', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }, inZone);
  let clock = clockFormat(false);
  let datedClock = clockFormat(true);
  let localDate = dateFormat();
  const localDateTime = (utc: number) => localDate.format(utc).replace(' ', 'T');
  /** The zone's own local date and time, or undefined when it reads the same as the trip's clock. */
  const otherClock = (at: number, other?: string | null) => {
    if (!other || other === zone) return;
    const local = dateFormat(other).format(at).replace(' ', 'T');
    return local === localDateTime(at) ? undefined : local;
  };
  const time = (value: string, other?: string | null) => {
    const at = Date.parse(value);
    return other && otherClock(at, other) ? clockFormat(false, other, true).format(at) : clock.format(at);
  };

  return {
    time,
    timeIn: (value, inZone) => clockFormat(false, inZone).format(Date.parse(value)),
    range(startTime, endTime, zones = []) {
      const [startZone, endZone] = zones;
      const startAt = Date.parse(startTime);
      const endAt = Date.parse(endTime);
      const startLocal = otherClock(startAt, startZone);
      const endLocal = otherClock(endAt, endZone);
      if (startLocal || endLocal) {
        const dated = (startLocal ?? localDateTime(startAt)).slice(0, 10) !== (endLocal ?? localDateTime(endAt)).slice(0, 10);
        return clockFormat(dated, startZone ?? zone, true).format(startAt) + ' – ' + clockFormat(dated, endZone ?? zone, true).format(endAt);
      }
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
