/**
 * The address bar describes what's on screen: the open panel, then the map position.
 *
 *   #pin=51.045000,-114.060000&place=node/123&map=16.50/51.04500/-114.06000   a place (or a dropped pin)
 *   #pin=45.506900,-73.566800&transit=…&name=…                                a stop only the trip planner knows
 *   #q=coffee&map=14.00/49.28270/-123.12070                                   a search
 *   #stop=…&stop=…&mode=walk&map=…                                            directions (see route-link.ts)
 *   #dir&map=…                                                                directions still being filled in
 *   #list=saved&map=…                                                         the Saved or Recents list
 *   #map=12.00/48.85660/2.35220                                               just the map
 *   #account=connections                                                      a section of the account settings
 *
 * Each part keeps the shape the share links already use, so an address copied from the bar works as a share link
 * and older share links still open. This module has no runtime imports, so its tests run without a bundler.
 */

type Point = [number, number];
export type AddressCamera = { center: Point; zoom: number };
export type AddressPanel =
  | { kind: 'none' }
  | { kind: 'place'; pin?: Point; reference?: string; stop?: LinkedStop }
  | { kind: 'search'; query: string }
  | { kind: 'directions'; route?: string }
  | { kind: 'list'; list: 'saved' | 'recents' };

const maxQueryLength = 200;
// The same references place links carry: an OSM feature, or a place in Wayline's own catalog.
const referencePattern = /^(?:(?:node|way|relation)\/\d+|(?:pois|places):\d+)$/;

/** A stop from the trip planner has no OpenStreetMap or catalog reference, so a link carries what it is. */
export type LinkedStop = { id: string; name: string; rail?: true };

export function writeLinkedStop(params: URLSearchParams, stop: LinkedStop) {
  params.set('transit', stop.id);
  params.set('name', stop.name);
  if (stop.rail) params.set('rail', '1');
}

export function readLinkedStop(params: URLSearchParams): LinkedStop | undefined {
  const id = params.get('transit') ?? '';
  const name = cleanQuery(params.get('name') ?? '');
  if (!id || id.length > maxQueryLength || !name) return;
  return { id, name, ...(params.has('rail') ? { rail: true as const } : {}) };
}

/** The `map=zoom/lat/lon` part, with the precision share links use. */
export function cameraParam(camera: AddressCamera) {
  return `${camera.zoom.toFixed(2)}/${camera.center[1].toFixed(5)}/${camera.center[0].toFixed(5)}`;
}

function parseCamera(raw: string | null): AddressCamera | undefined {
  const parts = raw?.split('/') ?? [];
  // An empty part would read as 0 and move the map to zoom 0 or to 0, 0.
  if (parts.length !== 3 || parts.some((part) => !part.trim())) return;
  const [zoom, lat, lon] = parts.map(Number);
  if (![zoom, lat, lon].every(Number.isFinite) || zoom < 0 || zoom > 24 || Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
  return { zoom, center: [lon, lat] };
}

function parsePin(raw: string | null): Point | undefined {
  const match = raw?.trim().match(/^(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)$/);
  if (!match) return;
  const lat = Number(match[1]);
  const lon = Number(match[2]);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
  return [lon, lat];
}

function cleanQuery(query: string) {
  return query.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxQueryLength);
}

/** The hash (without `#`) for a panel and, when the map is showing, its position. */
export function addressHash(panel: AddressPanel, camera?: AddressCamera) {
  let params: URLSearchParams;
  if (panel.kind === 'directions' && panel.route) params = new URLSearchParams(panel.route);
  else {
    params = new URLSearchParams();
    if (panel.kind === 'place') {
      if (panel.pin) params.set('pin', panel.pin[1].toFixed(6) + ',' + panel.pin[0].toFixed(6));
      if (panel.reference && referencePattern.test(panel.reference)) params.set('place', panel.reference);
      else if (panel.stop) writeLinkedStop(params, panel.stop);
    } else if (panel.kind === 'search') {
      const query = cleanQuery(panel.query);
      if (query) params.set('q', query);
    } else if (panel.kind === 'directions') params.set('dir', '');
    else if (panel.kind === 'list') params.set('list', panel.list);
  }
  params.delete('map');
  if (camera) params.set('map', cameraParam(camera));
  // Slashes, commas and colons are fine in an address's hash, and easier to read there unescaped. A bare flag
  // reads better as `dir` than `dir=`.
  return params.toString().replace(/%2F/gi, '/').replace(/%2C/gi, ',').replace(/%3A/gi, ':')
    .replace(/(^|&)dir=(?=&|$)/, '$1dir');
}

/**
 * Reads the panel and map position from an address. A directions hash is returned whole as `route`, for
 * route-link.ts to read; this module only tells that one is there (two or more `stop`s).
 */
export function parseAddress(hash: string): { panel: AddressPanel; camera?: AddressCamera } {
  const clean = hash.replace(/^#/, '');
  const params = new URLSearchParams(clean);
  const camera = parseCamera(params.get('map'));
  let panel: AddressPanel = { kind: 'none' };
  const pin = parsePin(params.get('pin'));
  const reference = params.get('place') ?? undefined;
  const query = cleanQuery(params.get('q') ?? '');
  const list = params.get('list');
  if (params.getAll('stop').length >= 2) {
    const route = new URLSearchParams(clean);
    route.delete('map');
    panel = { kind: 'directions', route: route.toString() };
  } else if (params.has('dir')) panel = { kind: 'directions' };
  else if (pin || (reference && referencePattern.test(reference))) {
    const stop = pin && !reference ? readLinkedStop(params) : undefined;
    panel = { kind: 'place', ...(pin ? { pin } : {}), ...(reference && referencePattern.test(reference) ? { reference } : {}), ...(stop ? { stop } : {}) };
  }
  else if (query) panel = { kind: 'search', query };
  else if (list === 'saved' || list === 'recents') panel = { kind: 'list', list };
  return { panel, ...(camera ? { camera } : {}) };
}

/** The sections of the account settings, in the order they show. */
export const accountSections = ['profile', 'connections', 'sync', 'security'] as const;
export type AccountSection = typeof accountSections[number];

/** The hash (with its `#`) for a section of the account settings, or for the settings as a whole. */
export function accountAddress(section?: AccountSection) {
  return section ? `#account=${section}` : '#account';
}

/** Reads which part of the account settings an address opens, if it opens them. An unknown section opens the settings. */
export function parseAccountAddress(hash: string): { section?: AccountSection } | undefined {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  if (!params.has('account')) return undefined;
  const section = accountSections.find((known) => known === params.get('account'));
  return section ? { section } : {};
}

/**
 * What a panel is, ignoring details that change while it stays open. Moving between two different keys adds a
 * history entry; staying on the same key (moving the map, changing the travel mode) replaces the current one.
 */
export function panelKey(panel: AddressPanel) {
  switch (panel.kind) {
    case 'place': return 'place:' + (panel.reference ?? panel.pin?.map((part) => part.toFixed(6)).join(',') ?? '');
    case 'search': return 'search:' + cleanQuery(panel.query).toLowerCase();
    case 'directions': return 'directions';
    case 'list': return 'list:' + panel.list;
    default: return 'none';
  }
}
