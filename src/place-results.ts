import { kindLabel, normalize, osmFeature } from './places';
import type { Place, Point } from './places';
import { poiIcon } from './poi-symbols';
import { element } from './ui';

const metresPerDegreeLat = 111_195;

function approximateDistanceMetres([lon1, lat1]: Point, [lon2, lat2]: Point) {
  return metresPerDegreeLat * Math.hypot((lon2 - lon1) * Math.cos(lat1 * Math.PI / 180), lat2 - lat1);
}

function shortDistance(metres: number) {
  return metres >= 1000 ? `${(metres / 1000).toFixed(1)} km` : `${Math.max(10, Math.round(metres / 10) * 10)} m`;
}

/** Formats a disambiguating secondary line for search and route autocomplete rows in any city. */
export function suggestionSubtitle(
  place: Pick<Place, 'name' | 'kind' | 'point' | 'address' | 'houseNumber' | 'street' | 'area' | 'estimated'>,
  origin?: Point,
  extra?: { address?: string; area?: string; disambiguate?: boolean },
) {
  const street = (extra?.address || place.address || [place.houseNumber, place.street].filter(Boolean).join(' ')).trim();
  const rawArea = (extra?.area || place.area || '').trim();
  const area = rawArea && normalize(rawArea) !== normalize(place.name) ? rawArea : '';
  if (place.estimated) return [kindLabel(place), area].filter(Boolean).join(' · ');
  const location = street && area && !normalize(street).includes(normalize(area))
    ? `${street}, ${area}`
    : street || area;
  const distance = origin && place.kind !== 'Coordinates' ? shortDistance(approximateDistanceMetres(origin, place.point)) : '';
  if (location) {
    return !street && extra?.disambiguate && distance ? `${location} · ${distance}` : location;
  }
  return [kindLabel(place), distance].filter(Boolean).join(' · ');
}

/** A name with the parts that were typed in bold, so it's clear why it is listed. */
export function typedInBold(name: string, typed: string): (Node | string)[] {
  // One plain letter for each of the name's, so that places in the two match up: "Café" is found by "cafe".
  const letters = Array.from(name);
  const plain = letters.map((letter) => letter.normalize('NFD')[0].toLowerCase()).join('');
  const words = normalize(typed).split(' ').filter(Boolean).sort((a, b) => b.length - a.length);
  if (!words.length) return [name];
  const parts: (Node | string)[] = [];
  let end = 0;
  // Only at the start of a word. What is typed has nothing but letters and digits once normalized.
  for (const { 0: { length }, index } of plain.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.join('|')})`, 'gu'))) {
    parts.push(letters.slice(end, index).join(''), element('b', '', letters.slice(index, index + length).join('')));
    end = index + length;
  }
  return [...parts, letters.slice(end).join('')];
}

/** A short quote from a matching review with the searched words in bold. */
export function reviewSnippetNote(snippet: { text: string; mentions: number }, typed: string, className = 'result-note', tag: 'small' | 'span' = 'small') {
  const note = element(tag, className);
  note.append('“', ...typedInBold(snippet.text, typed), '”');
  if (snippet.mentions > 1) note.append(` · ${snippet.mentions} reviews`);
  return note;
}

export function resultRow(glyph: Element, title: string, subtitle: string | undefined, choose: () => void, note?: string | HTMLElement, typed = '') {
  const button = element('button', 'result-row');
  button.type = 'button';
  const visual = element('span', 'result-icon');
  visual.append(glyph);
  const label = element('span', 'result-label');
  const name = element('strong');
  name.append(...typedInBold(title, typed));
  label.append(name);
  if (subtitle) label.append(element('small', '', subtitle));
  if (note) label.append(typeof note === 'string' ? element('small', 'result-note', note) : note);
  button.append(visual, label);
  button.addEventListener('click', choose);
  return button;
}

export function renderRows(list: HTMLElement, places: Place[], choose: (place: Place) => void,
  subtitle = (place: Place) => place.area || kindLabel(place), note?: (place: Place) => string | HTMLElement | undefined, typed = '') {
  const focused = document.activeElement;
  const restoreKey = focused instanceof HTMLButtonElement && list.contains(focused) ? focused.dataset.placeKey : undefined;
  let restoreFocus: HTMLButtonElement | undefined;
  list.replaceChildren(...places.map((place) => {
    const row = element('li');
    const button = resultRow(poiIcon(place), place.name, subtitle(place), () => choose(place), note?.(place), typed);
    button.dataset.placeKey = osmFeature(place) ?? place.id;
    if (restoreKey === button.dataset.placeKey) restoreFocus = button;
    row.append(button);
    return row;
  }));
  restoreFocus?.focus({ preventScroll: true });
}
