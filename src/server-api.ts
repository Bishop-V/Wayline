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
export type AreaDetails = components['schemas']['AreaDetails'];
export type OpenState = components['schemas']['OpenState'];
export type SearchResult = components['schemas']['SearchResult'];
export type TripRequestBody = components['schemas']['TripRequest'];
export type Trip = components['schemas']['Trip'];
export type TripLeg = components['schemas']['TripLeg'];
export type TripStop = components['schemas']['TripStop'];
export type Departure = components['schemas']['Departure'];
export type DepartureBoard = components['schemas']['DeparturesResponse'];
export type ServiceKind = components['schemas']['TransitMode'];
export type LiveVehiclesInView = components['schemas']['VehiclesInView'];
export type LiveRequest = components['schemas']['LiveRequest'];
export type LiveMessage = components['schemas']['LiveMessage'];
export type RouteRequestBody = components['schemas']['RouteRequest'];
export type NavigationRoutes = components['schemas']['NavigationRoutes'];
export type IsochroneRequestBody = components['schemas']['IsochroneRequest'];
export type Isochrones = components['schemas']['Isochrones'];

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

/** The JSON request body of a path's POST operation, or never when it has none. */
type PostBody<P extends keyof paths> = paths[P] extends {
  post: { requestBody: { content: { 'application/json': infer Body } } };
}
  ? Body
  // A path that takes no body, such as one that only sets something going.
  : paths[P] extends { post: { requestBody?: never } } ? undefined : never;

/** The JSON body of a path's successful POST answer, or never when it has none. */
type PostAnswer<P extends keyof paths> = paths[P] extends {
  post: { responses: { 200: { content: { 'application/json': infer Body } } } };
}
  ? Body
  : never;

/** Paths that accept a JSON POST body and answer with JSON. */
export type JsonPostPath = {
  [P in keyof paths]: [PostBody<P>] extends [never] ? never : [PostAnswer<P>] extends [never] ? never : P;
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
  /** Query parameters, such as a position. A list repeats its parameter. */
  query?: Record<string, string | readonly string[]>;
  /** Values for the path's `{name}` parts, such as a place's id. */
  params?: Record<string, string>;
  /** How the browser's own cache is used, such as `reload` to replace an answer it holds. */
  cache?: RequestCache;
  /** For tests. */
  fetch?: typeof fetch;
};

/** This site's own Wayline server: the API under the site's base path. */
export function thisSite(): URL {
  const base = typeof document === 'undefined' ? 'http://localhost/' : document.baseURI;
  return new URL(import.meta.env?.BASE_URL ?? './', base);
}

