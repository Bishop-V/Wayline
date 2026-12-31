import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import type { PinFrame } from '../src/pin-placement.ts';

// Place pins are drawn by the map itself, so check their layers and the features each layout turns into.
let server: ViteDevServer;
let pins: typeof import('../src/map-pin-layer.ts');

before(async () => {
  (globalThis as { document?: unknown }).document ??= { baseURI: 'http://localhost/' };
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  pins = await server.ssrLoadModule('/src/map-pin-layer.ts') as typeof pins;
});
after(() => server?.close());

const cafe = { id: 'pois:1', name: 'Corner Café', point: [-114.07, 51.05] as [number, number], kind: 'cafe' };
const park = { id: 'pois:2', name: "Prince's Island Park", point: [-114.06, 51.06] as [number, number], kind: 'park' };
const parking = { id: 'pois:3', name: 'Lot 4', point: [-114.05, 51.04] as [number, number], kind: 'parking' };

function frame(overrides: Partial<PinFrame> = {}): PinFrame {
  return {
    pins: [
      { id: 'a', place: cafe, x: 10, y: 10, label: { side: 'left', text: 'Corner\nCafé' } },
      { id: 'b', place: park, x: 50, y: 50, label: { side: 'center', text: "Prince's Island Park" } },
      { id: 'c', place: parking, x: 90, y: 90, label: { side: '', text: 'Lot 4' } },
    ],
    width: 400, height: 300, rem: 16, panning: false, resultKeys: new Set(), dotKeys: new Set(), emphasize: false, savedMarks: new Map(), ...overrides,
  };
}

for (const theme of ['light', 'dark'] as const) {
  test(`the ${theme} pin layers are valid`, () => {
    const style = {
      version: 8 as const, glyphs: 'http://localhost/{fontstack}/{range}.pbf',
      sources: { [pins.pinSourceId]: { type: 'geojson' as const, data: pins.pinFeatures(frame(), theme, () => 1) } },
      layers: pins.pinLayers(theme, 16),
    };
    assert.deepEqual(validateStyleMin(style).map(({ message }) => message), []);
  });
}

test('pin names push the map\'s own labels out of the way instead of drawing over them', () => {
  for (const layer of pins.pinLayers('light', 16)) {
    // Allowed to overlap, so pins and names always show, but still placed, so labels under them are hidden.
    assert.equal(layer.layout?.['text-allow-overlap'], true);
    assert.ok(!layer.layout?.['text-ignore-placement']);
    assert.ok(!layer.layout?.['icon-ignore-placement']);
  }
});

test('labels sit beside, under or on their pins as the layout chose', () => {
  let next = 0;
  const { features } = pins.pinFeatures(frame(), 'light', () => ++next);
  const [cafePin, parkTitle, parkingPin] = features.map(({ properties }) => properties);
  assert.equal(cafePin.anchor, 'right');
  assert.ok(cafePin.offset[0] < 0 && cafePin.offset[1] < 0);
  assert.equal(cafePin.name, 'Corner\nCafé');
  assert.match(cafePin.icon, /:pin:cafe:/);
  // A park's name stands alone on the map, without a pin.
  assert.equal(parkTitle.anchor, 'center');
  assert.equal(parkTitle.icon, '');
  // A pin with no room for its name keeps its pin and drops the text.
  assert.equal(parkingPin.name, '');
  assert.match(parkingPin.icon, /:parking:parking:/);
  assert.deepEqual(features.map(({ id }) => id), [1, 2, 3]);
});

test('the selected place and results draw above other pins, and others dim when results are emphasized', () => {
  const { features } = pins.pinFeatures(frame({ selectedKey: 'b', resultKeys: new Set(['a']), emphasize: true }), 'dark', () => 1);
  const [cafePin, parkPin, parkingPin] = features.map(({ properties }) => properties);
  assert.deepEqual([cafePin.top, parkPin.top, parkingPin.top], [true, true, false]);
  assert.deepEqual([cafePin.dim, parkPin.dim, parkingPin.dim], [false, false, true]);
  // A selected park shows its pin, with the name beside it.
  assert.match(parkPin.icon, /:selected:park:/);
  assert.equal(parkPin.anchor, 'left');
  // Its name turns red to match the red pin, as in Google Maps.
  assert.equal(parkPin.ink, '#f28b82');
});

