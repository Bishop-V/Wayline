import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { Banknote, Building2, Circle, GraduationCap, PencilRuler, Store } from 'lucide';

// Every place gets a sign of its own on its pin, its place page and its category line, and shop units drawn
// as rooms show as pins rather than as bare names on the floor plan.
let server: ViteDevServer;
let symbols: typeof import('../src/poi-symbols.ts');
let indoor: typeof import('../src/indoor.ts');
let labels: typeof import('../src/pin-labels.ts');
let placement: typeof import('../src/pin-placement.ts');

before(async () => {
  (globalThis as { document?: unknown }).document ??= { baseURI: 'http://localhost/' };
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  symbols = await server.ssrLoadModule('/src/poi-symbols.ts') as typeof symbols;
  indoor = await server.ssrLoadModule('/src/indoor.ts') as typeof indoor;
  labels = await server.ssrLoadModule('/src/pin-labels.ts') as typeof labels;
  placement = await server.ssrLoadModule('/src/pin-placement.ts') as typeof placement;
});
after(() => server?.close());

test('stationery and other everyday shops have their own signs', () => {
  assert.equal(symbols.poiSymbol('stationery').glyph, PencilRuler);
  for (const kind of ['beauty', 'massage', 'tanning', 'computer', 'toys', 'greengrocer', 'veterinary', 'atm']) {
    assert.notEqual(symbols.poiSymbol(kind).glyph, Store, kind);
  }
});

test('cash machines get a cash machine sign in a blue violet of their own, as on Google Maps', () => {
  const atm = symbols.poiSymbol('atm');
  assert.notEqual(atm.glyph, Banknote);
  assert.ok(atm.glyph.some(([tag]) => tag === 'rect'));
  assert.notEqual(atm.color, symbols.poiSymbol('bank').color);
  assert.notEqual(atm.color, symbols.poiSymbol('payment_centre').color);
  assert.match(atm.color, /^#[0-9a-f]{6}$/i);
});

test('streets, land and parking machines get no pin, and station entrances get a transit badge', () => {
  for (const kind of ['residential', 'pedestrian', 'peninsula', 'vending_machine', 'telephone']) {
    assert.equal(symbols.isPinnedKind(kind), false, kind);
    assert.notEqual(symbols.poiSymbol(kind).glyph, Store, kind);
  }
  // Stretches of shops, offices or industry are no one place.
  for (const kind of ['retail', 'commercial', 'industrial']) assert.equal(symbols.isPinnedKind(kind), false, kind);
  for (const kind of ['restaurant', 'subway_entrance', 'parcel_locker', 'something_new']) assert.equal(symbols.isPinnedKind(kind), true, kind);
  assert.ok(symbols.isBadgeKind('subway_entrance'));
  assert.equal(symbols.poiSymbol('subway_entrance').glyph, symbols.poiSymbol('station').glyph);
});

test('every shop is blue but for food, health and repairs, also one with no sign of its own', () => {
  const blue = symbols.poiSymbol('mall').color;
  for (const kind of ['honey', 'antiques', 'vacuum_cleaner', 'car', 'tyres', 'pawnbroker']) assert.equal(symbols.poiSymbol(kind).color, blue, kind);
  for (const kind of ['bakery', 'chemist', 'car_repair', 'vacant', 'something_new']) assert.notEqual(symbols.poiSymbol(kind).color, blue, kind);
  // No kind of shop is left without a colour of its own.
  const { shops } = JSON.parse(readFileSync(new URL('../src/place-subtitles.json', import.meta.url), 'utf8')) as { shops: string[] };
  for (const kind of shops) if (kind !== 'vacant') assert.ok(symbols.poiCategoryColor(kind), kind);
});

test('unknown kinds fall back to a shopfront, never an empty circle', () => {
  assert.equal(symbols.poiSymbol('something_new').glyph, Store);
  assert.notEqual(symbols.poiSymbol('something_new').glyph, Circle);
});

test('a named building on a campus is a building, not a school', () => {
  const style = symbols.poiSymbol('building', true);
  assert.equal(style.glyph, Building2);
  assert.notEqual(style.glyph, GraduationCap);
});

test('the pin has a round head that narrows to a point at the place', () => {
  assert.match(symbols.pinOutlinePath, /^M15 34\.5/);
  assert.match(symbols.pinOutlinePath, /A12\.5 12\.5/);
});

test('shop units show as pins, and only unit numbers are written on the floor plan', () => {
  const pinned = (osm: string) => osm === 'way/1';
  assert.equal(indoor.indoorRoomLabel('Coin-Op Laundromat', 'way/1', pinned), undefined);
  assert.equal(indoor.indoorRoomLabel('Ideal Weight Control', 'way/2', pinned), undefined);
  assert.equal(indoor.indoorRoomLabel('210', 'way/3', pinned), '210');
  assert.equal(indoor.indoorRoomLabel('211 5403', 'way/4', pinned), '211 5403');
  assert.equal(indoor.indoorRoomLabel(undefined, 'way/5', pinned), undefined);
});

test('one floor shows its own stairs, lifts and restrooms, once each', () => {
  const at = (facility: string, levels: number[], osm: string, extra = {}) => ({
    type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [0, 0] }, properties: { facility, levels, osm, ...extra },
  });
  const badges = indoor.indoorFacilities([
    at('toilets', [1], 'node/1', { male: true }), at('toilets', [1], 'node/2', { female: true }),
    at('toilets', [1], 'node/3', { male: true, female: true }), at('toilets', [1], 'node/4', { unisex: true }),
    at('stairs', [0, 1], 'way/5'), at('elevator', [2], 'node/6'), at('phone', [1], 'node/7'), at('vending', [1], 'node/8'),
  ], 1, (osm) => osm === 'node/7').features.map(({ properties }) => [properties.icon.replace('wayline-facility-', ''), properties.name]);
  // Not the lift two floors up, the pinned telephone or a kind with no badge.
  assert.deepEqual(badges, [['men', "Men's restroom"], ['women', "Women's restroom"], ['restroom', 'Restroom'],
    ['restroom', 'Restroom'], ['stairs', undefined]]);
});

