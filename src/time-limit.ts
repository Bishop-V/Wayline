/** How long a lookup, such as search, a place or an area, may take before it counts as failed. */
export const lookupTimeLimit = 8000;
/** How long a block of OpenStreetMap's map data, which can be large, may take to download. */
export const mapDataTimeLimit = 30_000;
/** How long a route may take to plan before it counts as failed. */
export const routeTimeLimit = 20_000;
/** How long transit trips may take to plan: the server may ask its own planner and then Transitous. */
export const tripTimeLimit = 45_000;

/**
 * A signal that ends after `ms`, or sooner when `signal` does, so a stalled connection fails like any other instead of
 * leaving a panel loading. Only for reads: a save that times out may still have worked.
 */
export function timeLimit(ms: number, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
