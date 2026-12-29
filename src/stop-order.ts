// "Find quickest order" in the directions form: puts the stops between the start and the last destination in the
// quickest order the server finds, says what that saves and offers to undo it.
import { formatModeTime } from './mode-times';
import type { Mode, RouteOptions } from './motis';
import type { Point } from './places';
import { ServerProblem, ServerUnreachable } from './server-api';
import { message } from './ui';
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

  function refresh() {
    if (about !== undefined && about !== key()) {
      working?.abort();
      busy(undefined);
      say('');
    }
    const points = host.points();
    const mode = host.mode();
    // The engine orders stops by time alone, so there's no claim to make about the shortest way.
    const enough = points.length >= fewestToOrder + 2 && points.every(Boolean) && mode !== 'TRANSIT'
      && host.options(mode).preference !== 'shortest';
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
    say('Finding the quickest order…', before, undefined, mode);
    const kept = () => say('Your stops are already in the quickest order for ' + travelling[mode] + '.', before, undefined, mode);
    /** Whether the answer is still wanted: nothing has changed, and the form is still there to change. */
    const wanted = () => !controller.signal.aborted && key() === before && host.open();
    try {
      const order = await host.order({ points, mode, options }, controller.signal);
      if (!wanted()) return controller.signal.aborted ? undefined : say('');
      if (order.every((from, to) => from === to)) return kept();
      const reordered = order.map((index) => points[index]);
      // A route can't go from a place to itself, as two visits to one place side by side would ask.
      if (reordered.some(([lon, lat], index) => index > 0 && lon === reordered[index - 1][0] && lat === reordered[index - 1][1])) {
        return say('The quickest order would put two visits to one place next to each other, so your stops haven’t moved.', before);
      }
      // The engine only estimates the order, so both routes are planned before anything moves.
      const [now, then] = await Promise.all([points, reordered].map((stops) =>
        host.measure({ points: stops, mode, options }, controller.signal)));
      if (!wanted()) return controller.signal.aborted ? undefined : say('');
      const saved = now.duration - then.duration;
      if (saved < leastSeconds) return kept();
      const back: number[] = [];
      order.forEach((from, to) => { back[from] = to; });
      // Said first, so that planning the new order finds the text is about it.
      say('Stops reordered. ' + travelling[mode].replace(/^./, (letter) => letter.toUpperCase()) + ' is '
        + formatModeTime(saved) + ' quicker.', keyFor(reordered), back, mode);
      reorder(order);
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
    reorder(back);
  });

  return { refresh, cancel, chose, planned };
}
