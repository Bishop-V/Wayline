import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createModeTimes, fastestSeconds, formatModeTime, noTripReason } from '../src/mode-times.ts';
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
