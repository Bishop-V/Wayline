// What to call a turn by: the traffic lights at it, or a named place on its corner. No DOM, so it can be tested in Node
// and mirrored by the native apps. A wrong cue is worse than none, so anything that could mean two turns is left out.
import type { LonLat, NavTrip } from './navigation-core';

export type NamedSpot = { name: string; kind: string; point: LonLat };
export type Landmark = { kind: 'lights' } | { kind: 'place'; name: string };

/** Places a driver can read the sign of from the road. */
const signedKinds = new Set(['fuel', 'supermarket', 'convenience', 'fast_food', 'cafe', 'bank', 'pharmacy']);
const lightsAtTurnMetres = 30;
const placeOnCornerMetres = 40;
/** How far before the turn another set of lights, or the same name, would make the cue ambiguous. */
const approachMetres = 500;
const beside = 25;

const turns = new Set(['turn', 'end of road', 'continue']);
const sides = new Set(['left', 'right', 'sharp left', 'sharp right']);

const metresPerDegree = 111_195;

/** The distance from a point to a short stretch of road, in metres. */
function toSegment(point: LonLat, a: LonLat, b: LonLat) {
  const scale = Math.cos(point[1] * Math.PI / 180);
  const [ax, ay] = [(a[0] - point[0]) * scale, a[1] - point[1]];
  const [dx, dy] = [(b[0] - a[0]) * scale, b[1] - a[1]];
  const squared = dx * dx + dy * dy;
  const t = squared ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / squared)) : 0;
  return Math.hypot(ax + dx * t, ay + dy * t) * metresPerDegree;
}

const distance = (a: LonLat, b: LonLat) => toSegment(a, b, b);

/** The last stretch of the current step before its turn, in segments. */
function approach(trip: NavTrip, stepIndex: number) {
  const { points, offsets, length } = trip.steps[stepIndex];
  const from = length - approachMetres;
  return points.slice(1).flatMap((to, index) => {
    if (offsets[index + 1] <= from) return [];
    const start = points[index];
    const cut = Math.max(0, (from - offsets[index]) / (offsets[index + 1] - offsets[index]));
    return [[[start[0] + (to[0] - start[0]) * cut, start[1] + (to[1] - start[1]) * cut], to] as [LonLat, LonLat]];
  });
}

/** The turn at the end of step `stepIndex`, when it is one a landmark helps with. */
export function landmarkTurn(trip: NavTrip, stepIndex: number) {
  const maneuver = trip.steps[stepIndex + 1]?.step.maneuver;
  return maneuver && turns.has(maneuver.type) && sides.has(maneuver.modifier ?? '') ? maneuver : undefined;
}

export function turnLandmark(trip: NavTrip, stepIndex: number, signals: readonly LonLat[], places: readonly NamedSpot[]): Landmark | undefined {
  const turn = landmarkTurn(trip, stepIndex);
  if (!turn) return undefined;
  const at = turn.location;
  const segments = approach(trip, stepIndex);
  const passed = (point: LonLat) => segments.some(([a, b]) => toSegment(point, a, b) <= beside);

  const here = signals.filter((signal) => distance(signal, at) <= lightsAtTurnMetres);
  const earlier = signals.some((signal) => !here.includes(signal) && distance(signal, at) > lightsAtTurnMetres && passed(signal));
  if (here.length && !earlier) return { kind: 'lights' };

  const signed = places.filter((place) => signedKinds.has(place.kind));
  const corner = new Set(signed.filter((place) => distance(place.point, at) <= placeOnCornerMetres).map(({ name }) => name));
  if (corner.size !== 1) return undefined;
  const [name] = corner;
  const another = signed.some((place) => place.name === name && distance(place.point, at) > placeOnCornerMetres
    && segments.some(([a, b]) => toSegment(place.point, a, b) <= placeOnCornerMetres));
  return another ? undefined : { kind: 'place', name };
}

export function landmarkWords(landmark: Landmark) {
  return landmark.kind === 'lights' ? 'at the lights' : 'at ' + landmark.name;
}

/**
 * A spoken direction with the landmark after its first turn, such as "turn left at the lights onto Main Street".
 * Left as it is when its first turn isn't this one, or when it isn't worded in English.
 */
export function withLandmark(announcement: string, modifier: string | undefined, landmark: Landmark | undefined) {
  const side = modifier?.split(' ').at(-1);
  const first = /\b(?:turn|make a sharp) (left|right)\b/i.exec(announcement);
  if (!landmark || !first || first[1].toLowerCase() !== side) return announcement;
  const end = first.index + first[0].length;
  return announcement.slice(0, end) + ' ' + landmarkWords(landmark) + announcement.slice(end);
}
