import { kindLabel, osmFeature } from './places';
import type { Place } from './places';
import { poiIcon } from './poi-symbols';
import { drawIcons, element } from './ui';

export function resultRow(glyph: Element, title: string, subtitle: string | undefined, choose: () => void) {
  const button = element('button', 'result-row');
  button.type = 'button';
  const visual = element('span', 'result-icon');
  visual.append(glyph);
  const label = element('span', 'result-label');
  label.append(element('strong', '', title));
  if (subtitle) label.append(element('small', '', subtitle));
  button.append(visual, label);
  button.addEventListener('click', choose);
  return button;
}

export function renderRows(list: HTMLElement, places: Place[], choose: (place: Place) => void,
  subtitle = (place: Place) => place.area || kindLabel(place)) {
  const focused = document.activeElement;
  const restoreKey = focused instanceof HTMLButtonElement && list.contains(focused) ? focused.dataset.placeKey : undefined;
  let restoreFocus: HTMLButtonElement | undefined;
  list.replaceChildren(...places.map((place) => {
    const row = element('li');
    const button = resultRow(poiIcon(place), place.name, subtitle(place), () => choose(place));
    button.dataset.placeKey = osmFeature(place) ?? place.id;
    if (restoreKey === button.dataset.placeKey) restoreFocus = button;
    row.append(button);
    return row;
  }));
  restoreFocus?.focus({ preventScroll: true });
  drawIcons(list);
}