test('the selected place gets a red map pin in the same frame as every other pin', () => {
  assert.match(symbols.selectedPinPath, /^M15 34\.5/);
  assert.equal(symbols.selectedPinColors.fill, '#ea4335');
});

test('places to eat, shops and hotels get a second line saying what they are, as on Google Maps', () => {
  // Places to eat say their cuisine, even when the name says it too, as Google shows "Pizza" under Pizza Hut.
  assert.equal(labels.placeDetail({ kind: 'restaurant', name: 'Pizza Hut', cuisine: 'pizza' }), 'Pizza');
  assert.equal(labels.placeDetail({ kind: 'fast_food', name: 'Subway', cuisine: 'sandwich;coffee_shop' }), 'Sandwich');
  assert.equal(labels.placeDetail({ kind: 'restaurant', name: 'Golden West', cuisine: 'regional;chinese' }), 'Chinese');
  assert.equal(labels.placeDetail({ kind: 'restaurant', name: 'Ate Oh Ate', cuisine: 'filipino' }), 'Filipino');
  assert.equal(labels.placeDetail({ kind: 'restaurant', name: 'Dumpling Hut', cuisine: 'dumpling' }), 'Dumpling');
  assert.equal(labels.placeDetail({ kind: 'restaurant', name: 'Notable' }), 'Restaurant');
  assert.equal(labels.placeDetail({ kind: 'fast_food', name: 'KFC' }), 'Fast food');
  assert.equal(labels.placeDetail({ kind: 'ice_cream', name: "Abbey's Creations" }), 'Ice cream');
  assert.equal(labels.placeDetail({ kind: 'cafe', name: 'Deville Coffee' }), 'Café');
  // Shops and hotels say their kind in everyday words, from iD's presets, in any city.
  assert.equal(labels.placeDetail({ kind: 'convenience', name: '7-Eleven' }), 'Convenience store');
  assert.equal(labels.placeDetail({ kind: 'vacuum_cleaner', name: 'Vacuum Experts' }), 'Vacuum cleaner store');
  assert.equal(labels.placeDetail({ kind: 'hairdresser', name: 'Keri Gordon' }), 'Hairdresser');
  assert.equal(labels.placeDetail({ kind: 'florist', name: 'Luna Grace Florist' }), 'Florist');
  assert.equal(labels.placeDetail({ kind: 'motel', name: 'Centro Motel' }), 'Motel');
  // Services, health care, schools and the like go without, as on Google Maps.
  for (const kind of ['fuel', 'car_wash', 'childcare', 'pharmacy', 'dentist', 'school', 'place_of_worship', 'bank']) {
    assert.equal(labels.placeDetail({ kind, name: 'Somewhere' }), undefined, kind);
  }
  assert.equal(labels.placeDetail({ kind: 'bus_stop', name: '33 Ave SW' }), undefined);
  assert.equal(labels.placeDetail({ kind: 'building', name: 'Autumn Homes' }), undefined);
});

