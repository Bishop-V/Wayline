// A scale bar that works like Google Maps': a round distance (1, 2 or 5 times a power of ten) next to a bar of
// that length. It changes only once the map stops moving, and never animates, so it doesn't creep while zooming.

export const scaleBarMaxWidth = 80;

export function scaleBarStep(metresPerPixel: number, maxWidth = scaleBarMaxWidth) {
  const maxMetres = metresPerPixel * maxWidth;
  const power = 10 ** Math.floor(Math.log10(maxMetres));
  const metres = [5, 2, 1].map((step) => step * power).find((value) => value <= maxMetres) ?? power;
  const label = metres >= 1000 ? `${+(metres / 1000).toPrecision(6)} km` : `${+metres.toPrecision(6)} m`;
  return { metres, label, width: Math.round(metres / metresPerPixel) };
}

/** The scale bar's element, and a way to update it from the map's metres per pixel at its centre. */
export function createScaleBar() {
  const element = document.createElement('div');
  element.className = 'map-scale-bar';
  const text = document.createElement('span');
  text.className = 'map-scale-label';
  const bar = document.createElement('span');
  bar.className = 'map-scale-line';
  bar.setAttribute('aria-hidden', 'true');
  element.append(text, bar);
  let shown = '';
  return {
    element,
    update(metresPerPixel: number) {
      if (!(metresPerPixel > 0) || !Number.isFinite(metresPerPixel)) return;
      const { label, width } = scaleBarStep(metresPerPixel);
      const key = label + ':' + width;
      if (key === shown) return;
      shown = key;
      text.textContent = label;
      bar.style.width = width + 'px';
      element.setAttribute('aria-label', `Map scale: ${label}`);
    },
  };
}
