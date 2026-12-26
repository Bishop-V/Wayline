// The area this site's Wayline server has places for. Asking it about a place anywhere else only gets "not found" for
// its details, photos and reviews, and holds up the page.
import { pointInRing } from './arrival';
import type { Point } from './places';
import { serverMeta, thisSite } from './server-api';

type Rings = [number, number][][];
let area: Promise<Rings[] | undefined> | undefined;

async function loadArea(send?: typeof fetch) {
  const { server } = await serverMeta(thisSite(), { signal: AbortSignal.timeout(8000), fetch: send });
  return (server.module_coverage?.places ?? server.coverage)?.coordinates as Rings[] | undefined;
}

/** The area the server says it has places for, or undefined when it names none: everywhere it has a map. */
export function serverPlacesArea(send?: typeof fetch) {
  area ??= loadArea(send).catch(() => undefined);
  return area.then((polygons) => (polygons?.length ? polygons : undefined));
}

/** False only when the server says which area it covers and the point is outside it. */
export async function serverHolds(point?: Point, send?: typeof fetch) {
  if (!point) return true;
  const polygons = await serverPlacesArea(send);
  return !polygons || polygons.some(([outline, ...holes]) =>
    pointInRing(point, outline) && !holes.some((hole) => pointInRing(point, hole)));
}
