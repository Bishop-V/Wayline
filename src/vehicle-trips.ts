// A live vehicle picked on the map: its whole route drawn, its stops and times in the panel, and the vehicle
// followed along it.

import { followVehicles } from './live-connection';
import type { LiveVehicles } from './live-connection';
import type { MapView } from './map-renderer';
import type { Journey } from './motis';
import type { Point } from './places';
import { ServerProblem, serverTrip, thisSite } from './server-api';
import type { LiveVehiclesInView } from './server-api';
import { lookupTimeLimit, timeLimit } from './time-limit';
import { transitousCredit } from './route-presentation';
import { tripToJourney } from './transit';
import { vehicleDrawing } from './vehicle-icons';
import type { RenderTime } from './trip-clock';
import { element, iconAction } from './ui';

/** A trip picked on a departure board, whose vehicle may not be reporting. */
export type PickedDeparture = { route: string; headsign?: string; trip: string };

/** What the map knows about a vehicle. The last two need a server that reads them from its timetable. */
export type PickedVehicle = {
  id: string; location: Point; route: string; headsign?: string; trip?: string; icon: string; bearing: number;
};

/** "Line 3 to Harbour", from whatever of the two the feed gives. */
export function vehicleName({ route, headsign }: Pick<PickedVehicle, 'route' | 'headsign'>) {
  const line = route ? 'Line ' + route : 'Vehicle';
  return headsign ? line + ' to ' + headsign : line;
}

/** Around a vehicle, wide enough that it is still inside when the next report arrives. */
const around = ([lon, lat]: Point) => boxAround([[lon, lat]]);
function boxAround(points: Point[]): [number, number, number, number] {
  const lons = points.map(([lon]) => lon), lats = points.map(([, lat]) => lat);
  return [Math.min(...lons) - 0.02, Math.max(-90, Math.min(...lats) - 0.02),
    Math.max(...lons) + 0.02, Math.min(90, Math.max(...lats) + 0.02)];
}

export function setupVehicleTrips(map: () => MapView | undefined, { panel, show, routeTime, close }: {
  panel: HTMLElement;
  /** Brings the panel up. */
  show: () => void;
  routeTime: RenderTime;
  close: () => void;
}) {
  let request: AbortController | undefined;
  let live: LiveVehicles | undefined;

  function stop() {
    if (!request) return;
    request.abort();
    request = undefined;
    live?.close();
    live = undefined;
    panel.replaceChildren();
    map()?.setSelectedVehicle?.();
    map()?.setRoute();
  }

  /**
   * Keeps the picked trip's vehicle drawn. One picked on the map is followed where it is; a departure's is looked for
   * along its route, and shown once it reports.
   */
  function follow(picked: PickedVehicle | PickedDeparture, note: HTMLElement, along?: Point[]) {
    let vehicle = 'id' in picked ? picked : undefined;
    let location = vehicle?.location;
    const route = along && boxAround(along);
    live = followVehicles({
      box: () => location ? around(location) : route!,
      show: ({ vehicles }: LiveVehiclesInView) => {
        const found = vehicles.find((item) => vehicle ? item.id === vehicle.id : item.timetable_trip_id === picked.trip);
        note.textContent = found || !vehicle ? '' : 'This vehicle has stopped reporting.';
        if (found) {
          location = found.location as Point;
          vehicle ??= { ...picked, id: found.id, location, icon: '', bearing: 0 };
        }
        map()?.setSelectedVehicle?.(found && { ...vehicle!, location: location!, ...vehicleDrawing(found) });
        live?.moved();
      },
      failed: () => { if (vehicle) note.textContent = 'Its position is unavailable right now.'; },
    });
  }

  async function open(picked: PickedVehicle | PickedDeparture) {
    stop();
    const current = request = new AbortController();
    const vehicle = 'id' in picked ? picked : undefined;
    const title = element('h1', '', vehicleName(picked));
    title.tabIndex = -1;
    const header = element('div', 'route-panel-header');
    header.append(title, iconAction('x', 'Close vehicle', close, 'icon-button'));
    const note = element('p', 'muted');
    note.setAttribute('role', 'status');
    const body = element('div');
    panel.replaceChildren(header, note, body);
    show();
    title.focus({ preventScroll: true });
    if (vehicle) {
      map()?.setSelectedVehicle?.(vehicle);
      follow(vehicle, note);
    }
    const unknown = () => body.replaceChildren(element('p', 'muted',
      'This ' + (vehicle ? 'vehicle' : 'departure') + '’s trip isn’t known, so its route can’t be shown.'));
    if (!picked.trip) return unknown();
    body.replaceChildren(element('p', 'muted', 'Loading the route…'));
    try {
      const answer = await serverTrip(thisSite(), picked.trip,
        { signal: AbortSignal.any([current.signal, timeLimit(lookupTimeLimit)]) });
      if (request !== current) return;
      const transitous = answer.providers.some(({ name }) => name === 'Transitous');
      const journey = tripToJourney({ ...answer, transfers: 0 }, transitous);
      body.replaceChildren(stopList(journey), transitous ? transitousCredit('Trip from')
        : element('p', 'journey-attribution muted', 'Scheduled times from the transit feed.'));
      map()?.setRoute(journey);
      const along = journey.legs.flatMap((leg) => [leg.from, ...leg.intermediateStops ?? [], leg.to])
        .map(({ lon, lat }) => [lon, lat] as Point);
      if (!vehicle && along.length) follow(picked, note, along);
    } catch (error) {
      if (request !== current) return;
      if (error instanceof ServerProblem && error.slug === 'not-found') unknown();
      else body.replaceChildren(element('p', 'muted', 'The route couldn’t be loaded. Check your connection and try again.'));
    }
  }

  function stopList(journey: Journey) {
    const list = element('ol', 'route-service-stops');
    const stops = journey.legs.flatMap((leg) => [leg.from, ...leg.intermediateStops ?? [], leg.to]);
    for (const stop of stops) {
      const row = element('li');
      const when = stop.departure ?? stop.arrival;
      if (when) row.append(routeTime(when, undefined, '', [stop.timeZone]));
      row.append(element('span', '', stop.name));
      list.append(row);
    }
    return list;
  }

  return { open, stop };
}
