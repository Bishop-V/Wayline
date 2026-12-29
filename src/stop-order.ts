// "Find quickest order" in the directions form: puts the stops between the start and the last destination in the
// quickest order the server finds, says what that saves and offers to undo it. The directions panel loads this
// only once a trip has enough destinations to order.
import routing from '../config/routing.json';
import { formatModeTime } from './mode-times';
import type { Mode, RouteOptions } from './motis';
import type { Point } from './places';
import { ServerProblem, ServerUnreachable, serverRouteOrder, thisSite, thisSiteMeta } from './server-api';
import { message } from './ui';
import { routeTimeLimit, timeLimit } from './time-limit';
import { serverRouteRequest, valhallaRoutes } from './valhalla';
import type { StreetMode } from './valhalla';

/** Fewer stops than this between the start and the last one, and there is only one order. */
export const fewestToOrder = 2;
/** A saving of fewer seconds than this isn't worth moving anyone's stops for. */
const leastSeconds = 60;

const travelling: Record<StreetMode, string> = { CAR: 'driving', BIKE: 'cycling', WALK: 'walking' };

export type StopOrderRequest = { points: Point[]; mode: StreetMode; options: RouteOptions };

export type StopOrderServices = {
  /** Whether this server can order stops for the mode. */
  available: (mode: Mode) => Promise<boolean>;
  /** The request's positions, by index, in the order to visit them, both ends staying where they are. */
  order: (request: StopOrderRequest, signal: AbortSignal) => Promise<number[]>;
  /** How long the route through the positions takes, in this order. */
  measure: (request: StopOrderRequest, signal: AbortSignal) => Promise<{ duration: number }>;
};

/** This site's own Wayline server, which orders stops where its routing module is on: the older proxy can't. */
export const siteStopOrders: StopOrderServices = {
  available: async (mode) => (routing.valhalla.enabled ? routing.valhalla.modes : []).includes(mode)
    && thisSiteMeta().then((meta) => meta.modules.includes('routing'), () => false),
  order: async (request, signal) => (await serverRouteOrder(thisSite(), serverRouteRequest(request),
    { signal: timeLimit(routeTimeLimit, signal) })).order,
  measure: async (request, signal) => (await valhallaRoutes(request, signal))[0],
};

export type StopOrderHost = StopOrderServices & {
  /** The position of the start and of each destination, in the form's order, where one is chosen. */
  points: () => (Point | undefined)[];
  /** The travel choice on the mode tabs, which may be Best, and every option that changes a route. */
  settings: () => string;
  /** The mode to order for: the chosen tab's, or under Best that of the chosen trip. */
  mode: () => Mode;
  options: (mode: StreetMode) => RouteOptions;
  /** Whether the directions form is still what's on screen: not closed, and not showing a trip's details. */
  open: () => boolean;
  /** Scrolls the stops back into view, once the new order has been planned. */
  reveal: (box: HTMLElement) => void;
  /** Moves the fields so that the one at `order[i]` comes to position `i`, and plans the route again. */
  reorder: (order: readonly number[]) => void;
};

export type StopOrder = {
  /** Shows or hides the button, and drops what was said about stops or settings that have since changed. */
  refresh(): void;
  /** Gives up an answer still on its way, as when navigation starts or directions close. */
  cancel(): void;
  /** A trip of this mode was picked: what was said about another mode no longer goes with it. */
  chose(mode: Mode): void;
  /** The list of routes has been drawn. */
  planned(): void;
};

const samePlace = ([lon, lat]: Point, [otherLon, otherLat]: Point) => lon === otherLon && lat === otherLat;
const visitsOnePlaceTwiceRunning = (points: Point[]) => points.some((point, index) => index > 0 && samePlace(point, points[index - 1]));
const unchanged = (order: number[]) => order.every((from, to) => from === to);
const enoughStops = (points: (Point | undefined)[]) => points.length >= fewestToOrder + 2 && points.every(Boolean);

/** The order that puts back what `order` moved. */
function inverse(order: readonly number[]) {
  const back: number[] = [];
  order.forEach((from, to) => { back[from] = to; });
  return back;
}

/** What came of looking: an order worth moving to, or why the stops stay where they are. */
type Found = { order: number[]; saved: number } | 'kept' | 'twice';

/** How many seconds quicker the new order is. The engine only estimates the order, so both routes are planned. */
async function savedBy(services: StopOrderServices, request: StopOrderRequest, points: Point[], signal: AbortSignal) {
  const [now, then] = await Promise.all([request.points, points].map((stops) =>
    services.measure({ ...request, points: stops }, signal)));
  return now.duration - then.duration;
}

/** Looks for a quicker order, giving nothing once the answer is no longer wanted. */
async function lookForOrder(services: StopOrderServices, request: StopOrderRequest, signal: AbortSignal,
  wanted: () => boolean): Promise<Found | undefined> {
  const order = await services.order(request, signal);
  if (!wanted()) return;
  if (unchanged(order)) return 'kept';
  const reordered = order.map((index) => request.points[index]);
  // A route can't go from a place to itself, as two visits to one place side by side would ask.
  if (visitsOnePlaceTwiceRunning(reordered)) return 'twice';
  const saved = await savedBy(services, request, reordered, signal);
  if (!wanted()) return;
  return saved < leastSeconds ? 'kept' : { order, saved };
}

