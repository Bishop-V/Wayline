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

/** Where a limit starts. It has none where the road is known to have no limit. */
type Start = { at: number; point: LonLat; limit?: SpeedLimit };

/** Whether a limit is lower, by more than two countries' units differ by. */
const lowerThan = (limit: SpeedLimit | undefined, before: SpeedLimit | undefined) =>
  !!limit && (!before || metresPerSecond(limit) < metresPerSecond(before) - 0.5);
const sameLimit = (one: Start, other: Start) => !lowerThan(one.limit, other.limit) && !lowerThan(other.limit, one.limit);

/** The trip's steps from one slow turn to the next. Past one, the old road says nothing about the new one. */
function roads(trip: NavTrip) {
  const found: NavStep[][] = [];
  for (const step of trip.steps) {
    if (!found.length || slowsDown(step)) found.push([]);
    found.at(-1)!.push(step);
  }
  return found;
}

/** The segments of a step whose limit is known. Those nobody has mapped are left out. */
const knownLimits = ({ step, start, offsets, points, limits = [] }: NavStep) => limits.flatMap((posted, index): Start[] => {
  const limit = postedLimit(step, posted);
  return limit || posted.none ? [{ at: start + offsets[index], point: points[index], limit }] : [];
});

/** Where a limit is lower than the one before it, or the first one known on its road. */
type Drop = Start & { limit: SpeedLimit; before?: Start };

function dropsOn(road: NavStep[]) {
  const known = road.flatMap(knownLimits);
  const starts = known.filter((start, index) => !index || !sameLimit(start, known[index - 1]));
  return starts.flatMap(({ at, point, limit }, index): Drop[] => {
    const before = index ? starts[index - 1] : undefined;
    const drops = !before || lowerThan(limit, before.limit);
    return limit && drops ? [{ at, point, limit, before }] : [];
  });
}

/** Whether a limit drops again so soon that its alert would run into the next one's. */
const runsInto = ({ at, limit }: Drop, next: Drop) =>
  next.before?.at === at && next.at - at < metresPerSecond(limit) * shortStretchSeconds;

/** The lower limits on one road. Limits that drop again right away are one alert, for the last of them. */
function lowerLimitsOn(road: NavStep[]) {
  const alerts: DriveAlert[] = [];
  let last: Drop | undefined;
  for (const drop of dropsOn(road).filter(({ at }) => at - road[0].start > afterTurnMetres)) {
    const { at, point, limit, before } = drop;
    if (last && runsInto(last, drop)) alerts.at(-1)!.limit = limit;
    else alerts.push({ kind: 'limit', at, point, limit, lower: !!before });
    last = drop;
  }
  return alerts;
}

/** Every lower limit on the trip, in order. */
export function lowerLimits(trip: NavTrip) {
  return roads(trip).flatMap(lowerLimitsOn);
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

/** Nobody needs telling who already drives slowly enough. Without a speed, only what the road says counts. */
const tooFast = ({ limit, lower }: DriveAlert, speed: number | undefined) =>
  speed == null ? lower : shownSpeed(speed, limit.unit) > limit.value;

/** Whether there is a turn to slow down for first. */
const turnBefore = ({ steps }: NavTrip, along: number, at: number) =>
  steps.some((step) => step.start > along && step.start <= at && slowsDown(step));

/** The speed the route expects at a point of the trip. */
function paceAt({ steps }: NavTrip, along: number) {
  const { step: { distance: metres, duration } } = steps.filter((step) => step.start <= along).at(-1) ?? steps[0];
  return duration ? metres / duration : 0;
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
    if (!next || !this.due(next, along, Number.isFinite(speed) ? speed : undefined)) return undefined;
    this.given.add(next);
    return { alert: next, metres: next.at - along, fresh: true };
  }

  private due(alert: DriveAlert, along: number, speed: number | undefined) {
    return tooFast(alert, speed) && !turnBefore(this.trip!, along, alert.at)
      && alert.at - along <= alertDistance(speed ?? paceAt(this.trip!, along), metresPerSecond(alert.limit));
  }
}
