// "Where I parked": one pin the person sets by hand, from the map's menu or when a drive ends. It is kept in this
// browser only. Nothing here records it by itself, syncs it, asks a server about it or logs it.
import type { MapView } from './map-renderer';
import type { Place, Point } from './places';
import { iconAction } from './ui';

/** The name of the directions field that leads to the pin. */
export const parkedName = 'Parked car';
const storageKey = 'wayline:parking';
/** The directions field's place for your own pin. A shared link that only names a "Parked car" doesn't have it. */
const parkedId = 'parking';

export type Parking = { point: Point; at: number };

/** A way to your parked car. It is left out of the address, so clearing the pin forgets it. */
export const isParkedPlace = (place?: Place) => place?.id === parkedId;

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
/** Counts every change, so a position that answers late can't undo a newer choice. */
let revision = 0;
const changed = () => {
  revision++;
  for (const listener of listeners) listener();
};
// Another tab of the app set or cleared it.
globalThis.window?.addEventListener('storage', (event) => { if (event.key === storageKey || event.key === null) changed(); });

/** Calls `listener` after the pin changes. Returns what stops it. */
export function onParkingChange(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Sets the pin, or moves it. False when this browser can't keep it. */
export function saveParking(point: Point, at = Date.now()) {
  try { localStorage.setItem(storageKey, JSON.stringify({ point, at })); }
  catch { return false; }
  changed();
  return true;
}

/** False when the pin couldn't be removed. */
export function clearParking() {
  try { localStorage.removeItem(storageKey); }
  catch { return false; }
  changed();
  return true;
}

export type ParkingSave = 'saved' | 'unlocated' | 'unkept' | 'superseded';

/**
 * Saves where the device is now, asked for at the press: a car may have been driven on since guidance last looked.
 * Nothing is saved without an answer, or when the pin was set or cleared while waiting for one.
 */
export function saveParkingHere(geolocation: Pick<Geolocation, 'getCurrentPosition'> | undefined) {
  const asked = revision;
  return new Promise<ParkingSave>((resolve) => {
    if (!geolocation) { resolve('unlocated'); return; }
    geolocation.getCurrentPosition(({ coords }) => {
      if (revision !== asked) resolve('superseded');
      else resolve(saveParking([coords.longitude, coords.latitude]) ? 'saved' : 'unkept');
    }, () => resolve('unlocated'), { enableHighAccuracy: true, maximumAge: 0, timeout: 15_000 });
  });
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
  /** Turn-by-turn guidance is on screen. */
  navigating: () => boolean;
  /** A tap on the map is picking a point: a directions stop, or a measurement. */
  pointing: () => boolean;
  status: (text: string) => void;
};

/** The card's "Walk there" and Clear. */
function cardButtons(host: ParkingHost, dismiss: () => void) {
  const walk = iconAction('footprints', 'Walking directions to your parked car', () => {
    const parking = readParking();
    if (!parking) return;
    dismiss();
    host.walkThere({ id: parkedId, name: parkedName, point: parking.point, kind: 'Coordinates' });
  }, 'dropped-pin-directions', 'Walk there');
  const clear = iconAction('trash-2', 'Clear parking spot', () => {
    if (!clearParking()) {
      host.status('This browser couldn’t clear your parking spot.');
      return;
    }
    host.focusMap();
    host.status('Parking spot cleared.');
  });
  return [walk, clear];
}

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

  /** A tap on the pin. False leaves it to the map, as a tap on that point. */
  function tap() {
    if (host.navigating()) return true;
    if (host.pointing()) return false;
    show();
    return true;
  }

  /** Brings the map and the menu up to date with what is stored. */
  function draw() {
    const parking = readParking();
    menuItem.hidden = !parking;
    if (!parking) dismiss(true);
    else if (!card.hidden) since.textContent = parkedSince(parking.at, Date.now(), host.use24h());
    host.map()?.setParking?.(parking?.point, tap);
  }

  card.querySelector('.dropped-pin-actions')!.replaceChildren(...cardButtons(host, dismiss));
  card.querySelector('#parking-close')!.addEventListener('click', () => dismiss(true));
  onParkingChange(draw);
  draw();

  return {
    get active() { return !card.hidden; },
    show,
    tap,
    draw,
    dismiss,
  };
}
