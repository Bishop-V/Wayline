import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import region from '../config/region.json' with { type: 'json' };
import { browserPage } from './helpers/browser-page.ts';

// Wayline has to work the same in every city, not only inside the prepared region (Calgary for now).
const page = browserPage();
let places: typeof import('../src/places.ts');
let contribute: typeof import('../src/contribute.ts');
let hours: typeof import('../src/place-hours.ts');
let time: typeof import('../src/region-time.ts');
let presentation: typeof import('../src/place-presentation.ts');
let details: typeof import('../src/map-details.ts');
let tripCoverage: typeof import('../src/trip-coverage.ts');
let routing: typeof import('../src/routing.ts');

const vancouver: [number, number] = [-123.1207, 49.2827];
const seattle: [number, number] = [-122.3321, 47.6062];
const london: [number, number] = [-0.1276, 51.5072];
const calgary: [number, number] = [-114.0719, 51.0447];
// Protomaps tile ids keep the OpenStreetMap type above bit 44: 1 for nodes, 2 for ways.
const tileNode = (id: number) => 2 ** 44 + id;
const tileWay = (id: number) => 2 * 2 ** 44 + id;

const osmNode = (id: number, tags: Record<string, string>) => new Response(
  `<osm><node id="${id}" version="3" visible="true" timestamp="2026-10-02T12:00:00Z" lat="49.28" lon="-123.12">`
  + Object.entries(tags).map(([k, v]) => `<tag k="${k}" v="${v}"/>`).join('') + '</node></osm>',
  { headers: { 'Content-Type': 'application/xml' } });

before(async () => {
  places = await page.load('/src/places.ts');
  contribute = await page.load('/src/contribute.ts');
  hours = await page.load('/src/place-hours.ts');
  time = await page.load('/src/region-time.ts');
  presentation = await page.load('/src/place-presentation.ts');
  details = await page.load('/src/map-details.ts');
  tripCoverage = await page.load('/src/trip-coverage.ts');
  routing = await page.load('/src/routing.ts');
});

test('places picked from the map in any city link to their OpenStreetMap feature', () => {
  const cafe = { id: 'pois:' + tileNode(123), name: 'Harbour Café', point: vancouver, kind: 'cafe', source: 'map' as const };
  const market = { id: 'pois:' + tileWay(456), name: 'Pike Place Market', point: seattle, kind: 'marketplace', source: 'map' as const };
  const pub = { id: 'pois:' + tileNode(789), name: 'The Lamb', point: london, kind: 'pub', source: 'map' as const };
  assert.equal(places.osmFeature(cafe), 'node/123');
  assert.equal(places.osmFeature(market), 'way/456');
  assert.equal(places.osmFeature(pub), 'node/789');
  // A tile id without a type, and a dropped pin, stay unlinked.
  assert.equal(places.osmFeature({ ...cafe, id: 'pois:42' }), undefined);
  assert.equal(places.osmFeature(places.pin(vancouver)), undefined);
});

test('a Vancouver café gets "Suggest an edit", like a Calgary one', () => {
  for (const point of [vancouver, seattle, london, calgary]) {
    const panel = document.createElement('div');
    contribute.renderPlaceContribution(panel, { id: 'pois:' + tileNode(123), name: 'Harbour Café', point, kind: 'cafe', source: 'map' });
    assert.ok(panel.querySelector('.place-suggest-edit'), 'Suggest an edit at ' + point.join(','));
  }
});

