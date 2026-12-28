import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { avoidCostingOptions, avoidFor, parseAvoid, readAvoid, saveAvoid, unmetNote } from '../src/route-avoid.ts';

const store = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
    clear: () => { store.clear(); },
  },
  configurable: true,
  writable: true,
});

beforeEach(() => store.clear());

test('parseAvoid keeps known choices in order without duplicates', () => {
  assert.deepEqual(parseAvoid(['tolls', 'stairs', 'tolls', 'busy-roads', 'bridges', 42]), ['tolls', 'stairs', 'busy-roads']);
  assert.deepEqual(parseAvoid('highways'), []);
  assert.deepEqual(parseAvoid(null), []);
});

test('each way of travelling gets only the choices that are for it', () => {
  const all = parseAvoid(['stairs', 'tolls', 'unpaved', 'busy-roads']);
  assert.deepEqual(avoidFor('CAR', all), ['tolls', 'unpaved']);
  assert.deepEqual(avoidFor('BIKE', all), ['busy-roads']);
  assert.deepEqual(avoidFor('WALK', all), ['stairs']);
  assert.deepEqual(avoidFor('TRANSIT', all), []);
  assert.deepEqual(avoidFor('CAR'), []);
});

test('choices are remembered in this browser, with the ones kept by an earlier version', () => {
  assert.deepEqual(readAvoid(), []);
  assert.equal(saveAvoid(['highways', 'stairs']), true);
  assert.deepEqual(readAvoid(), ['highways', 'stairs']);

  store.set('wayline:drive-avoid', '{bad json');
  assert.deepEqual(readAvoid(), []);

  store.set('wayline:drive-avoid', JSON.stringify(['tolls', 'unknown']));
  assert.deepEqual(readAvoid(), ['tolls']);
});

test('avoidCostingOptions maps the choices to Valhalla settings', () => {
  assert.deepEqual(avoidCostingOptions('CAR', []), {});
  assert.deepEqual(avoidCostingOptions('CAR', ['tolls', 'highways', 'ferries', 'unpaved', 'stairs']), {
    use_tolls: 0, use_highways: 0, use_ferry: 0, exclude_unpaved: true,
  });
  assert.deepEqual(avoidCostingOptions('BIKE', ['busy-roads', 'tolls']), { use_roads: 0 });
  assert.deepEqual(avoidCostingOptions('WALK', ['stairs']), { step_penalty: 3600 });
});

test('a route says what it still has', () => {
  assert.equal(unmetNote(), undefined);
  assert.equal(unmetNote(['stairs']), 'Still has stairs');
  assert.equal(unmetNote(['unpaved']), 'Still has unpaved roads');
});
