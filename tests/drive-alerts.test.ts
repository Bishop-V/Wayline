import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { createTrip, encodePolyline } from '../src/navigation-core.ts';
import type { LonLat, OsrmMaxSpeed, OsrmRoute, OsrmStep } from '../src/navigation-core.ts';

let server: ViteDevServer;
let core: typeof import('../src/drive-alerts');
let settings: typeof import('../src/drive-alert-settings');
before(async () => {
  server = await createServer({ configFile: false, appType: 'custom', logLevel: 'error', server: { middlewareMode: true, hmr: false, watch: null } });
  core = await server.ssrLoadModule('/src/drive-alerts.ts') as typeof core;
  settings = await server.ssrLoadModule('/src/drive-alert-settings.ts') as typeof settings;
});
after(() => server.close());

const metre = 1 / 111_195;
type Turn = { type: string; modifier?: string };
/** A road north along one line, as steps of stretches: metres and the limit there, or `none` or nothing where unmapped. */
type Leg = [turn: Turn, ...stretches: [metres: number, limit?: number | 'none' | OsrmMaxSpeed][]];
const depart: Turn = { type: 'depart' };
const left: Turn = { type: 'turn', modifier: 'left' };
const ramp: Turn = { type: 'off ramp', modifier: 'slight right' };

function road(legs: Leg[], { from = 0, unit = 'km/h' } = {}) {
  let north = from;
  const maxspeed: OsrmMaxSpeed[] = [];
  const steps = legs.map(([turn, ...stretches]): OsrmStep => {
    const start = north;
    const points: LonLat[] = [[10, north * metre]];
    for (const [metres, limit] of stretches) {
      north += metres;
      points.push([10, north * metre]);
      maxspeed.push(limit === undefined ? { unknown: true } : limit === 'none' ? { none: true }
        : typeof limit === 'number' ? { speed: limit, unit } : limit);
    }
    return {
      geometry: encodePolyline(points), maneuver: { ...turn, location: points[0] }, speedLimitUnit: unit,
      distance: north - start, duration: (north - start) / 14,
    };
  });
  const end: LonLat = [10, north * metre];
  steps.push({ geometry: encodePolyline([end, end]), maneuver: { type: 'arrive', location: end }, distance: 0, duration: 0 });
  const route: OsrmRoute = { distance: north, duration: north / 14, legs: [{ steps, distance: north, duration: 0, annotation: { maxspeed } }] };
  return createTrip(route);
}
const kmh = (speed: number) => speed / 3.6;

/** Drives a trip second by second and lists what is said: how far before, and the words. */
function driven(trip: ReturnType<typeof road>, speed: (along: number) => number | undefined, alerts = new core.DriveAlerts(), until = trip.length) {
  alerts.start(trip);
  const said: string[] = [];
  for (let along = 0; along < until; along += speed(along) ?? 14) {
    const now = alerts.at(along, speed(along));
    for (const alert of now?.say ?? []) said.push(core.alertWords(alert) + ' at ' + Math.round(alert.at) + ' from ' + Math.round((alert.at - along) / 10) * 10);
  }
  return said;
}

const wordsOnly = (said: string[]) => said.map((line) => line.split(' from ')[0]);

test('a lower limit is said once, early enough to slow down gently', () => {
  const trip = road([[depart, [2000, 100], [1000, 60]]]);
  const said = driven(trip, () => kmh(100));
  assert.equal(said.length, 1);
  assert.match(said[0], /^Speed limit 60 ahead at 2000 from (31|32|33)0$/);
  assert.match(driven(road([[depart, [2000, 50], [1000, 30]]]), () => kmh(50))[0], /^Speed limit 30 ahead at 2000 from 1[12]0$/);
});

test('the alert stays, with the distance, until the lower limit starts', () => {
  const alerts = new core.DriveAlerts();
  alerts.start(road([[depart, [1000, 80], [1000, 50]]]));
  assert.equal(alerts.at(500, kmh(80)), undefined);
  assert.equal(alerts.at(800, kmh(80))?.say.length, 1);
  // Already slower than the new limit: still there, and not said again.
  const now = alerts.at(950, kmh(45))!;
  assert.deepEqual([now.say.length, Math.round(now.metres)], [0, 50]);
  assert.equal(alerts.at(1001, kmh(50)), undefined);
});

test('nothing is said for a higher limit, the same one, or to someone already slow enough', () => {
  assert.deepEqual(driven(road([[depart, [1000, 50], [1000, 80], [200], [1000, 80]]]), () => kmh(80)), []);
  assert.deepEqual(driven(road([[depart, [1000, 80], [1000, 50]]]), () => kmh(48)), []);
  // Speeding up later still gets it.
  assert.equal(driven(road([[depart, [1000, 80], [1000, 50]]]), (along) => kmh(along < 900 ? 48 : 70)).length, 1);
});