test('outside the prepared catalog, a place page reads its details from OpenStreetMap', async () => {
  page.routes.push([/GET .*\/api\/0\.6\/node\/123$/, () => osmNode(123, {
    amenity: 'cafe', name: 'Harbour Café', opening_hours: 'Mo-Su 07:00-18:00', phone: '+1 604 555 0100',
    'addr:housenumber': '200', 'addr:street': 'Burrard Street', 'addr:city': 'Vancouver', 'addr:province': 'BC',
    wheelchair: 'yes', check_date: '2026-05-01',
  })]);
  const place = { id: 'pois:' + tileNode(123), name: 'Harbour Café', point: vancouver, kind: 'cafe', source: 'map' as const };
  const record = await places.placeDetails(place);
  assert.equal(record.osm, 'node/123');
  assert.equal(record.openingHours, 'Mo-Su 07:00-18:00');
  assert.equal(record.phone, '+1 604 555 0100');
  assert.equal(record.address, '200 Burrard Street, Vancouver, BC');
  assert.equal(record.wheelchair, 'yes');
  assert.equal(record.checkDate, '2026-05-01');
  assert.equal(record.lastEdited, '2026-10-02');
  assert.equal(record.id, place.id);
  assert.ok(page.requests.some(({ url }) => url.endsWith('/api/0.6/node/123')));
  // The quick search path doesn't reach OpenStreetMap.
  page.requests = [];
  await places.placeDetails({ ...place, id: 'pois:' + tileNode(124) }, false);
  assert.ok(!page.requests.some(({ url }) => url.includes('/api/0.6/')));
});

test('a place kept on this device drops details the map no longer has, and keeps its copy when nothing answers', async () => {
  const kept = { id: 'pois:' + tileNode(125), name: 'Harbour Café', point: vancouver, kind: 'cafe', source: 'map' as const,
    address: '200 Burrard Street, Vancouver, BC', description: 'an old remark', phone: '+1 604 555 0100' };
  assert.deepEqual(await places.savedPlaceDetails(kept), kept);
  page.routes.push([/GET .*\/api\/0\.6\/node\/125$/, () => osmNode(125, { amenity: 'cafe', name: 'Harbour Café', phone: '+1 604 555 0199' })]);
  const record = await places.savedPlaceDetails(kept);
  assert.equal(record.description, undefined);
  assert.equal(record.phone, '+1 604 555 0199');
  assert.equal(record.address, kept.address);
  assert.equal(record.id, kept.id);
});

test('opening hours use the place\'s own clock, in any city', async () => {
  assert.equal(time.timeZoneAt(calgary), 'America/Edmonton');
  await time.loadTimeZones();
  assert.equal(time.timeZoneAt(vancouver), 'America/Vancouver');
  assert.equal(time.timeZoneAt(seattle), 'America/Los_Angeles');
  assert.equal(time.timeZoneAt(london), 'Europe/London');
  assert.equal(time.timeZoneAt([151.2093, -33.8688]), 'Australia/Sydney');
  // 16:30 UTC on a Wednesday is 09:30 in Vancouver: a 10:00 opening is still ahead there.
  const now = new Date('2026-07-15T16:30:00Z');
  const vancouverHours = hours.placeHours('Mo-Su 10:00-18:00', now, true, 'America/Vancouver');
  assert.equal(vancouverHours?.open, false);
  assert.equal(vancouverHours?.transition, 'Opens 10:00');
  assert.equal(hours.placeHours('Mo-Su 10:00-18:00', now, true, null), undefined);
  assert.equal(hours.openingStatusAt(now, 'Europe/London')('Mo-Su 10:00-18:00'), true);
});

test('the week is listed from today, with Google-style times and closed days', () => {
  // A Friday morning in Vancouver, like the cemetery on Google Maps: 8:30 a.m.–4 p.m. on weekdays.
  const friday = new Date('2026-12-11T17:00:00Z');
  const week = hours.placeHours('Mo-Fr 08:30-16:00; Sa,Su off', friday, false, time.timeZoneAt(vancouver));
  assert.ok(week);
  assert.deepEqual(week.schedule.map(({ day, hours }) => day + ' ' + hours), [
    'Friday 8:30 a.m.–4 p.m.', 'Saturday Closed', 'Sunday Closed', 'Monday 8:30 a.m.–4 p.m.',
    'Tuesday 8:30 a.m.–4 p.m.', 'Wednesday 8:30 a.m.–4 p.m.', 'Thursday 8:30 a.m.–4 p.m.',
  ]);
  assert.equal(week.schedule[0].current, true);
  assert.equal(week.open, true);
  assert.equal(week.transition, 'Closes 4 p.m.');
});

