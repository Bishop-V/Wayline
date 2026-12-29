import routing from '../config/routing.json';
import { resolveDistanceUnits } from './distance-units';
import { avoidCostingOptions, avoidFor, parseAvoid } from './route-avoid';
import { decodePolyline, encodePolyline } from './navigation-core';
import type { LonLat, OsrmRoute, OsrmStep } from './navigation-core';
import { PlannerUnavailable } from './motis';
import type { Journey, Leg, Mode, RouteOptions, RouteStop, RouteTiming, Step } from './motis';
import type { Place, Point } from './places';
import { ServerProblem, ServerUnreachable, serverMeta, serverNavigationRoutes, serverRouteOrder, thisSite, thisSiteMeta } from './server-api';
import type { RouteRequestBody } from './server-api';
import { lookupTimeLimit, routeTimeLimit, timeLimit } from './time-limit';
import { turnPoint } from './turn-reports';

// Street routes come from this site's Wayline server (/api/wayline/v1/routes/navigation) when its
// routing module is on, with a fallback to the older api/valhalla/ proxy (see config/Caddyfile
// and docs/navigation.md). When neither is available, Wayline keeps using MOTIS for these modes.

export type StreetMode = Exclude<Mode, 'TRANSIT'>;
type OsrmResponse = { code?: string; message?: string; routes?: OsrmRoute[] };
type ValhallaError = { error?: string; error_code?: number; message?: string; code?: string };

const base = new URL(import.meta.env.BASE_URL, document.baseURI);
const costing: Record<StreetMode, string> = { CAR: 'auto', BIKE: 'bicycle', WALK: 'pedestrian' };
const serverModes: Record<StreetMode, RouteRequestBody['mode']> = { CAR: 'drive', BIKE: 'bike', WALK: 'walk' };
const enabledModes = new Set<string>(routing.valhalla.enabled ? routing.valhalla.modes : []);
let status: Promise<boolean> | undefined;

async function checkStreetRouter() {
  try {
    const meta = await serverMeta(thisSite());
    if (meta.modules.includes('routing')) return true;
  } catch {
    // Fall back to checking the legacy Valhalla proxy below.
  }
  return fetch(new URL('api/valhalla/status', base), { cache: 'no-store', headers: { Accept: 'application/json' }, signal: timeLimit(lookupTimeLimit) })
    .then((response) => response.ok && !!response.headers.get('content-type')?.includes('application/json'))
    .catch(() => false);
}

/** Whether this server has street routing for the mode. Checked once per page load. */
export function valhallaServes(mode: Mode): Promise<boolean> {
  if (mode === 'TRANSIT' || !enabledModes.has(mode)) return Promise.resolve(false);
  status ??= checkStreetRouter();
  return status;
}

/** Whether this site's own server can put stops in order for the mode: the older Valhalla proxy can't. */
export async function serverOrdersStops(mode: Mode): Promise<boolean> {
  return mode !== 'TRANSIT' && enabledModes.has(mode)
    && thisSiteMeta().then((meta) => meta.modules.includes('routing'), () => false);
}

/** The request's positions, by index, in the quickest order, the first and the last staying where they are. */
export async function serverStopOrder(request: RouteRequest, signal?: AbortSignal): Promise<number[]> {
  const answer = await serverRouteOrder(thisSite(), serverRouteRequest(request), { signal: timeLimit(routeTimeLimit, signal) });
  return answer.order;
}

export function costingOptions(mode: StreetMode, options?: RouteOptions) {
  const preference = options?.preference;
  const avoid = avoidCostingOptions(mode, options?.avoid);
  if (mode === 'CAR') return { ...(preference === 'shortest' ? { shortest: true } : {}), ...avoid };
  if (mode === 'BIKE') return { bicycle_type: 'hybrid', use_hills: preference === 'climbing' ? 0.1 : 0.25, ...avoid };
  return { ...(preference === 'accessible' ? { type: 'wheelchair' } : {}), ...avoid };
}

export type RouteRequest = {
  points: Point[];
  mode: StreetMode;
  options?: RouteOptions;
  /** Travel direction at the start, in degrees from north, so a reroute keeps going the way you face. */
  heading?: number;
  alternates?: boolean;
};

