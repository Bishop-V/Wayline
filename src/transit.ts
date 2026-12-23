import type { Journey, Leg, RouteOptions, RouteTiming, Stop } from './motis';
import type { Place, Point } from './places';
import { ServerProblem, serverDepartures, serverTrips, thisSite } from './server-api';
import type { Departure, Trip, TripLeg, TripStop } from './server-api';
import region from '../config/region.json';
import { lookupTimeLimit, timeLimit, tripTimeLimit } from './time-limit';

// Transit trips and departure boards from this site's Wayline server (its `transit` module, see docs/transit.md).

const transit = (region as { transit?: { feed?: string; lightRail?: { network?: string } } }).transit;
const lightRailNetwork = transit?.lightRail?.network;
const feedPrefix = (transit?.feed ?? region.id) + '_';

type TransitAlert = {
  title: string;
  description?: string;
  periods: { start: number; end: number }[];
  entities: { stopId?: string; routeId?: string; directionId?: number; tripId?: string; routeType?: number }[];
};

/** The reason a request failed, in words for the person who asked. */
function transitError(error: unknown, unavailable: string, signal?: AbortSignal) {
  if (signal?.aborted) return error;
  if (error instanceof ServerProblem && ['invalid-request', 'rate-limited'].includes(error.slug)) return new Error(error.message);
  return new Error(unavailable);
}

function toStop(stop: TripStop): Stop {
  return {
    name: stop.name, lat: stop.location[1], lon: stop.location[0],
    stopCode: stop.stop_code ?? undefined, arrival: stop.arrival ?? undefined, departure: stop.departure ?? undefined,
    timeZone: stop.time_zone ?? undefined,
  };
}

function toLeg(leg: TripLeg): Leg {
  return {
    mode: leg.mode, duration: leg.duration_s, distance: leg.distance_m ?? undefined,
    startTime: leg.start_time, endTime: leg.end_time, from: toStop(leg.from), to: toStop(leg.to),
    routeShortName: leg.route_short_name ?? undefined, routeLongName: leg.route_long_name ?? undefined,
    headsign: leg.headsign ?? undefined,
    agencyName: leg.agency_name ?? undefined, agencyUrl: leg.agency_url ?? undefined, agencyFareUrl: leg.agency_fare_url ?? undefined,
    intermediateStops: leg.intermediate_stops?.map(toStop),
    steps: leg.steps?.map((step) => ({
      relativeDirection: step.direction.toUpperCase().replaceAll('-', '_'), streetName: step.street_name ?? undefined, distance: step.distance_m,
    })),
    legGeometry: { points: leg.shape, precision: 6 },
  };
}

/** A trip from the server in the shape the directions panel and the map draw. */
export function tripToJourney(trip: Trip, transitous: boolean): Journey {
  const legs = trip.legs.map(toLeg);
  // The walk to the first stop has no zone of its own; the trip as a whole does.
  if (legs.length) {
    legs[0].from.timeZone ??= trip.start_time_zone ?? undefined;
    legs.at(-1)!.to.timeZone ??= trip.end_time_zone ?? undefined;
  }
  return {
    duration: trip.duration_s, startTime: trip.start_time, endTime: trip.end_time, transfers: trip.transfers,
    legs,
    ...(transitous ? { source: 'transitous' as const } : {}),
  };
}

/** Up to six transit trips, in the order the person asked for. */
export async function planTransit(from: Point, to: Point, timing: RouteTiming, signal: AbortSignal, options?: RouteOptions): Promise<Journey[]> {
  const preference = options?.preference;
  try {
    const answer = await serverTrips(thisSite(), {
      from: [from[0], from[1]], to: [to[0], to[1]], timing,
      modes: options?.transitServices.flatMap((service) => service.split(',')) ?? [],
      preference: preference === 'transfers' || preference === 'walking' || preference === 'accessible' ? preference : 'recommended',
    }, { signal: timeLimit(tripTimeLimit, signal) });
    return answer.trips.map((trip) => tripToJourney(trip, answer.answered_by === 'transitous'));
  } catch (error) {
    throw transitError(error, 'Transit directions are unavailable right now.', signal);
  }
}

/** How far ahead a station page looks, so a line that runs every hour or two still shows beside frequent ones. */
export const departureWindowSeconds = 2 * 60 * 60;

/** How many stops the server answers on one board. */
const maxBoardStops = 24;

/**
 * A station's departure board: at least the next 24 departures, and every one in the next two hours, with its lines
 * grouped by kind of service. A busy kind can't push a rarer one out.
 */
export async function departures(place: Place) {
  // Known stop ids ask for those stops alone, so every kind that serves them is wanted. A lookup by position
  // can reach neighbouring stops, so there the place's own kind keeps the board to this stop's service.
  const kind = (lightRailNetwork !== undefined && place.network === lightRailNetwork)
    || place.kind === 'tram_stop' || place.kind === 'light_rail' ? 'light-rail'
    : place.kind === 'bus_stop' || place.kind === 'bus_station' ? 'bus' : undefined;
  const [lon, lat] = place.point;
  try {
    return await serverDepartures(thisSite(), {
      ...(place.stopIds?.length ? { stop: place.stopIds.slice(0, maxBoardStops) } : { lat: lat.toFixed(6), lon: lon.toFixed(6), ...(kind ? { kind } : {}) }),
      window: String(departureWindowSeconds),
    }, { signal: timeLimit(lookupTimeLimit) });
  } catch (error) {
    throw transitError(error, 'Departures are unavailable right now.');
  }
}

export async function departureAlerts(place: Place, departures: readonly Departure[]) {
  const { fetchedAt, alerts } = await fetch(new URL('api/transit-alerts', thisSite()), { cache: 'no-store', signal: timeLimit(lookupTimeLimit) })
    .then((response) => response.json() as Promise<{ fetchedAt: number; alerts: TransitAlert[] }>);
  const now = Date.now();
  if (!Number.isFinite(fetchedAt) || now - fetchedAt > 5 * 60_000) return [];
  const seconds = now / 1000;
  // MOTIS prefixes ids with the feed's name from config/motis.yml (the region's id).
  const prefix = feedPrefix;
  const localId = (id: string) => id.startsWith(prefix) ? id.slice(prefix.length) : id;
  const routeNumber = (id: string) => localId(id).split('-')[0];
  const knownStops = new Set(place.stopIds?.map(localId));
  return alerts.filter(({ periods, entities }) => {
    if (periods.length && !periods.some(({ start, end }) => (!start || start <= seconds) && (!end || seconds < end))) return false;
    return entities.some(({ stopId, routeId, directionId, tripId, routeType }) => {
      if (stopId && !routeId && directionId == null && !tripId && routeType == null && knownStops.has(localId(stopId))) return true;
      if (!stopId && !routeId && !tripId && routeType == null) return false;
      return departures.some((row) => (!stopId || (row.stop_id && localId(row.stop_id) === localId(stopId)))
        && (!routeId || routeNumber(routeId) === routeNumber(row.route_id || row.route_short_name))
        && (directionId == null || String(directionId) === row.direction_id)
        && (!tripId || row.trip_id?.split(prefix).at(-1) === localId(tripId))
        && (routeType == null || routeType === row.route_type));
    });
  });
}