test('a name too long for two lines is cut short with an ellipsis instead of being left off', () => {
  const width = (text: string) => text.length * 7;
  const layouts = labels.labelLayouts('Keri Gordon | Grey Blending Specialist | Hair Colour and Cutting Studio', width, 16, false);
  const short = layouts.at(-1)!;
  assert.equal(short.lines, 2);
  assert.ok(short.text.endsWith('…'), short.text);
  assert.ok(short.width <= 16 * 9.5);
  // As on Google Maps, a name that would need wide lines is cut short too, not drawn three lines' worth wide.
  for (const name of ['Foundations for the Future Charter Academy', 'Glendale & Glendale Meadows Community Association']) {
    const fits = labels.labelLayouts(name, width, 16, false);
    assert.ok(fits.every((layout) => layout.lines <= 2 && layout.width <= 16 * labels.placeLineLimit), name);
    assert.ok(fits.at(-1)!.text.endsWith('…'), fits.at(-1)!.text);
  }
  // Short names are left whole.
  assert.ok(labels.labelLayouts('Deville Coffee', width, 16, false).every((layout) => !layout.text.includes('…')));
});

test('butchers show the plain shop sign, with no meat icon', () => {
  assert.equal(symbols.poiSymbol('butcher').glyph, Store);
});

test('spice shops show the plain shop sign, the same on the pin, the page header and the category line', () => {
  assert.equal(symbols.poiSymbol('spices').glyph, Store);
});

test('a café or shop takes the space before a small garden, in any city', () => {
  const place = (kind: string, areaM2?: number) => ({ kind, name: kind, point: [0, 0], areaM2 }) as unknown as Parameters<typeof symbols.poiMinZoom>[0];
  const rank = (p: ReturnType<typeof place>) => {
    const minZoom = symbols.poiMinZoom(p);
    return [symbols.poiPriority(p, minZoom), minZoom];
  };
  const before = (a: number[], b: number[]) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
  for (const kind of ['cafe', 'restaurant', 'bakery', 'florist']) {
    assert.ok(before(rank(place(kind)), rank(place('garden'))), kind);
  }
  for (const kind of ['cafe', 'restaurant', 'bakery']) {
    assert.ok(symbols.poiMinZoom(place(kind)) < symbols.poiMinZoom(place('garden')), kind);
  }
  // A big botanical garden still shows early.
  assert.equal(symbols.poiPriority(place('garden', 200_000), symbols.poiMinZoom(place('garden', 200_000))), 0);
});

test('a park\'s own name comes before an off-leash area or playground inside it, however big, in any city', () => {
  const place = (kind: string, areaM2?: number) => ({ kind, name: kind, point: [0, 0], areaM2 }) as unknown as Parameters<typeof symbols.poiMinZoom>[0];
  const rank = (p: ReturnType<typeof place>) => {
    const minZoom = symbols.poiMinZoom(p);
    return [symbols.poiPriority(p, minZoom), minZoom];
  };
  const before = (a: number[], b: number[]) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
  for (const size of [5_000, 60_000, 200_000, 1_500_000, 9_000_000]) {
    for (const kind of ['dog_park', 'playground']) {
      const inner = place(kind, size);
      // Never before Google z15, so the park around it is named alone when zoomed out.
      assert.ok(symbols.poiMinZoom(inner) >= symbols.innerAreaZoom, `${kind} ${size}`);
      for (const parent of ['park', 'nature_reserve', 'national_park']) {
        assert.ok(before(rank(place(parent, size)), rank(inner)), `${parent} before ${kind} at ${size} m²`);
      }
    }
  }
  assert.ok(symbols.innerAreaLabelScale < 1);
});

test('places of worship and minor outdoor features come in late and make way for businesses', () => {
  const place = (kind: string) => ({ kind, name: kind, point: [0, 0] }) as unknown as Parameters<typeof symbols.poiMinZoom>[0];
  assert.equal(symbols.poiStyle('parking_entrance').color, symbols.poiStyle('parking').color);
  for (const yielding of ['place_of_worship', 'artwork', 'bench', 'fountain']) {
    const minor = place(yielding);
    for (const kind of ['cafe', 'restaurant', 'supermarket', 'school']) {
      const other = place(kind);
      assert.ok(symbols.poiPriority(other, symbols.poiMinZoom(other)) < symbols.poiPriority(minor, symbols.poiMinZoom(minor)), `${kind} < ${yielding}`);
    }
  }
});

