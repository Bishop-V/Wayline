// After someone saves an edit to OpenStreetMap, asks this site's Wayline server to read the place again, so its page
// shows the change now instead of after the next data build.
import { testServer } from './osm-api';
import { serverPlace, serverRefreshPlace, thisSite } from './server-api';

let reopen: ((feature: string) => void) | undefined;

/** Sets what shows a changed place again, given its feature, such as `node/123`. */
export function onPlaceRefreshed(handler: (feature: string) => void) {
  reopen = handler;
}

/** Refreshes a place that was just edited. True when this site shows the edit from now on. */
export async function refreshPlace(feature: string, options: { show?: boolean; fetch?: typeof fetch } = {}) {
  // The test server's places have nothing to do with the ones on the map.
  if (testServer) return false;
  // Loaded when it's needed: the app imports this module at startup, and that one isn't part of it.
  const { forgetOsmDetails } = await import('./osm-details');
  forgetOsmDetails(feature);
  const id = 'osm:' + feature.replace('/', ':');
  try {
    await serverRefreshPlace(thisSite(), id, { signal: AbortSignal.timeout(15_000), fetch: options.fetch });
    // The browser may still hold the page from before the edit, so this replaces it.
    await serverPlace(thisSite(), id, { signal: AbortSignal.timeout(8000), fetch: options.fetch, cache: 'reload' });
  } catch {
    // A site without the places module, or a place its server doesn't hold.
    return false;
  }
  if (options.show) reopen?.(feature);
  return true;
}
