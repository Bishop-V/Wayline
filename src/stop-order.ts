// "Find quickest order" in the directions form: puts the stops between the start and the last destination in the
// quickest order the server finds, says what that saves and offers to undo it.
import { formatDistanceValue } from './distance-units';
import { formatModeTime } from './mode-times';
import type { Mode, RouteOptions } from './motis';
import type { Point } from './places';
import { ServerProblem, ServerUnreachable } from './server-api';
import { message } from './ui';
import type { StreetMode } from './valhalla';

/** Fewer stops than this between the start and the last one, and there is only one order. */
export const fewestToOrder = 2;
/** A smaller saving than this isn't worth moving anyone's stops for: seconds, and metres for the shortest distance. */
const leastSeconds = 60;
const leastMetres = 100;

const travelling: Record<StreetMode, string> = { CAR: 'driving', BIKE: 'cycling', WALK: 'walking' };

export type StopOrderRequest = { points: Point[]; mode: StreetMode; options: RouteOptions };

export type StopOrderServices = {
  /** Whether this server can order stops for the mode. */
  available: (mode: Mode) => Promise<boolean>;
  /** The request's positions, by index, in the order to visit them, both ends staying where they are. */
  order: (request: StopOrderRequest, signal: AbortSignal) => Promise<number[]>;
  /** How long and how far the route through the positions is, in this order. */
  measure: (request: StopOrderRequest, signal: AbortSignal) => Promise<{ duration: number; distance: number }>;
};

export type StopOrderHost = StopOrderServices & {
  /** The position of the start and of each destination, in the form's order, where one is chosen. */
  points: () => (Point | undefined)[];
  /** The travel choice on the mode tabs, which may be Best, and every option that changes a route. */
  settings: () => string;
  /** The mode to order for: the chosen tab's, or under Best that of the chosen trip. */
  mode: () => Mode;
  options: (mode: StreetMode) => RouteOptions;
  /** Moves the fields so that the one at `order[i]` comes to position `i`, and plans the route again. */
  reorder: (order: readonly number[]) => void;
};

export type StopOrder = {
  /** Shows or hides the button, and drops what was said about stops or settings that have since changed. */
  refresh(): void;
};

/** Runs #route-order in index.html. */
export function createStopOrder(box: HTMLElement, host: StopOrderHost): StopOrder {
  const button = box.querySelector<HTMLButtonElement>('#route-order-button')!;
  const status = box.querySelector<HTMLElement>('#route-order-status')!;
  const undo = box.querySelector<HTMLButtonElement>('#route-order-undo')!;
  /** The stops and settings the text shown is about. */
  let about: string | undefined;
  let undoOrder: number[] | undefined;
  let working: AbortController | undefined;
  let available: boolean | undefined;
  let asked: Mode | undefined;

  const keyFor = (points: (Point | undefined)[]) => JSON.stringify([points, host.settings()]);
  const key = () => keyFor(host.points());

  function say(text: string, stops?: string, back?: number[]) {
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

  function refresh() {
    if (about !== undefined && about !== key()) {
      working?.abort();
      busy(undefined);
      say('');
    }
    const points = host.points();
    const mode = host.mode();
    const enough = points.length >= fewestToOrder + 2 && points.every(Boolean) && mode !== 'TRANSIT';
    if (enough && asked !== mode) {
      asked = mode;
      available = undefined;
      void host.available(mode).catch(() => false).then((answer) => {
        if (asked !== mode) return;
        available = answer;
        refresh();
      });
    }
    box.hidden = !(enough && available);
  }

  async function findOrder() {
    const mode = host.mode();
    const chosen = host.points();
    if (working || mode === 'TRANSIT' || !chosen.every(Boolean)) return;
    const points = chosen as Point[];
    const options = host.options(mode);
    const controller = new AbortController();
    const before = key();
    busy(controller);
    say('Finding the quickest order…', before);
    const byDistance = options.preference === 'shortest';
    const kept = () => say(byDistance ? 'Your stops are already in the shortest order for driving.'
      : 'Your stops are already in the quickest order for ' + travelling[mode] + '.', before);
    try {
      const order = await host.order({ points, mode, options }, controller.signal);
      controller.signal.throwIfAborted();
      if (order.every((from, to) => from === to)) return kept();
      const reordered = order.map((index) => points[index]);
      // The engine only estimates the order, so both routes are planned before anything moves.
      const [now, then] = await Promise.all([points, reordered].map((stops) =>
        host.measure({ points: stops, mode, options }, controller.signal)));
      controller.signal.throwIfAborted();
      const saved = byDistance ? now.distance - then.distance : now.duration - then.duration;
      if (saved < (byDistance ? leastMetres : leastSeconds)) return kept();
      const back: number[] = [];
      order.forEach((from, to) => { back[from] = to; });
      // Said first, so that planning the new order finds the text is about it.
      say('Stops reordered. ' + (byDistance ? 'The drive is ' + formatDistanceValue(saved) + ' shorter.'
        : travelling[mode].replace(/^./, (letter) => letter.toUpperCase()) + ' is ' + formatModeTime(saved) + ' quicker.'),
      keyFor(reordered), back);
      host.reorder(order);
    } catch (error) {
      if (controller.signal.aborted) return;
      say(error instanceof ServerProblem && error.slug === 'not-found' ? 'This server can’t reorder stops yet.'
        : error instanceof ServerUnreachable ? 'The server couldn’t be reached. Your stops haven’t moved.'
          : message(error), before);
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
    host.reorder(back);
  });

  return { refresh };
}
