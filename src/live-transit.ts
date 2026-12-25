import type { FeatureCollection, Point as Position } from 'geojson';
import type { MapView, Vehicles } from './map-renderer';
import { vehicleName, type PickedVehicle } from './vehicle-trips';
import type { Point } from './places';
import { followVehicles } from './live-connection';
import type { LiveVehicles } from './live-connection';
import { thisSiteMeta } from './server-api';
import type { LiveVehiclesInView } from './server-api';
import { byId, element, externalLink } from './ui';

const empty: FeatureCollection<Position> = { type: 'FeatureCollection', features: [] };
/** How long a feed nobody was watching may take to answer before it counts as unavailable. */
const firstReport = 10_000;

function features({ vehicles }: LiveVehiclesInView): FeatureCollection<Position> {
  return {
    type: 'FeatureCollection',
    features: vehicles.map((vehicle) => {
      const { id, location, line_name: route = '' } = vehicle;
      // Read from the timetable by servers that have it.
      const { headsign, timetable_trip_id: trip } = vehicle as { headsign?: string | null; timetable_trip_id?: string | null };
      return {
        type: 'Feature', id, geometry: { type: 'Point', coordinates: location },
        properties: { id, route: route ?? '', headsign: headsign ?? '', trip: trip ?? '' },
      };
    }),
  };
}

function picked({ geometry, properties }: Vehicles['features'][number]): PickedVehicle {
  const { id, route, headsign, trip } = properties as Record<string, string>;
  return { id, location: geometry.coordinates as Point, route, headsign: headsign || undefined, trip: trip || undefined };
}

/** What the legend says about the vehicles in view. */
export function vehicleSummary({ feeds, vehicles, more }: LiveVehiclesInView, waiting: boolean) {
  if (vehicles.length) {
    return vehicles.length.toLocaleString('en') + (more ? '+' : '') + (vehicles.length === 1 ? ' live vehicle' : ' live vehicles');
  }
  if (!feeds.length || feeds.some(({ stale }) => !stale)) return 'No live vehicles in this area.';
  return waiting && feeds.some(({ updated_at }) => !updated_at) ? 'Loading vehicles…' : 'Live vehicles are unavailable right now.';
}

export function setupLiveTransit(map: MapView, pick: (vehicle: PickedVehicle) => boolean = () => false) {
  const button = byId<HTMLButtonElement>('toggle-live');
  const panel = byId('live-legend');
  const label = panel.querySelector<HTMLElement>('span')!;
  const credit = byId('live-credit');
  // The map's drawings can't be reached from the keyboard, so the legend lists the same vehicles.
  const listing = document.getElementById('live-list');
  const list = listing?.querySelector('ul');
  let live: LiveVehicles | undefined;
  let latest: LiveVehiclesInView | undefined;
  let waiting = false;
  let waited: ReturnType<typeof setTimeout> | undefined;

  function say(text: string) {
    // The legend is read out when it changes, so leave it alone when it doesn't.
    if (label.textContent !== text) label.textContent = text;
  }

  function listVehicles({ features }: FeatureCollection<Position>) {
    if (!listing || !list) return;
    listing.hidden = !features.length;
    // Rebuilding under someone's focus would lose their place.
    if (list.contains(document.activeElement)) return;
    const choices = features.map(picked).sort((a, b) => vehicleName(a).localeCompare(vehicleName(b), 'en', { numeric: true }));
    list.replaceChildren(...choices.slice(0, 40).map((vehicle) => {
      const item = element('li');
      const choose = element('button', 'text-button', vehicleName(vehicle));
      choose.type = 'button';
      choose.addEventListener('click', () => pick(vehicle));
      item.append(choose);
      return item;
    }));
  }

  map.onVehicle?.({ card: (feature) => vehicleName(picked(feature)), click: (feature) => pick(picked(feature)) });

  function show(vehicles: LiveVehiclesInView) {
    latest = vehicles;
    const drawn = features(vehicles);
    map.setVehicles(drawn);
    listVehicles(drawn);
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
        listVehicles(empty);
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
      listVehicles(empty);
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
  void thisSiteMeta().then(({ modules }) => { button.hidden = !modules.includes('live'); }).catch(() => {});
}
