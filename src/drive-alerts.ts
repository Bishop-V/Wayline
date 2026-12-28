// What to warn a driver about ahead, and when. No DOM, so it can be tested in Node and mirrored by the native apps.
// Everything comes from the route already on the device. OpenStreetMap doesn't have every sign, so no alert never means
// that nothing is there, and nothing here says so.
import type { DriveAlertKind } from './drive-alert-settings';
import { postedLimit, shownSpeed } from './drive-guidance';
import type { SpeedLimit } from './drive-guidance';
import { distance } from './navigation-core';
import type { LonLat, NavStep, NavTrip } from './navigation-core';

export type DriveAlert = {
  kind: DriveAlertKind;
  /** Distance along the trip where it starts, in metres. */
  at: number;
  point: LonLat;
  /** The new limit. */
  limit: SpeedLimit;
  /** Whether the road before it is known to have a higher limit. Otherwise only a speed above the new one gives an alert. */
  lower: boolean;
};

const metresPerSecond = ({ value, unit }: SpeedLimit) => value * (unit === 'mph' ? 1.609344 : 1) / 3.6;

/** Turns that everyone slows down for, and stops. A limit that starts there is seen on the sign after it. */
const slowTurns = new Set(['turn', 'end of road', 'roundabout', 'rotary', 'exit roundabout', 'exit rotary']);
function slowsDown({ step: { maneuver: { type, modifier = '' } } }: NavStep) {
  return type === 'depart' || type === 'arrive' || modifier === 'uturn'
    || slowTurns.has(type) && modifier !== 'straight' && !modifier.startsWith('slight');
}
const afterTurnMetres = 30;

/** A stretch this short, at its own limit, is over before its alert would be. */
const shortStretchSeconds = 8;

type Stretch = {
  at: number;
  point: LonLat;
  /** Nothing where the road is known to have no limit. */
  limit?: SpeedLimit;
  /** The known stretch before it, unless a slow turn lies between: past one, the old road says nothing about this one. */
  before?: Stretch;
  atTurn: boolean;
};

/** Whether a limit is lower, by more than two countries' units differ by. */
const lowerThan = (limit: SpeedLimit | undefined, before: SpeedLimit | undefined) =>
  !!limit && (!before || metresPerSecond(limit) < metresPerSecond(before) - 0.5);

/** The trip as stretches of one limit. Those nobody has mapped are left out. */
function stretches(trip: NavTrip) {
  const found: Stretch[] = [];
  let turnedAt = -Infinity;
  let before: Stretch | undefined;
  for (const navStep of trip.steps) {
    if (slowsDown(navStep)) {
      turnedAt = navStep.start;
      before = undefined;
    }
    for (const [index, posted] of (navStep.limits ?? []).entries()) {
      const limit = postedLimit(navStep.step, posted);
      if (!limit && !posted.none) continue;
      if (before && !lowerThan(limit, before.limit) && !lowerThan(before.limit, limit)
        && !limit === !before.limit) continue;
      const at = navStep.start + navStep.offsets[index];
      before = { at, point: navStep.points[index], limit, before, atTurn: at - turnedAt <= afterTurnMetres };
      found.push(before);
    }
  }
  return found;
}

/** Every lower limit on the trip, in order. Limits that drop again right away are one alert, for the last of them. */
export function lowerLimits(trip: NavTrip): DriveAlert[] {
  const all = stretches(trip);
  const alerts: DriveAlert[] = [];
  for (let index = 0; index < all.length; index++) {
    const { at, point, limit, before, atTurn } = all[index];
    if (!limit || atTurn || before && !lowerThan(limit, before.limit)) continue;
    let last = limit;
    for (let next = all[index + 1]; next?.before === all[index] && lowerThan(next.limit, last)
      && next.at - all[index].at < metresPerSecond(last) * shortStretchSeconds; next = all[index + 1]) {
      last = next.limit!;
      index++;
    }
    alerts.push({ kind: 'limit', at, point, limit: last, lower: !!before });
  }
  return alerts;
}

/** Time to hear the alert and react, then to brake gently. */
const reactionSeconds = 6;
const brakingMetresPerSecond2 = 1.5;
const [nearest, farthest] = [60, 600];

/** How far ahead to give an alert, so that there's time to slow from one speed to another without braking hard. */
export function alertDistance(from: number, to: number) {
  const braking = Math.max(0, from * from - to * to) / (2 * brakingMetresPerSecond2);
  return Math.min(farthest, Math.max(nearest, from * reactionSeconds + braking));
}

/** The words of an alert, on the screen and aloud. */
export function alertWords({ limit }: DriveAlert) {
  return 'Speed limit ' + limit.value + ' ahead';
}

/** How near a place on a new route has to be to one already told about to be the same. */
const samePlaceMetres = 40;

/** Gives each alert on a trip once, in time for the speed. */
export class DriveAlerts {
  private readonly off: ReadonlySet<DriveAlertKind>;
  private trip: NavTrip | undefined;
  private alerts: DriveAlert[] = [];
  private given = new Set<DriveAlert>();
  private along = 0;

  constructor(off: ReadonlySet<DriveAlertKind> = new Set()) {
    this.off = off;
  }

  /** Starts on a trip. After a new route, what the driver was just told about isn't said again. */
  start(trip: NavTrip) {
    const told = [...this.given].filter(({ at }) => at > this.along - farthest);
    this.trip = trip;
    this.along = 0;
    this.alerts = this.off.has('limit') ? [] : lowerLimits(trip);
    this.given = new Set(this.alerts.filter((alert) => alert.at <= farthest && told.some((other) =>
      other.kind === alert.kind && other.limit.value === alert.limit.value && distance(other.point, alert.point) <= samePlaceMetres)));
  }

  /**
   * The alert to show at a point of the trip with the distance to it, and whether it's new, to be said aloud. The
   * speed is in metres a second, and nothing when the device doesn't know it.
   */
  at(along: number, speed?: number): { alert: DriveAlert; metres: number; fresh: boolean } | undefined {
    this.along = along;
    const shown = this.alerts.find((alert) => alert.at > along && this.given.has(alert));
    if (shown) return { alert: shown, metres: shown.at - along, fresh: false };
    const next = this.alerts.find((alert) => alert.at > along);
    if (!next || !this.due(next, along, speed)) return undefined;
    this.given.add(next);
    return { alert: next, metres: next.at - along, fresh: true };
  }

  private due({ at, limit, lower }: DriveAlert, along: number, speed: number | undefined) {
    const { steps } = this.trip!;
    // Nobody needs telling who already drives slowly enough, or who has a turn to slow down for first.
    const known = speed != null && Number.isFinite(speed);
    if (known ? shownSpeed(speed, limit.unit) <= limit.value : !lower) return false;
    if (steps.some((step) => step.start > along && step.start <= at && slowsDown(step))) return false;
    const here = steps.filter((step) => step.start <= along).at(-1) ?? steps[0];
    const pace = known ? speed : here.step.duration ? here.step.distance / here.step.duration : 0;
    return at - along <= alertDistance(pace, metresPerSecond(limit));
  }
}
