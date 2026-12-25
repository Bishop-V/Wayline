import type { FeatureCollection, Point } from 'geojson';
import type { MapView } from './map-renderer';
import { followVehicles } from './live-connection';
import type { LiveVehicles } from './live-connection';
import { thisSiteMeta } from './server-api';
import type { LiveVehiclesInView } from './server-api';
import { byId, externalLink } from './ui';
import { vehicleImage, vehicleMinZoom, vehicleShape } from './vehicle-icons';

const empty: FeatureCollection<Point> = { type: 'FeatureCollection', features: [] };
/** How long a feed nobody was watching may take to answer before it counts as unavailable. */
const firstReport = 10_000;

function features({ vehicles }: LiveVehiclesInView): FeatureCollection<Point> {
  return {
    type: 'FeatureCollection',
    features: vehicles.map((vehicle) => {
      const { id, location, line_name: route = '', bearing } = vehicle;
      const shape = typeof bearing === 'number' ? vehicleShape(kindOf(vehicle)) : undefined;
      return {
        type: 'Feature', id, geometry: { type: 'Point', coordinates: location },
        properties: { route: route ?? '', icon: shape ? vehicleImage(shape) : '', bearing: bearing ?? 0 },
      };
    }),
  };
}

/** The kind of service a vehicle runs, such as `bus` or `light-rail`, which not every server or feed says. */
const kindOf = (vehicle: object) => (vehicle as { mode?: string | null }).mode;
const zoomIn = 'Zoom in to see live vehicles.';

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

  const pressed = () => button.getAttribute('aria-pressed') === 'true';

  function clear() {
    map.setVehicles(empty);
    credit.replaceChildren();
  }

  function show(all: LiveVehiclesInView) {
    latest = all;
    const { zoom } = map.browseViewport();
    // Trains are drawn from a little further out than buses.
    const vehicles = { ...all, vehicles: all.vehicles.filter((vehicle) =>
      !(zoom < vehicleMinZoom[vehicleShape(kindOf(vehicle)) ?? 'bus'])) };
    map.setVehicles(features(vehicles));
    say(all.vehicles.length && !vehicles.vehicles.length ? zoomIn : vehicleSummary(vehicles, waiting));
    const shown = new Set(vehicles.vehicles.map(({ feed }) => feed));
    const credits = vehicles.feeds.filter(({ id }) => shown.has(id))
      .map(({ name, website }) => website ? externalLink(name, website) : name);
    credit.replaceChildren(...credits.flatMap((item, index) => index ? [', ', item] : [item]));
  }

  function start() {
    waiting = true;
    waited = setTimeout(() => {
      waiting = false;
      if (latest) show(latest);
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

  /** Follows the vehicles while the layer is on, the page is in front and the map is close enough to draw them. */
  function follow() {
    if (!pressed() || document.hidden) return stop();
    if (map.browseViewport().zoom < vehicleMinZoom.train) {
      stop();
      clear();
      say(zoomIn);
    } else if (!live) {
      say('Loading vehicles…');
      start();
    } else {
      live.moved();
      if (latest) show(latest);
    }
  }

  button.addEventListener('click', () => {
    const active = !pressed();
    button.setAttribute('aria-pressed', String(active));
    panel.hidden = !active;
    follow();
    if (!active) clear();
  });
  map.onMoveEnd(() => { if (pressed()) follow(); });
  // A hidden tab holds no connection open.
  document.addEventListener('visibilitychange', () => { if (pressed()) follow(); });
  // The button shows only where the server follows live feeds.
  void thisSiteMeta().then(({ modules }) => { button.hidden = !modules.includes('live'); }).catch(() => {});
}