function failureText(error: unknown) {
  if (error instanceof ServerProblem && error.slug === 'not-found') return 'This server can’t reorder stops yet.';
  if (error instanceof ServerUnreachable) return 'The server couldn’t be reached. Your stops haven’t moved.';
  return message(error);
}

/** Runs #route-order in index.html. */
export function createStopOrder(box: HTMLElement, host: StopOrderHost): StopOrder {
  const button = box.querySelector<HTMLButtonElement>('#route-order-button')!;
  const status = box.querySelector<HTMLElement>('#route-order-status')!;
  const undo = box.querySelector<HTMLButtonElement>('#route-order-undo')!;
  /** The stops and settings the text shown is about. */
  let about: string | undefined;
  let undoOrder: number[] | undefined;
  /** The mode the text names, if it names one. */
  let aboutMode: Mode | undefined;
  /** Set once the stops have moved, until the routes for their new order are drawn. */
  let moved = false;
  let working: AbortController | undefined;
  let available: boolean | undefined;
  let asked: Mode | undefined;

  const keyFor = (points: (Point | undefined)[]) => JSON.stringify([points, host.settings()]);
  const key = () => keyFor(host.points());

  function say(text: string, stops?: string, back?: number[], mode?: Mode) {
    aboutMode = mode;
    status.textContent = text;
    about = text ? stops : undefined;
    undoOrder = back;
    undo.hidden = !back;
  }

  function busy(controller: AbortController | undefined) {
    working = controller;
    // Not `disabled`, which would take keyboard focus off the button.
    button.setAttribute('aria-disabled', String(Boolean(controller)));
  }

  function cancel() {
    if (!working) return;
    working.abort();
    busy(undefined);
    say('');
  }

  function reorder(order: readonly number[]) {
    moved = true;
    host.reorder(order);
  }

  function chose(mode: Mode) {
    if (aboutMode === undefined || mode === aboutMode) return;
    if (working) cancel();
    // Undo still makes sense; the time saved was the other mode's.
    else if (undoOrder) say('Stops reordered.', about, undoOrder);
    else say('');
  }

  function planned() {
    if (!moved) return;
    moved = false;
    host.reveal(box);
  }

  function dropStale() {
    if (about === undefined || about === key()) return;
    working?.abort();
    busy(undefined);
    say('');
  }

  /** Whether there is an order to look for. The engine goes by time, so there's none for the shortest way. */
  function couldOrder(mode: Mode) {
    if (mode === 'TRANSIT' || !enoughStops(host.points())) return false;
    return host.options(mode).preference !== 'shortest';
  }

  function askWhetherAvailable(mode: Mode) {
    if (asked === mode) return;
    asked = mode;
    available = undefined;
    void host.available(mode).catch(() => false).then((answer) => {
      if (asked !== mode) return;
      available = answer;
      refresh();
    });
  }

  function refresh() {
    dropStale();
    const mode = host.mode();
    const could = couldOrder(mode);
    if (could) askWhetherAvailable(mode);
    box.hidden = !(could && available);
  }

  /** What to ask for now, unless an answer is on its way or there is nothing to ask. */
  function nextRequest(): StopOrderRequest | undefined {
    const mode = host.mode();
    if (working || mode === 'TRANSIT') return;
    const points = host.points();
    if (!points.every(Boolean)) return;
    return { points: points as Point[], mode, options: host.options(mode) };
  }

  function tell(found: Found, { points, mode }: StopOrderRequest, before: string) {
    if (found === 'kept') {
      return say('Your stops are already in the quickest order for ' + travelling[mode] + '.', before, undefined, mode);
    }
    if (found === 'twice') {
      return say('The quickest order would put two visits to one place next to each other, so your stops haven’t moved.', before);
    }
    const how = travelling[mode].replace(/^./, (letter) => letter.toUpperCase());
    // Said first, so that planning the new order finds the text is about it.
    say('Stops reordered. ' + how + ' is ' + formatModeTime(found.saved) + ' quicker.',
      keyFor(found.order.map((index) => points[index])), inverse(found.order), mode);
    reorder(found.order);
  }

  async function findOrder() {
    const request = nextRequest();
    if (!request) return;
    const controller = new AbortController();
    const { signal } = controller;
    const before = key();
    busy(controller);
    say('Finding the quickest order…', before, undefined, request.mode);
    /** Whether nothing has changed, and the form is still there to change. */
    const wanted = () => !signal.aborted && key() === before && host.open();
    try {
      const found = await lookForOrder(host, request, signal, wanted);
      if (found) tell(found, request, before);
      // A cancelled request leaves alone what may since have been said.
      else if (!signal.aborted) say('');
    } catch (error) {
      if (!signal.aborted) say(failureText(error), before);
    } finally {
      if (working === controller) busy(undefined);
    }
  }

  button.addEventListener('click', () => void findOrder());
  undo.addEventListener('click', () => {
    const back = undoOrder;
    if (!back) return;
    const points = host.points();
    say('Your earlier order is back.', keyFor(back.map((index) => points[index])));
    button.focus();
    reorder(back);
  });

  return { refresh, cancel, chose, planned };
}