function serverRouteRequest({ points, mode, options, heading, alternates }: RouteRequest): RouteRequestBody {
  const preference = options?.preference;
  const serverPreference =
    mode === 'CAR' && preference === 'shortest' ? 'shortest'
      : mode === 'BIKE' && preference === 'climbing' ? 'fewer-hills'
        : mode === 'WALK' && preference === 'accessible' ? 'accessible'
          : undefined;
  const avoid = avoidFor(mode, options?.avoid);
  return {
    mode: serverModes[mode],
    stops: points,
    ...(heading != null ? { heading: ((Math.round(heading) % 360) + 360) % 360 } : {}),
    ...(serverPreference ? { preference: serverPreference } : {}),
    ...(avoid.length ? { avoid } : {}),
    ...(alternates && points.length === 2 ? { alternatives: true } : {}),
    units: resolveDistanceUnits() === 'miles' ? 'imperial' : 'metric',
    language: routing.valhalla.language,
  };
}

/** A route from the Wayline server, which adds what it was to avoid and couldn't. */
type PlannedRoute = OsrmRoute & { avoid_unmet?: string[] };

/** Ask the Wayline server (or Valhalla directly as fallback) for routes in the OSRM shape that Ferrostar also reads. */
export async function valhallaRoutes(request: RouteRequest, signal?: AbortSignal): Promise<PlannedRoute[]> {
  try {
    const answer = await serverNavigationRoutes(thisSite(), serverRouteRequest(request), { signal: timeLimit(routeTimeLimit, signal) });
    if (answer.routes.length) return answer.routes as unknown as PlannedRoute[];
    throw new Error('No route found between these points.');
  } catch (error) {
    if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) throw error;
    if (error instanceof ServerProblem) {
      if (error.slug === 'not-found' || error.slug === 'module-disabled') {
        // Fall through to the legacy Valhalla proxy when this server has no routing module.
      } else if (error.slug === 'no-route') {
        throw new Error('No route found between these points.');
      } else if (error.slug === 'outside-coverage') {
        throw new Error(error.problem.detail ?? 'One of the places is outside the area this server routes in.');
      } else if (error.slug === 'invalid-request' || error.slug === 'rate-limited') {
        throw new Error(error.message);
      } else {
        throw new PlannerUnavailable();
      }
    } else if (!(error instanceof ServerUnreachable)) {
      throw error;
    }
  }
  return legacyValhallaRoutes(request, signal);
}

