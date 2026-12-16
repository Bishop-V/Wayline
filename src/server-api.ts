// Typed calls to a Wayline server's API. The types come from the server's OpenAPI description:
// run `npm run api:types` after `cargo xtask spec` to update clients/typescript/schema.d.ts.
// Public reads send no cookies, so they work against any Wayline server, not only this site's.

import type { components, paths } from '../clients/typescript/schema';

export type Meta = components['schemas']['Meta'];
export type ServerDocument = components['schemas']['ServerDocument'];
export type Source = components['schemas']['Source'];
export type Problem = components['schemas']['Problem'];

/** The JSON body of a path's successful GET answer, or never when it has none. */
type GetAnswer<P extends keyof paths> = paths[P] extends {
  get: { responses: { 200: { content: { 'application/json': infer Body } } } };
}
  ? Body
  : never;

/** Paths that answer a GET with JSON. */
export type JsonGetPath = {
  [P in keyof paths]: [GetAnswer<P>] extends [never] ? never : P;
}[keyof paths];

/** An error answer from the server. Branch on `problem.type`, never on the text. */
export class ServerProblem extends Error {
  readonly problem: Problem;

  constructor(problem: Problem) {
    super(problem.detail ?? problem.title);
    this.problem = problem;
    this.name = 'ServerProblem';
  }

  /** The last part of the problem type, such as `not-found` or `rate-limited`. */
  get slug() {
    return this.problem.type.slice(this.problem.type.lastIndexOf('/') + 1);
  }
}

/** The server couldn't be reached, or its answer wasn't JSON. */
export class ServerUnreachable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ServerUnreachable';
  }
}

type Options = {
  signal?: AbortSignal;
  /** For tests. */
  fetch?: typeof fetch;
};

/**
 * GETs a JSON path from a Wayline server. `server` is the server's root, such as
 * `https://maps.example.org/`; `path` is a full API path such as `/api/wayline/v1/meta`.
 */
export async function getJson<P extends JsonGetPath>(server: string | URL, path: P, options: Options = {}): Promise<GetAnswer<P>> {
  const root = new URL(server);
  if (!root.pathname.endsWith('/')) root.pathname += '/';
  const url = new URL(path.replace(/^\//, ''), root);
  const send = options.fetch ?? fetch;
  let response: Response;
  try {
    response = await send(url, { credentials: 'omit', headers: { Accept: 'application/json' }, signal: options.signal });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ServerUnreachable(`${url.host} could not be reached`);
  }
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    if (isProblem(body)) throw new ServerProblem(body);
    throw new ServerUnreachable(`${url.host} answered ${response.status}`);
  }
  if (body === undefined) throw new ServerUnreachable(`${url.host} didn't answer with JSON`);
  return body as GetAnswer<P>;
}

function isProblem(body: unknown): body is Problem {
  if (typeof body !== 'object' || body === null) return false;
  const value = body as Record<string, unknown>;
  return typeof value.type === 'string' && typeof value.title === 'string' && typeof value.status === 'number';
}

/** What a server says about itself, from `/meta`. */
export const serverMeta = (server: string | URL, options?: Options) => getJson(server, '/api/wayline/v1/meta', options);

/** A server's own document, from its domain's well-known address. */
export const serverDocument = (server: string | URL, options?: Options) => getJson(server, '/.well-known/wayline-server', options);
