// "Where I parked": one pin the person sets by hand, from the map's menu or when a drive ends. It is kept in this
// browser only. Nothing here records it by itself, syncs it, asks a server about it or logs it.
import type { MapView } from './map-renderer';
import type { Place, Point } from './places';
import { action, iconAction } from './ui';

/** The name of the directions field that leads to the pin. */
export const parkedName = 'Parked car';
const storageKey = 'wayline:parking';

export type Parking = { point: Point; at: number };

/** A way to the parked car. It is left out of recent places and of the address, so clearing the pin forgets it. */
export const isParkedPlace = (place?: Place) => place?.kind === 'Coordinates' && place.name === parkedName;

export function readParking(): Parking | undefined {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as Partial<Parking> | null;
    const [lon, lat, ...rest] = stored?.point ?? [];
    if (rest.length || !Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon!) > 180 || Math.abs(lat!) > 90
      || !Number.isFinite(stored!.at)) return undefined;
    return { point: [lon!, lat!], at: stored!.at! };
  } catch { return undefined; }
}

const listeners = new Set<() => void>();
const changed = () => { for (const listener of listeners) listener(); };

/** Sets the pin, or moves it. False when this browser can't keep it. */
export function saveParking(point: Point, at = Date.now()) {
  try { localStorage.setItem(storageKey, JSON.stringify({ point, at })); }
  catch { return false; }
  changed();
  return true;
}

export function clearParking() {
  try { localStorage.removeItem(storageKey); }
  catch { return; }
  changed();
}

/** "Set at 14:05" today, and with the day before that. */
export function parkedSince(at: number, now = Date.now(), use24h = false) {
  const set = new Date(at);
  const today = set.toDateString() === new Date(now).toDateString();
  const day: Intl.DateTimeFormatOptions = today ? {}
    : { month: 'short', day: 'numeric', ...(set.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }) };
  const words = new Intl.DateTimeFormat('en', {
    ...day, hour: 'numeric', minute: '2-digit', ...(use24h ? { hourCycle: 'h23' as const } : {}),
  }).format(set);
  return (today ? 'Set at ' : 'Set ') + words;
}

export type ParkingHost = {
  /** The map, once it has loaded. */
  map: () => MapView | undefined;
  /** Gives the map keyboard focus back when the card closes. */
  focusMap: () => void;
  use24h: () => boolean;
  /** Clears whatever else is over the map, before the card shows. */
  opening: () => void;
  walkThere: (place: Place) => void;
  cleared: () => void;
};

/** Runs the pin on the map, the card it opens (#parking-card) and the menu's item (#open-parking). */
export function createParking(card: HTMLElement, menuItem: HTMLElement, host: ParkingHost) {
  const since = card.querySelector<HTMLElement>('#parking-since')!;
  const title = card.querySelector<HTMLElement>('#parking-title')!;

  function dismiss(restoreFocus = false) {
    if (card.hidden) return;
    const wasFocused = card.contains(document.activeElement);
    card.hidden = true;
    if (restoreFocus && wasFocused) host.focusMap();
  }

  /** Opens the card, moving the map to the pin. Does nothing when no pin is set. */
  function show() {
    const parking = readParking();
    if (!parking) return;
    host.opening();
    since.textContent = parkedSince(parking.at, Date.now(), host.use24h());
    card.hidden = false;
    host.map()?.centerOn(parking.point);
    title.focus({ preventScroll: true });
  }

  /** Brings the map and the menu up to date with what is stored. */
  function draw() {
    const parking = readParking();
    menuItem.hidden = !parking;
    if (!parking) dismiss(true);
    else if (!card.hidden) since.textContent = parkedSince(parking.at, Date.now(), host.use24h());
    host.map()?.setParking?.(parking?.point, show);
  }

  const walk = iconAction('footprints', 'Walking directions to your parked car', () => {
    const parking = readParking();
    if (!parking) return;
    dismiss();
    host.walkThere({ id: 'parking', name: parkedName, point: parking.point, kind: 'Coordinates' });
  }, 'dropped-pin-directions', 'Walk there');
  const clear = iconAction('trash-2', 'Clear parking spot', () => {
    clearParking();
    host.focusMap();
    host.cleared();
  });
  card.querySelector('.dropped-pin-actions')!.replaceChildren(walk, clear);
  card.querySelector('#parking-close')!.addEventListener('click', () => dismiss(true));
  listeners.add(draw);
  // Another tab of the app set or cleared it.
  window.addEventListener('storage', (event) => { if (event.key === storageKey || event.key === null) draw(); });
  draw();

  return {
    get active() { return !card.hidden; },
    show,
    draw,
    dismiss,
  };
}

/** The button the map shows at the pin. */
export function parkingMarker(open: () => void) {
  const marker = action('', 'circle-parking', () => {}, 'parking-marker');
  marker.setAttribute('aria-label', 'Where I parked');
  marker.title = 'Where I parked';
  marker.addEventListener('click', (event) => {
    event.stopPropagation();
    open();
  });
  return marker;
}
