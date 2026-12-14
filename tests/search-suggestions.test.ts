import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let win: Window;
let results: typeof import('../src/place-results.ts');

before(async () => {
  win = new Window({ url: 'http://localhost/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node']) {
    Object.defineProperty(globals, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  results = await server.ssrLoadModule('/src/place-results.ts') as typeof results;
});
after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

test('suggestionSubtitle disambiguates duplicate chain places with street, area, or distance in any city', () => {
  const origin: [number, number] = [-0.1276, 51.5072]; // London
  const bareCafeA = { name: 'Starbucks', kind: 'cafe', point: [-0.1200, 51.5072] as [number, number] };
  const bareCafeB = { name: 'Starbucks', kind: 'cafe', point: [-0.1000, 51.5072] as [number, number] };
  const subA = results.suggestionSubtitle(bareCafeA, origin, { disambiguate: true });
  const subB = results.suggestionSubtitle(bareCafeB, origin, { disambiguate: true });
  assert.notEqual(subA, subB);
  assert.match(subA, /^Café · \d+ m$/);
  assert.match(subB, /^Café · \d+\.\d km$/);

  const withArea = results.suggestionSubtitle(bareCafeA, origin, { area: 'Covent Garden', disambiguate: true });
  assert.match(withArea, /^Covent Garden · \d+ m$/);

  const withStreetAndArea = results.suggestionSubtitle(
    { ...bareCafeA, houseNumber: '12', street: 'Strand' },
    origin,
    { area: 'Westminster', disambiguate: true },
  );
  assert.equal(withStreetAndArea, '12 Strand, Westminster');

  // Do not repeat a neighbourhood's own name as its area subtitle.
  const neighbourhood = { name: 'Soho', kind: 'suburb', point: [-0.133, 51.513] as [number, number] };
  assert.match(results.suggestionSubtitle(neighbourhood, origin, { area: 'Soho' }), /^Suburb · \d+ m$/);
});
