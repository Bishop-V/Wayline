import type { Journey } from './motis';
import type { NavigationHost } from './navigation';

// Guidance is a large screen that few visits reach, so its code loads once a route that can use it is on screen. By the
// time Start is pressed it is there, and the first words can be spoken inside that tap, as iOS asks.
type Guidance = typeof import('./navigation');

let guidance: Guidance | undefined;
let loading: Promise<void> | undefined;
let wanted: Journey | undefined;

function load() {
  loading ??= import('./navigation').then((module) => { guidance = module; })
    // Left for the next route or tap to try again.
    .catch(() => { loading = undefined; });
  return loading;
}

/** How fast `?simulate=` drives the route, or 0 to follow the real location. */
export function simulationSpeed() {
  const value = new URLSearchParams(location.search).get('simulate');
  if (value === null) return 0;
  return Math.min(20, Math.max(0.25, Number(value) || 1));
}

export function canNavigate(journey: Journey) {
  const able = !!journey.navigation && ('geolocation' in navigator || simulationSpeed() > 0);
  if (able) void load();
  return able;
}

export function startNavigation(journey: Journey, host: NavigationHost) {
  if (guidance) {
    guidance.startNavigation(journey, host);
    return;
  }
  wanted = journey;
  void load().then(() => {
    if (wanted !== journey) return;
    wanted = undefined;
    guidance?.startNavigation(journey, host);
  });
}

export function stopNavigation() {
  wanted = undefined;
  guidance?.stopNavigation();
}