test('a name can carry a smaller second line saying what kind of place it is', () => {
  const withDetail = frame();
  withDetail.pins[0].label = { side: 'right', text: 'Luna Grace', detail: 'Florist' };
  const [cafePin, parkTitle] = pins.pinFeatures(withDetail, 'light', () => 1).features.map(({ properties }) => properties);
  assert.equal(cafePin.detail, '\nFlorist');
  assert.equal(parkTitle.detail, '');
  assert.deepEqual(pins.pinLayers('light', 16)[0].layout?.['text-field'],
    ['format', ['get', 'name'], { 'font-scale': ['get', 'scale'] }, ['get', 'detail'], { 'font-scale': 0.85 }]);
});

test('an off-leash area titled inside a park draws its name smaller than the park\'s', () => {
  const inner = frame();
  const dogPark = { id: 'pois:4', name: 'Off-Leash Area', point: [-114.06, 51.061] as [number, number], kind: 'dog_park' };
  inner.pins.push({ id: 'd', place: dogPark, x: 70, y: 70, label: { side: 'center', text: 'Off-Leash Area', scale: 0.85 } });
  const [, parkTitle, , innerTitle] = pins.pinFeatures(inner, 'light', () => 1).features.map(({ properties }) => properties);
  assert.equal(parkTitle.scale, 1);
  assert.equal(innerTitle.scale, 0.85);
  // Once selected it shows its pin, and its name beside the pin goes back to the usual size.
  const [, , , selected] = pins.pinFeatures({ ...inner, selectedKey: 'd' }, 'light', () => 1).features.map(({ properties }) => properties);
  assert.equal(selected.scale, 1);
});

test('label colours match the page-element pins', () => {
  assert.equal(pins.mixColor('#000000', '#ffffff', 0.5), '#808080');
  // Names take their category's colour, as Google Maps colours food orange and shops blue.
  assert.equal(pins.pinInk('#d9650b', 'light'), pins.mixColor('#d9650b', '#171717', 0.92));
});

test('the place page and the map pin share one icon for each kind of place', async () => {
  const symbols = await server.ssrLoadModule('/src/poi-symbols.ts') as typeof import('../src/poi-symbols.ts');
  for (const kind of ['cinema', 'theatre', 'museum', 'library', 'post_office', 'townhall', 'toilets', 'peak']) {
    const glyph = symbols.poiGlyph({ kind });
    assert.ok('icon' in glyph);
    assert.equal(glyph.icon, symbols.poiSymbol(kind).glyph, kind);
  }
  const icon = (kind: string) => (symbols.poiGlyph({ kind }) as { icon: unknown }).icon;
  assert.notEqual(icon('cinema'), icon('museum'));
  assert.notEqual(icon('theatre'), icon('museum'));
  assert.notEqual(icon('toilets'), icon('somewhere_unknown'));
});

test('several search results show as red pins with their own icons, standing on the place', () => {
  const several = frame({ resultKeys: new Set(['a', 'c']) });
  const [cafePin, parkTitle, parkingPin] = pins.pinFeatures(several, 'light', () => 1).features.map(({ properties }) => properties);
  // Each result keeps its category's icon on a red pin, whatever colour its kind usually is.
  assert.match(cafePin.icon, /:result-pin:cafe:/);
  assert.match(parkingPin.icon, /:result-pin:parking:/);
  assert.deepEqual(cafePin.iconOffset, [0, 0]);
  // Their names are red too, like the selected place's.
  assert.equal(cafePin.ink, '#c5221f');
  // A place that isn't a result keeps its own pin or name.
  assert.deepEqual(parkTitle.iconOffset, [0, 0]);
  assert.equal(parkTitle.icon, '');
});

test('a result with no room for a pin shows as a small red dot centred on the place', () => {
  const crowded = frame({ resultKeys: new Set(['a', 'c']), dotKeys: new Set(['c']) });
  crowded.pins[2].label = { side: '', text: 'Lot 4' };
  const [cafePin, , parkingDot] = pins.pinFeatures(crowded, 'light', () => 1).features.map(({ properties }) => properties);
  assert.match(cafePin.icon, /:result-pin:cafe:/);
  // Every dot is the same, whatever kind of place it is, and it carries no name.
  assert.match(parkingDot.icon, /:result$/);
  assert.equal(parkingDot.name, '');
  // The drawing moves down, so the dot sits on the place itself rather than where a pin's head would be.
  assert.ok(parkingDot.iconOffset[1] > 0);
  assert.equal(parkingDot.top, true);
});

