import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import region from '../config/region.json' with { type: 'json' };
import { browserPage } from './helpers/browser-page.ts';

// The departure board on the page of a stop or station, in several cities.
const page = browserPage();
let transit: typeof import('../src/transit.ts');
let routePresentation: typeof import('../src/route-presentation.ts');
let departureBoard: typeof import('../src/departure-board.ts');

const vancouver: [number, number] = [-123.1207, 49.2827];
const seattle: [number, number] = [-122.3321, 47.6062];
const london: [number, number] = [-0.1276, 51.5072];
const calgary: [number, number] = [-114.0719, 51.0447];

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

before(async () => {
  transit = await page.load('/src/transit.ts');
  routePresentation = await page.load('/src/route-presentation.ts');
  departureBoard = await page.load('/src/departure-board.ts');
});

test('regional light rail uses its configured name and network', async () => {
  page.routes.push([boardPath, boardOf([])]);
  const station = {
    id: 'light-rail-station', name: 'Central Station', point: calgary, kind: 'station',
    network: region.transit.lightRail.network, stopIds: ['calgary_station', 'calgary_platform'],
  };
  await transit.departures(station);
  // The station's own stop ids: every kind that serves them, so buses at a light rail station show too.
  assert.deepEqual(new URL(page.requests[0].url).searchParams.getAll('stop'), ['calgary_station', 'calgary_platform']);
  assert.equal(new URL(page.requests[0].url).searchParams.get('kind'), null);
  // Found by position, a stop keeps to its own kind so neighbouring stops don't join its board.
  await transit.departures({ id: 'light-rail-stop', name: 'Platform', point: calgary, kind: 'tram_stop' });
  assert.equal(new URL(page.requests[1].url).searchParams.get('kind'), 'light-rail');
  await transit.departures({ id: 'bus-stop', name: 'Bus stop', point: calgary, kind: 'bus_stop' });
  assert.equal(new URL(page.requests[2].url).searchParams.get('kind'), 'bus');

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

test('a station page in any city groups its lines by kind, with tabs and platforms from the feed', async () => {
  const rail = departure('rail', 'R1', 6, {
    colors: { background: '#ffd700', text: '#000000' }, platform: { label: 'Platform 4', changed_from: 'Platform 3' },
  });
  const [bus24, bus7] = [departure('bus', '24', 4), departure('bus', '7', 9)];
  const ferry = departure('ferry', 'River bus', 12);
  page.routes.push([boardPath, boardOf([bus24, rail, bus7, ferry], [['rail', [rail]], ['bus', [bus7, bus24]], ['ferry', [ferry]]])]);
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
  page.routes.push([boardPath, boardOf([departure('bus', '3', 2, { trip_id: 'trip-3' }), departure('bus', '7', 4, { trip_id: null })])]);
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
  page.routes.push([boardPath, () => answer()]);
  const time = (iso: string) => Object.assign(document.createElement('time'), { dateTime: iso });
  const board = departureBoard.stationDepartures(
    { id: 'stop', name: 'Main St', point: seattle, kind: 'station', stopIds: ['us_main'] }, time, () => () => {}, () => {});
  document.body.append(board.summary, board.panel);
  await board.showBoard();
  board.panel.querySelector<HTMLButtonElement>('[data-kind="bus"]')!.click();
  const lines = () => [...board.panel.querySelectorAll('.departure-row .transit-route-badge')].map((badge) => badge.textContent);
  assert.deepEqual(lines(), ['3', '7']);
  board.panel.querySelectorAll<HTMLButtonElement>('.departure-choose')[1].focus();

  const asked = page.requests.length;
  now = start + 2.5 * minute;
  answer = boardOf([at('rail', 'R1', 9), at('bus', '7', 4), at('bus', '9', 6)]);
  await tick!();
  assert.deepEqual(lines(), ['7', '9']);
  assert.equal(page.requests.length, asked + 1);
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
    page.routes = [[boardPath, boardOf([])]];
    page.requests = [];
    await transit.departures({ id: kind, name: 'Harbour', point: seattle, kind });
    assert.match(page.requests.at(-1)!.url, new RegExp('kind=' + wanted));
  }
  assert.equal(departureBoard.hasDepartures({ kind: 'cafe' }), false);
});

test('a station with one kind of service gets no tabs', async () => {
  page.routes.push([boardPath, boardOf([departure('bus', '3', 2, { real_time: true })])]);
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
    page.routes = [];
    page.requests = [];
    const empty = boardOf([]);
    page.routes.push([boardPath, async () => Response.json({ ...await empty().json() as object, ...answer })]);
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
  const query = new URL(page.requests.find(({ url }) => url.includes('/transit/departures'))!.url).searchParams;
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
  page.routes.push([boardPath, boardOf([...buses, train], [['rail', [train]], ['bus', buses.slice(0, 2)]])]);
  const time = (start: string) => Object.assign(document.createElement('time'), { dateTime: start });
  const board = departureBoard.stationDepartures(
    { id: 'square', name: 'Harbour Square', point: vancouver, kind: 'bus_station', stopIds: ['ca_square'] }, time, () => () => {});
  document.body.append(board.summary, board.panel);
  await board.showBoard();

  const query = new URL(page.requests.find(({ url }) => url.includes('/transit/departures'))!.url).searchParams;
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
