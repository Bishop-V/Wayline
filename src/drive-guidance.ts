// What guidance adds while driving: the lanes before a turn, and the speed limit beside your speed. No DOM, so it can
// be tested in Node, and mirrored by the native apps (DriveGuidance.kt and DriveGuidance.swift).
// Both come from OpenStreetMap by way of the route: lanes from `turn:lanes`, limits from `maxspeed`.

import type { NavProgress, NavTrip, OsrmMaxSpeed, OsrmStep, OsrmVoiceInstruction } from './navigation-core';

export type Lane = {
  /** The arrows painted on the lane, such as `left`, `straight` or `slight right`. */
  directions: string[];
  /** Whether the lane leads where the route goes. */
  usable: boolean;
  /** The arrow to follow, in a lane that has several. */
  follow?: string;
};

export type SpeedUnit = 'km/h' | 'mph';
export type SpeedLimit = {
  value: number;
  unit: SpeedUnit;
  /** Square signs, as in North America, or round ones with a red ring, as in most other places. */
  square: boolean;
};

/** The lanes to draw this far before the turn, from left to right. Empty where nobody has mapped them. */
export function lanesAhead(step: OsrmStep | undefined, distanceToManeuver: number): Lane[] {
  const banner = [...step?.bannerInstructions ?? []].sort((a, b) => a.distanceAlongGeometry - b.distanceAlongGeometry)
    .find((item) => distanceToManeuver <= item.distanceAlongGeometry + 1);
  return (banner?.sub?.components ?? []).filter(({ type }) => type === 'lane')
    .map(({ directions = [], active = false, active_direction: follow }) => ({ directions, usable: active, follow }));
}

const counts = ['no', 'one', 'two', 'three', 'four', 'five', 'six'];
const places = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth'];

/** Which lanes to use, in words. Nothing when every lane will do, or when words would be harder to follow than the arrows. */
export function laneAdvice(lanes: Lane[]): string | undefined {
  const first = lanes.findIndex(({ usable }) => usable);
  const last = lanes.reduce((found, { usable }, index) => usable ? index : found, -1);
  const count = last - first + 1;
  if (first < 0 || count === lanes.length || lanes.slice(first, last + 1).some(({ usable }) => !usable)) return undefined;
  const right = lanes.length - 1 - last;
  const which = first === 0 ? 'left' : right === 0 ? 'right' : first === right ? 'middle' : undefined;
  if (which) return count === 1 ? `Use the ${which} lane` : counts[count] && `Use the ${which} ${counts[count]} lanes`;
  if (count > 1) return undefined;
  const place = places[Math.min(first, right) + 1];
  return place && `Use the ${place} lane from the ${first < right ? 'left' : 'right'}`;
}

/** Adds which lane to use to the spoken instructions, once before each turn. */
export class LaneVoice {
  private spoken = new Set<number>();

  /** The words for an announcement that is due. Lanes come close to the turn, and never with the words that open a step. */
  words(trip: NavTrip, stepIndex: number, due: OsrmVoiceInstruction) {
    const { step } = trip.steps[stepIndex];
    const farthest = Math.max(...(step.voiceInstructions ?? []).map(({ distanceAlongGeometry }) => distanceAlongGeometry));
    const near = due.distanceAlongGeometry <= 1000 && due.distanceAlongGeometry < farthest;
    const advice = near && !this.spoken.has(stepIndex) ? laneAdvice(lanesAhead(step, 0)) : undefined;
    if (!advice) return due.announcement;
    this.spoken.add(stepIndex);
    return due.announcement.replace(/[.\s]*$/, '. ') + advice + '.';
  }
}

/**
 * One lane arrow on a 24 by 24 grid: the line from the bottom of the lane, then its head. Arrows in the same lane share
 * the foot of the line, and their heads keep clear of each other.
 */
export type LaneArrow = { line: [number, number][]; head: [number, number][] };
const arrows: Record<string, LaneArrow> = {
  straight: { line: [[12, 21], [12, 4]], head: [[8, 8], [12, 4], [16, 8]] },
  'slight right': { line: [[12, 21], [12, 19], [21, 10]], head: [[16, 10], [21, 10], [21, 15]] },
  right: { line: [[12, 21], [12, 15], [21, 15]], head: [[17, 11], [21, 15], [17, 19]] },
  'sharp right': { line: [[12, 21], [12, 10], [20, 18]], head: [[20, 13], [20, 18], [15, 18]] },
  uturn: { line: [[12, 21], [12, 4], [4, 4], [4, 12]], head: [[1, 9], [4, 12], [7, 9]] },
};

