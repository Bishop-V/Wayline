import assert from 'node:assert/strict';
import { test } from 'node:test';
import { watchBasemapStatus } from '../src/tile-loading.ts';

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

test('watchBasemapStatus skips fast pans, shows loading on slow jumps, and preserves basemap errors', async () => {
  const fake = fakeMap();
  const shown: string[] = [];
  watchBasemapStatus(fake.map as never, (text) => shown.push(text), ['main-roads'], 25);

  // Initial idle clears startup status.
  fake.setLoaded(true);
  fake.emit('idle');
  assert.deepEqual(shown, ['']);

  // Fast pan that settles before delayMs never flashes a status pill.
  fake.setLoaded(false);
  fake.emit('dataloading', { sourceId: 'basemap' });
  await wait(10);
  fake.setLoaded(true);
  fake.emit('idle');
  await wait(30);
  assert.deepEqual(shown, ['']);

  // Slow jump shows the cue after delayMs and clears it once tiles settle.
  fake.setLoaded(false);
  fake.emit('moveend');
  await wait(40);
  assert.deepEqual(shown, ['', 'Loading map…']);
  fake.setLoaded(true);
  fake.emit('sourcedata', { sourceId: 'basemap' });
  assert.deepEqual(shown, ['', 'Loading map…', '']);

  // Ignored optional source errors do not trigger basemap unavailable, while basemap errors do.
  fake.emit('error', { sourceId: 'main-roads', error: { message: '404' } });
  assert.equal(shown.length, 3);
  fake.emit('error', { sourceId: 'basemap', error: { message: 'range request failed' } });
  assert.match(shown.at(-1)!, /Basemap unavailable/);
  fake.setLoaded(false);
  fake.emit('moveend');
  await wait(40);
  assert.equal(shown.length, 4);

  // Recovery clears the basemap error once a tile loads.
  fake.setLoaded(true);
  fake.emit('sourcedata', { sourceId: 'basemap', tile: { state: 'loaded' } });
  assert.equal(shown.at(-1), '');
});

test('a main roads archive from before it had shields raises no notice', () => {
  const fake = fakeMap();
  const shown: string[] = [];
  watchBasemapStatus(fake.map as never, (text) => shown.push(text), ['main-roads'], 25);
  // MapLibre's words for a layer that the archive's list of layers lacks. Its error names no source.
  fake.emit('error', { error: { message: 'Source layer "shields" does not exist on source "main-roads" as specified by style layer "roads_shields_province".' } });
  assert.deepEqual(shown, []);
});
