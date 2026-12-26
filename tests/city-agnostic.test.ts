import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import region from '../config/region.json' with { type: 'json' };

// Wayline has to work the same in every city, not only inside the prepared region (Calgary for now).
// These load the browser modules through Vite with a happy-dom window, and answer every request with a
// fake server: nothing is sent to openstreetmap.org.
type Request = { method: string; url: string };
let server: ViteDevServer;
let win: Window;
let requests: Request[] = [];
let routes: [RegExp, () => Response][] = [];
let places: typeof import('../src/places.ts');
let contribute: typeof import('../src/contribute.ts');
let hours: typeof import('../src/place-hours.ts');
let time: typeof import('../src/region-time.ts');
let presentation: typeof import('../src/place-presentation.ts');
let details: typeof import('../src/map-details.ts');
let transit: typeof import('../src/transit.ts');
let routePresentation: typeof import('../src/route-presentation.ts');
let departureBoard: typeof import('../src/departure-board.ts');
let tripCoverage: typeof import('../src/trip-coverage.ts');
let routing: typeof import('../src/routing.ts');

const vancouver: [number, number] = [-123.1207, 49.2827];
const seattle: [number, number] = [-122.3321, 47.6062];
const london: [number, number] = [-0.1276, 51.5072];
const calgary: [number, number] = [-114.0719, 51.0447];
// Protomaps tile ids keep the OpenStreetMap type above bit 44: 1 for nodes, 2 for ways.
const tileNode = (id: number) => 2 ** 44 + id;
const tileWay = (id: number) => 2 * 2 ** 44 + id;

function install(target: Record<string, unknown>) {
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'location', 'localStorage', 'sessionStorage', 'DOMParser', 'XMLSerializer',
    'HTMLElement', 'HTMLDialogElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MessageEvent', 'StorageEvent', 'BroadcastChannel',
    'getComputedStyle', 'requestAnimationFrame']) {
    if (target[key] !== undefined) Object.defineProperty(globals, key, { value: target[key], configurable: true, writable: true });
  }
}

// A departure board as the Wayline server answers it.
type Row = import('../src/server-api.ts').Departure;
type Board = import('../src/server-api.ts').DepartureBoard;
const departure = (kind: Row['kind'], line: string, minutes: number, extra: Partial<Row> = {}): Row => ({
  kind, mode: 'BUS', route_short_name: line, line_name: line, route_id: 'route-' + line, headsign: 'Towards ' + line,
  real_time: false, agency_name: 'Any Operator', trip_id: 'trip-' + line + '-' + minutes, stop_name: 'Station',
  departure: new Date(Date.now() + minutes * 60_000).toISOString(), ...extra,
});
const boardOf = (departures: Row[], groups: [Row['kind'], Row[]][] = []) => () => Response.json({
  source: { server: 'maps.example.org', name: 'Example' }, providers: [], stop_ids: [], departures,
  has_real_time: departures.some((row) => row.real_time),
  line_groups: groups.map(([kind, rows]) => ({
    kind, label: '', tab_label: '', icon: '',
    lines: rows.map((row) => ({ key: row.line_name, name: row.line_name, colors: row.colors })),
  })),
} satisfies Board);
const boardPath = /GET .*\/api\/wayline\/v1\/transit\/departures/;

const osmNode = (id: number, tags: Record<string, string>) => new Response(
  `<osm><node id="${id}" version="3" visible="true" timestamp="2026-10-02T12:00:00Z" lat="49.28" lon="-123.12">`
  + Object.entries(tags).map(([k, v]) => `<tag k="${k}" v="${v}"/>`).join('') + '</node></osm>',
  { headers: { 'Content-Type': 'application/xml' } });

