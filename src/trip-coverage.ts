import type { Mode } from './motis';
import type { Point } from './places';
import { coverageAt, coverageNames } from './region';

/**
 * Why this server's own trip planner can't plan a mode between these stops, judged only from the
 * coverage areas in the region config, or undefined when every stop is inside one area.
 *
 * Street modes are held to the areas that list `routing`, and only when no street router with wider
 * data answers (see planTrip). Transit is held to the areas that list `transit`, and the message
 * names no area, because a server that sends transit plans on to Transitous can plan well beyond them.
 */
export function coverageProblem(points: readonly Point[], mode: Mode): Error | undefined {
  const transit = mode === 'TRANSIT';
  const areas = points.map((point) => coverageAt(point, transit ? 'transit' : 'routing'));
  if (areas.every(Boolean) && new Set(areas).size === 1) return undefined;
  if (transit) return new Error('Transit directions aren’t available for this trip yet.');
  const names = coverageNames('routing');
  if (names === undefined) {
    return new Error('Directions are only available in the area this server covers. Choose stops inside it.');
  }
  if (areas.some((area) => !area)) {
    return new Error('Directions are available within ' + names + ' for now. Choose stops inside one of these areas.');
  }
  return new Error('Directions between ' + [...new Set(areas.map((area) => area!.name))].join(' and ') + ' are not available yet.');
}
