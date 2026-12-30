import assert from 'node:assert/strict';
import { test } from 'node:test';
import { watchTileLoading } from '../src/tile-loading.ts';

function fakeMap() {
  const listeners = new Map<string, ((event?: any) => void)[]>();
  let loaded = false;
  const emit = (type: string, event?: any) => {
    for (const handler of [...(listeners.get(type) ?? [])]) handler(event);
  };
  return {
    setLoaded: (value: boolean) => { loaded = value; },
    emit,
    map: {
      areTilesLoaded: () => loaded,
      on(type: string, handler: (event?: any) => void) {
        listeners.set(type, [...(listeners.get(type) ?? []), handler]);
        return this;
      },
      once(type: string, handler: (event?: any) => void) {
        const wrapped = (event?: any) => {
          listeners.set(type, (listeners.get(type) ?? []).filter((fn) => fn !== wrapped));
          handler(event);
        };
        return this.on(type, wrapped);
      },
    },
  };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('watchTileLoading skips fast pans and shows then clears the loading cue on slow remote jumps', async () => {
  const fake = fakeMap();
  const shown: string[] = [];
  let failed = false;
  watchTileLoading(fake.map as never, (text) => shown.push(text), () => failed, 25);

  // Initial load is owned by startup status; wait for initial idle first.
  fake.emit('dataloading', { sourceId: 'basemap' });
  await wait(40);
  assert.deepEqual(shown, []);

  fake.setLoaded(true);
  fake.emit('idle');

  // Fast pan that finishes before delayMs never flashes a status pill.
  fake.setLoaded(false);
  fake.emit('dataloading', { sourceId: 'basemap' });
  await wait(10);
  fake.setLoaded(true);
  fake.emit('idle');
  await wait(30);
  assert.deepEqual(shown, []);

  // Slow jump shows the cue after delayMs and clears it once tiles settle.
  fake.setLoaded(false);
  fake.emit('moveend');
  await wait(40);
  assert.deepEqual(shown, ['Loading map…']);
  fake.setLoaded(true);
  fake.emit('sourcedata', { sourceId: 'basemap' });
  assert.deepEqual(shown, ['Loading map…', '']);

  // A basemap failure is never overwritten by the loading cue.
  failed = true;
  fake.setLoaded(false);
  fake.emit('moveend');
  await wait(40);
  assert.deepEqual(shown, ['Loading map…', '']);
});