test('a park mapped as an area is a name only; one mapped as a point keeps its pin', () => {
  assert.equal(placement.isParkArea({ kind: 'park', osm: 'way/1' }), true);
  assert.equal(placement.isParkArea({ kind: 'dog_park', osm: 'relation/2' }), true);
  assert.equal(placement.isParkArea({ kind: 'garden', osm: 'node/3', areaM2: 5_000 }), true);
  assert.equal(placement.isParkArea({ kind: 'park', osm: 'node/4' }), false);
  assert.equal(placement.isParkArea({ kind: 'dog_park', osm: 'node/5' }), false);
  assert.equal(placement.isParkArea({ kind: 'cafe', osm: 'way/6' }), false);
});

test('Indigenous lands are a name on the map, never a pin', () => {
  assert.equal(placement.isParkArea({ kind: 'aboriginal_lands', osm: 'relation/1' }), true);
  assert.equal(placement.isParkArea({ kind: 'aboriginal_lands', osm: 'node/1' }), true);
});

test('binary-search label truncation handles single long words, punctuation stripping, and exact fits', () => {
  const width = (text: string) => text.length * 7;
  const singleWord = labels.labelLayouts('Supercalifragilisticexpialidocious', width, 16, false);
  assert.equal(singleWord.length, 1);
  assert.equal(singleWord[0].lines, 1);
  assert.ok(singleWord[0].text.endsWith('…'));
  assert.ok(width(singleWord[0].text) <= 16 * labels.placeLineLimit);

  // Trailing punctuation before the cut is stripped cleanly.
  const punctuated = labels.labelLayouts('Alpha Beta Gamma Delta – Epsilon Zeta Eta', width, 16, false);
  const clipped = punctuated.at(-1)!;
  assert.ok(clipped.text.endsWith('…'));
  assert.ok(!/[\s|,;:·–-]+…$/u.test(clipped.text), clipped.text);

  // Exact-fit two-line name stays whole without appending an ellipsis.
  const exact = labels.labelLayouts('ABCDEFGHIJKLMNOPQRSTU ABCDEFGHIJKLMNOPQRSTU', width, 16, false);
  assert.ok(exact.every((layout) => !layout.text.includes('…')));
});

test('tilePoiImages deduplicates kinds sharing the same glyph and color while preserving wayline-poi-default', async () => {
  const savedImage = (globalThis as { Image?: unknown }).Image;
  const savedDocument = (globalThis as { document?: unknown }).document;
  const savedSerializer = (globalThis as { XMLSerializer?: unknown }).XMLSerializer;
  let decoded = 0;
  class FakeImage {
    src = '';
    width: number;
    height: number;
    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
    }
    async decode() { decoded += 1; }
  }
  const makeEl = (tag: string): any => {
    const attrs: Record<string, string> = {};
    const children: any[] = [];
    return {
      tagName: tag,
      attrs,
      children,
      setAttribute(name: string, value: string) { attrs[name] = String(value); },
      append(...nodes: any[]) { children.push(...nodes); },
      appendChild(node: any) { children.push(node); return node; },
      querySelector(selector: string) {
        if (selector === '.map-pin-outline') {
          return children.find((c) => c.attrs?.class === 'map-pin-outline');
        }
        return undefined;
      },
    };
  };
  (globalThis as { Image?: unknown }).Image = FakeImage;
  (globalThis as { document?: unknown }).document = { createElementNS: (_ns: string, tag: string) => makeEl(tag) };
  (globalThis as { XMLSerializer?: unknown }).XMLSerializer = class {
    serializeToString(node: any) { return `<${node.tagName}/>`; }
  };
  try {
    const images = await symbols.tilePoiImages(2);
    const byKind = new Map(images.map((entry) => [entry.kind, entry]));
    assert.equal(byKind.get('')?.id, 'wayline-poi-default');
    assert.ok(decoded < images.length, `expected fewer decoded SVGs (${decoded}) than kinds (${images.length})`);
    assert.equal(byKind.get('butcher')?.id, byKind.get('spices')?.id);
    assert.equal(byKind.get('butcher')?.image, byKind.get('spices')?.image);
  } finally {
    (globalThis as { Image?: unknown }).Image = savedImage;
    (globalThis as { document?: unknown }).document = savedDocument;
    (globalThis as { XMLSerializer?: unknown }).XMLSerializer = savedSerializer;
  }
});
