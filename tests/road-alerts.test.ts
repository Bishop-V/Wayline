import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Feature, Geometry } from 'geojson';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { RoadAlert } from '../src/drive-alerts';
import { createTrip, encodePolyline } from '../src/navigation-core.ts';
import type { LonLat, NavTrip, OsrmStep } from '../src/navigation-core.ts';

let server: ViteDevServer;
let core: typeof import('../src/drive-alerts');
let road: typeof import('../src/road-alerts');
before(async () => {
  (globalThis as { document?: unknown }).document ??= { baseURI: 'http://localhost/' };
  server = await createServer({ configFile: false, appType: 'custom', logLevel: 'error', server: { middlewareMode: true, hmr: false, watch: null } });
  core = await server.ssrLoadModule('/src/drive-alerts.ts') as typeof core;
  road = await server.ssrLoadModule('/src/road-alerts.ts') as typeof road;
});
after(() => server.close());

/** A place by metres east and north of a corner in Alberta. */
const at = (east: number, north: number): LonLat => [
  Math.round((-113.5 + east / (111_195 * Math.cos(53.5 * Math.PI / 180))) * 1e6) / 1e6, Math.round((53.5 + north / 111_195) * 1e6) / 1e6];

type Line = [east: number, north: number][];
/** A trip along lines, with a left turn between them. */
function drive(...lines: Line[]): NavTrip {
  const steps = lines.map((line, index): OsrmStep => {
    const points = line.map(([east, north]) => at(east, north));
    const metres = line.slice(1).reduce((sum, [east, north], next) => sum + Math.hypot(east - line[next][0], north - line[next][1]), 0);
    return {
      geometry: encodePolyline(points), distance: metres, duration: metres / 14,
      maneuver: { type: index ? 'turn' : 'depart', modifier: index ? 'left' : undefined, location: points[0] },
    };
  });
  return createTrip({ distance: 0, duration: 0, legs: [{ steps, distance: 0, duration: 0 }] });
}

const point = (alert: string, east: number, north: number): Feature<Geometry, { alert: string }> =>
  ({ type: 'Feature', properties: { alert }, geometry: { type: 'Point', coordinates: at(east, north) } });
const stretch = (alert: string, ...line: Line): Feature<Geometry, { alert: string }> =>
  ({ type: 'Feature', properties: { alert }, geometry: { type: 'LineString', coordinates: line.map(([east, north]) => at(east, north)) } });
const found = (alerts: RoadAlert[]) => alerts.map(({ kind, at: start, end }) => [kind, Math.round(start), Math.round(end)]);

test('what is on the route is found, in either direction', () => {
  const crossing = point('rail_crossing', 0, 500);
  assert.deepEqual(found(road.roadAlertsOn(drive([[0, 0], [0, 500], [0, 900]]), [crossing])), [['crossing', 500, 500]]);
  assert.deepEqual(found(road.roadAlertsOn(drive([[0, 900], [0, 500], [0, 0]]), [crossing])), [['crossing', 400, 400]]);
  assert.deepEqual(road.roadAlertsOn(drive([[0, 0], [0, 500]]), [point('moose', 0, 500)]), [], 'a kind this version does not know');
});

test('a side road, the other side of a divided road and a road under a bridge are left out', () => {
  const north = drive([[0, 0], [0, 400], [0, 800]]);
  assert.deepEqual(road.roadAlertsOn(north, [
    point('speed_bump', 6, 400), // just round the corner of a side road
    point('rail_crossing', 25, 400), // the tracks beside this road cross the side road
    point('speed_bump', -9, 400), // the other carriageway
    point('speed_bump', 0, 200), // on a road under a bridge, where this one has no point of its own
    stretch('school_zone', [0, 400], [300, 400]), // a side road that starts here
    stretch('school_zone', [-200, 400], [0, 400], [200, 400]), // a cross street
    stretch('school_zone', [-9, 0], [-9, 800]),
  ]), []);
});

