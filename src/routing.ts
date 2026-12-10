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
  if (mode !== 'TRANSIT' && await valhallaServes(mode)) {
    signal.throwIfAborted();
    try {
      return await planValhallaRoute(places, mode, timing, signal, options);
    } catch (error) {
      if (signal.aborted) throw error;
      console.warn('Valhalla could not plan this route; using MOTIS instead.', error);
    }
  }
  return planMotisRoute(places, mode, timing, signal, options);
}
