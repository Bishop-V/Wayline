// The card for a dropped pin, like Google Maps': the area the spot is in, the nearest address, the coordinates, and
// buttons for directions, adding a missing place and sharing. The pin itself is a mark on the map.
import type { MapView } from './map-renderer';
import type { Place, Point } from './places';
import { action } from './ui';

export type DroppedPinHost = {
  /** The map, once it has loaded. */
  map: () => MapView | undefined;
  /** Gives the map keyboard focus back when the card closes. */
  focusMap: () => void;
  /** The spot's coordinates as the app writes them. */
  coordinates: (point: Point) => string;
  /** The named area the spot is in, such as a neighbourhood, and how to open it. */
  area: (point: Point) => Promise<{ name: string; open: () => void } | undefined>;
  /** The nearest street address, if any. */
  address: (point: Point, signal: AbortSignal) => Promise<string | undefined>;
  directions: (place: Place) => void;
  share: (place: Place, button: HTMLButtonElement) => void;
  /** Starts adding a missing place at the spot; absent when this server doesn't take new places. */
  addPlace?: (point: Point) => void;
  /** The card opened for another spot, or closed. */
  changed?: () => void;
};

export type DroppedPin = {
  readonly element: HTMLElement;
  readonly active: boolean;
  /** Where the pin is while the card shows. */
  readonly point: Point | undefined;
  /** Shows the card for a pin, marking it on the map and moving the map to it when fly is true. */
  show(place: Place, fly: boolean): void;
  dismiss(restoreFocus?: boolean): void;
};

/** Runs the card in its section (#dropped-pin in index.html). */
export function createDroppedPin(card: HTMLElement, host: DroppedPinHost): DroppedPin {
  const part = <T extends HTMLElement = HTMLElement>(id: string) => card.querySelector<T>('#' + id)!;
  const areaButton = part<HTMLButtonElement>('dropped-pin-area');
  const address = part('dropped-pin-address');
  const coordinates = part('dropped-pin-coordinates');
  const title = part('dropped-pin-title');
  const actions = card.querySelector<HTMLElement>('.dropped-pin-actions')!;
  let point: Point | undefined;
  let lookup: AbortController | undefined;

  function dismiss(restoreFocus = false) {
    if (card.hidden) return;
    const wasFocused = card.contains(document.activeElement);
    card.hidden = true;
    lookup?.abort();
    lookup = undefined;
    host.map()?.clearMark();
    host.changed?.();
    if (restoreFocus && wasFocused) host.focusMap();
  }

  function show(place: Place, fly: boolean) {
    dismiss();
    areaButton.textContent = 'Dropped pin';
    areaButton.disabled = true;
    areaButton.onclick = null;
    address.textContent = '';
    address.hidden = true;
    coordinates.textContent = host.coordinates(place.point);
    const directions = action('', 'corner-up-right', () => host.directions(place), 'dropped-pin-directions');
    directions.setAttribute('aria-label', 'Directions to dropped pin');
    directions.dataset.tooltip = 'Directions';
    const copy = action('', 'share-2', () => host.share(place, copy));
    copy.setAttribute('aria-label', 'Share dropped pin');
    copy.dataset.tooltip = 'Share';
    const addPlace = host.addPlace;
    const add = addPlace ? action('', 'map-pin-plus', () => addPlace(place.point)) : undefined;
    add?.setAttribute('aria-label', 'Add a missing place here');
    if (add) add.dataset.tooltip = 'Add a missing place';
    actions.replaceChildren(directions, ...(add ? [add] : []), copy);
    point = place.point;
    card.hidden = false;
    host.map()?.mark(place.point, fly);
    if (fly) title.focus({ preventScroll: true });
    host.changed?.();
    const current = new AbortController();
    lookup = current;
    void host.area(place.point).then((area) => {
      if (!area || current.signal.aborted) return;
      areaButton.textContent = area.name;
      areaButton.disabled = false;
      areaButton.onclick = area.open;
    });
    void host.address(place.point, current.signal).then((match) => {
      if (!match || current.signal.aborted) return;
      // A house number the server worked out already says it is near.
      address.textContent = match.startsWith('Near ') ? match : 'Near ' + match;
      address.hidden = false;
    }).catch(() => {});
  }

  part('dropped-pin-close').addEventListener('click', () => dismiss(true));

  return {
    element: card,
    get active() { return !card.hidden; },
    get point() { return point; },
    show,
    dismiss,
  };
}