test('a stretch of road counts from where the route enters it', () => {
  const zone = stretch('school_zone', [0, 300], [0, 600]);
  const route: Line = [[0, 0], [0, 300], [0, 450], [0, 600], [0, 900]];
  const joined = (trip: NavTrip) => found(core.joinAlerts(road.roadAlertsOn(trip, [zone])));
  assert.deepEqual(joined(drive(route)), [['school', 300, 600]]);
  assert.deepEqual(joined(drive([...route].reverse())), [['school', 300, 600]]);
  // Turning into it half way.
  assert.deepEqual(joined(drive([[200, 450], [0, 450]], [[0, 450], [0, 600], [0, 900]])), [['school', 200, 350]]);
});

test('each track of a crossing, the bumps along a street and the pieces of a zone are one alert', () => {
  const trip = drive([[0, 0], [0, 500], [0, 512], [0, 1000], [0, 1100], [0, 1200], [0, 2000], [0, 2100], [0, 2300], [0, 3000]]);
  const alerts = core.joinAlerts(road.roadAlertsOn(trip, [
    point('rail_crossing', 0, 512), point('rail_crossing', 0, 500),
    point('speed_bump', 0, 1000), point('speed_bump', 0, 1200), point('speed_bump', 0, 1100), point('speed_bump', 0, 2000),
    stretch('school_zone', [0, 2000], [0, 2100]), stretch('school_zone', [0, 2100], [0, 2300]),
  ]));
  assert.deepEqual(alerts.map((alert) => core.alertWords(alert) + ' ' + Math.round(alert.at)), [
    'Railway crossing ahead 500', 'Speed bumps ahead 1000', 'Speed bump ahead 2000', 'School zone ahead 2000']);
});

/** What is said on a drive at a steady speed, and how far before. */
function said(alerts: InstanceType<typeof core.DriveAlerts>, from: number, to: number, speed: number) {
  const words: string[] = [];
  for (let along = from; along < to; along += speed) {
    const now = alerts.at(along, speed);
    for (const alert of now?.say ?? []) words.push(core.alertWords(alert) + ' ' + Math.round((alert.at - along) / 50) * 50);
  }
  return words;
}

test('an alert comes early enough to stop, slow down or look out, and once', () => {
  const trip = drive([[0, 0], [0, 2000], [0, 3000]]);
  const crossing = road.roadAlertsOn(trip, [point('rail_crossing', 0, 2000)]);
  const at100 = new core.DriveAlerts();
  at100.start(trip);
  at100.add(crossing);
  assert.deepEqual(said(at100, 0, 3000, 100 / 3.6), ['Railway crossing ahead 400']);
  const at50 = new core.DriveAlerts();
  at50.start(trip);
  at50.add(crossing);
  assert.deepEqual(said(at50, 0, 3000, 50 / 3.6), ['Railway crossing ahead 150']);
  // Slow drivers get it too: there is still a train to look for.
  const crawling = new core.DriveAlerts();
  crawling.start(trip);
  crawling.add(crossing);
  assert.deepEqual(said(crawling, 0, 3000, 2), ['Railway crossing ahead 50']);
});

test('two things at one place are both said, and the nearest shows', () => {
  const trip = drive([[0, 0], [0, 1000], [0, 1040], [0, 2000]]);
  const alerts = new core.DriveAlerts();
  alerts.start(trip);
  alerts.add(road.roadAlertsOn(trip, [point('rail_crossing', 0, 1040), point('speed_bump', 0, 1000)]));
  assert.deepEqual(said(alerts, 0, 900, 14).map((words) => words.replace(/ \d+$/, '')).sort(), ['Railway crossing ahead', 'Speed bump ahead']);
  assert.equal(alerts.at(990, 14)?.alert.kind, 'bump');
  assert.equal(alerts.at(1010, 14)?.alert.kind, 'crossing');
  assert.equal(alerts.at(1041, 14), undefined);
});

