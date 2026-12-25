// The arrows at the ends of a row that scrolls sideways: the category chips, the photos on a place page and the
// cards on a town page. The row still scrolls by wheel, touch and keyboard.
import { element, icon } from './ui';

/** Keeps a row's two arrows: shown only when there is more than fits, each off at its own end. */
export function setupScrollArrows(bar: HTMLElement, list: HTMLElement, previous: HTMLButtonElement, next: HTMLButtonElement) {
  function updateEnds() {
    previous.setAttribute('aria-disabled', String(list.scrollLeft <= 1));
    next.setAttribute('aria-disabled', String(list.scrollLeft + list.clientWidth >= list.scrollWidth - 1));
  }

  function resize() {
    const overflowing = list.clientWidth > 0 && list.scrollWidth > list.clientWidth + 1;
    previous.hidden = next.hidden = !overflowing;
    updateEnds();
  }

  function move(forward: boolean) {
    const control = forward ? next : previous;
    if (control.getAttribute('aria-disabled') === 'true') return;
    const { left, right } = list.getBoundingClientRect();
    const gutter = control.offsetWidth;
    const items = [...list.children].filter((item) => item.getClientRects().length).map((item) => item.getBoundingClientRect());
    const target = forward ? items.find((item) => item.right > right - gutter)
      : items.reverse().find((item) => item.left < left + gutter);
    const distance = target ? (forward ? target.left - left - gutter : target.right - right + gutter) : 0;
    const step = Math.max(gutter, list.clientWidth / 2);
    const offset = forward ? Math.max(step, distance) : Math.min(-step, distance);
    list.scrollBy({ left: offset, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }

  previous.addEventListener('click', () => move(false));
  next.addEventListener('click', () => move(true));
  list.addEventListener('scroll', updateEnds, { passive: true });
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(resize);
    observer.observe(bar);
  } else window.addEventListener('resize', resize);
  new MutationObserver(resize).observe(list, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });
  resize();
}

/** A row in a box of its own with arrows. `label` names what the arrows go through, such as "photos". */
export function withScrollArrows(list: HTMLElement, label: string) {
  const row = element('div', 'scroll-row');
  const [previous, next] = (['Previous', 'Next'] as const).map((direction) => {
    const button = element('button', 'category-scroll');
    button.type = 'button';
    button.hidden = true;
    button.setAttribute('aria-label', `${direction} ${label}`);
    button.append(icon(direction === 'Previous' ? 'chevron-left' : 'chevron-right'));
    return button;
  });
  row.append(previous, list, next);
  setupScrollArrows(row, list, previous, next);
  return row;
}
