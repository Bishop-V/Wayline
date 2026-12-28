import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Window } from 'happy-dom';
import { bestTrips, createModeTimes, fastestSeconds, formatModeTime, noTripReason, showModeTime } from '../src/mode-times.ts';
import type { ModeTime, TravelMode } from '../src/mode-times.ts';

type Trip = { duration: number };

function setup() {
  const shown = new Map<TravelMode, ModeTime>();
  let clock = 0;
  const times = createModeTimes<Trip>({ onChange: (mode, time) => shown.set(mode, time), now: () => clock });
  return { times, shown, tick: (ms: number) => { clock += ms; } };
}

test('formats tab times in minutes and hours', () => {
  assert.equal(formatModeTime(20), '1 min');
  assert.equal(formatModeTime(42 * 60), '42 min');
  assert.equal(formatModeTime(65 * 60), '1 h 5 min');
  assert.equal(formatModeTime(65 * 60, true), '1 h 5');
  assert.equal(formatModeTime(120 * 60), '2 h');
});

test('the fastest trip sets the tab time', () => {
  assert.equal(fastestSeconds([{ duration: 900 }, { duration: 600 }, { duration: 1200 }]), 600);
  assert.equal(fastestSeconds([]), undefined);
});

test('other modes fill in as their answers arrive, and a mode with no trip says so', async () => {
  const { times, shown } = setup();
  times.keep('a');
  times.record('a', 'CAR', { trips: [{ duration: 900 }] });
  const asked: TravelMode[] = [];
  await times.fill('a', ['WALK', 'BIKE', 'TRANSIT', 'CAR'], async (mode) => {
    asked.push(mode);
    if (mode === 'TRANSIT') throw new Error(noTripReason(mode));
    return [{ duration: mode === 'WALK' ? 2520 : 1140 }];
  });
  // The selected mode's own result is reused, not asked for again.
  assert.deepEqual(asked.sort(), ['BIKE', 'TRANSIT', 'WALK']);
  assert.deepEqual(shown.get('CAR'), { state: 'ready', seconds: 900 });
  assert.deepEqual(shown.get('WALK'), { state: 'ready', seconds: 2520 });
  assert.deepEqual(shown.get('TRANSIT'), { state: 'none', reason: 'No transit found' });
});

test('switching mode reuses the trips already found', async () => {
  const { times } = setup();
  times.keep('a');
  await times.fill('a', ['BIKE'], async () => [{ duration: 1140 }]);
  assert.deepEqual(times.cached('a', 'BIKE'), [{ duration: 1140 }]);
  // The same trip keeps its results; a result from other options isn't handed back as the default.
  times.keep('a');
  times.record('a', 'WALK', { trips: [{ duration: 2000 }] }, false);
  assert.equal(times.cached('a', 'WALK'), undefined);
  assert.deepEqual(times.cached('a', 'BIKE'), [{ duration: 1140 }]);
});

test('a new trip cancels requests for the old ends and clears the tabs', async () => {
  const { times, shown } = setup();
  times.keep('a');
  let aborted = false;
  const pending = times.fill('a', ['TRANSIT'], (_mode, signal) => new Promise<Trip[]>((resolve, reject) => {
    signal.addEventListener('abort', () => {
      aborted = true;
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    });
  }));
  assert.deepEqual(shown.get('TRANSIT'), { state: 'loading' });
  times.keep('b');
  await pending;
  assert.equal(aborted, true);
  assert.deepEqual(shown.get('TRANSIT'), { state: 'idle' });
  assert.equal(times.cached('b', 'TRANSIT'), undefined);
});

test('requests in flight are not repeated, and results that leave now go stale', async () => {
  const { times, tick } = setup();
  times.keep('a', 90_000);
  let calls = 0;
  let finish!: (trips: Trip[]) => void;
  const first = times.fill('a', ['WALK'], () => { calls++; return new Promise<Trip[]>((resolve) => { finish = resolve; }); });
  // Asking again waits for the answer that's already on its way.
  let answered = false;
  const second = times.fill('a', ['WALK'], async () => { calls++; return []; }).then(() => { answered = true; });
  await Promise.resolve();
  assert.equal(answered, false);
  finish([{ duration: 600 }]);
  await Promise.all([first, second]);
  assert.equal(calls, 1);
  assert.ok(times.cached('a', 'WALK'));
  tick(120_000);
  assert.equal(times.cached('a', 'WALK'), undefined);
  await times.fill('a', ['WALK'], async () => { calls++; return [{ duration: 660 }]; });
  assert.equal(calls, 2);
});