test('a kind that is switched off is never given', () => {
  const trip = drive([[0, 0], [0, 500], [0, 600], [0, 900]]);
  const alerts = new core.DriveAlerts(new Set(['bump']));
  alerts.start(trip);
  alerts.add(road.roadAlertsOn(trip, [point('speed_bump', 0, 500), point('rail_crossing', 0, 600)]));
  assert.deepEqual(said(alerts, 0, 900, 14), ['Railway crossing ahead 150']);
});

const settled = () => new Promise((resolve) => { setTimeout(resolve, 0); });

test('the road ahead is looked up in parts, each once, as far as the drive has got', async () => {
  const trip = drive([[0, 0], [0, 3900], [0, 4100], [0, 9000], [0, 20_000]]);
  const asked: number[][] = [];
  const alerts = new core.DriveAlerts();
  alerts.start(trip);
  const follow = road.followRoadAlerts(alerts, async (bounds) => {
    asked.push([...bounds]);
    // One zone over the edge between two parts, and a bump far ahead.
    return { key: 'a', features: [stretch('school_zone', [0, 3900], [0, 4100]), point('speed_bump', 0, 9000)] };
  });
  follow.start(trip);
  follow.near(100);
  await settled();
  assert.equal(asked.length, 2, 'the first part and the next, not the whole trip');
  assert.deepEqual(said(alerts, 0, 8000, 14), ['School zone ahead 100']);
  follow.near(8500);
  await settled();
  assert.deepEqual(said(alerts, 8500, 9500, 14), ['Speed bump ahead 150']);
});

test('a new route forgets what was still loading for the old one, and repeats nothing', async () => {
  const features = [point('rail_crossing', 0, 1000)];
  const old = drive([[0, 0], [0, 1000], [0, 2000]]);
  const alerts = new core.DriveAlerts();
  let hold = true;
  const waiting: (() => void)[] = [];
  const follow = road.followRoadAlerts(alerts, async () => {
    if (hold) await new Promise<void>((resolve) => { waiting.push(resolve); });
    return { key: 'a', features };
  });
  alerts.start(old);
  follow.start(old);
  hold = false;
  // Another road, with nothing on it: the old answer comes late.
  const other = drive([[500, 0], [500, 1000]]);
  alerts.start(other);
  follow.start(other);
  waiting.forEach((resolve) => resolve());
  await settled();
  assert.deepEqual(said(alerts, 0, 1000, 14), []);

  alerts.start(old);
  follow.start(old);
  await settled();
  assert.equal(said(alerts, 0, 900, 14).length, 1);
  const again = drive([[0, 900], [0, 1000], [0, 2000]]);
  alerts.start(again);
  follow.start(again);
  await settled();
  assert.deepEqual(said(alerts, 0, 90, 14), [], 'told just before the new route');
  assert.equal(alerts.at(50, 14)?.alert.kind, 'crossing', 'and still showing');
});

test('a lookup that fails is tried again later, not on every location', async (context) => {
  context.mock.timers.enable({ apis: ['Date'] });
  const trip = drive([[0, 0], [0, 1000]]);
  let asked = 0;
  const alerts = new core.DriveAlerts();
  alerts.start(trip);
  const follow = road.followRoadAlerts(alerts, async () => { asked++; return { key: 'regional', features: [] }; });
  follow.start(trip);
  await settled();
  follow.near(10);
  await settled();
  assert.equal(asked, 1);
  context.mock.timers.tick(31_000);
  follow.near(20);
  assert.equal(asked, 2);
});

test('nothing is looked up when only speed limits are switched on', async () => {
  const trip = drive([[0, 0], [0, 1000]]);
  let asked = 0;
  const alerts = new core.DriveAlerts(new Set(['crossing', 'bump', 'school']));
  alerts.start(trip);
  road.followRoadAlerts(alerts, async () => { asked++; return { key: 'a', features: [] }; }).start(trip);
  await settled();
  assert.equal(asked, 0);
});
