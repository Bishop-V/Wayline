// The map's right-click menu (long press on touch screens), laid out like Google Maps' menu.

import type { Place, Point } from './places';

export type MenuItem = { label: string; run: () => void; className?: string; title?: string };
export type MenuRequest = { x: number; y: number; keyboard: boolean };

/** What the map's menu items do, each given the spot that was right-clicked. */
export type MapMenuActions = {
  copyCoordinates(text: string): void;
  share(spot: Place): void;
  directionsFrom(spot: Place): void;
  directionsTo(spot: Place): void;
  whatsHere(point: Point, place?: Place): void;
  searchNearby(spot: Place): void;
  print(): void;
  /** Whether "Where I parked" has a pin already, which saving moves. */
  parkingSet?: boolean;
  saveParking(point: Point): void;
  addPlace(point: Point): void;
  editMap?(point: Point): void;
  reportProblem(point: Point, place?: Place): void;
  /** Starts measuring here, or adds this spot to the measurement that is open. */
  measure: { start(point: Point): void } | { extend(point: Point): void; clear(): void };
};

/**
 * The map's menu for one right-click, as on Google Maps. Every item acts on the spot that was clicked: the place
 * under the pointer when there is one, otherwise `spot`, a dropped pin at `point`.
 */
export function mapMenuItems(point: Point, coordinates: string, spot: Place, place: Place | undefined, actions: MapMenuActions): MenuItem[] {
  const { measure } = actions;
  return [
    { label: coordinates, className: 'map-context-coordinates', title: 'Copy coordinates', run: () => actions.copyCoordinates(coordinates) },
    { label: 'Share this location', run: () => actions.share(spot) },
    { label: 'Directions from here', run: () => actions.directionsFrom(spot) },
    { label: 'Directions to here', run: () => actions.directionsTo(spot) },
    { label: 'What’s here?', run: () => actions.whatsHere(point, place) },
    { label: 'Search nearby', run: () => actions.searchNearby(spot) },
    { label: actions.parkingSet ? 'Move parking here' : 'Save parking here', run: () => actions.saveParking(point) },
    { label: 'Print', run: () => actions.print() },
    { label: 'Add a missing place', run: () => actions.addPlace(point) },
    ...(actions.editMap ? [{ label: 'Edit the map here', run: () => actions.editMap!(point) }] : []),
    { label: 'Report a data problem', run: () => actions.reportProblem(point, place) },
    ...('start' in measure
      ? [{ label: 'Measure distance', run: () => measure.start(point) }]
      : [
          { label: 'Distance to here', run: () => measure.extend(point) },
          { label: 'Clear measurement', run: () => measure.clear() },
        ]),
  ];
}

const longPressMs = 550;
const longPressSlop = 10;
const edge = 8;

export type ContextMenu = {
  open(items: MenuItem[], at: { clientX: number; clientY: number }, keyboard?: boolean): void;
  close(restoreFocus?: boolean): void;
  isOpen(): boolean;
  /** True just after a press on the map closed the menu, so that press does not also drop a pin. */
  swallowsClick(): boolean;
  element: HTMLElement;
};

export function createContextMenu(host: HTMLElement, onClose?: (restoreFocus: boolean) => void): ContextMenu {
  const menu = document.createElement('div');
  menu.className = 'map-context-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', 'Map options');
  menu.hidden = true;
  host.append(menu);
  let closedByPressAt = -Infinity;

  const items = () => [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];

  function close(restoreFocus = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    menu.replaceChildren();
    document.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('resize', dismiss);
    window.removeEventListener('blur', dismiss);
    host.removeEventListener('wheel', dismiss, true);
    onClose?.(restoreFocus);
  }
  const dismiss = () => close();
  function outside(event: PointerEvent) {
    if (menu.contains(event.target as Node)) return;
    if (host.contains(event.target as Node)) closedByPressAt = performance.now();
    close();
  }

  menu.addEventListener('keydown', (event) => {
    const list = items();
    const index = list.indexOf(document.activeElement as HTMLButtonElement);
    const move = (next: number) => { event.preventDefault(); list[(next + list.length) % list.length]?.focus(); };
    // From here on it's used by keyboard, however it was opened, so the outline shows which item is next.
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) menu.dataset.keyboard = 'true';
    if (event.key === 'ArrowDown') move(index + 1);
    else if (event.key === 'ArrowUp') move(index < 0 ? -1 : index - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(-1);
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); }
    else if (event.key === 'Tab') close(true);
  });
  // Moving the pointer over an item focuses it, so the keyboard carries on from where the mouse is.
  menu.addEventListener('pointermove', (event) => {
    const item = (event.target as Element).closest<HTMLButtonElement>('[role="menuitem"]');
    if (item && document.activeElement !== item) item.focus({ preventScroll: true });
  });
  menu.addEventListener('contextmenu', (event) => event.preventDefault());

  return {
    element: menu,
    isOpen: () => !menu.hidden,
    swallowsClick: () => !menu.hidden || performance.now() - closedByPressAt < 400,
    close,
    open(entries, { clientX, clientY }, keyboard = false) {
      close();
      menu.replaceChildren(...entries.map(({ label, run, className, title }) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.setAttribute('role', 'menuitem');
        item.tabIndex = -1;
        item.textContent = label;
        if (className) item.className = className;
        if (title) item.title = title;
        item.addEventListener('click', () => {
          close();
          run();
        });
        return item;
      }));
      menu.hidden = false;
      const bounds = host.getBoundingClientRect();
      const { width, height } = menu.getBoundingClientRect();
      // Open beside the pointer; flip when it fits on the opposite side, otherwise clamp inside the viewport
      // so a mid-screen right-click stays near the pointer instead of jumping to the top over category chips.
      let left = clientX - bounds.left;
      let top = clientY - bounds.top;
      if (left + width > bounds.width - edge) {
        left = left - width >= edge ? left - width : Math.max(edge, bounds.width - width - edge);
      }
      if (top + height > bounds.height - edge) {
        top = top - height >= edge ? top - height : Math.max(edge, bounds.height - height - edge);
      }
      menu.style.left = left + 'px';
      menu.style.top = top + 'px';
      menu.dataset.keyboard = String(keyboard);
      items()[0]?.focus({ preventScroll: true });
      document.addEventListener('pointerdown', outside, true);
      window.addEventListener('resize', dismiss);
      window.addEventListener('blur', dismiss);
      // Zooming the map with the wheel moves the spot away from the menu, so close it, as Google does.
      host.addEventListener('wheel', dismiss, { capture: true, passive: true });
    },
  };
}