test('places closed for now say so in place of their hours', () => {
  const zone = 'America/Vancouver';
  // A Thursday afternoon in Vancouver.
  const now = new Date('2026-12-17T22:00:00Z');
  for (const value of ['off', 'closed', ' Closed ']) {
    const status = hours.placeHours(value, now, false, zone);
    assert.equal(status?.temporarilyClosed, true, value);
    assert.equal(status?.open, false);
    assert.deepEqual(status?.schedule, []);
    // Closed for now holds in any clock, so it's said without the place's time zone too.
    assert.equal(hours.placeHours(value, now, false, null)?.temporarilyClosed, true);
  }
  const renovation = 'Mo-Fr 08:00-18:00; 2026 Dec 01-2027 Jan 15 off';
  const closed = hours.placeHours(renovation, now, false, zone);
  assert.equal(closed?.temporarilyClosed, true);
  assert.equal(closed?.transition, '');
  assert.equal(closed?.schedule[0].hours, '8 a.m.–6 p.m.');
  for (const value of ['Mo-Fr 08:00-18:00; 2026 Dec 15-Jan 15 off', 'Mo-Fr 08:00-18:00; 2026 Dec off',
    'Mo-Fr 08:00-18:00; 2026 Dec 10-20: closed', 'Mo-Fr 08:00-18:00; 2026 Nov-2027 Feb off']) {
    assert.equal(hours.placeHours(value, now, false, zone)?.temporarilyClosed, true, value);
  }
  assert.equal(hours.openingStatusAt(now, zone)(renovation), false);
  // Once the closure is over, or before it starts, the weekly hours are used as before.
  const reopened = hours.placeHours('Mo-Fr 08:00-18:00; 2026 Jan 05-2026 Feb 01 off', now, false, zone);
  assert.equal(reopened?.temporarilyClosed, false);
  assert.equal(reopened?.open, true);
  assert.equal(hours.openingStatusAt(now, zone)('Mo-Fr 08:00-18:00; 2027 Mar 01-31 off'), true);
  // A single closed day is closed today, not closed for now.
  const holiday = hours.placeHours('Mo-Fr 08:00-18:00; 2026 Dec 17 off', now, false, zone);
  assert.equal(holiday?.temporarilyClosed, false);
  assert.equal(holiday?.open, false);
  assert.equal(holiday?.transition, 'Opens 8 a.m. tomorrow');
  assert.equal(holiday?.schedule[0].hours, 'Closed');
  // The closed day also ends last night's hours at midnight.
  const lateHoliday = hours.placeHours('Mo-Su 18:00-02:00; 2026 Dec 17 off', new Date('2026-12-17T09:00:00Z'), false, zone);
  assert.equal(lateHoliday?.open, false);
  assert.equal(hours.openingStatusAt(new Date('2026-12-17T09:00:00Z'), zone)('Mo-Su 18:00-02:00; 2026 Dec 17 off'), false);
  // Without the place's time zone, a dated closure counts only if it covers today everywhere.
  assert.equal(hours.placeHours(renovation, now, false, null)?.temporarilyClosed, true);
  assert.equal(hours.placeHours('Mo-Fr 08:00-18:00; 2026 Dec 01-17 off', now, false, null), undefined);
  // Special hours for today aren't read yet, so the raw value is shown instead.
  assert.equal(hours.placeHours('Mo-Fr 08:00-18:00; 2026 Dec 17 10:00-14:00', now, false, zone), undefined);
  // Ordinary hours are unchanged.
  assert.equal(hours.placeHours('Mo-Fr 08:00-18:00', now, false, zone)?.temporarilyClosed, false);
});

