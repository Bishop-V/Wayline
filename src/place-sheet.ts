// On phones a place opens as a sheet over the map, half the screen high, like Google Maps' place sheet. Its handle
// drags it up to full height or back down; a tap or Enter on the handle does the same. Wider screens show the place in
// a side pane and never show the handle.

/** Below this share of the way from half to full height, a drag settles back at half height. */
const settleShare = 0.35;

export type PlaceSheet = {
  readonly expanded: boolean;
  /** Back to half height, as each newly opened place starts. */
  collapse(): void;
};

export function setupPlaceSheet(app: HTMLElement, panel: HTMLElement, handle: HTMLButtonElement): PlaceSheet {
  let expanded = false;
  let suppressClick = false;
  let drag: { pointer: number; startY: number; startHeight: number; low: number; high: number; moved: boolean } | undefined;

  function show(next: boolean) {
    expanded = next;
    if (next) app.dataset.placeSheet = 'full';
    else delete app.dataset.placeSheet;
    handle.setAttribute('aria-expanded', String(next));
    handle.setAttribute('aria-label', next ? 'Collapse place details' : 'Expand place details');
  }

  /** The sheet's half and full heights in pixels, read from its layout. */
  function heights() {
    const probe = (value: string) => {
      const element = document.createElement('div');
      element.style.cssText = 'position:absolute;visibility:hidden;height:' + value;
      app.append(element);
      const height = element.getBoundingClientRect().height;
      element.remove();
      return height;
    };
    return { low: probe('50dvh'), high: probe('calc(100dvh - var(--second-row))') };
  }

  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    suppressClick = false;
    const { low, high } = heights();
    drag = { pointer: event.pointerId, startY: event.clientY, startHeight: panel.getBoundingClientRect().height, low, high, moved: false };
    handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const distance = drag.startY - event.clientY;
    if (!drag.moved && Math.abs(distance) < 6) return;
    drag.moved = true;
    app.toggleAttribute('data-place-sheet-dragging', true);
    const height = Math.min(drag.high, Math.max(drag.low, drag.startHeight + distance));
    app.style.setProperty('--place-sheet-drag', height + 'px');
  });
  const finish = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const { moved, low, high } = drag;
    const height = panel.getBoundingClientRect().height;
    drag = undefined;
    app.removeAttribute('data-place-sheet-dragging');
    app.style.removeProperty('--place-sheet-drag');
    if (!moved) return;
    // A drag that ends past a third of the way up opens the sheet fully; one that ends lower lets it settle at half.
    const share = (height - low) / Math.max(1, high - low);
    show(expanded ? share > 1 - settleShare : share > settleShare);
    suppressClick = true;
  };
  handle.addEventListener('pointerup', finish);
  handle.addEventListener('pointercancel', finish);
  handle.addEventListener('click', () => {
    if (suppressClick) { suppressClick = false; return; }
    show(!expanded);
  });

  return {
    get expanded() { return expanded; },
    collapse: () => show(false),
  };
}
