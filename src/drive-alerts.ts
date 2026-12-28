// What to warn a driver about ahead, and when. No DOM, so it can be tested in Node and mirrored by the native apps.
// Speed limits come with the route, and the rest from road-alerts.ts. OpenStreetMap doesn't have every sign, so no alert never means
// that nothing is there, and nothing here says so.
import { driveAlertKinds } from './drive-alert-settings';
import type { DriveAlertKind } from './drive-alert-settings';
import { postedLimit, shownSpeed } from './drive-guidance';
import type { SpeedLimit } from './drive-guidance';
import { distance } from './navigation-core';
import type { LonLat, NavStep, NavTrip } from './navigation-core';

type Ahead = {
  /** Distance along the trip where it starts, in metres. */
  at: number;
  point: LonLat;
};
export type LimitAlert = Ahead & {
  kind: 'limit';
  /** The new limit. */
  limit: SpeedLimit;
  /** Whether the road before it is known to have a higher limit. Otherwise only a speed above the new one gives an alert. */
  lower: boolean;
};
export type RoadAlert = Ahead & {
  kind: Exclude<DriveAlertKind, 'limit'>;
  /** Where the last of them ends, when several close together are one alert, or a stretch of road does. */
  end: number;
};
export type DriveAlert = LimitAlert | RoadAlert;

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
  const alerts: LimitAlert[] = [];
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
const tooFast = ({ limit, lower }: LimitAlert, speed: number | undefined) =>
  speed == null ? lower : shownSpeed(speed, limit.unit) > limit.value;

/** Whether there is a turn to slow down for first. */
const turnBefore = ({ steps }: NavTrip, along: number, at: number) =>
  steps.some((step) => step.start > along && step.start <= at && slowsDown(step));

/** The speed the route expects at a point of the trip. */
function paceAt({ steps }: NavTrip, along: number) {
  const { step: { distance: metres, duration } } = steps.filter((step) => step.start <= along).at(-1) ?? steps[0];
  return duration ? metres / duration : 0;
}

/** The speed to slow down to, in metres a second: a stop, a crawl, and a usual limit by a school. */
const roadSpeed: Record<RoadAlert['kind'], number> = { crossing: 0, bump: 5, school: 8 };

const speedFor = (alert: DriveAlert) => alert.kind === 'limit' ? metresPerSecond(alert.limit) : roadSpeed[alert.kind];

/** How far apart alerts of a kind can be and still be one, such as each track of a crossing or the bumps along a street. */
const together: Record<RoadAlert['kind'], number> = { crossing: 60, bump: 250, school: 150 };
/** Bumps nearer than this are one, mapped twice or as a stretch of road. */
const oneBumpMetres = 30;

/** Joins alerts of the same kind that follow closely, so that each is said once. */
export function joinAlerts(alerts: readonly RoadAlert[]) {
  const joined: RoadAlert[] = [];
  for (const alert of [...alerts].sort((a, b) => a.at - b.at)) {
    const last = joined.filter(({ kind }) => kind === alert.kind).at(-1);
    if (last && alert.at - last.end <= together[alert.kind]) last.end = Math.max(last.end, alert.end);
    else joined.push({ ...alert });
  }
  return joined;
}

/** The words of an alert, on the screen and aloud. */
export function alertWords(alert: DriveAlert) {
  switch (alert.kind) {
    case 'limit': return 'Speed limit ' + alert.limit.value + ' ahead';
    case 'crossing': return 'Railway crossing ahead';
    case 'bump': return alert.end - alert.at > oneBumpMetres ? 'Speed bumps ahead' : 'Speed bump ahead';
    case 'school': return 'School zone ahead';
  }
}

/** How near a place on a new route has to be to one already told about to be the same. */
const samePlaceMetres = 40;
function samePlace(one: DriveAlert, other: DriveAlert) {
  const sameThing = one.kind === 'limit' && other.kind === 'limit' ? one.limit.value === other.limit.value : one.kind === other.kind;
  return sameThing && distance(one.point, other.point) <= samePlaceMetres;
}

/** Gives each alert on a trip once, in time for the speed. */
export class DriveAlerts {
  private readonly off: ReadonlySet<DriveAlertKind>;
  private trip: NavTrip | undefined;
  private limits: LimitAlert[] = [];
  private onRoad: RoadAlert[] = [];
  private given = new Set<DriveAlert>();
  /** What the driver was told about just before a new route. */
  private told: DriveAlert[] = [];
  private along = 0;

  constructor(off: ReadonlySet<DriveAlertKind> = new Set()) {
    this.off = off;
  }

  /** Whether anything but speed limits is switched on. */
  get wantsRoad() {
    return driveAlertKinds.some((kind) => kind !== 'limit' && !this.off.has(kind));
  }

  /** Starts on a trip. After a new route, what the driver was just told about isn't said again. */
  start(trip: NavTrip) {
    this.told = [...this.given].filter(({ at }) => at > this.along - farthest);
    this.trip = trip;
    this.along = 0;
    this.onRoad = [];
    this.limits = this.off.has('limit') ? [] : lowerLimits(trip);
    this.given = new Set(this.limits.filter((alert) => this.alreadyTold(alert)));
  }

  /** Adds what is on the road ahead, as it loads. */
  add(alerts: readonly RoadAlert[]) {
    const before = [...this.given];
    this.onRoad = joinAlerts([...this.onRoad, ...alerts.filter(({ kind }) => !this.off.has(kind))]);
    this.given = new Set([
      ...before.filter(({ kind }) => kind === 'limit'),
      // One already given can have grown.
      ...this.onRoad.filter((alert) => this.alreadyTold(alert)
        || before.some(({ kind, at }) => kind === alert.kind && at >= alert.at && at <= alert.end)),
    ]);
  }

  /**
   * The alert to show at a point of the trip with the distance to it, and the new ones to say aloud. The speed is in
   * metres a second, and nothing when the device doesn't know it.
   */
  at(along: number, speed?: number): { alert: DriveAlert; metres: number; say: DriveAlert[] } | undefined {
    this.along = along;
    const say = this.due(along, Number.isFinite(speed) ? speed : undefined);
    for (const alert of say) this.given.add(alert);
    const [alert] = [...this.given].filter(({ at }) => at > along).sort((a, b) => a.at - b.at);
    return alert && { alert, metres: alert.at - along, say };
  }

  private alreadyTold(alert: DriveAlert) {
    return alert.at <= farthest && this.told.some((other) => samePlace(alert, other));
  }

  /** The alerts to give now, nearest first. */
  private due(along: number, speed: number | undefined) {
    const pace = speed ?? paceAt(this.trip!, along);
    return [...this.nextLimit(along, speed), ...this.onRoad]
      .filter((alert) => alert.at > along && !this.given.has(alert) && alert.at - along <= alertDistance(pace, speedFor(alert)))
      .sort((a, b) => a.at - b.at);
  }

  /** One lower limit at a time, so that the sign it speaks of is always the next one, and only if it helps. */
  private nextLimit(along: number, speed: number | undefined): DriveAlert[] {
    const limit = this.limits.find(({ at }) => at > along);
    return limit && tooFast(limit, speed) && !turnBefore(this.trip!, along, limit.at) ? [limit] : [];
  }
}
