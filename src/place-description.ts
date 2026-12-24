// Which text a place page describes a place with. Countries, regions, cities and other named areas are described by
// Wikipedia only: their OpenStreetMap description tag is often a mapper's note about the data, not about the place.
import { isNameOnly } from './areas';
import type { Place, PlaceOverview } from './places';

// Kinds of area besides those only ever shown as a name on the map (matches scripts/prepare-overviews.mjs).
const otherAreaKinds = ['county', 'macroregion', 'district', 'borough', 'island', 'islet'];
export const isNamedArea = (place: Pick<Place, 'kind'>) => isNameOnly(place) || otherAreaKinds.includes(place.kind);

/** The place's own description from OpenStreetMap, which a named area never shows. */
export const ownDescription = (place: Place) => isNamedArea(place) ? undefined : place.description?.trim() || undefined;

/**
 * The overview for a place without a description of its own: the prepared one, or else one read live. A named area
 * takes either only when it comes from Wikipedia, and has none otherwise.
 */
export async function findOverview(
  place: Place,
  prepared: (place: Place) => Promise<PlaceOverview | undefined>,
  live: (wikidata?: string) => Promise<PlaceOverview | undefined>,
) {
  if (ownDescription(place)) return;
  const usable = (overview: PlaceOverview | undefined) =>
    !isNamedArea(place) || overview?.project === 'Wikipedia' ? overview : undefined;
  return usable(await prepared(place).catch(() => undefined))
    ?? usable(await live(place.wikidata).catch(() => undefined));
}
