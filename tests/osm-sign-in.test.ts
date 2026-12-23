import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let win: Window;
let osm: typeof import('../src/osm-api.ts');
let originalFetch: typeof globalThis.fetch;
let accountsAnswer: { status: number; body: unknown } | undefined;

before(async () => {
  win = new Window({ url: 'https://wayline.test/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'location', 'localStorage', 'sessionStorage', 'BroadcastChannel']) {
    globals[key] = (win as unknown as Record<string, unknown>)[key];
  }
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const address = String(input instanceof Request ? input.url : input);
    if (address.endsWith('/api/account/osm') && accountsAnswer) {
      return new Response(JSON.stringify(accountsAnswer.body), {
        status: accountsAnswer.status, headers: { 'Content-Type': 'application/json', 'X-Wayline-Accounts': '1' },
      });
    }
    if (address.endsWith('/oauth2/token')) return Response.json({ access_token: 'token' });
    if (address.endsWith('/api/0.6/user/details.json')) return Response.json({ user: { id: 7, display_name: 'Mapper' } });
    return new Response('', { status: 404 });
  }) as typeof fetch;
  server = await createServer({
    root: new URL('..', import.meta.url).pathname,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true },
  });
  osm = await server.ssrLoadModule('/src/osm-api.ts') as typeof osm;
});

after(async () => {
  globalThis.fetch = originalFetch;
  await server?.close();
  await win?.happyDOM.close();
});

beforeEach(() => win.localStorage.clear());

function pending(extra: Record<string, unknown>) {
  win.localStorage.setItem('wayline-osm-login', JSON.stringify({
    state: 's', verifier: 'v', returnTo: 'https://wayline.test/', popup: true, server: osm.osmApi, expires: Date.now() + 60_000, ...extra,
  }));
}
const back = () => new URL('https://wayline.test/osm-login.html?code=c&state=s');

test('a sign-in for a Wayline account says so when the server can only sign in for editing', async (t) => {
  if (!osm.loginAvailable) return t.skip('OpenStreetMap sign-in is off in this build');
  accountsAnswer = { status: 400, body: { error: 'Wayline accounts use the main OpenStreetMap server.', fallback: true } };
  pending({ account: true });
  const result = await osm.completeSignIn(back());
  assert.equal(result.ok, true);
  assert.equal('note' in result && result.note, osm.editingOnlyNote);
  assert.equal(osm.signedInUser()?.name, 'Mapper');
});

test('a sign-in to edit stays quiet when the server signs in for editing only', async (t) => {
  if (!osm.loginAvailable) return t.skip('OpenStreetMap sign-in is off in this build');
  accountsAnswer = { status: 400, body: { error: 'Wayline accounts use the main OpenStreetMap server.', fallback: true } };
  pending({});
  const result = await osm.completeSignIn(back());
  assert.equal(result.ok, true);
  assert.equal('note' in result ? result.note : undefined, undefined);
});
