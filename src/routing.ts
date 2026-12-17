import { planRoute as planMotisRoute } from './motis';
import type { Journey, Mode, RouteOptions, RouteTiming } from './motis';
import type { Place } from './places';
import { planValhallaRoute, valhallaServes } from './valhalla';

/**
 * Street routes come from Valhalla when the server runs it, because it returns the spoken and
 * banner instructions that turn-by-turn guidance needs. Transit, and any street mode Valhalla
 * cannot serve, uses MOTIS.
 */
export async function planRoute(places: readonly Place[], mode: Mode, timing: RouteTiming, signal: AbortSignal,
  options?: RouteOptions): Promise<Journey[]> {
  let valhallaError: unknown;
  if (mode !== 'TRANSIT' && await valhallaServes(mode)) {
    signal.throwIfAborted();
    try {
      return await planValhallaRoute(places, mode, timing, signal, options);
    } catch (error) {
      if (signal.aborted) throw error;
      valhallaError = error;
      console.warn('Valhalla could not plan this route; using MOTIS instead.', error);
    }
  }
  if (valhallaError === undefined) return planMotisRoute(places, mode, timing, signal, options);
  // MOTIS may only know the region's own streets, so when it can't help either, Valhalla's reason
  // (such as no road between the stops) is the one that explains the trip.
  return planMotisRoute(places, mode, timing, signal, options).catch((error) => {
    if (signal.aborted) throw error;
    throw valhallaError;
  });
}
