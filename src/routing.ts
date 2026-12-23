import { planRoute as planMotisRoute } from './motis';
import { planTransit } from './transit';
import type { Journey, Mode, RouteOptions, RouteTiming } from './motis';
import type { Place } from './places';
import { planValhallaRoute, valhallaServes } from './valhalla';

/**
 * Street routes come from Valhalla when the server runs it, because it returns the spoken and
 * banner instructions that turn-by-turn guidance needs; a street mode Valhalla cannot serve uses
 * MOTIS. Transit trips come from the Wayline server.
 */
export async function planRoute(places: readonly Place[], mode: Mode, timing: RouteTiming, signal: AbortSignal,
  options?: RouteOptions): Promise<Journey[]> {
  if (mode === 'TRANSIT') {
    if (places.length !== 2) throw new Error('Choose walking, biking, or driving for multiple stops.');
    return planTransit(places[0].point, places[1].point, timing, signal, options);
  }
  let valhallaError: unknown;
  if (await valhallaServes(mode)) {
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