before(async () => {
  win = new Window({ url: 'http://127.0.0.1:5173/' });
  install(win as unknown as Record<string, unknown>);
  (globalThis as Record<string, unknown>).fetch = async (input: string | URL, init: RequestInit = {}) => {
    const request = { method: init.method ?? 'GET', url: String(input) };
    requests.push(request);
    const route = routes.find(([pattern]) => pattern.test(request.method + ' ' + request.url));
    return route ? route[1]() : new Response('not found', { status: 404 });
  };
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  places = await server.ssrLoadModule('/src/places.ts') as typeof places;
  contribute = await server.ssrLoadModule('/src/contribute.ts') as typeof contribute;
  hours = await server.ssrLoadModule('/src/place-hours.ts') as typeof hours;
  time = await server.ssrLoadModule('/src/region-time.ts') as typeof time;
  presentation = await server.ssrLoadModule('/src/place-presentation.ts') as typeof presentation;
  details = await server.ssrLoadModule('/src/map-details.ts') as typeof details;
  transit = await server.ssrLoadModule('/src/transit.ts') as typeof transit;
  routePresentation = await server.ssrLoadModule('/src/route-presentation.ts') as typeof routePresentation;
  departureBoard = await server.ssrLoadModule('/src/departure-board.ts') as typeof departureBoard;
  tripCoverage = await server.ssrLoadModule('/src/trip-coverage.ts') as typeof tripCoverage;
  routing = await server.ssrLoadModule('/src/routing.ts') as typeof routing;
});
after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});
beforeEach(() => {
  requests = [];
  routes = [];
  document.body.replaceChildren();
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
  routes.push([/GET .*\/api\/0\.6\/node\/123$/, () => osmNode(123, {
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
  assert.ok(requests.some(({ url }) => url.endsWith('/api/0.6/node/123')));
  // The quick search path doesn't reach OpenStreetMap.
  requests = [];
  await places.placeDetails({ ...place, id: 'pois:' + tileNode(124) }, false);
  assert.ok(!requests.some(({ url }) => url.includes('/api/0.6/')));
});

test('a place kept on this device drops details the map no longer has, and keeps its copy when nothing answers', async () => {
  const kept = { id: 'pois:' + tileNode(125), name: 'Harbour Café', point: vancouver, kind: 'cafe', source: 'map' as const,
    address: '200 Burrard Street, Vancouver, BC', description: 'an old remark', phone: '+1 604 555 0100' };
  assert.deepEqual(await places.savedPlaceDetails(kept), kept);
  routes.push([/GET .*\/api\/0\.6\/node\/125$/, () => osmNode(125, { amenity: 'cafe', name: 'Harbour Café', phone: '+1 604 555 0199' })]);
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

test('regional light rail uses its configured name and network', async () => {
  routes.push([boardPath, boardOf([])]);
  const station = {
    id: 'light-rail-station', name: 'Central Station', point: calgary, kind: 'station',
    network: region.transit.lightRail.network, stopIds: ['calgary_station', 'calgary_platform'],
  };
  await transit.departures(station);
  // The station's own stop ids: every kind that serves them, so buses at a light rail station show too.
  assert.deepEqual(new URL(requests[0].url).searchParams.getAll('stop'), ['calgary_station', 'calgary_platform']);
  assert.equal(new URL(requests[0].url).searchParams.get('kind'), null);
  // Found by position, a stop keeps to its own kind so neighbouring stops don't join its board.
  await transit.departures({ id: 'light-rail-stop', name: 'Platform', point: calgary, kind: 'tram_stop' });
  assert.equal(new URL(requests[1].url).searchParams.get('kind'), 'light-rail');
  await transit.departures({ id: 'bus-stop', name: 'Bus stop', point: calgary, kind: 'bus_stop' });
  assert.equal(new URL(requests[2].url).searchParams.get('kind'), 'bus');

  const leg = {
    mode: 'TRAM', duration: 300, startTime: '2026-12-14T08:00:00Z', endTime: '2026-12-14T08:05:00Z',
    from: { name: 'Central Station', lat: calgary[1], lon: calgary[0] },
    to: { name: 'City Hall', lat: calgary[1], lon: calgary[0] },
    legGeometry: { points: '', precision: 5, length: 0 },
  };
  const { button } = routePresentation.createJourneyCard({
    duration: 300, startTime: leg.startTime, endTime: leg.endTime, legs: [leg],
  }, {
    currentMode: 'TRANSIT', scheduled: false, number: 1,
    routeTime: () => document.createElement('time'), choose: () => {},
  });
  assert.ok(button.textContent?.includes('Light rail'));
});

test('traffic lights and parking load from the grid cells around the view, in any city', async () => {
  const signal = (point: [number, number]) => ({ type: 'Feature', properties: { detail: 'traffic_signals' }, geometry: { type: 'Point', coordinates: point } });
  const cell = ([lon, lat]: [number, number]) => Math.floor(lon / 0.25) + '_' + Math.floor(lat / 0.25);
  routes.push([/map-details\/cells\.json$/, () => Response.json({ size: 0.25, cells: [cell(seattle), cell(vancouver)] })]);
  routes.push([new RegExp('map-details/' + cell(seattle) + '\\.json$'), () => Response.json({ type: 'FeatureCollection', features: [signal(seattle)] })]);
  routes.push([new RegExp('map-details/' + cell(vancouver) + '\\.json$'), () => Response.json({ type: 'FeatureCollection', features: [signal(vancouver)] })]);
  const around = ([lon, lat]: [number, number]) => [lon - 0.01, lat - 0.01, lon + 0.01, lat + 0.01] as const;
  const inSeattle = await details.mapDetailsAround(around(seattle));
  assert.deepEqual(inSeattle.features.map(({ geometry }) => (geometry as { coordinates: number[] }).coordinates), [seattle]);
  const inVancouver = await details.mapDetailsAround(around(vancouver));
  assert.deepEqual(inVancouver.features.map(({ geometry }) => (geometry as { coordinates: number[] }).coordinates), [vancouver]);
  assert.notEqual(inSeattle.key, inVancouver.key);
  // Zoomed out over a continent, nothing loads.
  assert.deepEqual((await details.mapDetailsAround([-130, 30, -60, 60])).features, []);
});

test('a station page in any city groups its lines by kind, with tabs and platforms from the feed', async () => {
  const rail = departure('rail', 'R1', 6, {
    colors: { background: '#ffd700', text: '#000000' }, platform: { label: 'Platform 4', changed_from: 'Platform 3' },
  });
  const [bus24, bus7] = [departure('bus', '24', 4), departure('bus', '7', 9)];
  const ferry = departure('ferry', 'River bus', 12);
  routes.push([boardPath, boardOf([bus24, rail, bus7, ferry], [['rail', [rail]], ['bus', [bus7, bus24]], ['ferry', [ferry]]])]);
  const station = { id: 'interchange', name: 'Riverside Interchange', point: london, kind: 'station', stopIds: ['uk_interchange'] };
  const time = (start: string, _end?: string, className = '') => {
    const element = document.createElement('time');
    element.className = className;
    element.dateTime = start;
    return element;
  };
  const board = departureBoard.stationDepartures(station, time, () => () => {});
  document.body.append(board.summary, board.panel);
  await board.showBoard();

  const groups = [...board.summary.querySelectorAll('.station-lines > .station-service')];
  assert.deepEqual(groups.map((group) => [group.querySelector('strong')?.textContent,
    [...group.querySelectorAll('.transit-route-badge')].map((chip) => chip.textContent)]), [
    ['Trains', ['R1']],
    ['Buses', ['7', '24']],
    ['Ferries', ['River bus']],
  ]);
  // The chip has the line's own colours, with the text the server says is readable on them.
  const chip = board.summary.querySelector<HTMLElement>('.transit-route-colored')!;
  assert.equal(chip.textContent, 'R1');
  assert.match(chip.style.color, /^(#000000|rgb\(0, 0, 0\)|black)$/);

  const tabs = [...board.panel.querySelectorAll<HTMLButtonElement>('.departure-kinds [role="tab"]')];
  assert.deepEqual(tabs.map((tab) => tab.textContent), ['Train', 'Bus', 'Ferry']);
  assert.equal(tabs[0].getAttribute('aria-selected'), 'true');
  const rows = () => [...board.panel.querySelectorAll('.departure-row')];
  assert.equal(rows().length, 1);
  assert.match(rows()[0].querySelector('.departure-platform')?.textContent ?? '', /^Platform 4/);
  assert.ok(rows()[0].querySelector('.departure-platform-changed'));
  tabs[1].click();
  assert.deepEqual(rows().map((row) => row.querySelector('.departure-destination')?.textContent), ['Towards 24', 'Towards 7']);
  // No platform in the feed: nothing is shown.
  assert.equal(board.panel.querySelector('.departure-platform'), null);
  // Tabs stay below the alerts.
  const order = [...board.panel.children].map((child) => child.className);
  assert.ok(order.indexOf('departure-alerts') < order.indexOf('departure-kinds'));
});

test('a departure with a trip can be picked for its route', async () => {
  routes.push([boardPath, boardOf([departure('bus', '3', 2, { trip_id: 'trip-3' }), departure('bus', '7', 4, { trip_id: null })])]);
  const time = (start: string) => Object.assign(document.createElement('time'), { dateTime: start });
  const picked: unknown[] = [];
  const board = departureBoard.stationDepartures({ id: 'stop', name: 'Main St', point: seattle, kind: 'bus_stop' },
    time, () => () => {}, (choice) => picked.push(choice));
  document.body.append(board.summary, board.panel);
  await board.showBoard();
  const choices = board.panel.querySelectorAll<HTMLButtonElement>('.departure-choose');
  assert.equal(choices.length, 1);
  choices[0].click();
  assert.deepEqual(picked, [{ route: '3', headsign: 'Towards 3', trip: 'trip-3' }]);
});

test('an open board drops what has left and reads the times again, leaving the open tab and the focus alone', async (t) => {
  const start = Date.now();
  let now = start;
  t.mock.method(Date, 'now', () => now);
  let tick: (() => Promise<void>) | undefined;
  t.mock.method(window, 'setInterval', (run: () => Promise<void>) => { tick = run; return 1; });
  const minute = 60_000;
  const at = (kind: string, line: string, minutes: number) => departure(kind, line, 0, {
    trip_id: 'trip-' + line, departure: new Date(start + minutes * minute).toISOString(), scheduled_departure: null,
  });
  let answer = boardOf([at('rail', 'R1', 9), at('bus', '3', 1), at('bus', '7', 4)]);
  routes.push([boardPath, () => answer()]);
  const time = (iso: string) => Object.assign(document.createElement('time'), { dateTime: iso });
  const board = departureBoard.stationDepartures(
    { id: 'stop', name: 'Main St', point: seattle, kind: 'station', stopIds: ['us_main'] }, time, () => () => {}, () => {});
  document.body.append(board.summary, board.panel);
  await board.showBoard();
  board.panel.querySelector<HTMLButtonElement>('[data-kind="bus"]')!.click();
  const lines = () => [...board.panel.querySelectorAll('.departure-row .transit-route-badge')].map((badge) => badge.textContent);
  assert.deepEqual(lines(), ['3', '7']);
  board.panel.querySelectorAll<HTMLButtonElement>('.departure-choose')[1].focus();

  const asked = requests.length;
  now = start + 2.5 * minute;
  answer = boardOf([at('rail', 'R1', 9), at('bus', '7', 4), at('bus', '9', 6)]);
  await tick!();
  assert.deepEqual(lines(), ['7', '9']);
  assert.equal(requests.length, asked + 1);
  assert.equal(document.activeElement?.closest<HTMLElement>('.departure-row')?.dataset.trip, 'trip-7');

  // A read that fails leaves the times that are still to come.
  now = start + 5.5 * minute;
  answer = () => new Response('', { status: 503 });
  await tick!();
  assert.deepEqual(lines(), ['9']);
});

test('bus stations and ferry terminals have a departure board of their own kind', async () => {
  for (const [kind, wanted] of [['bus_station', 'bus'], ['ferry_terminal', 'ferry']]) {
    assert.equal(departureBoard.hasDepartures({ kind }), true);
    routes = [[boardPath, boardOf([])]];
    requests = [];
    await transit.departures({ id: kind, name: 'Harbour', point: seattle, kind });
    assert.match(requests.at(-1)!.url, new RegExp('kind=' + wanted));
  }
  assert.equal(departureBoard.hasDepartures({ kind: 'cafe' }), false);
});

test('a station with one kind of service gets no tabs', async () => {
  routes.push([boardPath, boardOf([departure('bus', '3', 2, { real_time: true })])]);
  const time = (start: string) => Object.assign(document.createElement('time'), { dateTime: start });
  const board = departureBoard.stationDepartures({ id: 'stop', name: 'Main St', point: seattle, kind: 'bus_stop' }, time, () => () => {});
  document.body.append(board.summary, board.panel);
  await board.showBoard();
  assert.equal(board.panel.querySelector<HTMLElement>('.departure-kinds')?.hidden, true);
  assert.equal(board.panel.querySelectorAll('.departure-row').length, 1);
});

test('a board says whether nobody has the times or nothing is coming, and credits Transitous', async () => {
  const time = (start: string) => Object.assign(document.createElement('time'), { dateTime: start });
  const shown = async (answer: object) => {
    routes = [];
    requests = [];
    const empty = boardOf([]);
    routes.push([boardPath, async () => Response.json({ ...await empty().json() as object, ...answer })]);
    const board = departureBoard.stationDepartures(
      { id: 'stop', name: 'Main St', point: seattle, kind: 'bus_stop', stopIds: ['us_main'] }, time, () => () => {});
    document.body.append(board.summary, board.panel);
    await board.showBoard();
    return board.panel;
  };

  const nobody = await shown({ no_timetable: true });
  assert.equal(nobody.querySelector('.departure-status')?.textContent, 'Wayline has no timetable for this stop.');
  assert.equal(nobody.querySelector<HTMLElement>('.journey-attribution')?.hidden, true);
  // The stop's position goes with its id, for a server that has to ask elsewhere.
  const query = new URL(requests.find(({ url }) => url.includes('/transit/departures'))!.url).searchParams;
  assert.deepEqual([query.get('stop'), query.get('lat'), query.get('lon'), query.get('kind')],
    ['us_main', seattle[1].toFixed(6), seattle[0].toFixed(6), null]);

  const elsewhere = await shown({ answered_by: 'transitous' });
  assert.equal(elsewhere.querySelector('.departure-status')?.textContent, 'No upcoming departures for this stop.');
  assert.equal(elsewhere.querySelector<HTMLElement>('.journey-attribution')?.hidden, false);
  assert.match(elsewhere.querySelector('.journey-attribution')?.textContent ?? '', /^Departures from Transitous/);
});

test('a busy stop still shows a rarer kind of service, with its own tab and departures', async () => {
  const buses = Array.from({ length: 40 }, (_, index) => departure('bus', String(index % 2 ? 9 : 14), index * 2 + 1));
  const train = departure('rail', 'X', 95);
  routes.push([boardPath, boardOf([...buses, train], [['rail', [train]], ['bus', buses.slice(0, 2)]])]);
  const time = (start: string) => Object.assign(document.createElement('time'), { dateTime: start });
  const board = departureBoard.stationDepartures(
    { id: 'square', name: 'Harbour Square', point: vancouver, kind: 'bus_station', stopIds: ['ca_square'] }, time, () => () => {});
  document.body.append(board.summary, board.panel);
  await board.showBoard();

  const query = new URL(requests.find(({ url }) => url.includes('/transit/departures'))!.url).searchParams;
  assert.equal(query.get('window'), String(transit.departureWindowSeconds));
  assert.equal(query.get('kind'), null);
  const kinds = [...board.summary.querySelectorAll('.station-lines strong')].map((label) => label.textContent);
  assert.deepEqual(kinds, ['Trains', 'Buses']);
  const tabs = [...board.panel.querySelectorAll<HTMLButtonElement>('.departure-kinds [role="tab"]')];
  assert.deepEqual(tabs.map((tab) => tab.textContent), ['Train', 'Bus']);
  assert.equal(board.panel.querySelectorAll('.departure-row').length, 1);
  tabs[1].click();
  // Each tab keeps its own next departures; the tabs are updated, not rebuilt.
  assert.equal(board.panel.querySelectorAll('.departure-row').length, 24);
  assert.equal(tabs[1].isConnected, true);
  assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
  assert.equal(tabs[0].tabIndex, -1);
  // The panel takes its name from the chosen tab.
  const panelName = () => board.panel.querySelector('[role="tabpanel"]')?.getAttribute('aria-labelledby');
  assert.equal(panelName(), tabs[1].id);
  tabs[0].click();
  assert.equal(panelName(), tabs[0].id);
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
  routes.push([/GET .*\/api\/valhalla\/status$/, () => Response.json({ version: '3.9.3' })]);
  routes.push([/POST .*\/api\/valhalla\/route$/, () => Response.json({ error_code: 442, error: 'No path could be found' }, { status: 400 })]);
  routes.push([/GET .*\/api\/v6\/plan/, () => Response.json({ error: 'outside the street graph' }, { status: 500 })]);
  const stops = [places.pin(vancouver), places.pin(seattle)];
  const warn = console.warn;
  console.warn = () => {};
  try {
    await assert.rejects(routing.planRoute(stops, 'CAR', { kind: 'now' }, new AbortController().signal),
      { message: 'No route found between these points.' });
  } finally {
    console.warn = warn;
  }
  assert.ok(requests.some((request) => request.method === 'POST' && request.url.endsWith('/api/valhalla/route')));
});