/** The arrow for a direction. A lane with no arrow painted on it, or one this doesn't know, gets a plain line. */
export function laneArrow(direction: string): LaneArrow {
  if (arrows[direction]) return arrows[direction];
  const other = arrows[direction.replace('left', 'right')];
  if (!other) return { line: [[12, 21], [12, 4]], head: [] };
  const mirror = (points: [number, number][]) => points.map(([x, y]): [number, number] => [24 - x, y]);
  return { line: mirror(other.line), head: mirror(other.head) };
}

/** A lane's arrows in the order to draw them, so the one to follow lies over the others, and how far to move them to the middle. */
export function laneDrawing({ directions, follow }: Lane) {
  const shown = directions.length ? directions : ['none'];
  const arrows = [...shown.filter((direction) => direction !== follow), ...shown.filter((direction) => direction === follow)]
    .map((direction) => ({ ...laneArrow(direction), dim: !!follow && shown.includes(follow) && direction !== follow }));
  const across = arrows.flatMap(({ line, head }) => [...line, ...head].map(([x]) => x));
  return { arrows, shift: 12 - (Math.min(...across) + Math.max(...across)) / 2 };
}

const kilometresPerMile = 1.609344;

/** Speeds in the unit this country's signs use. */
export function speedUnit(step: OsrmStep | undefined): SpeedUnit {
  return step?.speedLimitUnit === 'mph' ? 'mph' : 'km/h';
}

/** A speed from the phone, in metres a second, as a speedometer would show it. */
export function shownSpeed(metresPerSecond: number, unit: SpeedUnit) {
  const kilometres = Math.max(0, metresPerSecond) * 3.6;
  return Math.round(unit === 'mph' ? kilometres / kilometresPerMile : kilometres);
}

/** A posted limit as this country's signs show it. Nothing where the road has none, or where nobody has mapped it. */
export function postedLimit(step: OsrmStep, limit: OsrmMaxSpeed | undefined): SpeedLimit | undefined {
  if (!limit?.speed || limit.none || limit.unknown) return undefined;
  const kilometres = limit.unit === 'mph' ? limit.speed * kilometresPerMile : limit.speed;
  const unit = speedUnit(step);
  return {
    value: Math.round(unit === 'mph' ? kilometres / kilometresPerMile : kilometres),
    unit,
    square: step.speedLimitSign === 'mutcd',
  };
}

/** The posted limit at a point of the trip. */
export function speedLimitAt(trip: NavTrip, stepIndex: number, along: number): SpeedLimit | undefined {
  const current = trip.steps[stepIndex];
  if (!current?.limits?.length) return undefined;
  const next = current.offsets.findIndex((offset) => offset > along - current.start);
  return postedLimit(current.step, current.limits[next < 0 ? current.limits.length - 1 : Math.max(0, next - 1)]);
}

/** What the guidance screen adds while driving. */
export type DriveStatus = { lanes: Lane[]; limit?: SpeedLimit; speed?: number; unit: SpeedUnit; over: boolean };

/** Lanes, limit and speed at a point of the trip. Away from the route only the speed is known. */
export function driveStatus(trip: NavTrip, progress: Pick<NavProgress, 'stepIndex' | 'along' | 'distanceToManeuver'>,
  metresPerSecond: number | undefined, onRoute = true): DriveStatus {
  const step = trip.steps[progress.stepIndex]?.step;
  const unit = speedUnit(step);
  const limit = onRoute ? speedLimitAt(trip, progress.stepIndex, progress.along) : undefined;
  const speed = metresPerSecond != null && Number.isFinite(metresPerSecond) ? shownSpeed(metresPerSecond, unit) : undefined;
  return {
    lanes: onRoute ? lanesAhead(step, progress.distanceToManeuver) : [],
    limit, speed, unit, over: !!limit && speed != null && speed > limit.value,
  };
}
