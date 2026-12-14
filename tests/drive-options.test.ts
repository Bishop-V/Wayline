import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { driveCostingOptions, parseDriveAvoid, readDriveAvoid, saveDriveAvoid } from '../src/drive-options.ts';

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

test('parseDriveAvoid keeps valid options in order without duplicates', () => {
  assert.deepEqual(parseDriveAvoid(['tolls', 'highways', 'tolls', 'ferries', 'bridges', 42]), ['tolls', 'highways', 'ferries']);
  assert.deepEqual(parseDriveAvoid('highways'), []);
  assert.deepEqual(parseDriveAvoid(null), []);
});

test('readDriveAvoid and saveDriveAvoid remember choices in localStorage', () => {
  assert.deepEqual(readDriveAvoid(), []);
  assert.equal(saveDriveAvoid(['highways', 'ferries']), true);
  assert.deepEqual(readDriveAvoid(), ['highways', 'ferries']);

  store.set('wayline:drive-avoid', '{bad json');
  assert.deepEqual(readDriveAvoid(), []);

  store.set('wayline:drive-avoid', JSON.stringify(['tolls', 'unknown']));
  assert.deepEqual(readDriveAvoid(), ['tolls']);
});

test('driveCostingOptions maps avoid choices to Valhalla auto costing options', () => {
  assert.deepEqual(driveCostingOptions(false, []), {});
  assert.deepEqual(driveCostingOptions(false, ['tolls']), { use_tolls: 0 });
  assert.deepEqual(driveCostingOptions(false, ['highways']), { use_highways: 0 });
  assert.deepEqual(driveCostingOptions(false, ['ferries']), { use_ferry: 0 });
  assert.deepEqual(driveCostingOptions(false, ['tolls', 'highways', 'ferries']), {
    use_tolls: 0,
    use_highways: 0,
    use_ferry: 0,
  });
  assert.deepEqual(driveCostingOptions(true, ['highways']), {
    shortest: true,
    use_highways: 0,
  });
});