function buildUrl(server: string | URL, path: string, options: Options) {
  const root = new URL(server);
  if (!root.pathname.endsWith('/')) root.pathname += '/';
  const filled = path.replace(/\{(\w+)\}/g, (part, name: string) => {
    const value = options.params?.[name];
    if (value === undefined) throw new TypeError(`${path} needs a value for ${part}`);
    return encodeURIComponent(value);
  });
  const url = new URL(filled.replace(/^\//, ''), root);
  for (const [name, value] of Object.entries(options.query ?? {})) {
    for (const item of typeof value === 'string' ? [value] : value) url.searchParams.append(name, item);
  }
  return url;
}

async function readAnswer<T>(url: URL, sendRequest: () => Promise<Response>): Promise<T> {
  let response: Response;
  try {
    response = await sendRequest();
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
  return body as T;
}

type SavedAnswers = (question: { path: string; params?: Options['params']; query?: Options['query'] }, signal?: AbortSignal) => Promise<unknown>;
let savedAnswers: SavedAnswers | undefined;
/** Where to look for what this site's server would have answered when it can't be reached (src/offline-menu.ts). */
export function useSavedAnswers(answers: SavedAnswers) {
  savedAnswers = answers;
}

/**
 * GETs a JSON path from a Wayline server. `server` is the server's root, such as
 * `https://maps.example.org/`; `path` is a full API path such as `/api/wayline/v1/meta`.
 */
export async function getJson<P extends JsonGetPath>(server: string | URL, path: P, options: Options = {}): Promise<GetAnswer<P>> {
  const url = buildUrl(server, path, options);
  const send = options.fetch ?? fetch;
  const ask = () => readAnswer<GetAnswer<P>>(url, () =>
    send(url, { credentials: 'omit', headers: { Accept: 'application/json' }, signal: options.signal, cache: options.cache }));
  if (!savedAnswers || String(server) !== thisSite().href) return ask();
  return ask().catch(async (error: unknown) => {
    if (!(error instanceof ServerUnreachable)) throw error;
    const saved = await savedAnswers!({ path, params: options.params, query: options.query }, options.signal).catch(() => undefined);
    if (saved === undefined) throw error;
    return saved as GetAnswer<P>;
  });
}

/**
 * POSTs a JSON body to a Wayline server and reads its JSON answer. `server` is the server's root,
 * such as `https://maps.example.org/`; `path` is a full API path such as `/api/wayline/v1/routes/navigation`.
 */
export async function postJson<P extends JsonPostPath>(
  server: string | URL,
  path: P,
  body: PostBody<P>,
  // `session` sends this site's sign-in cookie along, which no other server ever gets. Leave it off unless the
  // answer depends on who is asking.
  options: Options & { session?: boolean } = {},
): Promise<PostAnswer<P>> {
  const url = buildUrl(server, path, options);
  const send = options.fetch ?? fetch;
  return readAnswer<PostAnswer<P>>(url, () =>
    send(url, {
      method: 'POST',
      credentials: options.session ? 'same-origin' : 'omit',
      cache: 'no-store',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: options.signal,
    }));
}

function isProblem(body: unknown): body is Problem {
  if (typeof body !== 'object' || body === null) return false;
  const value = body as Record<string, unknown>;
  return typeof value.type === 'string' && typeof value.title === 'string' && typeof value.status === 'number';
}

/** What a server says about itself, from `/meta`. */
export const serverMeta = (server: string | URL, options?: Options) => getJson(server, '/api/wayline/v1/meta', options);

let siteMeta: Promise<Meta> | undefined;
/** What this site's own server says about itself, asked once per page. */
export function thisSiteMeta(): Promise<Meta> {
  siteMeta ??= serverMeta(thisSite()).catch((error: unknown) => { siteMeta = undefined; throw error; });
  return siteMeta;
}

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

/** Places, areas and addresses suggested while typing, from `/search/suggest`. */
export const serverSearchSuggest = (server: string | URL, query: { q: string; lat?: string; lon?: string; limit?: string }, options?: Options) =>
  getJson(server, '/api/wayline/v1/search/suggest', { ...options, query });

/** The nearest address and place to a point, from `/reverse`. */
export const serverReverse = (server: string | URL, query: { lat: string; lon: string }, options?: Options) =>
  getJson(server, '/api/wayline/v1/reverse', { ...options, query });

/** The places in a box (west,south,east,north), nearest its middle first, optionally only some kinds, from `/places`. */
export const serverPlacesIn = (server: string | URL, query: { bbox: string; kind?: string; limit?: string }, options?: Options) =>
  getJson(server, '/api/wayline/v1/places', { ...options, query });

/** A place's details from `/places/{id}`, with whether it's open now, read in its own time zone. */
export const serverPlace = (server: string | URL, id: string, options?: Options) =>
  getJson(server, '/api/wayline/v1/places/{id}', { ...options, params: { id } });

/** A country, region, city or neighbourhood with its outline, from `/areas/{id}`. */
export const serverArea = (server: string | URL, id: string, options?: Options) =>
  getJson(server, '/api/wayline/v1/areas/{id}', { ...options, params: { id } });

/** Has the server read a place again from OpenStreetMap after an edit, through `/places/{id}/refresh`. */
export const serverRefreshPlace = (server: string | URL, id: string, options?: Options) =>
  postJson(server, '/api/wayline/v1/places/{id}/refresh', undefined, { ...options, params: { id } });

/** A place's reviews from Mangrove, newest first, with a summary of their ratings, from `/places/{id}/reviews`. */
export const serverPlaceReviews = (server: string | URL, id: string, options?: Options) =>
  getJson(server, '/api/wayline/v1/places/{id}/reviews', { ...options, params: { id } });

/** Up to 24 freely licensed photos of a place from Wikimedia Commons, its main image first, from `/places/{id}/photos`. */
export const serverPlacePhotos = (server: string | URL, id: string, options?: Options) =>
  getJson(server, '/api/wayline/v1/places/{id}/photos', { ...options, params: { id } });

/** Street routes in the OSRM shape with banner and voice instructions, from `/routes/navigation`. */
export const serverNavigationRoutes = (server: string | URL, body: RouteRequestBody, options?: Options) =>
  postJson(server, '/api/wayline/v1/routes/navigation', body, options);

/** The quickest order to visit a route's stops in, from `/routes/order`. */
export const serverRouteOrder = (server: string | URL, body: RouteRequestBody, options?: Options) =>
  postJson(server, '/api/wayline/v1/routes/order', body, options);

/** Travel time areas as a GeoJSON feature collection, from `/isochrones`. */
export const serverIsochrones = (server: string | URL, body: IsochroneRequestBody, options?: Options) =>
  postJson(server, '/api/wayline/v1/isochrones', body, options);

/** Transit trips between two places, saying which planner answered, from `/trips`. */
export const serverTrips = (server: string | URL, body: TripRequestBody, options?: Options) =>
  postJson(server, '/api/wayline/v1/trips', body, options);

/** One timetabled trip with its stops and times, from `/transit/trips/{id}`. */
export const serverTrip = (server: string | URL, id: string, options?: Options) =>
  getJson(server, '/api/wayline/v1/transit/trips/{id}', { ...options, params: { id } });

/** One departure board for a station's stops, or for the stops around a position, from `/transit/departures`. */
export const serverDepartures = (server: string | URL,
  query: { stop?: readonly string[]; lat?: string; lon?: string; kind?: ServiceKind; window?: string }, options?: Options) =>
  getJson(server, '/api/wayline/v1/transit/departures', { ...options, query });

/** The live vehicles in a view (west,south,east,north) right now, from `/live/vehicles`. */
export const serverVehicles = (server: string | URL, query: { bbox: string }, options?: Options) =>
  getJson(server, '/api/wayline/v1/live/vehicles', { ...options, query });

/** The address of a server's live connection, `/live`. */
export function liveAddress(server: string | URL) {
  const url = buildUrl(server, '/api/wayline/v1/live', {});
  url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:';
  return url;
}

/**
 * Which reviewers are accounts on this server showing a picture with their reviews, from `/reviewers/pictures`.
 * Asked with the session, the answer also says which of them are the signed-in account.
 */
export const serverReviewerPictures = (server: string | URL, kids: string[], options?: Options & { session?: boolean }) =>
  postJson(server, '/api/wayline/v1/reviewers/pictures', { kids }, options);

/** Where a reviewer's picture is served, with its version so a changed picture isn't taken from a cache. */
export function reviewerPictureAddress(server: string | URL, kid: string, version: number) {
  return buildUrl(server, '/api/wayline/v1/reviewers/picture', { query: { kid, v: String(version) } }).href;
}
