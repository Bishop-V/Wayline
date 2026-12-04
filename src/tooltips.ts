export function setupTooltips(tooltip: HTMLElement) {
  let anchor: HTMLElement | null = null;

  function hide() {
    if (!anchor) return;
    anchor = null;
    tooltip.hidePopover();
  }

  function trigger(target: EventTarget | null) {
    return target instanceof Element ? target.closest<HTMLElement>('[data-tooltip]:not([disabled])') : null;
  }

  function show(next: HTMLElement) {
    const label = next.dataset.tooltip;
    if (!label || anchor === next) return;
    hide();
    anchor = next;
    tooltip.textContent = label;
    tooltip.showPopover();
    const box = next.getBoundingClientRect();
    const gap = 6;
    const width = tooltip.offsetWidth;
    const height = tooltip.offsetHeight;
    const preferredLeft = next.dataset.tooltipAlign === 'start' ? box.left + gap : (box.left + box.right - width) / 2;
    const below = box.bottom + gap;
    const top = below + height <= window.innerHeight - gap ? below : box.top - gap - height;
    tooltip.style.left = Math.max(gap, Math.min(preferredLeft, window.innerWidth - width - gap)) + 'px';
    tooltip.style.top = Math.max(gap, top) + 'px';
  }

  document.addEventListener('pointerover', (event) => {
    const next = trigger(event.target);
    if (next && event.pointerType !== 'touch') show(next);
  });
  document.addEventListener('pointerout', (event) => {
    if (anchor && trigger(event.target) === anchor && trigger(event.relatedTarget) !== anchor) hide();
  });
  document.addEventListener('focusin', (event) => {
    const next = trigger(event.target);
    if (next?.matches(':focus-visible')) show(next);
  });
  document.addEventListener('focusout', (event) => {
    if (anchor && trigger(event.target) === anchor) hide();
  });
  document.addEventListener('pointerdown', hide, { capture: true, passive: true });
  document.addEventListener('scroll', hide, { capture: true, passive: true });
  window.addEventListener('resize', hide);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hide();
  }, { capture: true });
}
