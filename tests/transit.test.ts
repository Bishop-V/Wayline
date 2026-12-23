import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { RouteOptions } from '../src/motis.ts';
import type { Trip, TripStop } from '../src/server-api.ts';

let server: ViteDevServer;
let routing: typeof import('../src/routing.ts');
let motis: typeof import('../src/motis.ts');
let requests: { url: string; body: Record<string, unknown> }[] = [];
let answer: () => Response;
const realFetch = globalThis.fetch;

before(async () => {
  Object.defineProperty(globalThis, 'document', { value: { baseURI: 'http://127.0.0.1:5173/' }, configurable: true });
  globalThis.fetch = async (input, init) => {
    requests.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) });
    return answer();
  };
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  routing = await server.ssrLoadModule('/src/routing.ts') as typeof routing;
  motis = await server.ssrLoadModule('/src/motis.ts') as typeof motis;
});

after(async () => {
  globalThis.fetch = realFetch;
  await server?.close();
});
beforeEach(() => { requests = []; });

const denver = { id: 'a', name: 'Union Station', point: [-104.9995, 39.7525] as [number, number], kind: 'station' };
const chicago = { id: 'b', name: 'Millennium Park', point: [-87.6226, 41.8826] as [number, number], kind: 'park' };
const stop = (name: string, extra: Partial<TripStop> = {}): TripStop => ({ name, location: [-104.9995, 39.7525], cancelled: false, ...extra });
const leg = (mode: string, from: TripStop, to: TripStop): Trip['legs'][number] => ({
  mode, from, to, duration_s: 600, start_time: '2026-12-10T15:00:00Z', end_time: '2026-12-10T15:10:00Z',
  // (38.5, -120.2), (40.7, -120.95) with precision 6.
  shape: '_izlhA~rlgdF_{geC~ywl@', real_time: false, cancelled: false,
});
const trip: Trip = {
  duration_s: 64_800, start_time: '2026-12-10T15:00:00Z', end_time: '2026-12-11T09:00:00Z', transfers: 0,
  start_time_zone: 'America/Denver', end_time_zone: 'America/Chicago',
  legs: [
    leg('WALK', stop('START'), stop('Platform 1', { time_zone: 'America/Denver' })),
    { ...leg('LONG_DISTANCE', stop('Platform 1', { time_zone: 'America/Denver', stop_code: '12' }), stop('Chicago', { time_zone: 'America/Chicago' })),
      route_short_name: 'CZ' },
    { ...leg('WALK', stop('Chicago', { time_zone: 'America/Chicago' }), stop('END')),
      steps: [{ direction: 'slightly-left', street_name: 'West Jackson Boulevard', distance_m: 250 }] },
  ],
};
const options: RouteOptions = { transitServices: ['TRAM', 'REGIONAL_RAIL,SUBURBAN'], preference: 'transfers' };
const plan = (places = [denver, chicago], chosen: RouteOptions | undefined = options) =>
  routing.planRoute(places, 'TRANSIT', { kind: 'arrive', time: '2026-12-11T09:00:00Z' }, new AbortController().signal, chosen);

test('transit trips come from the Wayline server, with each end in its own time zone', async () => {
  answer = () => Response.json({ source: { server: 'x.example', name: 'X' }, answered_by: 'transitous', providers: [], trips: [trip] });
  const [journey] = await plan();
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /\/api\/wayline\/v1\/trips$/);
  assert.deepEqual(requests[0].body, {
    from: denver.point, to: chicago.point, timing: { kind: 'arrive', time: '2026-12-11T09:00:00Z' },
    modes: ['TRAM', 'REGIONAL_RAIL', 'SUBURBAN'], preference: 'transfers',
  });
  assert.equal(journey.source, 'transitous');
  assert.equal(journey.duration, 64_800);
  assert.equal(journey.legs[0].from.timeZone, 'America/Denver');
  assert.equal(journey.legs.at(-1)!.to.timeZone, 'America/Chicago');
  assert.equal(journey.legs[1].routeShortName, 'CZ');
  assert.equal(journey.legs[1].from.stopCode, '12');
  assert.deepEqual(journey.legs[2].steps, [{ relativeDirection: 'SLIGHTLY_LEFT', streetName: 'West Jackson Boulevard', distance: 250 }]);
  assert.deepEqual(motis.decodeLine(journey.legs[1].legGeometry), [[-120.2, 38.5], [-120.95, 40.7]]);
});

test('a preference for streets asks for ordinary trips', async () => {
  answer = () => Response.json({ source: { server: 'x.example', name: 'X' }, answered_by: 'local', providers: [], trips: [trip] });
  const [journey] = await plan(undefined, { transitServices: [], preference: 'shortest' });
  assert.equal(requests[0].body.preference, 'recommended');
  assert.deepEqual(requests[0].body.modes, []);
  assert.equal(journey.source, undefined);
});

test('a server limit is explained, and other failures say transit is unavailable', async () => {
  const problem = (slug: string, status: number, detail: string) => () =>
    Response.json({ type: '/api/wayline/v1/problems/' + slug, title: 'Problem', status, detail }, { status });
  answer = problem('rate-limited', 429, 'Transitous trip planning has reached its daily limit on this server.');
  await assert.rejects(plan(), /daily limit/);
  answer = problem('not-found', 404, 'No such route');
  await assert.rejects(plan(), /Transit directions are unavailable right now/);
  answer = () => new Response('<html>', { status: 502 });
  await assert.rejects(plan(), /Transit directions are unavailable right now/);
});

test('transit plans one destination', async () => {
  await assert.rejects(plan([denver, chicago, denver]), /Choose walking, biking, or driving/);
  assert.equal(requests.length, 0);
});
