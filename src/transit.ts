import { PlannerUnavailable } from './motis';
import type { Journey, Leg, RouteOptions, RouteTiming, Stop } from './motis';
import type { Place, Point } from './places';
import { ServerProblem, serverDepartures, serverTrips, thisSite } from './server-api';
import type { Departure, Trip, TripLeg, TripStop } from './server-api';
import region from '../config/region.json';
import { lookupTimeLimit, timeLimit, tripTimeLimit } from './time-limit';

// Transit trips and departure boards from this site's Wayline server (its `transit` module, see docs/transit.md).

const lightRailNetwork = (region as { transit?: { lightRail?: { network?: string } } }).transit?.lightRail?.network;

/** The reason a request failed, in words for the person who asked. */
function transitError(error: unknown, unavailable: string, signal?: AbortSignal) {
  if (signal?.aborted) return error;
  if (error instanceof ServerProblem && ['invalid-request', 'rate-limited'].includes(error.slug)) return new Error(error.message);
  return new PlannerUnavailable(unavailable);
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
    : place.kind === 'bus_stop' || place.kind === 'bus_station' ? 'bus'
    : place.kind === 'ferry_terminal' ? 'ferry' : undefined;
  const [lon, lat] = place.point;
  try {
    return await serverDepartures(thisSite(), {
      // The position goes with stop ids too: a server whose timetables don't have the stop can ask about it.
      ...(place.stopIds?.length ? { stop: place.stopIds.slice(0, maxBoardStops) } : kind ? { kind } : {}),
      lat: lat.toFixed(6), lon: lon.toFixed(6),
      window: String(departureWindowSeconds),
    }, { signal: timeLimit(lookupTimeLimit) });
  } catch (error) {
    throw transitError(error, 'Departures are unavailable right now.');
  }
}
