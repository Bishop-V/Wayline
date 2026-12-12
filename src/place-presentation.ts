import region from '../config/region.json';
import type { Place } from './places';
import { inRegion } from './region';
import { placeRatings } from './reviews';
import { element, icon } from './ui';

export const wheelchairLabels = { yes: 'Wheelchair accessible', limited: 'Limited wheelchair access', no: 'No wheelchair access' } as const;

export function appendWheelchairAccess(metadata: HTMLElement, value: Place['wheelchair']) {
  if (value !== 'yes' && value !== 'limited') return;
  const badge = element('span', 'place-accessibility-badge');
  badge.setAttribute('role', 'img');
  badge.setAttribute('aria-label', wheelchairLabels[value]);
  badge.dataset.tooltip = wheelchairLabels[value];
  badge.append(icon('accessibility'));
  metadata.append(' · ', badge);
}

export async function placeRating(place: Place) {
  const rating = (await placeRatings())(place);
  if (rating) return { score: rating.score.toFixed(1), count: rating.count };
}

export function localitySubtitle(place: Place) {
  // The region's province or state only describes places inside the region.
  return place.area || [inRegion(place.point) ? region.administrativeArea : undefined, place.address].filter(Boolean).join(' · ');
}
