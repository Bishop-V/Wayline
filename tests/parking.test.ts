import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { browserPage } from './helpers/browser-page.ts';
import type { Place, Point } from '../src/places.ts';

const page = browserPage();
let parking: typeof import('../src/parking.ts');
let saved: typeof import('../src/saved-lists.ts');
let sync: typeof import('../src/list-sync.ts');

before(async () => {
  parking = await page.load('/src/parking.ts');
  saved = await page.load('/src/saved-lists.ts');
  sync = await page.load('/src/list-sync.ts');
});

const spot: Point = [18.4241, -33.9249];

function setup() {
  localStorage.clear();
  document.body.innerHTML = `<section id="parking-card" hidden>
    <h2 id="parking-title" tabindex="-1">Where I parked</h2><p id="parking-since"></p>
    <div class="dropped-pin-actions"></div><button id="parking-close" type="button">Close</button></section>
    <button id="open-parking" type="button" hidden>Where I parked</button>`;
  const calls: string[] = [];
  let pinned: Point | undefined;
  let open = () => {};
  const map = {
    centerOn: (point: Point) => { calls.push('centre ' + point.join(',')); },
    setParking: (point: Point | undefined, show: () => void) => { pinned = point; open = show; },
  } as unknown as import('../src/map-renderer.ts').MapView;
  let walked: Place | undefined;
  const card = document.getElementById('parking-card')!;
  const menuItem = document.getElementById('open-parking')!;
  const controls = parking.createParking(card, menuItem, {
    map: () => map,
    focusMap: () => { calls.push('focus map'); },
    use24h: () => true,
    opening: () => { calls.push('opening'); },
    walkThere: (place) => { walked = place; },
    cleared: () => { calls.push('cleared'); },
  });
  const button = (label: string) => card.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
  return { controls, card, menuItem, calls, button, pinned: () => pinned, tapPin: () => open(), walked: () => walked };
}

test('nothing is recorded or brought up until someone saves a spot', () => {
  const { controls, card, menuItem, calls, pinned } = setup();
  controls.show();
  assert.equal(parking.readParking(), undefined);
  assert.equal(localStorage.length, 0);
  assert.equal(card.hidden, true);
  assert.equal(menuItem.hidden, true);
  assert.equal(pinned(), undefined);
  assert.deepEqual(calls, []);
});

test('saving keeps one spot on this device, with the time it was set, and asks no server', () => {
  const { card, menuItem, pinned, tapPin, calls } = setup();
  assert.equal(parking.saveParking([2.35, 48.85], 1000), true);
  assert.equal(parking.saveParking(spot, 2000), true);
  assert.deepEqual(parking.readParking(), { point: spot, at: 2000 });
  assert.equal(localStorage.length, 1);
  assert.deepEqual(pinned(), spot);
  assert.equal(menuItem.hidden, false);
  assert.equal(card.hidden, true);
  tapPin();
  assert.equal(card.hidden, false);
  assert.match(card.querySelector('#parking-since')!.textContent!, /^Set /);
  assert.deepEqual(calls, ['opening', 'centre ' + spot.join(',')]);
  assert.deepEqual(page.requests, []);
});

test('the card walks to the spot, and clears it', () => {
  const { controls, card, menuItem, button, pinned, walked, calls } = setup();
  parking.saveParking(spot);
  controls.show();
  button('Walking directions to your parked car').click();
  assert.equal(card.hidden, true);
  assert.deepEqual(walked()?.point, spot);
  assert.equal(parking.isParkedPlace(walked()), true);
  controls.show();
  button('Clear parking spot').click();
  assert.equal(parking.readParking(), undefined);
  assert.equal(localStorage.length, 0);
  assert.equal(card.hidden, true);
  assert.equal(menuItem.hidden, true);
  assert.equal(pinned(), undefined);
  assert.equal(calls.at(-1), 'cleared');
});

test('account sync and a list’s export leave the spot out', () => {
  setup();
  parking.saveParking(spot);
  const state = saved.readSavedLists(null, []);
  const carried = JSON.stringify([state, [...sync.listRecords(state)], state.lists.map(saved.listGeoJSON)]);
  assert.equal(carried.includes(String(spot[0])), false);
});

test('a stored value that isn’t a spot is ignored', () => {
  setup();
  for (const value of ['nonsense', 'null', '{}', '{"point":[1],"at":1}', '{"point":[200,0],"at":1}', '{"point":[1,2]}']) {
    localStorage.setItem('wayline:parking', value);
    assert.equal(parking.readParking(), undefined, value);
  }
});

test('the time says the day once it is not today', () => {
  const set = new Date(2026, 2, 3, 14, 5).getTime();
  assert.equal(parking.parkedSince(set, set + 60_000, true), 'Set at 14:05');
  assert.match(parking.parkedSince(set, set + 86_400_000, true), /^Set Mar 3, 14:05$/);
  assert.match(parking.parkedSince(set, new Date(2027, 0, 1).getTime(), true), /2026/);
});
