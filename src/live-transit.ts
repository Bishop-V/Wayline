import type { FeatureCollection, Point } from 'geojson';
import type { MapView } from './map-renderer';
import { followVehicles } from './live-connection';
import type { LiveVehicles } from './live-connection';
import { serverMeta, thisSite } from './server-api';
import type { LiveVehiclesInView } from './server-api';
import { byId, externalLink } from './ui';

const empty: FeatureCollection<Point> = { type: 'FeatureCollection', features: [] };
/** How long a feed nobody was watching may take to answer before it counts as unavailable. */
const firstReport = 10_000;

function features({ vehicles }: LiveVehiclesInView): FeatureCollection<Point> {
  return {
    type: 'FeatureCollection',
    features: vehicles.map(({ id, location, line_name: route = '' }) => ({
      type: 'Feature', id, geometry: { type: 'Point', coordinates: location }, properties: { route: route ?? '' },
    })),
  };
}

/** What the legend says about the vehicles in view. */
export function vehicleSummary({ feeds, vehicles, more }: LiveVehiclesInView, waiting: boolean) {
  if (vehicles.length) {
    return vehicles.length.toLocaleString('en') + (more ? '+' : '') + (vehicles.length === 1 ? ' live vehicle' : ' live vehicles');
  }
  if (!feeds.length || feeds.some(({ stale }) => !stale)) return 'No live vehicles in this area.';
  return waiting && feeds.some(({ updated_at }) => !updated_at) ? 'Loading vehicles…' : 'Live vehicles are unavailable right now.';
}

export function setupLiveTransit(map: MapView) {
  const button = byId<HTMLButtonElement>('toggle-live');
  const panel = byId('live-legend');
  const label = panel.querySelector<HTMLElement>('span')!;
  const credit = byId('live-credit');
  let live: LiveVehicles | undefined;
  let latest: LiveVehiclesInView | undefined;
  let waiting = false;
  let waited: ReturnType<typeof setTimeout> | undefined;

  function say(text: string) {
    // The legend is read out when it changes, so leave it alone when it doesn't.
    if (label.textContent !== text) label.textContent = text;
  }

  function show(vehicles: LiveVehiclesInView) {
    latest = vehicles;
    map.setVehicles(features(vehicles));
    say(vehicleSummary(vehicles, waiting));
    const shown = new Set(vehicles.vehicles.map(({ feed }) => feed));
    const credits = vehicles.feeds.filter(({ id }) => shown.has(id))
      .map(({ name, website }) => website ? externalLink(name, website) : name);
    credit.replaceChildren(...credits.flatMap((item, index) => index ? [', ', item] : [item]));
  }

  function start() {
    waiting = true;
    waited = setTimeout(() => {
      waiting = false;
      if (latest) say(vehicleSummary(latest, waiting));
    }, firstReport);
    live = followVehicles({
      box: () => {
        const [[west, south], [east, north]] = map.browseViewport().mapBounds;
        return [west, south, east, north];
      },
      show,
      failed: () => {
        latest = undefined;
        map.setVehicles(empty);
        credit.replaceChildren();
        say('Live vehicles are unavailable right now.');
      },
    });
  }

  function stop() {
    live?.close();
    live = latest = undefined;
    clearTimeout(waited);
  }

  button.addEventListener('click', () => {
    const active = button.getAttribute('aria-pressed') !== 'true';
    button.setAttribute('aria-pressed', String(active));
    panel.hidden = !active;
    if (active) {
      say('Loading vehicles…');
      start();
    } else {
      stop();
      map.setVehicles(empty);
      credit.replaceChildren();
    }
  });
  map.onMoveEnd(() => live?.moved());
  // A hidden tab holds no connection open.
  document.addEventListener('visibilitychange', () => {
    if (button.getAttribute('aria-pressed') !== 'true') return;
    if (document.hidden) stop();
    else if (!live) start();
  });
  // The button shows only where the server follows live feeds.
  void serverMeta(thisSite()).then(({ modules }) => { button.hidden = !modules.includes('live'); }).catch(() => {});
}
