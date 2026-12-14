// A scale bar that works like Google Maps': a round distance (1, 2 or 5 times a power of ten) next to a bar of
// that length, clickable to switch between metric and imperial units. It changes only once the map stops moving.

export const scaleBarMaxWidth = 80;
export type ScaleUnits = 'metric' | 'imperial';
export type ScaleBarSync = {
  read?: () => ScaleUnits | undefined;
  write?: (units: ScaleUnits) => void;
  subscribe?: (listener: (units: ScaleUnits) => void) => void;
};

const feetPerMetre = 3.280839895;
const feetPerMile = 5280;
const storageKey = 'wayline-scale-units';

function snap125(maxValue: number) {
  const power = 10 ** Math.floor(Math.log10(maxValue));
  return [5, 2, 1].map((step) => step * power).find((value) => value <= maxValue) ?? power;
}

export function scaleBarStep(metresPerPixel: number, maxWidth = scaleBarMaxWidth, units: ScaleUnits = 'metric') {
  const maxMetres = metresPerPixel * maxWidth;
  if (units === 'imperial') {
    const maxFeet = maxMetres * feetPerMetre;
    if (maxFeet >= feetPerMile) {
      const miles = snap125(maxFeet / feetPerMile);
      const metres = miles * feetPerMile / feetPerMetre;
      return { metres, label: `${+miles.toPrecision(6)} mi`, width: Math.round(metres / metresPerPixel) };
    }
    const feet = snap125(maxFeet);
    const metres = feet / feetPerMetre;
    return { metres, label: `${+feet.toPrecision(6)} ft`, width: Math.round(metres / metresPerPixel) };
  }
  const metres = snap125(maxMetres);
  const label = metres >= 1000 ? `${+(metres / 1000).toPrecision(6)} km` : `${+metres.toPrecision(6)} m`;
  return { metres, label, width: Math.round(metres / metresPerPixel) };
}

function readScaleUnits(fallback: ScaleUnits, sync?: ScaleBarSync): ScaleUnits {
  const synced = sync?.read?.();
  if (synced === 'imperial' || synced === 'metric') return synced;
  try {
    const stored = localStorage.getItem(storageKey);
    if (stored === 'imperial' || stored === 'metric') return stored;
  } catch { /* private browsing */ }
  return fallback;
}

/**
 * The scale bar's element, and a way to update it from the map's metres per pixel at its centre.
 * It starts in `defaultUnits` (or the saved distance-unit preference) and stays in sync when clicked or changed in Settings.
 */
export function createScaleBar(defaultUnits: ScaleUnits = 'metric', sync?: ScaleBarSync) {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = 'map-scale-bar';
  element.title = 'Click to switch between metric and imperial units';
  const text = document.createElement('span');
  text.className = 'map-scale-label';
  const bar = document.createElement('span');
  bar.className = 'map-scale-line';
  bar.setAttribute('aria-hidden', 'true');
  element.append(text, bar);
  let units: ScaleUnits = readScaleUnits(defaultUnits, sync);
  let lastMetresPerPixel: number | undefined;
  let shown = '';

  function render(metresPerPixel: number) {
    if (!(metresPerPixel > 0) || !Number.isFinite(metresPerPixel)) return;
    lastMetresPerPixel = metresPerPixel;
    const { label, width } = scaleBarStep(metresPerPixel, scaleBarMaxWidth, units);
    const key = units + ':' + label + ':' + width;
    if (key === shown) return;
    shown = key;
    text.textContent = label;
    bar.style.width = width + 'px';
    element.setAttribute('aria-label', `Map scale: ${label}. Click to switch units`);
  }

  sync?.subscribe?.((next) => {
    units = next;
    if (lastMetresPerPixel !== undefined) render(lastMetresPerPixel);
  });

  element.addEventListener('click', () => {
    units = units === 'metric' ? 'imperial' : 'metric';
    if (sync?.write) sync.write(units);
    else try { localStorage.setItem(storageKey, units); } catch { /* private browsing */ }
    if (lastMetresPerPixel !== undefined) render(lastMetresPerPixel);
  });

  return {
    element,
    update: render,
  };
}
