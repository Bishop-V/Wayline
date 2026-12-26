import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

const root = new URL('../..', import.meta.url).pathname;

/** Starts a lightweight Vite SSR module loader for unit tests. */
export function createTestServer(): Promise<ViteDevServer> {
  return createServer({
    root,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true },
  });
}

export type DomOptions = {
  url?: string;
  width?: number;
  height?: number;
  globals?: readonly string[];
  matchMedia?: boolean;
};

/** Creates a happy-dom Window, binds requested globals onto globalThis, and starts a Vite SSR loader. */
export async function createDomEnv(options: DomOptions = {}) {
  const win = new Window({
    url: options.url ?? 'https://wayline.test/',
    ...(options.width !== undefined ? { width: options.width } : {}),
    ...(options.height !== undefined ? { height: options.height } : {}),
  });
  const source = win as unknown as Record<string, unknown>;
  const target = globalThis as Record<string, unknown>;
  for (const key of options.globals ?? []) {
    Object.defineProperty(globalThis, key, { value: source[key], configurable: true, writable: true });
  }
  if (options.matchMedia) target.matchMedia = win.matchMedia.bind(win);
  const server = await createTestServer();
  return {
    win,
    server,
    load: <T>(path: string) => server.ssrLoadModule(path) as Promise<T>,
    async close() {
      await server.close();
      await win.happyDOM.close();
    },
  };
}