async function legacyValhallaRoutes({ points, mode, options, heading, alternates }: RouteRequest, signal?: AbortSignal) {
  const key = costing[mode];
  const body = {
    locations: points.map(([lon, lat], index) => ({
      lat, lon, type: 'break',
      ...(index === 0 && heading != null ? { heading: Math.round(heading), heading_tolerance: 45 } : {}),
    })),
    costing: key,
    costing_options: { [key]: costingOptions(mode, options) },
    format: 'osrm',
    shape_format: 'polyline6',
    banner_instructions: true,
    voice_instructions: true,
    // Guidance shows the speed limit along the way.
    ...(mode === 'CAR' ? { filters: { action: 'include', attributes: ['shape_attributes.speed_limit'] } } : {}),
    units: resolveDistanceUnits(),
    language: routing.valhalla.language,
    // Valhalla only returns alternates for two-point routes.
    ...(alternates && points.length === 2 ? { alternates: 2 } : {}),
  };
  const response = await fetch(new URL('api/valhalla/route', base), {
    method: 'POST', signal: timeLimit(routeTimeLimit, signal), cache: 'no-store',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).catch((error) => {
    if (signal?.aborted) throw error;
    throw new PlannerUnavailable();
  });
  const data = await response.json().catch(() => undefined) as (OsrmResponse & ValhallaError) | undefined;
  if (!response.ok || !data?.routes?.length) {
    if (data?.error_code === 442 || data?.code === 'NoRoute' || data?.error_code === 171) {
      throw new Error('No route found between these points.');
    }
    throw data?.error || data?.message ? new Error(data.error || data.message) : new PlannerUnavailable();
  }
  return data.routes;
}

const directions: Record<string, string> = {
  left: 'LEFT', right: 'RIGHT', 'slight left': 'SLIGHTLY_LEFT', 'slight right': 'SLIGHTLY_RIGHT',
  'sharp left': 'HARD_LEFT', 'sharp right': 'HARD_RIGHT', uturn: 'UTURN_LEFT', straight: 'CONTINUE',
};

function relativeDirection({ maneuver }: OsrmStep) {
  if (maneuver.type === 'depart') return 'DEPART';
  if (maneuver.type === 'roundabout' || maneuver.type === 'rotary' || maneuver.type === 'exit roundabout') {
    return 'CIRCLE_COUNTERCLOCKWISE';
  }
  if (maneuver.type === 'new name' || maneuver.type === 'continue' && !maneuver.modifier) return 'CONTINUE';
  return directions[maneuver.modifier ?? ''] ?? 'CONTINUE';
}

function toStep(step: OsrmStep): Step {
  return {
    relativeDirection: relativeDirection(step),
    streetName: step.name || step.ref || undefined,
    distance: step.distance,
    instruction: step.maneuver.instruction?.replace(/\.$/, ''),
    turnAt: turnPoint(step),
  };
}

const stop = (place: Place, time: string) => ({ name: place.name, lat: place.point[1], lon: place.point[0], arrival: time, departure: time });

/** Convert a Valhalla route to the journey shape the directions panel and map already draw. */
export function routeToJourney(route: PlannedRoute, places: readonly Place[], mode: StreetMode, timing: RouteTiming,
  options?: RouteOptions): Journey {
  const start = timing.kind === 'now' ? Date.now()
    : Date.parse(timing.time) - (timing.kind === 'arrive' ? route.duration * 1000 : 0);
  let elapsed = 0;
  const legs: Leg[] = [];
  const stops: RouteStop[] = [];
  route.legs.forEach((leg, index) => {
    const line: LonLat[] = [];
    for (const step of leg.steps) {
      for (const point of decodePolyline(step.geometry)) {
        const last = line.at(-1);
        if (!last || last[0] !== point[0] || last[1] !== point[1]) line.push(point);
      }
    }
    const startTime = new Date(start + elapsed * 1000).toISOString();
    elapsed += leg.duration;
    const endTime = new Date(start + elapsed * 1000).toISOString();
    legs.push({
      mode, duration: leg.duration, distance: leg.distance, startTime, endTime,
      from: stop(places[index] ?? places[0], startTime), to: stop(places[index + 1] ?? places.at(-1)!, endTime),
      legGeometry: { points: encodePolyline(line), precision: 6, length: line.length },
      steps: leg.steps.filter((step) => step.maneuver.type !== 'arrive').map(toStep),
    });
    if (index < route.legs.length - 1) {
      const { name, point, kind } = places[index + 1] ?? places.at(-1)!;
      const label = kind === 'Coordinates' && name === 'Dropped pin' ? point[1].toFixed(6) + ', ' + point[0].toFixed(6) : name;
      stops.push({ number: index + 1, name: label, point, afterLeg: index + 1 });
    }
  });
  const avoidUnmet = parseAvoid(route.avoid_unmet);
  return {
    duration: route.duration,
    startTime: new Date(start).toISOString(),
    endTime: new Date(start + route.duration * 1000).toISOString(),
    legs,
    ...(stops.length ? { stops } : {}),
    ...(avoidUnmet.length ? { avoidUnmet } : {}),
    navigation: { route, mode, destinations: places.slice(1).map((place) => place.point), options },
  };
}

export async function planValhallaRoute(places: readonly Place[], mode: StreetMode, timing: RouteTiming, signal: AbortSignal,
  options?: RouteOptions) {
  for (let index = 1; index < places.length; index++) {
    const [a, b] = [places[index - 1].point, places[index].point];
    if (a[0] === b[0] && a[1] === b[1]) throw new Error('Choose different places for consecutive stops.');
  }
  const routes = await valhallaRoutes({ points: places.map((place) => place.point), mode, options, alternates: true }, signal);
  const journeys = routes.map((route) => routeToJourney(route, places, mode, timing, options));
  if (options?.preference === 'shortest') journeys.sort((a, b) => routeLength(a) - routeLength(b));
  return journeys.slice(0, 3);
}

const routeLength = (journey: Journey) => journey.legs.reduce((sum, leg) => sum + (leg.distance ?? 0), 0);
