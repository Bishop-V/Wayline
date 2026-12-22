import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { timeLimit } from '../src/time-limit.ts';

let server: ViteDevServer;
let world: typeof import('../src/world-search.ts');
const realFetch = globalThis.fetch;
before(async () => {
  const win = new Window({ url: 'http://127.0.0.1:5173/' });
  for (const key of ['window', 'document', 'location', 'localStorage']) {
    Object.defineProperty(globalThis, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  server = await createServer({ root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error', server: { middlewareMode: true } });
  world = await server.ssrLoadModule('/src/world-search.ts') as typeof world;
});
after(async () => {
  globalThis.fetch = realFetch;
  await server?.close();
});

/** A server that never answers, until the request is called off. */
const silent = (async (_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
  init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
})) as typeof fetch;

test('a time limit ends a request that never answers, and the caller can still call it off sooner', async () => {
  await assert.rejects(silent('https://example.org/', { signal: timeLimit(30) }), { name: 'TimeoutError' });
  const caller = new AbortController();
  const request = silent('https://example.org/', { signal: timeLimit(60_000, caller.signal) });
  caller.abort();
  await assert.rejects(request, { name: 'AbortError' });
});

test('a search suggestion that never answers gives up, as a failed one does', async () => {
  globalThis.fetch = silent;
  const started = Date.now();
  assert.equal(await world.worldSuggestions('Riverton', [0, 0]), undefined);
  assert.ok(Date.now() - started < 12_000);
});