/**
 * Calls `open` for a right-click, a long press with one finger, or the keyboard's menu key (Shift+F10) on the map.
 * Returns a function that removes the listeners.
 */
export function watchMapMenuGestures(container: HTMLElement, open: (request: MenuRequest) => void) {
  let press: { id: number; x: number; y: number; timer: number } | undefined;
  let longPressAt = -Infinity;
  let pointerAt = -Infinity;
  const cancel = () => {
    if (press) window.clearTimeout(press.timer);
    press = undefined;
  };
  const local = (clientX: number, clientY: number) => {
    const { left, top } = container.getBoundingClientRect();
    return { x: clientX - left, y: clientY - top };
  };
  const fromKeyboard = () => {
    longPressAt = performance.now();
    open({ x: container.clientWidth / 2, y: container.clientHeight / 2, keyboard: true });
  };
  const fromKeyboardKey = (event: MouseEvent) => {
    // Browsers that send contextmenu as a pointer event give the menu key no pointer type.
    if ('pointerType' in event && typeof event.pointerType === 'string') return event.pointerType === '';
    // Older ones send a mouse event: a right button press, or one just before, is the pointer.
    return event.button !== 2 && performance.now() - pointerAt > 1000
      && Boolean(document.activeElement && container.contains(document.activeElement));
  };
  const contextMenu = (event: MouseEvent) => {
    event.preventDefault();
    // Android also sends contextmenu during a long press; one menu is enough.
    if (performance.now() - longPressAt < 1000) return;
    if (press) {
      const { x, y } = press;
      cancel();
      longPressAt = performance.now();
      open({ ...local(x, y), keyboard: false });
      return;
    }
    // The keyboard's menu key has no pointer, so the menu opens at the middle of the map. Anything else opens where
    // it was clicked, never at the middle, which after picking a place is that place.
    if (fromKeyboardKey(event)) fromKeyboard();
    else open({ ...local(event.clientX, event.clientY), keyboard: false });
  };
  const down = (event: PointerEvent) => {
    pointerAt = performance.now();
    if (event.pointerType === 'mouse') return;
    if (press) { cancel(); return; } // A second finger means a pinch, not a press.
    const { clientX, clientY, pointerId } = event;
    press = {
      id: pointerId, x: clientX, y: clientY,
      timer: window.setTimeout(() => {
        press = undefined;
        longPressAt = performance.now();
        open({ ...local(clientX, clientY), keyboard: false });
      }, longPressMs),
    };
  };
  const move = (event: PointerEvent) => {
    if (press?.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > longPressSlop) cancel();
  };
  const up = (event: PointerEvent) => { if (press?.id === event.pointerId) cancel(); };
  const keydown = (event: KeyboardEvent) => {
    if (event.key === 'F10' && event.shiftKey) {
      event.preventDefault();
      fromKeyboard();
    }
  };
  container.addEventListener('contextmenu', contextMenu);
  container.addEventListener('pointerdown', down, { passive: true, capture: true });
  container.addEventListener('pointermove', move, { passive: true });
  container.addEventListener('pointerup', up);
  container.addEventListener('pointercancel', cancel);
  container.addEventListener('keydown', keydown);
  return () => {
    cancel();
    container.removeEventListener('contextmenu', contextMenu);
    container.removeEventListener('pointerdown', down, { capture: true });
    container.removeEventListener('pointermove', move);
    container.removeEventListener('pointerup', up);
    container.removeEventListener('pointercancel', cancel);
    container.removeEventListener('keydown', keydown);
  };
}
