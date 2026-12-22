import type { Journey } from './motis';

// Kept apart from navigation.ts so the app can decide whether to offer Start without downloading
// the navigation code, which loads only when someone starts following a route.

/** True when this browser can follow a route: it needs a location source and a Valhalla route. */
export function canNavigate(journey: Journey) {
  return !!journey.navigation && ('geolocation' in navigator || simulationSpeed() > 0);
}

/** How many times faster than real life a simulated drive goes, from ?simulate= (0 when not simulating). */
export function simulationSpeed() {
  const value = new URLSearchParams(location.search).get('simulate');
  if (value === null) return 0;
  return Math.min(20, Math.max(0.25, Number(value) || 1));
}
