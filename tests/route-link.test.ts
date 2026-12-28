import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseRouteLink, routeLinkHash } from '../src/route-link.ts';

test('a route link keeps the stops, mode, time and driving choices', () => {
  const hash = routeLinkHash({
    stops: [
      { point: [-123.1207, 49.2827], reference: 'node/123', name: 'Library | Main branch' },
      { point: [2.3522, 48.8566] },
      { point: [151.2093, -33.8688], name: 'Opera House' },
    ],
    mode: 'CAR',
    timing: { kind: 'arrive', at: '2026-12-14T09:30' },
    avoid: ['ferries', 'tolls'],
    preference: 'shortest',
  });
  const link = parseRouteLink('#' + hash);
  assert.deepEqual(link, {
    stops: [
      { point: [-123.1207, 49.2827], reference: 'node/123', name: 'Library | Main branch' },
      { point: [2.3522, 48.8566] },
      { point: [151.2093, -33.8688], name: 'Opera House' },
    ],
    mode: 'CAR',
    timing: { kind: 'arrive', at: '2026-12-14T09:30' },
    avoid: ['tolls', 'ferries'],
    preference: 'shortest',
  });
});

test('the start can be the reader’s own location, so the sender’s position is never shared', () => {
  const hash = routeLinkHash({ stops: [{ here: true }, { point: [10, 20], reference: 'way/5' }], mode: 'WALK' });
  assert.equal(hash, 'stop=here&stop=20.000000%2C10.000000%7Cway%2F5&mode=walk');
  assert.deepEqual(parseRouteLink(hash)?.stops[0], { here: true });
  // "here" between the start and the destination would mean a different stop for each reader.
  assert.equal(parseRouteLink('stop=1,2&stop=here&stop=3,4'), undefined);
  assert.equal(routeLinkHash({ stops: [{ point: [1, 2] }, { here: true }, { point: [3, 4] }], mode: 'CAR' }),
    'stop=2.000000%2C1.000000&stop=4.000000%2C3.000000&mode=car');
  assert.equal(parseRouteLink('stop=here&stop=here'), undefined);
});

test('place links and broken stops are not read as directions', () => {
  assert.equal(parseRouteLink('#pin=51.04,-114.06&place=node/1'), undefined);
  assert.equal(parseRouteLink('#stop=51.04,-114.06'), undefined);
  assert.equal(parseRouteLink('#stop=91,0&stop=0,0'), undefined);
  assert.equal(parseRouteLink('#stop=abc&stop=0,0'), undefined);
});

test('unknown values fall back safely', () => {
  const link = parseRouteLink('stop=0,0|javascript:alert(1)|Café&stop=1,1&mode=plane&when=later&at=soon&avoid=bridges&prefer=fastest');
  assert.deepEqual(link, { stops: [{ point: [0, 0], name: 'Café' }, { point: [1, 1] }], mode: 'WALK' });
  // Avoid options only apply to driving.
  assert.equal(parseRouteLink('stop=0,0&stop=1,1&mode=bike&avoid=tolls')?.avoid, undefined);
  assert.deepEqual(parseRouteLink('stop=0,0&stop=1,1&mode=bike&avoid=tolls,busy-roads')?.avoid, ['busy-roads']);
  assert.deepEqual(parseRouteLink('stop=0,0&stop=1,1&mode=walk&avoid=stairs')?.avoid, ['stairs']);
});

test('transit with several stops is driven, and at most ten stops are read', () => {
  const stops = Array.from({ length: 12 }, (_, index) => 'stop=' + index + ',' + index).join('&');
  const link = parseRouteLink(stops + '&mode=transit');
  assert.equal(link?.mode, 'CAR');
  assert.equal(link?.stops.length, 10);
  assert.equal(parseRouteLink('stop=0,0&stop=1,1&mode=transit')?.mode, 'TRANSIT');
});

test('directions to your own location share as a link that opens to the reader\'s location', () => {
  const hash = routeLinkHash({ stops: [{ point: [10, 20], name: 'Central Library' }, { here: true }], mode: 'WALK' });
  assert.equal(hash, 'stop=20.000000%2C10.000000%7C%7CCentral+Library&stop=here&mode=walk');
  assert.deepEqual(parseRouteLink(hash)?.stops, [{ point: [10, 20], name: 'Central Library' }, { here: true }]);
});
