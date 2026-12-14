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
});

test('costingOptions sends avoid options only for CAR and leaves WALK and BIKE unchanged', () => {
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

test('valhallaRoutes includes auto avoid costing_options in the request payload in any city', async () => {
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
  assert.match(capturedRequests[0].url, /\/api\/valhalla\/route$/);
  assert.equal(capturedRequests[0].body.costing, 'auto');
  assert.deepEqual(capturedRequests[0].body.costing_options, {
    auto: {
      use_tolls: 0,
      use_highways: 0,
    },
  });
});

test('index.html has driving Avoid checkboxes for tolls, highways and ferries', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const parsed = new win.DOMParser().parseFromString(html, 'text/html');
  const avoidGroup = parsed.getElementById('route-drive-avoid');
  assert.ok(avoidGroup);
  assert.equal(avoidGroup.hasAttribute('hidden'), true);
  assert.ok(parsed.getElementById('route-options')?.contains(avoidGroup));
  const values = [...avoidGroup.querySelectorAll('input[name="drive-avoid"]')]
    .map((input) => input.getAttribute('value'));
  assert.deepEqual(values, ['tolls', 'highways', 'ferries']);
});
