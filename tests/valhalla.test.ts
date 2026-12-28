import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let win: Window;
let valhalla: typeof import('../src/valhalla.ts');
let originalFetch: typeof globalThis.fetch;
let capturedRequests: { url: string; body: Record<string, unknown> }[] = [];

let respond: ((url: string, body: Record<string, unknown>) => Response) | undefined;

before(async () => {
  win = new Window({ url: 'http://127.0.0.1:5173/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'location', 'localStorage']) {
    Object.defineProperty(globals, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  originalFetch = globalThis.fetch;
  globalThis.fetch = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof input === 'object' && input && 'url' in input ? input.url : String(input);
    const body = typeof init.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {};
    capturedRequests.push({ url, body });
    if (respond) return respond(url, body);
    return Response.json({
      code: 'Ok',
      routes: [{ distance: 12_500, duration: 900, legs: [] }],
    });
  };
  server = await createServer({
    root: new URL('..', import.meta.url).pathname,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true },
  });
  valhalla = await server.ssrLoadModule('/src/valhalla.ts') as typeof valhalla;
});

after(async () => {
  globalThis.fetch = originalFetch;
  await server?.close();
  await win?.happyDOM.close();
});

beforeEach(() => {
  capturedRequests = [];
  respond = undefined;
});

test('costingOptions sends each way of travelling only what it can avoid', () => {
  assert.deepEqual(valhalla.costingOptions('CAR', { transitServices: [], preference: 'recommended' }), {});
  assert.deepEqual(valhalla.costingOptions('CAR', {
    transitServices: [],
    preference: 'recommended',
    avoid: ['tolls', 'highways', 'ferries'],
  }), {
    use_tolls: 0,
    use_highways: 0,
    use_ferry: 0,
  });
  assert.deepEqual(valhalla.costingOptions('WALK', {
    transitServices: [],
    preference: 'recommended',
    avoid: ['tolls', 'highways', 'ferries'],
  }), {});
  assert.deepEqual(valhalla.costingOptions('BIKE', {
    transitServices: [],
    preference: 'climbing',
    avoid: ['tolls', 'highways', 'ferries'],
  }), {
    bicycle_type: 'hybrid',
    use_hills: 0.1,
  });
});

test('valhallaRoutes asks the Wayline API first with avoid options in any city', async () => {
  // Vancouver to Burnaby coordinates (outside the default prepared region).
  await valhalla.valhallaRoutes({
    points: [[-123.1207, 49.2827], [-122.9805, 49.2488]],
    mode: 'CAR',
    options: {
      transitServices: [],
      preference: 'recommended',
      avoid: ['highways', 'tolls'],
    },
  });
  assert.equal(capturedRequests.length, 1);
  assert.match(capturedRequests[0].url, /\/api\/wayline\/v1\/routes\/navigation$/);
  assert.equal(capturedRequests[0].body.mode, 'drive');
  assert.deepEqual(capturedRequests[0].body.stops, [[-123.1207, 49.2827], [-122.9805, 49.2488]]);
  assert.deepEqual(capturedRequests[0].body.avoid, ['highways', 'tolls']);
  assert.ok(capturedRequests[0].body.units);
  assert.ok(capturedRequests[0].body.language);
});

test('a route keeps what it was to avoid and still has', async () => {
  respond = () => Response.json({ code: 'Ok', routes: [{ distance: 500, duration: 400, legs: [], avoid_unmet: ['stairs', 'later'] }] });
  const options = { transitServices: [], preference: 'recommended' as const, avoid: ['stairs', 'tolls'] as const };
  const [route] = await valhalla.valhallaRoutes({ points: [[2.34, 48.88], [2.35, 48.89]], mode: 'WALK', options });
  assert.deepEqual(capturedRequests[0].body.avoid, ['stairs']);
  assert.deepEqual(valhalla.routeToJourney(route, [], 'WALK', { kind: 'now' }, options).avoidUnmet, ['stairs']);
});

test('valhallaRoutes falls back to /api/valhalla/route when the routing module is absent', async () => {
  respond = (url) => {
    if (url.endsWith('/api/wayline/v1/routes/navigation')) {
      return Response.json(
        { type: '/api/wayline/v1/problems/module-disabled', title: 'Off', status: 404 },
        { status: 404 },
      );
    }
    return Response.json({
      code: 'Ok',
      routes: [{ distance: 12_500, duration: 900, legs: [] }],
    });
  };
  await valhalla.valhallaRoutes({
    points: [[-123.1207, 49.2827], [-122.9805, 49.2488]],
    mode: 'CAR',
    options: {
      transitServices: [],
      preference: 'recommended',
      avoid: ['highways', 'tolls'],
    },
  });
  assert.equal(capturedRequests.length, 2);
  assert.match(capturedRequests[0].url, /\/api\/wayline\/v1\/routes\/navigation$/);
  assert.match(capturedRequests[1].url, /\/api\/valhalla\/route$/);
  assert.equal(capturedRequests[1].body.costing, 'auto');
  assert.deepEqual(capturedRequests[1].body.costing_options, {
    auto: {
      use_tolls: 0,
      use_highways: 0,
    },
  });
});

test('valhallaRoutes surfaces outside-coverage and no-route without calling /api/valhalla/route', async () => {
  respond = () => Response.json(
    {
      type: '/api/wayline/v1/problems/outside-coverage',
      title: 'Outside coverage',
      status: 422,
      detail: 'The start is outside the area this server routes in.',
    },
    { status: 422 },
  );
  await assert.rejects(
    valhalla.valhallaRoutes({
      points: [[0, 0], [0.01, 0.01]],
      mode: 'WALK',
    }),
    /outside the area/i,
  );
  assert.equal(capturedRequests.length, 1);

  capturedRequests = [];
  respond = () => Response.json(
    { type: '/api/wayline/v1/problems/no-route', title: 'No route', status: 422 },
    { status: 422 },
  );
  await assert.rejects(
    valhalla.valhallaRoutes({
      points: [[-9.14, 38.72], [-9.13, 38.73]],
      mode: 'WALK',
    }),
    /No route found between these points\./,
  );
  assert.equal(capturedRequests.length, 1);
});

test('index.html has Avoid checkboxes for each way of travelling', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const parsed = new win.DOMParser().parseFromString(html, 'text/html');
  const avoidGroup = parsed.getElementById('route-avoid');
  assert.ok(avoidGroup);
  assert.equal(avoidGroup.hasAttribute('hidden'), true);
  assert.ok(parsed.getElementById('route-options')?.contains(avoidGroup));
  const values = [...avoidGroup.querySelectorAll('input[name="avoid"]')]
    .map((input) => [input.closest('label')?.getAttribute('data-avoid-mode'), input.getAttribute('value')]);
  assert.deepEqual(values, [['CAR', 'tolls'], ['CAR', 'highways'], ['CAR', 'ferries'], ['CAR', 'unpaved'], ['BIKE', 'busy-roads'], ['WALK', 'stairs']]);
});
