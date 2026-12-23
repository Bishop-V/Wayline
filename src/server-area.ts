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

/** False only when the server says which area it covers and the point is outside it. */
export async function serverHolds(point?: Point, send?: typeof fetch) {
  if (!point) return true;
  area ??= loadArea(send).catch(() => undefined);
  const polygons = await area;
  return !polygons?.length || polygons.some(([outline, ...holes]) =>
    pointInRing(point, outline) && !holes.some((hole) => pointInRing(point, hole)));
}