test('a single search result, or the selected one, keeps Wayline\'s own pin', () => {
  const single = pins.pinFeatures(frame({ resultKeys: new Set(['a']) }), 'light', () => 1).features[0].properties;
  assert.match(single.icon, /:pin:cafe:/);
  assert.deepEqual(single.iconOffset, [0, 0]);
  const chosen = pins.pinFeatures(frame({ resultKeys: new Set(['a', 'c']), selectedKey: 'a' }), 'light', () => 1).features;
  assert.match(chosen[0].properties.icon, /:selected:cafe:/);
  assert.match(chosen[2].properties.icon, /:result-pin:parking:/);
});

test('a place on a list shown on the map takes the list\'s pin, unless it is selected', () => {
  const mark = { key: 'heart:#c2185b', glyph: { character: '❤' }, color: '#c2185b', list: 'Favourites' };
  const marks = new Map([['a', mark], ['b', mark], ['c', mark]]);
  const { features } = pins.pinFeatures(frame({ savedMarks: marks, selectedKey: 'b' }), 'light', () => 1);
  const [cafePin, parkPin, parkingPin] = features.map(({ properties }) => properties);
  assert.match(cafePin.icon, /:saved:heart:#c2185b$/);
  assert.equal(cafePin.ink, pins.pinInk('#c2185b', 'light'));
  // The selected place keeps the red pin.
  assert.match(parkPin.icon, /:selected:park:/);
  // A saved car park is drawn as a list pin, not as the round parking badge.
  assert.match(parkingPin.icon, /:saved:/);
});

test('everything you board or ride from is a square badge, and other places keep their pins', () => {
  const shape = (kind: string) => pins.pinImageId({ kind }, 'light', false).split(':')[2];
  for (const kind of ['bus_stop', 'platform', 'stop_position', 'bus_station', 'station', 'railway_station', 'tram_stop',
    'light_rail', 'ferry_terminal', 'bicycle_rental', 'bicycle_parking', 'bicycle_repair_station', 'kick-scooter_rental',
    'car_sharing']) {
    assert.equal(shape(kind), 'badge', kind);
  }
  assert.equal(shape('parking'), 'parking');
  assert.equal(shape('parking_entrance'), 'parking');
  for (const kind of ['cafe', 'bicycle', 'fitness_centre', 'marina']) assert.equal(shape(kind), 'pin', kind);
});

test('stops and stations are smaller while the map is not showing transit', () => {
  const icon = (kind: string, small: boolean, selected = false) =>
    pins.pinImageId({ kind }, 'light', selected, false, false, undefined, small);
  assert.match(icon('station', true), /:badge:station:.*:small$/);
  assert.doesNotMatch(icon('station', false), /:small$/);
  assert.match(icon('station', true, true), /:selected:station:.*:small$/);
  // Other places keep the one size.
  assert.equal(icon('cafe', true), icon('cafe', false));
});

test('an information point is a small round badge centred on its place, and a red pin when selected', () => {
  const post = { id: 'pois:4', name: 'Heritage House', point: [-114.08, 51.03] as [number, number], kind: 'information' };
  const only = frame({ pins: [{ id: 'd', place: post, x: 20, y: 20, label: { side: '', text: post.name } }] });
  const [badge] = pins.pinFeatures(only, 'light', () => 1).features;
  assert.match(badge.properties.icon, /:round:information:/);
  assert.equal(badge.properties.name, '');
  assert.deepEqual(badge.properties.iconOffset, [0, 11]);
  const [selected] = pins.pinFeatures({ ...only, selectedKey: 'd' }, 'dark', () => 1).features;
  assert.match(selected.properties.icon, /:selected:information:/);
  assert.deepEqual(selected.properties.iconOffset, [0, 0]);
});

test('a pin never renders a category subtitle without its title', () => {
  const shop = { id: 'pois:5', name: '', point: [-114.08, 51.03] as [number, number], kind: 'clothes' };
  const unnamed = frame({ pins: [{ id: 'e', place: shop, x: 20, y: 20, label: { side: 'right', text: '', detail: 'Clothing store' } }] });
  const [feature] = pins.pinFeatures(unnamed, 'light', () => 1).features;
  assert.equal(feature.properties.name, '');
  assert.equal(feature.properties.detail, '');
});
