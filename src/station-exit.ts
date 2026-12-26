// Which station exit a trip's last walk leaves by, when OpenStreetMap numbers or names it. No DOM, so it can be tested
// in Node and mirrored by the native apps. Nothing is said unless the walk passes through one such entrance.
import type { LonLat } from './navigation-core';

export type StationExit = { point: LonLat; ref?: string; name?: string };

/** How close the walking line comes to an entrance it goes through, in metres. */
const throughMetres = 6;
/** How far from where the walk starts an entrance can be and still belong to the station just left. */
const stationMetres = 400;
const metresPerDegree = 111_195;
const railModes = /^(SUBWAY|METRO|TRAM|SUBURBAN|LONG_DISTANCE|NIGHT_RAIL)$|RAIL/;

/** The distance from a point to a short stretch of the walk, in metres. */
function toSegment(point: LonLat, a: LonLat, b: LonLat) {
  const scale = Math.cos(point[1] * Math.PI / 180);
  const [ax, ay] = [(a[0] - point[0]) * scale, a[1] - point[1]];
  const [dx, dy] = [(b[0] - a[0]) * scale, b[1] - a[1]];
  const squared = dx * dx + dy * dy;
  const t = squared ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / squared)) : 0;
  return Math.hypot(ax + dx * t, ay + dy * t) * metresPerDegree;
}

/** Whether a trip ends with a walk from a train, tram or metro. */
export function walksFromStation(legs: readonly { mode: string }[]) {
  return legs.length > 1 && legs.at(-1)!.mode === 'WALK' && railModes.test(legs.at(-2)!.mode);
}

/** The one exit the walk goes through, as words, or nothing when it goes through none or more than one. */
export function exitWords(walk: readonly LonLat[], exits: readonly StationExit[]) {
  if (walk.length < 2) return undefined;
  const words = new Set(exits.flatMap(({ point, ref, name }) => {
    if (toSegment(point, walk[0], walk[0]) > stationMetres) return [];
    if (!walk.slice(1).some((to, index) => toSegment(point, walk[index], to) <= throughMetres)) return [];
    return ref ? ['Leave the station by exit ' + ref] : name ? ['Leave the station by ' + name] : [];
  }));
  return words.size === 1 ? [...words][0] : undefined;
}