test('a city outside the region isn\'t labelled with the region\'s province', () => {
  const city = (point: [number, number], name: string) => ({ id: 'places:' + tileNode(1), name, point, kind: 'city' });
  assert.equal(presentation.localitySubtitle(city(vancouver, 'Vancouver')), '');
  assert.equal(presentation.localitySubtitle(city(seattle, 'Seattle')), '');
  assert.equal(presentation.localitySubtitle(city(calgary, 'Calgary')), 'Alberta');
});

test('traffic lights and parking load from the grid cells around the view, in any city', async () => {
  const signal = (point: [number, number]) => ({ type: 'Feature', properties: { detail: 'traffic_signals' }, geometry: { type: 'Point', coordinates: point } });
  const cell = ([lon, lat]: [number, number]) => Math.floor(lon / 0.25) + '_' + Math.floor(lat / 0.25);
  page.routes.push([/map-details\/cells\.json$/, () => Response.json({ size: 0.25, cells: [cell(seattle), cell(vancouver)] })]);
  page.routes.push([new RegExp('map-details/' + cell(seattle) + '\\.json$'), () => Response.json({ type: 'FeatureCollection', features: [signal(seattle)] })]);
  page.routes.push([new RegExp('map-details/' + cell(vancouver) + '\\.json$'), () => Response.json({ type: 'FeatureCollection', features: [signal(vancouver)] })]);
  const around = ([lon, lat]: [number, number]) => [lon - 0.01, lat - 0.01, lon + 0.01, lat + 0.01] as const;
  const inSeattle = await details.mapDetailsAround(around(seattle));
  assert.deepEqual(inSeattle.features.map(({ geometry }) => (geometry as { coordinates: number[] }).coordinates), [seattle]);
  const inVancouver = await details.mapDetailsAround(around(vancouver));
  assert.deepEqual(inVancouver.features.map(({ geometry }) => (geometry as { coordinates: number[] }).coordinates), [vancouver]);
  assert.notEqual(inSeattle.key, inVancouver.key);
  // Zoomed out over a continent, nothing loads.
  assert.deepEqual((await details.mapDetailsAround([-130, 30, -60, 60])).features, []);
});

test('transit outside the region’s own feeds never sends people back to the region', () => {
  const inside = region.coverage.find((area) => area.services.includes('transit'))!;
  const [west, south, east, north] = inside.bounds;
  const middle: [number, number] = [(west + east) / 2, (south + north) / 2];
  assert.equal(tripCoverage.coverageProblem([middle, middle], 'TRANSIT'), undefined);
  for (const [from, to] of [[vancouver, vancouver], [seattle, seattle], [london, london], [vancouver, middle]]) {
    const problem = tripCoverage.coverageProblem([from, to], 'TRANSIT');
    assert.ok(problem, 'transit from ' + from.join(','));
    for (const area of region.coverage) assert.doesNotMatch(problem.message, new RegExp(area.name), 'names ' + area.name);
  }
  // A server without a street router still says where its own street routes reach.
  assert.match(tripCoverage.coverageProblem([vancouver, seattle], 'CAR')!.message, new RegExp(inside.name));
  assert.equal(tripCoverage.coverageProblem([middle, middle], 'WALK'), undefined);
});

test('a street route Valhalla can’t make in any city keeps Valhalla’s reason', async () => {
  page.routes.push([/GET .*\/api\/valhalla\/status$/, () => Response.json({ version: '3.9.3' })]);
  page.routes.push([/POST .*\/api\/valhalla\/route$/, () => Response.json({ error_code: 442, error: 'No path could be found' }, { status: 400 })]);
  page.routes.push([/GET .*\/api\/v6\/plan/, () => Response.json({ error: 'outside the street graph' }, { status: 500 })]);
  const stops = [places.pin(vancouver), places.pin(seattle)];
  const warn = console.warn;
  console.warn = () => {};
  try {
    await assert.rejects(routing.planRoute(stops, 'CAR', { kind: 'now' }, new AbortController().signal),
      { message: 'No route found between these points.' });
  } finally {
    console.warn = warn;
  }
  assert.ok(page.requests.some((request) => request.method === 'POST' && request.url.endsWith('/api/valhalla/route')));
});
