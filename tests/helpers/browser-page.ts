import { after, before, beforeEach } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

// Runs the app's browser modules in Node: Vite loads them, happy-dom stands in for the page, and a fake server answers
// every request, so nothing is sent anywhere. Call browserPage() once at the top of a test file and load the modules
// it tests in before().

function install(target: Record<string, unknown>) {
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'location', 'localStorage', 'sessionStorage', 'DOMParser', 'XMLSerializer',
    'HTMLElement', 'HTMLDialogElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MessageEvent', 'StorageEvent', 'BroadcastChannel',
    'getComputedStyle', 'requestAnimationFrame']) {
    if (target[key] !== undefined) Object.defineProperty(globals, key, { value: target[key], configurable: true, writable: true });
  }
}

export function browserPage() {
  let server: ViteDevServer;
  let win: Window;
  const page = {
    /** What the modules asked for in this test, in order. */
    requests: [] as { method: string; url: string }[],
    /** This test's answers, by a pattern for "METHOD address". The first that fits is used; anything else is a 404. */
    routes: [] as [RegExp, () => Response][],
    /** Loads a module of the app, such as `/src/transit.ts`. */
    load: async (path: string) => {
      await ready;
      return await server.ssrLoadModule(path) as never;
    },
  };
  // Node doesn't wait for one before() to finish before it starts the next, so load() waits for this itself.
  const ready = (async () => {
    win = new Window({ url: 'http://127.0.0.1:5173/' });
    install(win as unknown as Record<string, unknown>);
    (globalThis as Record<string, unknown>).fetch = async (input: string | URL, init: RequestInit = {}) => {
      const request = { method: init.method ?? 'GET', url: String(input) };
      page.requests.push(request);
      const route = page.routes.find(([pattern]) => pattern.test(request.method + ' ' + request.url));
      return route ? route[1]() : new Response('not found', { status: 404 });
    };
    server = await createServer({
      root: new URL('../..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
      server: { middlewareMode: true },
    });
  })();
  before(() => ready);
  after(async () => {
    await server?.close();
    await win?.happyDOM.close();
  });
  beforeEach(() => {
    page.requests = [];
    page.routes = [];
    document.body.replaceChildren();
  });
  return page;
}
