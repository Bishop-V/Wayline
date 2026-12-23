import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

// After a saved edit, this site's server reads the place again and the open page shows it.
let server: ViteDevServer;
let refresh: typeof import('../src/place-refresh.ts');
before(async () => {
  const win = new Window({ url: 'http://localhost/wayline/' });
  for (const key of ['window', 'document', 'location', 'localStorage', 'sessionStorage', 'BroadcastChannel']) {
    Object.defineProperty(globalThis, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true, hmr: false },
  });
  refresh = await server.ssrLoadModule('/src/place-refresh.ts') as typeof refresh;
});
after(() => server?.close());

function answering(status: number) {
  const asked: string[] = [];
  const send = (async (input: string | URL | Request, init: RequestInit = {}) => {
    asked.push(`${init.method ?? 'GET'} ${new URL(String(input)).pathname.split('/api/wayline/v1')[1]} ${init.cache}`);
    return Response.json(status === 200 ? { id: 'osm:way:20' } : { type: 'x', title: 'Not found', status }, { status });
  }) as typeof fetch;
  return { asked, send };
}

test('an edit is read again by the server, and replaces the page the browser kept', async () => {
  const shown: string[] = [];
  refresh.onPlaceRefreshed((feature) => shown.push(feature));
  const { asked, send } = answering(200);
  assert.equal(await refresh.refreshPlace('way/20', { show: true, fetch: send }), true);
  assert.deepEqual(asked, ['POST /places/osm%3Away%3A20/refresh no-store', 'GET /places/osm%3Away%3A20 reload']);
  assert.deepEqual(shown, ['way/20']);
  await refresh.refreshPlace('way/20', { fetch: send });
  assert.deepEqual(shown, ['way/20'], 'only shown again when asked for');
});

test('a site that can’t refresh the place says so and shows nothing new', async () => {
  const shown: string[] = [];
  refresh.onPlaceRefreshed((feature) => shown.push(feature));
  const { asked, send } = answering(404);
  assert.equal(await refresh.refreshPlace('node/7', { show: true, fetch: send }), false);
  assert.equal(asked.length, 1);
  assert.deepEqual(shown, []);
});
