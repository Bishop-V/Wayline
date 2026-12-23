import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Window } from 'happy-dom';
import { createModeTimes, fastestSeconds, formatModeTime, noTripReason, showModeTime } from '../src/mode-times.ts';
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
  await times.fill('a', ['WALK'], async () => { calls++; return []; });
  finish([{ duration: 600 }]);
  await first;
  assert.equal(calls, 1);
  assert.ok(times.cached('a', 'WALK'));
  tick(120_000);
  assert.equal(times.cached('a', 'WALK'), undefined);
  await times.fill('a', ['WALK'], async () => { calls++; return [{ duration: 660 }]; });
  assert.equal(calls, 2);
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