test('a limit that drops twice in a short stretch', () => {
  // Too short to say: one alert, for the limit to slow down to.
  assert.deepEqual(wordsOnly(driven(road([[depart, [2000, 80], [90, 60], [1000, 50]]]), () => kmh(80))), ['Speed limit 50 ahead at 2000']);
  assert.deepEqual(wordsOnly(driven(road([[depart, [2000, 100], [90, 80], [90, 60], [1000, 40]]]), () => kmh(90))), ['Speed limit 40 ahead at 2000']);
  // Long enough: one after the other, the second as soon as the first is reached.
  const said = driven(road([[depart, [2000, 80], [200, 60], [1000, 40]]]), (along) => kmh(along < 2000 ? 80 : 60));
  assert.deepEqual(wordsOnly(said), ['Speed limit 60 ahead at 2000', 'Speed limit 40 ahead at 2200']);
  // Down, up and down again is two.
  assert.equal(driven(road([[depart, [2000, 80], [90, 60], [500, 80], [500, 60]]]), () => kmh(80)).length, 2);
});

test('a gap nobody has mapped does not hide a lower limit after it, nor make one up', () => {
  assert.deepEqual(wordsOnly(driven(road([[depart, [1000, 80], [300], [1000, 50]]]), () => kmh(80))), ['Speed limit 50 ahead at 1300']);
  assert.deepEqual(driven(road([[depart, [1000, 50], [300], [1000, 50]]]), () => kmh(58)), []);
  // Nothing is known before it: only for someone faster than it.
  const unknown = road([[depart, [1000], [1000, 50]]]);
  assert.equal(driven(unknown, () => kmh(70)).length, 1);
  assert.deepEqual(driven(unknown, () => kmh(50)), []);
  assert.deepEqual(driven(unknown, () => undefined), []);
});

test('a road without a limit counts as higher than any', () => {
  assert.deepEqual(wordsOnly(driven(road([[depart, [3000, 'none'], [1000, 120]]]), () => kmh(150))), ['Speed limit 120 ahead at 3000']);
  assert.deepEqual(driven(road([[depart, [1000, 120], [3000, 'none']]]), () => kmh(150)), []);
});

test('a turn is not an alert: everyone slows down for it, and the sign comes after', () => {
  assert.deepEqual(driven(road([[depart, [1000, 60]], [left, [500, 30]]]), () => kmh(50)), []);
  // A drop further along the new road is said once the turn is made, not before it.
  const said = driven(road([[depart, [1000, 60]], [left, [150, 60], [500, 30]]]), () => kmh(50));
  assert.match(said[0], /^Speed limit 30 ahead at 1150 from (120|130|140|150)$/);
  // Off a motorway there is no turn, so its ramp gives one.
  assert.deepEqual(wordsOnly(driven(road([[depart, [2000, 100]], [ramp, [500, 60]]]), () => kmh(100))), ['Speed limit 60 ahead at 2000']);
});

test('without a speed from the device, the road’s usual pace sets when', () => {
  const [said] = driven(road([[depart, [2000, 80], [1000, 50]]]), () => undefined);
  assert.match(said, /^Speed limit 50 ahead at 2000 from [89]0$/);
});

test('a new route does not say it again, but a later one does', () => {
  const alerts = new core.DriveAlerts();
  // Told 250 m before, then the route is planned again from 150 m before.
  assert.equal(driven(road([[depart, [2000, 80], [1000, 50]]]), () => kmh(80), alerts, 1850).length, 1);
  const again = road([[depart, [150, 80], [1000, 50]]], { from: 1850 });
  assert.deepEqual(driven(again, () => kmh(80), alerts, 100), []);
  assert.equal(alerts.at(120, kmh(80))?.say.length, 0, 'it still shows');
  // The same place on a much longer way there is news again.
  alerts.start(road([[depart, [1850, 80], [1000, 50]]], { from: 150 }));
  assert.equal(alerts.at(1700, kmh(80))?.say.length, 1);
  // Nor does one lower limit count for another.
  alerts.start(road([[depart, [100, 80], [1000, 60]]], { from: 1900 }));
  assert.equal(alerts.at(10, kmh(80))?.say.length, 1);
});

test('limits keep the unit of the country, and two units for one speed are the same limit', () => {
  const miles = road([[depart, [2000, 60], [1000, 35]]], { unit: 'mph' });
  assert.deepEqual(wordsOnly(driven(miles, () => kmh(97))), ['Speed limit 35 ahead at 2000']);
  assert.deepEqual(driven(road([[depart, [1000, 100], [1000, { speed: 62, unit: 'mph' }]]]), () => kmh(110)), []);
});

test('alerts can be switched off, and a kind this version does not know is ignored', () => {
  assert.deepEqual(driven(road([[depart, [2000, 80], [1000, 50]]]), () => kmh(80), new core.DriveAlerts(new Set(['limit']))), []);
  assert.deepEqual([...settings.parseAlertsOff(['limit', 'moose'])], ['limit']);
  for (const bad of [null, 'limit', { limit: true }]) assert.equal(settings.parseAlertsOff(bad).size, 0);
});
