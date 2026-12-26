import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { Place, Point } from '../src/places.ts';
import region from '../config/region.json' with { type: 'json' };

// Loaded through Vite, as the app's modules read its environment.
let server: ViteDevServer;
let world: typeof import('../src/world-search.ts');
let search: typeof import('../src/place-search.ts');
let results: typeof import('../src/place-results.ts');
const realFetch = globalThis.fetch;
before(async () => {
  const win = new Window({ url: 'http://127.0.0.1:5173/' });
  for (const key of ['window', 'document', 'location', 'localStorage']) {
    Object.defineProperty(globalThis, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  // No place index in tests: the region's own data answers with nothing, so only the places passed in are ranked.
  globalThis.fetch = async () => new Response('', { status: 404 });
  server = await createServer({ root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error', server: { middlewareMode: true } });
  world = await server.ssrLoadModule('/src/world-search.ts') as typeof world;
  search = await server.ssrLoadModule('/src/place-search.ts') as typeof search;
  results = await server.ssrLoadModule('/src/place-results.ts') as typeof results;
});
after(async () => {
  globalThis.fetch = realFetch;
  await server?.close();
});

// Whatever region is configured, its centre is inside its search coverage and a point an ocean away is not.
const inRegion = region.center as Point;
const farAway: Point = [inRegion[0] > 0 ? inRegion[0] - 100 : inRegion[0] + 100, -inRegion[1] / 2];
const near = (point: Point, east: number): Point => [point[0] + east, point[1]];

const feature = (properties: Record<string, unknown>, point: Point) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: point }, properties });

test('a geocoder answer becomes a place with its OpenStreetMap feature, kind and area', () => {
  const city = world.worldPlace(feature({ osm_type: 'R', osm_id: 1852574, osm_key: 'place', osm_value: 'city', type: 'city',
    name: 'Riverton', state: 'North Province', country: 'Examplestan' }, farAway));
  assert.deepEqual(city, { id: 'osm:relation/1852574', osm: 'relation/1852574', name: 'Riverton', point: farAway, kind: 'city',
    source: 'world', area: 'North Province, Examplestan' });

  const station = world.worldPlace(feature({ osm_type: 'N', osm_id: 42, osm_key: 'railway', osm_value: 'station',
    name: 'Harbour Front', city: 'Riverton', state: 'North Province', street: 'Quay Road' }, farAway));
  assert.equal(station?.kind, 'station');
  assert.equal(station?.area, 'Riverton, North Province');
  assert.equal(station?.street, 'Quay Road');

  const street = world.worldPlace(feature({ osm_type: 'W', osm_id: 7, osm_key: 'highway', osm_value: 'residential', type: 'street',
    name: 'Long Street', city: 'Riverton' }, farAway));
  assert.equal(street?.kind, 'street');
  assert.equal(street?.street, undefined);

  const house = world.worldPlace(feature({ osm_type: 'N', osm_id: 8, osm_key: 'place', osm_value: 'house', type: 'house',
    housenumber: '12', street: 'Long Street', city: 'Riverton' }, farAway));
  assert.equal(house?.name, '12 Long Street');
  assert.equal(house?.kind, 'address');
  assert.equal(house?.houseNumber, '12');

  assert.equal(world.worldPlace(feature({ osm_key: 'amenity', osm_value: 'cafe' }, farAway)), undefined);
  assert.equal(world.worldPlace({ geometry: { type: 'Point', coordinates: [500, 0] }, properties: { name: 'Nowhere' } }), undefined);
});

const place = (id: string, name: string, point: Point, extra: Partial<Place> = {}): Place =>
  ({ id, name, point, kind: 'restaurant', ...extra });

test('a city outside the region is found by name, ahead of streets that only contain it', async () => {
  const street = place('a', 'Riverton Crescent', near(inRegion, 0.01), { kind: 'street', source: 'motis' });
  const city = place('osm:relation/1', 'Riverton', farAway, { kind: 'city', source: 'world', area: 'North Province' });
  const found = await search.searchPlaces('Riverton', inRegion, [street, city], 5);
  assert.deepEqual(found.map(({ name }) => name), ['Riverton', 'Riverton Crescent']);
});

test('a campus’s car parks come after its other places, unless the search asks for parking', async () => {
  const lot = place('lot', 'Riverton College Lot 32', near(inRegion, 0.01), { kind: 'parking' });
  const arch = place('arch', 'Riverton College Arch', near(inRegion, 0.02), { kind: 'artwork' });
  const college = place('college', 'Riverton College', near(inRegion, 0.03), { kind: 'college' });
  const ids = async (query: string) => (await search.searchPlaces(query, inRegion, [lot, arch, college], 5)).map(({ id }) => id);
  assert.deepEqual(await ids('Riverton College'), ['college', 'arch', 'lot']);
  assert.deepEqual(await ids('Riverton Coll'), ['college', 'arch', 'lot']);
  assert.equal((await ids('Riverton College parking'))[0], 'lot');
});

test('a search for a station finds it first, also by what the city calls its trains', async () => {
  const localTrain = (region.transit as { lightRail?: { network: string } } | undefined)?.lightRail?.network ?? 'LRT';
  const aliases = ['Riverton Station', 'Riverton Tram', 'Riverton LRT', 'Riverton ' + localTrain];
  const station = place('station', 'Riverton', near(inRegion, 0.03), { kind: 'station', aliases });
  const college = place('college', 'Riverton', near(inRegion, 0.01), { kind: 'college', aliases });
  const first = async (query: string) => (await search.searchPlaces(query, inRegion, [college, station], 5))[0].id;
  assert.equal(await first('Riverton'), 'college');
  for (const name of aliases) assert.equal(await first(name), 'station', name);
});

test('the region’s own places rank first when searching from inside it', async () => {
  const local = place('motis:1', 'Main Street', near(inRegion, 0.01), { kind: 'street', source: 'motis' });
  const elsewhere = place('osm:way/2', 'Main Street', farAway, { kind: 'street', source: 'world', area: 'Riverton' });
  assert.deepEqual((await search.searchPlaces('Main Street', inRegion, [elsewhere, local], 5)).map(({ id }) => id),
    ['motis:1', 'osm:way/2']);
  // Seen from far away, the nearer one comes first.
  assert.deepEqual((await search.searchPlaces('Main Street', farAway, [local, elsewhere], 5)).map(({ id }) => id),
    ['osm:way/2', 'motis:1']);
});

test('worldwide answers inside the region are left to the region’s own search', async () => {
  const inside = place('osm:node/3', 'Corner Cafe', near(inRegion, 0.01), { kind: 'cafe', source: 'world' });
  assert.deepEqual(await search.searchPlaces('Corner Cafe', inRegion, [inside], 5), []);
});

test('a station or street is found by its name with its town', async () => {
  const station = place('osm:node/4', 'Harbour Front', farAway, { kind: 'station', source: 'world', area: 'Riverton, North Province' });
  const street = place('osm:way/5', 'Long Street', near(farAway, 0.02), { kind: 'street', source: 'world', area: 'Riverton, North Province' });
  assert.equal((await search.searchPlaces('Harbour Front Station Riverton', inRegion, [street, station], 5))[0]?.id, 'osm:node/4');
  const streets = await search.searchPlaces('Long Street Riverton', inRegion, [station, street], 5);
  assert.equal(streets[0]?.id, 'osm:way/5');
  // Typed in full, a street with its town opens directly.
  assert.equal(search.directMatch('Long Street Riverton', inRegion, streets)?.id, 'osm:way/5');
});

test('a looser worldwide match is kept, after closer matches', async () => {
  const exact = place('osm:node/6', 'Riverton', farAway, { kind: 'city', source: 'world' });
  const loose = place('osm:node/7', 'Rivertown', near(farAway, 1), { kind: 'town', source: 'world' });
  assert.deepEqual((await search.searchPlaces('Riverton', inRegion, [loose, exact], 5)).map(({ id }) => id),
    ['osm:node/6', 'osm:node/7']);
});

const serverResult = (fields: Record<string, unknown>) => ({ areas: [], found_in: 'worldwide', type: 'place', ...fields });

test('a Wayline server result becomes a place with its OpenStreetMap feature, kind and area', () => {
  const [lon, lat] = farAway;
  assert.deepEqual(world.serverResultPlace(serverResult({
    id: 'osm:relation:1852574', name: 'Riverton', kind: 'city', type: 'area', lat, lon, areas: ['North Province', 'Examplestan', 'Earth'],
  }) as never), { id: 'osm:relation/1852574', osm: 'relation/1852574', name: 'Riverton', point: farAway, kind: 'city', source: 'world',
    area: 'North Province, Examplestan' });
  const address = world.serverResultPlace(serverResult({ id: 'osm:node:9', name: '12 Mill Lane', type: 'address', lat, lon, areas: ['Riverton'] }) as never);
  assert.equal(address?.kind, 'address');
  assert.equal(address?.address, '12 Mill Lane');
  // A house number worked out from its neighbours says so, in the list and on its page.
  const estimated = world.serverResultPlace(serverResult({ id: 'estimated:14:1,2', name: '14 Mill Lane', type: 'address', lat, lon, areas: ['Riverton'], estimated: true }) as never);
  assert.equal(estimated?.osm, undefined);
  assert.equal(results.suggestionSubtitle(estimated!), 'Approximate location · Riverton');
  assert.equal(results.suggestionSubtitle(address!), '12 Mill Lane, Riverton');
  assert.equal(world.serverResultPlace(serverResult({ id: 'osm:area:x', name: 'Somewhere', lat, lon }) as never)?.osm, undefined);
  assert.equal(world.serverResultPlace(serverResult({ id: 'osm:node:1', name: ' ', lat, lon }) as never), undefined);
});

test('suggestions from the server\'s own index stay when worldwide matches are merged in', async () => {
  const [lon, lat] = near(inRegion, 0.01);
  const own = world.serverResultPlace(serverResult({ id: 'osm:node:21', name: 'Corner Grocer', kind: 'supermarket', lat, lon, found_in: 'index' }) as never);
  assert.equal(own?.source, undefined);
  const other = world.serverResultPlace(serverResult({ id: 'osm:node:22', name: 'Corner Grocer', kind: 'supermarket', lat: lat + 0.02, lon, found_in: 'index' }) as never);
  const beyond = place('osm:node/23', 'Corner Grocer', farAway, { kind: 'supermarket', source: 'world' });
  assert.deepEqual((await search.searchPlaces('Corner Grocer', inRegion, [own!, other!, beyond], 5)).map(({ id }) => id),
    ['osm:node/21', 'osm:node/22', 'osm:node/23']);
});

test('worldwide search asks the Wayline server first, and the older geocoder only when the server has no search', async () => {
  const [lon, lat] = farAway;
  const asked: string[] = [];
  try {
    globalThis.fetch = async (input) => {
      const url = new URL(String(input));
      asked.push(url.pathname);
      if (url.pathname.endsWith('/api/wayline/v1/search')) {
        return Response.json({ results: [serverResult({ id: 'osm:node:5', name: 'Harbour Cafe Riverton', kind: 'cafe', lat, lon })], attribution: [] });
      }
      return new Response('', { status: 404 });
    };
    const found = await world.worldSearch('Harbour Cafe Riverton', farAway);
    assert.deepEqual(found.map((place) => place.osm), ['node/5']);
    assert.deepEqual(asked, ['/api/wayline/v1/search']);

    asked.length = 0;
    globalThis.fetch = async (input) => {
      const url = new URL(String(input));
      asked.push(url.pathname);
      if (url.pathname.endsWith('/api/geocode')) {
        return Response.json({ features: [feature({ osm_type: 'N', osm_id: 6, osm_key: 'amenity', osm_value: 'cafe', name: 'Quay Cafe Riverton' }, farAway)] });
      }
      return new Response('', { status: 404 });
    };
    const fallback = await world.worldSearch('Quay Cafe Riverton', farAway);
    assert.deepEqual(fallback.map((place) => place.osm), ['node/6']);
    assert.deepEqual(asked, ['/api/wayline/v1/search', '/api/geocode']);
  } finally {
    globalThis.fetch = async () => new Response('', { status: 404 });
  }
});

test('typing suggestions come from the Wayline suggestion endpoint and keep server places', async () => {
  const [lon, lat] = inRegion;
  const asked: string[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    asked.push(url.pathname);
    assert.equal(url.searchParams.get('q'), 'Rivert');
    // Near enough for this site's server to list what is closest to the view.
    assert.equal(url.searchParams.get('lat'), lat.toFixed(2));
    assert.equal(url.searchParams.get('lon'), lon.toFixed(2));
    assert.equal(url.searchParams.get('limit'), '5');
    return Response.json({ results: [serverResult({
      id: 'osm:node:5', name: 'Riverton', kind: 'city', type: 'place', lat, lon, areas: ['North Province'],
    })], attribution: [] });
  };
  try {
    const found = await world.worldSuggestions('Rivert', inRegion);
    assert.deepEqual(found?.map(({ id, name }) => [id, name]), [['osm:node/5', 'Riverton']]);
    assert.deepEqual(asked, ['/api/wayline/v1/search/suggest']);
  } finally {
    globalThis.fetch = async () => new Response('', { status: 404 });
  }
});

test('typing suggestions fall back when the Wayline suggestion endpoint is unavailable', async () => {
  globalThis.fetch = async () => new Response('', { status: 404 });
  try {
    assert.equal(await world.worldSuggestions('Rivert', inRegion), undefined);
  } finally {
    globalThis.fetch = async () => new Response('', { status: 404 });
  }
});

test('an address typed street first finds the place there, as one typed number first does', async () => {
  const bakery = place('osm:node/31', 'Corner Bakery', near(inRegion, 0.01), { kind: 'bakery', houseNumber: '12', street: 'Harbourstrasse' });
  const florist = place('osm:node/32', 'Rose Florist', near(inRegion, 0.011), { kind: 'florist', houseNumber: '14', street: 'Harbourstrasse' });
  for (const typed of ['Harbourstrasse 12', '12 Harbourstrasse']) {
    assert.deepEqual((await search.searchPlaces(typed, inRegion, [florist, bakery], 5)).map(({ id }) => id), ['osm:node/31'], typed);
  }
  assert.equal(search.typedHouseNumber('harbourstrasse 12b'), '12b');
  assert.equal(search.typedHouseNumber('12 34'), undefined);
});

test('an answer that names an area carries it with the places', async () => {
  const fetching = globalThis.fetch;
  globalThis.fetch = async () => Response.json({
    source: { server: 'maps.example.org', name: 'Example' }, attribution: [],
    results: [{ id: 'osm:node:5', type: 'place', name: 'FedEx Office', kind: 'post_office', lat: -10, lon: 30,
      areas: ['New Harbour'], found_in: 'worldwide' }],
    area: { name: 'New Harbour', what: 'fedex', lat: -10, lon: 30, bbox: [29.9, -10.1, 30.1, -9.9] },
  });
  try {
    const places = await world.worldSearch('fedex new harbour', farAway);
    const area = world.searchedArea(places);
    assert.deepEqual(area, { name: 'New Harbour', what: 'fedex', point: [30, -10],
      bounds: [[29.9, -10.1], [30.1, -9.9]], places });
    assert.equal(world.searchedArea([...places]), undefined);
  } finally {
    globalThis.fetch = fetching;
  }
});

test('a place found by a courier it handles stays in the results, after one that is called that', async () => {
  const at = (id: string, name: string, point: Point, extra: Partial<Place> = {}): Place =>
    ({ id, name, point, kind: 'post_office', ...extra });
  const partner = at('osm:node/11', 'Corner Mail Shop', near(inRegion, 0.001), { couriers: [{ name: 'FedEx' }, { name: 'DHL' }], area: 'Riverton' });
  const own = at('osm:node/12', 'FedEx Office', near(inRegion, 0.0015));
  const distant = at('osm:node/13', 'FedEx Depot', near(inRegion, 0.05));
  const ids = async (query: string) => (await search.searchPlaces(query, inRegion, [partner, own, distant], 5)).map(({ id }) => id);
  assert.deepEqual(await ids('fedex'), ['osm:node/12', 'osm:node/11', 'osm:node/13']);
  assert.deepEqual(await ids('dhl'), ['osm:node/11']);
  assert.deepEqual(await ids('fedex riverton'), ['osm:node/11']);
  assert.deepEqual(await ids('riverton'), []);
});

test('a result found by a courier says what the place does for it', () => {
  const at = (name: string, couriers: Place['couriers']): Place =>
    ({ id: 'osm:node/21', name, point: inRegion, kind: 'convenience', couriers });
  const shop = (services: { drop_off?: boolean; pickup?: boolean }) => at('Corner Market', [{ name: 'FedEx', ...services }]);
  assert.equal(search.courierNote('fedex', shop({ drop_off: true })), 'FedEx drop-off');
  assert.equal(search.courierNote('fedex', shop({ pickup: true })), 'FedEx pickup');
  assert.equal(search.courierNote('fedex riverton', shop({ drop_off: true, pickup: true })), 'FedEx drop-off and pickup');
  assert.equal(search.courierNote('Fed', shop({})), 'FedEx partner');
  assert.equal(search.courierNote('dhl', at('Corner Market', [{ name: 'FedEx' }, { name: 'DHL', pickup: true }])), 'DHL pickup');
  assert.equal(search.courierNote('corner market', shop({ drop_off: true })), undefined, 'not a search for a courier');
  assert.equal(search.courierNote('fedex', at('FedEx Office', [{ name: 'FedEx', drop_off: true }])), undefined, 'found by its name');
});
