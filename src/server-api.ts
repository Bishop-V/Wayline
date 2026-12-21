// Typed calls to a Wayline server's API. The types come from the server's OpenAPI description:
// run `npm run api:types` after `cargo xtask spec` to update clients/typescript/schema.d.ts.
// Public reads send no cookies, so they work against any Wayline server, not only this site's.

import type { components, paths } from '../clients/typescript/schema';

export type Meta = components['schemas']['Meta'];
export type ServerDocument = components['schemas']['ServerDocument'];
export type Source = components['schemas']['Source'];
export type Problem = components['schemas']['Problem'];
export type PlaceReviews = components['schemas']['PlaceReviews'];
export type PlacePhotos = components['schemas']['PlacePhotos'];
export type PlaceDetails = components['schemas']['PlaceDetails'];
export type PlaceSummary = components['schemas']['PlaceSummary'];
export type OpenState = components['schemas']['OpenState'];
export type SearchResult = components['schemas']['SearchResult'];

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
  /** Query parameters, such as a position. */
  query?: Record<string, string>;
  /** Values for the path's `{name}` parts, such as a place's id. */
  params?: Record<string, string>;
  /** For tests. */
  fetch?: typeof fetch;
};

/** This site's own Wayline server: the API under the site's base path. */
export function thisSite(): URL {
  const base = typeof document === 'undefined' ? 'http://localhost/' : document.baseURI;
  return new URL(import.meta.env?.BASE_URL ?? './', base);
}

/**
 * GETs a JSON path from a Wayline server. `server` is the server's root, such as
 * `https://maps.example.org/`; `path` is a full API path such as `/api/wayline/v1/meta`.
 */
export async function getJson<P extends JsonGetPath>(server: string | URL, path: P, options: Options = {}): Promise<GetAnswer<P>> {
  const root = new URL(server);
  if (!root.pathname.endsWith('/')) root.pathname += '/';
  const filled = path.replace(/\{(\w+)\}/g, (part, name: string) => {
    const value = options.params?.[name];
    if (value === undefined) throw new TypeError(`${path} needs a value for ${part}`);
    return encodeURIComponent(value);
  });
  const url = new URL(filled.replace(/^\//, ''), root);
  if (options.query) url.search = new URLSearchParams(options.query).toString();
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

/** The next hour's forecast near a position, from `/weather`. */
export const serverWeather = (server: string | URL, [lon, lat]: readonly [number, number], options?: Options) =>
  getJson(server, '/api/wayline/v1/weather', { ...options, query: { lat: String(lat), lon: String(lon) } });

/** The air quality index at each position, in the same order, from `/air-quality`. */
export const serverAirQuality = (server: string | URL, points: readonly (readonly [number, number])[], options?: Options) =>
  getJson(server, '/api/wayline/v1/air-quality', {
    ...options,
    query: { lat: points.map(([, lat]) => lat.toFixed(3)).join(','), lon: points.map(([lon]) => lon.toFixed(3)).join(',') },
  });

/** Places, areas and addresses that match `q`, best first, from `/search`. */
export const serverSearch = (server: string | URL, query: { q: string; lat?: string; lon?: string; limit?: string }, options?: Options) =>
  getJson(server, '/api/wayline/v1/search', { ...options, query });

/** The places in a box (west,south,east,north), nearest its middle first, optionally only some kinds, from `/places`. */
export const serverPlacesIn = (server: string | URL, query: { bbox: string; kind?: string; limit?: string }, options?: Options) =>
  getJson(server, '/api/wayline/v1/places', { ...options, query });

/** A place's details from `/places/{id}`, with whether it's open now, read in its own time zone. */
export const serverPlace = (server: string | URL, id: string, options?: Options) =>
  getJson(server, '/api/wayline/v1/places/{id}', { ...options, params: { id } });

/** A place's reviews from Mangrove, newest first, with a summary of their ratings, from `/places/{id}/reviews`. */
export const serverPlaceReviews = (server: string | URL, id: string, options?: Options) =>
  getJson(server, '/api/wayline/v1/places/{id}/reviews', { ...options, params: { id } });

/** Up to 24 freely licensed photos of a place from Wikimedia Commons, its main image first, from `/places/{id}/photos`. */
export const serverPlacePhotos = (server: string | URL, id: string, options?: Options) =>
  getJson(server, '/api/wayline/v1/places/{id}/photos', { ...options, params: { id } });
