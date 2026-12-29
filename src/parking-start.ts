// What "Where I parked" needs before the app starts. The card and what it keeps (parking.ts) load only once there is a
// pin, or someone asks for one.
import type { ParkingHost } from './parking';
import type { Place, Point } from './places';

/** The name of the directions field that leads to the pin. */
export const parkedName = 'Parked car';
/** The directions field's place for your own pin. A shared link that only names a "Parked car" doesn't have it. */
export const parkedId = 'parking';
export const storageKey = 'wayline:parking';
/** The map layer, and its source, that draw the pin. */
export const parkingLayerId = 'parking-spot';

/** A way to your parked car. It is left out of the address, so clearing the pin forgets it. */
export const isParkedPlace = (place?: Place) => place?.id === parkedId;

/** Whether something is kept, without reading it. */
export function hasParking() {
  try { return localStorage.getItem(storageKey) !== null; }
  catch { return false; }
}

export function startParking(card: HTMLElement, menuItem: HTMLElement, host: ParkingHost) {
  type Controls = ReturnType<typeof import('./parking').createParking>;
  let loading: Promise<void> | undefined;
  let controls: Controls | undefined;

  /** Runs `use` once the card's code is here. */
  function withControls(use?: (controls: Controls) => void) {
    loading ??= import('./parking').then((parking) => { controls = parking.createParking(card, menuItem, host); });
    void loading.then(() => use?.(controls!), () => {
      loading = undefined;
      host.status('“Where I parked” couldn’t load. Check your connection.');
    });
  }

  // Another tab of the app set the first pin.
  window.addEventListener('storage', (event) => {
    if (!loading && event.key === storageKey && hasParking()) withControls();
  });

  return {
    get active() { return controls?.active ?? false; },
    dismiss(restoreFocus?: boolean) { controls?.dismiss(restoreFocus); },
    show() { withControls((loaded) => loaded.show()); },
    save(point: Point) { withControls((loaded) => loaded.save(point)); },
    /** Puts a kept pin on the map and in the menu. */
    draw() {
      if (controls) controls.draw();
      else if (hasParking()) withControls((loaded) => loaded.draw());
    },
  };
}
