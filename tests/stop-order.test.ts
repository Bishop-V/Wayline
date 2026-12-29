import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import type { Mode } from '../src/motis.ts';
import type { Point } from '../src/places.ts';
import type { StopOrderRequest } from '../src/stop-order.ts';
import { browserPage } from './helpers/browser-page.ts';

const page = browserPage();
let module: typeof import('../src/stop-order.ts');

before(async () => {
  module = await page.load('/src/stop-order.ts');
});

// Stops along a line, so the length of a route is the sum of the steps between them.
const at = (x: number): Point => [x, 0];
const along = (points: Point[]) => points.slice(1).reduce((sum, [x], index) => sum + Math.abs(x - points[index][0]), 0);

type Setup = {
  stops?: number[];
  order?: (request: StopOrderRequest) => Promise<number[]>;
  available?: boolean;
  mode?: Mode;
  preference?: 'recommended' | 'shortest';
};

async function setup({ stops = [0, 3, 1, 2, 4], order, available = true, mode = 'CAR', preference = 'recommended' }: Setup = {}) {
  let revealed = 0;
  let open = true;
  document.body.innerHTML = `<div id="route-order" hidden>
    <button id="route-order-button" type="button">Find quickest order</button>
    <p><span id="route-order-status" role="status"></span><button id="route-order-undo" type="button" hidden>Undo</button></p>
  </div>`;
  const box = document.getElementById('route-order')!;
  const state = { points: stops.map(at) as (Point | undefined)[], mode, settings: 'first', reorders: [] as number[][] };
  const stopOrder = module.createStopOrder(box, {
    points: () => state.points,
    settings: () => state.settings,
    mode: () => state.mode,
    options: () => ({ preference }),
    available: async () => available,
    order: order ?? (async ({ points }) => points.map((_, index) => index).sort((a, b) => points[a][0] - points[b][0])),
    measure: async ({ points }) => ({ duration: along(points) * 600 }),
    open: () => open,
    reveal: () => { revealed++; },
    reorder: (next) => {
      state.reorders.push([...next]);
      state.points = next.map((index) => state.points[index]);
      stopOrder.refresh();
    },
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  stopOrder.refresh();
  await settle();
  const button = box.querySelector<HTMLButtonElement>('#route-order-button')!;
  const undo = box.querySelector<HTMLButtonElement>('#route-order-undo')!;
  const said = () => box.querySelector('#route-order-status')!.textContent;
  const press = async (target = button) => { target.click(); await settle(); };
  const close = () => { open = false; };
  return { box, state, stopOrder, button, undo, said, press, settle, close, revealed: () => revealed };
}

test('is offered only with two stops to order, all of them chosen, and a server that can', async () => {
  assert.equal((await setup()).box.hidden, false);
  assert.equal((await setup({ stops: [0, 2, 1] })).box.hidden, true);
  assert.equal((await setup({ mode: 'TRANSIT' })).box.hidden, true);
  assert.equal((await setup({ available: false })).box.hidden, true);
  const { box, state, stopOrder } = await setup();
  state.points[2] = undefined;
  stopOrder.refresh();
  assert.equal(box.hidden, true);
});

test('reorders the stops, says what it saves, and undoes it', async () => {
  const { state, undo, said, press } = await setup();
  await press();
  assert.deepEqual(state.points, [0, 1, 2, 3, 4].map(at));
  assert.equal(said(), 'Stops reordered. Driving is 40 min quicker.');
  assert.equal(undo.hidden, false);
  await press(undo);
  assert.deepEqual(state.points, [0, 3, 1, 2, 4].map(at));
  assert.equal(said(), 'Your earlier order is back.');
  assert.equal(undo.hidden, true);
  assert.equal(document.activeElement?.id, 'route-order-button');
});

test('is not offered for the shortest distance, as stops are ordered by time', async () => {
  assert.equal((await setup({ preference: 'shortest' })).box.hidden, true);
});

/** A server whose answer waits to be given. */
function held() {
  let answer!: () => void;
  const order = () => new Promise<number[]>((resolve) => { answer = () => resolve([0, 2, 3, 1, 4]); });
  return { order, answer: () => answer() };
}

test('moves nothing when the answer comes after it was cancelled or the form was left', async () => {
  for (const leave of ['cancel', 'close'] as const) {
    const server = held();
    const late = await setup({ order: server.order });
    await late.press();
    if (leave === 'cancel') late.stopOrder.cancel();
    else late.close();
    server.answer();
    await late.settle();
    assert.deepEqual(late.state.reorders, [], leave);
    assert.equal(late.said(), '', leave);
    assert.equal(late.button.getAttribute('aria-disabled'), 'false', leave);
  }
});

test('will not put two visits to one place side by side', async () => {
  const { state, said, press } = await setup({ stops: [0, 3, 0, 4], order: async () => [0, 2, 1, 3] });
  await press();
  assert.deepEqual(state.reorders, []);
  assert.equal(said(), 'The quickest order would put two visits to one place next to each other, so your stops haven’t moved.');
});

test('stops naming a mode once a trip of another is picked, and keeps Undo', async () => {
  const { stopOrder, said, undo, press } = await setup();
  await press();
  stopOrder.chose('CAR');
  assert.equal(said(), 'Stops reordered. Driving is 40 min quicker.');
  stopOrder.chose('WALK');
  assert.equal(said(), 'Stops reordered.');
  assert.equal(undo.hidden, false);
  const kept = await setup({ stops: [0, 1, 2, 4] });
  await kept.press();
  kept.stopOrder.chose('BIKE');
  assert.equal(kept.said(), '');
});

test('brings the stops back into view once their new order is planned, and no other time', async () => {
  const { stopOrder, undo, press, revealed } = await setup();
  stopOrder.planned();
  assert.equal(revealed(), 0);
  await press();
  stopOrder.planned();
  stopOrder.planned();
  assert.equal(revealed(), 1);
  await press(undo);
  stopOrder.planned();
  assert.equal(revealed(), 2);
});

test('leaves the order alone when it is already the quickest, or the other saves under a minute', async () => {
  const sorted = await setup({ stops: [0, 1, 2, 4], mode: 'WALK' });
  await sorted.press();
  assert.equal(sorted.said(), 'Your stops are already in the quickest order for walking.');
  assert.deepEqual(sorted.state.reorders, []);
  const barely = await setup({ stops: [0, 2.01, 2, 4], mode: 'BIKE' });
  await barely.press();
  assert.equal(barely.said(), 'Your stops are already in the quickest order for cycling.');
  assert.deepEqual(barely.state.reorders, []);
  assert.equal(barely.undo.hidden, true);
});

test('drops what it said, and an answer on its way, once the stops or settings change', async () => {
  const { state, stopOrder, said, undo, press } = await setup();
  await press();
  state.settings = 'second';
  stopOrder.refresh();
  assert.equal(said(), '');
  assert.equal(undo.hidden, true);

  let answer!: (order: number[]) => void;
  const slow = await setup({ order: () => new Promise((resolve) => { answer = resolve; }) });
  await slow.press();
  assert.equal(slow.said(), 'Finding the quickest order…');
  assert.equal(slow.button.getAttribute('aria-disabled'), 'true');
  slow.state.points[1] = at(9);
  slow.stopOrder.refresh();
  assert.equal(slow.button.getAttribute('aria-disabled'), 'false');
  answer([0, 2, 3, 1, 4]);
  await slow.settle();
  assert.equal(slow.said(), '');
  assert.deepEqual(slow.state.reorders, []);
});

test('keeps the order and says why when the server fails', async () => {
  const { state, said, press } = await setup({ order: async () => { throw new Error('No route found between these points.'); } });
  await press();
  assert.equal(said(), 'No route found between these points.');
  assert.deepEqual(state.reorders, []);
});