const timed = (start: number, minutes: number) => ({
  duration: minutes * 60, startTime: new Date(start * 60_000).toISOString(), endTime: new Date((start + minutes) * 60_000).toISOString(),
});

test('Best lists one trip of each mode, the first to get there in front', () => {
  const list = (found: Parameters<typeof bestTrips>[0], arriveBy = false) => bestTrips(found, arriveBy).map(({ mode, trip }) => [mode, trip.duration / 60]);
  // A quick bus that leaves later gets there after a slower one that leaves now, and neither beats the bicycle.
  assert.deepEqual(list({ CAR: [timed(0, 14), timed(0, 12)], BIKE: [timed(0, 18)], TRANSIT: [timed(30, 10), timed(2, 26)], WALK: [timed(0, 50)] }),
    [['CAR', 12], ['BIKE', 18], ['TRANSIT', 26], ['WALK', 50]]);
  // Around the corner, getting to the car and parking takes longer than walking.
  assert.deepEqual(list({ CAR: [timed(0, 3)], WALK: [timed(0, 6)] }), [['WALK', 6], ['CAR', 3]]);
  // To arrive by a time, the trip that can leave last comes first.
  assert.deepEqual(list({ CAR: [timed(40, 20)], TRANSIT: [timed(20, 38)] }, true), [['CAR', 20], ['TRANSIT', 38]]);
});

test('Best leaves out a long walk or ride only when there is another way', () => {
  const long = { WALK: [timed(0, 200)], BIKE: [timed(0, 95)] };
  assert.deepEqual(bestTrips({ ...long, CAR: [timed(0, 30)] }).map(({ mode }) => mode), ['CAR']);
  assert.deepEqual(bestTrips(long).map(({ mode }) => mode), ['BIKE', 'WALK']);
  assert.deepEqual(bestTrips({}), []);
});

let domWindow: Window | undefined;
const previousDocument = (globalThis as Record<string, unknown>).document;

after(async () => {
  if (previousDocument === undefined) delete (globalThis as Record<string, unknown>).document;
  else (globalThis as Record<string, unknown>).document = previousDocument;
  await domWindow?.happyDOM.close();
});

function setupLabels() {
  if (!domWindow) {
    domWindow = new Window({ url: 'https://wayline.test/' });
    (globalThis as Record<string, unknown>).document = domWindow.document;
  }
  domWindow.document.body.innerHTML = `<form id="route-form">
    <span data-mode-time="WALK"></span>
    <span data-mode-time="TRANSIT"></span>
  </form>`;
  const form = domWindow.document.getElementById('route-form') as unknown as ParentNode;
  const label = (mode: TravelMode) => form.querySelector<HTMLElement>('[data-mode-time="' + mode + '"]')!;
  return { form, label };
}

test('showModeTime updates tab labels for ready, loading, none and idle states', () => {
  const { form, label } = setupLabels();

  showModeTime(form, 'TRANSIT', { state: 'loading' });
  const transit = label('TRANSIT');
  assert.equal(transit.dataset.state, 'loading');
  assert.equal(transit.getAttribute('title'), null);
  assert.equal(transit.children.length, 1);
  assert.equal(transit.children[0].textContent, '…');
  assert.equal(transit.children[0].getAttribute('aria-hidden'), 'true');

  showModeTime(form, 'TRANSIT', { state: 'none', reason: 'No transit found' });
  assert.equal(transit.dataset.state, 'none');
  assert.equal(transit.title, 'No transit found');
  assert.equal(transit.children.length, 2);
  assert.equal(transit.children[0].textContent, '—');
  assert.equal(transit.children[0].getAttribute('aria-hidden'), 'true');
  assert.equal(transit.children[1].className, 'sr-only');
  assert.equal(transit.children[1].textContent, 'No transit found');

  showModeTime(form, 'TRANSIT', { state: 'ready', seconds: 42 * 60 });
  assert.equal(transit.dataset.state, 'ready');
  assert.equal(transit.getAttribute('title'), null);
  assert.equal(transit.textContent, '42 min');

  showModeTime(form, 'TRANSIT', { state: 'idle' });
  assert.equal(transit.dataset.state, 'idle');
  assert.equal(transit.getAttribute('title'), null);
  assert.equal(transit.textContent, '');
  assert.equal(transit.children.length, 0);
});

test('showModeTime ignores a mode without a tab label', () => {
  const { form } = setupLabels();
  assert.doesNotThrow(() => showModeTime(form, 'CAR', { state: 'ready', seconds: 600 }));
});
