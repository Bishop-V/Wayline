import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accountAddress, accountSections, addressHash, panelKey, parseAccountAddress, parseAddress, readLinkedStop } from '../src/address.ts';
import { parseMapHash } from '../src/embed-code.ts';
import { parseRouteLink, routeLinkHash } from '../src/route-link.ts';

const camera = { center: [2.3522, 48.8566] as [number, number], zoom: 13.25 };

test('the map alone is the same map= hash share links use', () => {
  const hash = addressHash({ kind: 'none' }, camera);
  assert.equal(hash, 'map=13.25/48.85660/2.35220');
  assert.deepEqual(parseMapHash('#' + hash), camera);
  assert.deepEqual(parseAddress('#' + hash), { panel: { kind: 'none' }, camera });
});

test('a place keeps the pin and reference that place links carry, then the map', () => {
  const hash = addressHash({ kind: 'place', pin: [-123.1207, 49.2827], reference: 'node/123' }, camera);
  assert.equal(hash, 'pin=49.282700,-123.120700&place=node/123&map=13.25/48.85660/2.35220');
  const params = new URLSearchParams(hash);
  assert.equal(params.get('pin'), '49.282700,-123.120700');
  assert.equal(params.get('place'), 'node/123');
  assert.deepEqual(parseAddress('#' + hash), { panel: { kind: 'place', pin: [-123.1207, 49.2827], reference: 'node/123' }, camera });
  // A place link shared before the address followed the map still opens.
  assert.deepEqual(parseAddress('#pin=-33.868800,151.209300&place=way/9').panel, { kind: 'place', pin: [151.2093, -33.8688], reference: 'way/9' });
  assert.equal(parseAddress('#pin=-33.8688,151.2093').camera, undefined);
});

test('an unknown place reference is dropped, not passed on', () => {
  const hash = addressHash({ kind: 'place', pin: [0.5, 0.25], reference: 'javascript:alert(1)' });
  assert.equal(new URLSearchParams(hash).has('place'), false);
  assert.deepEqual(parseAddress('#pin=0.25,0.5&place=javascript:alert(1)').panel, { kind: 'place', pin: [0.5, 0.25] });
});

test('a search keeps its words, cleaned', () => {
  const hash = addressHash({ kind: 'search', query: '  coffee\n near   the park ' }, camera);
  assert.deepEqual(parseAddress('#' + hash), { panel: { kind: 'search', query: 'coffee near the park' }, camera });
  assert.equal(addressHash({ kind: 'search', query: '   ' }), '');
});

test('directions keep the directions link, with the map after it', () => {
  const route = routeLinkHash({ stops: [{ here: true }, { point: [139.6917, 35.6895], name: 'Tokyo' }], mode: 'TRANSIT' });
  const hash = addressHash({ kind: 'directions', route }, camera);
  assert.ok(hash.endsWith('&map=13.25/48.85660/2.35220'));
  const { panel } = parseAddress('#' + hash);
  assert.equal(panel.kind, 'directions');
  assert.deepEqual(parseRouteLink('#' + hash), parseRouteLink('#' + route));
  assert.equal(addressHash({ kind: 'directions' }, camera), 'dir&map=13.25/48.85660/2.35220');
  assert.deepEqual(parseAddress('#dir&map=13.25/48.85660/2.35220').panel, { kind: 'directions' });
});

test('the Saved and Recents lists', () => {
  assert.deepEqual(parseAddress('#' + addressHash({ kind: 'list', list: 'saved' })).panel, { kind: 'list', list: 'saved' });
  assert.deepEqual(parseAddress('#list=elsewhere').panel, { kind: 'none' });
});

test('a bad map position is ignored', () => {
  assert.equal(parseAddress('#map=30/0/0').camera, undefined);
  assert.equal(parseAddress('#map=10/95/0').camera, undefined);
  assert.equal(parseAddress('#map=abc').camera, undefined);
  assert.deepEqual(parseAddress('#edit=18/1/2'), { panel: { kind: 'none' } });
});

test('moving inside a panel keeps its key; opening another changes it', () => {
  assert.equal(panelKey({ kind: 'search', query: 'Coffee' }), panelKey({ kind: 'search', query: ' coffee ' }));
  assert.equal(panelKey({ kind: 'directions' }), panelKey({ kind: 'directions', route: 'stop=here&stop=1,2&mode=car' }));
  assert.notEqual(panelKey({ kind: 'place', pin: [1, 2], reference: 'node/1' }), panelKey({ kind: 'place', pin: [1, 2], reference: 'node/2' }));
  assert.notEqual(panelKey({ kind: 'none' }), panelKey({ kind: 'place', pin: [1, 2] }));
});

test('a map= hash with an empty part is ignored, not read as zoom 0 or 0, 0', () => {
  for (const hash of ['#map=12//', '#map=/51/-114', '#map=12/51/', '#map=12/ /-114']) {
    assert.equal(parseMapHash(hash), undefined, hash);
    assert.equal(parseAddress(hash).camera, undefined, hash);
  }
});

test('the account settings and their sections', () => {
  for (const section of accountSections) assert.deepEqual(parseAccountAddress(accountAddress(section)), { section });
  assert.deepEqual(parseAccountAddress(accountAddress()), {});
  assert.deepEqual(parseAccountAddress('#account=elsewhere'), {});
  assert.equal(parseAccountAddress('#map=13.25/48.85660/2.35220'), undefined);
});

test('a stop only the trip planner knows keeps its name and id in a link', () => {
  const stop = { id: 'feed_Gare 12', name: 'Gare & Parc', rail: true as const };
  const hash = addressHash({ kind: 'place', pin: [-73.5668, 45.5069], stop });
  assert.deepEqual(parseAddress('#' + hash).panel, { kind: 'place', pin: [-73.5668, 45.5069], stop });
  // A place with a reference of its own needs no more than that, and half a stop is just a pin.
  assert.equal(readLinkedStop(new URLSearchParams('transit=a')), undefined);
  assert.deepEqual(parseAddress('#pin=45.5,-73.5&name=x').panel, { kind: 'place', pin: [-73.5, 45.5] });
});
