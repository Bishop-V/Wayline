import region from '../config/region.json';
import { goodToKnowFacts } from './good-to-know';
import type { Place } from './places';
import { inRegion } from './region';
import { placeRatings } from './reviews';
import { element, icon } from './ui';

export const wheelchairLabels = { yes: 'Wheelchair accessible', limited: 'Limited wheelchair access', no: 'No wheelchair access' } as const;

/** The wheelchair icon for a place that tags step-free or partly step-free access. */
export function wheelchairBadge(value: Place['wheelchair']) {
  if (value !== 'yes' && value !== 'limited') return;
  const badge = element('span', 'place-accessibility-badge');
  badge.setAttribute('role', 'img');
  badge.setAttribute('aria-label', wheelchairLabels[value]);
  badge.dataset.tooltip = wheelchairLabels[value];
  badge.append(icon('accessibility'));
  return badge;
}

export function appendWheelchairAccess(metadata: HTMLElement, value: Place['wheelchair']) {
  const badge = wheelchairBadge(value);
  if (badge) metadata.append(' · ', badge);
}

/** Fills a metadata line with the parts that have a value, with a separator only between two of them. */
export function setMetadataParts(metadata: HTMLElement, parts: (string | Node | false | undefined | 0)[]) {
  metadata.replaceChildren(...parts.filter((part): part is string | Node => Boolean(part))
    .flatMap((part, index) => index ? [' · ', part] : [part]));
}

export function renderGoodToKnow(panel: HTMLElement, place: Place, headingId: string) {
  const facts = goodToKnowFacts(place);
  if (!facts.length) return;
  const section = element('section', 'detail-good-to-know');
  section.setAttribute('aria-labelledby', headingId);
  const heading = element('h3', '', 'Good to know');
  heading.id = headingId;
  const list = element('ul', 'detail-info');
  for (const fact of facts) {
    const row = element('li', 'detail-info-row');
    row.append(icon(fact.icon), element('span', '', fact.text));
    list.append(row);
  }
  section.append(heading, list);
  panel.append(section);
}

export async function placeRating(place: Place) {
  const rating = (await placeRatings())(place);
  if (rating) return { score: rating.score.toFixed(1), count: rating.count };
}

export function localitySubtitle(place: Place) {
  // The region's province or state only describes places inside the region.
  return place.area || [inRegion(place.point) ? region.administrativeArea : undefined, place.address].filter(Boolean).join(' · ');
}
