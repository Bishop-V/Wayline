/**
 * Reads a link to another map that was pasted into a search box. It is all done here: the link is never sent anywhere
 * and never opened.
 */
import { parseCoordinates } from './places';
import type { Point } from './places';

export type MapLink =
  | { point: Point; zoom?: number }
  | { search: string }
  /** Why the link leads nowhere, to say to the person who pasted it. */
  | { problem: string };

export const shortLink =
  'Short map links can’t be read here, as only their own site knows where they lead. Open the link, then paste the full address.';
export const routeLink = 'This link is for directions. Search for the places in it instead.';
export const emptyLink = 'Couldn’t find a place in this link.';

const longestLink = 4000;

/** Zoom levels a map can show. Anything else in a link is left alone. */
function zoomLevel(text: string | null | undefined) {
  const zoom = text ? Number(text) : Number.NaN;
  return zoom >= 3 && zoom <= 21 ? zoom : undefined;
}

function coordinates(text: string | null | undefined, zoom?: number): MapLink | undefined {
  // Links mark or label the two numbers, as in "loc:49.2,-123.1 (Home)".
  const place = text ? parseCoordinates(text.trim().replace(/^loc:/i, '').replace(/\s*\(.*\)$/, '')) : undefined;
  return place && { point: place.point, ...(zoom ? { zoom } : {}) };
}

/** What a link calls a place or asks for: coordinates, or words to search for. */
function named(text: string | null | undefined, zoom?: number): MapLink | undefined {
  const words = text?.trim();
  // Another map's own number for a place means nothing here.
  if (!words || /^place_id:/i.test(words)) return;
  return coordinates(words, zoom) ?? { search: words };
}

function decoded(part: string) {
  try {
    return decodeURIComponent(part.replaceAll('+', ' '));
  } catch {
    return '';
  }
}

/** `geo:` links (RFC 5870), with the `q` that phones add to name the spot. */
function geo(link: string): MapLink {
  const [path, query = ''] = link.slice(4).split('?');
  const params = new URLSearchParams(query);
  const zoom = zoomLevel(params.get('z'));
  const asked = params.get('q')?.replace(/\([^)]*\)\s*$/, '');
  const [lat, lon] = path.split(';')[0].split(',');
  // "geo:0,0?q=..." means that only the question says where.
  const here = Number(lat) || Number(lon) ? coordinates(lat + ',' + lon, zoom) : undefined;
  // A spot in the link beats the name beside it, which may also be somewhere else.
  return coordinates(asked, zoom) ?? here ?? named(asked, zoom) ?? { problem: emptyLink };
}

const isRoute = (path: string, params: URLSearchParams) =>
  path.startsWith('/dir') || params.has('daddr') || params.has('destination');

/** What a Google Maps path names: a search, or a place when it isn't one. */
function segmentOf(path: string, zoom?: number) {
  const [, kind, part] = path.match(/^\/(place|search)\/([^/]+)/) ?? [];
  return { searches: kind === 'search', words: kind ? named(decoded(part), zoom) : undefined };
}

/** The place's own position, where the link carries one. */
function pinned(path: string, zoom?: number) {
  const pin = [...path.matchAll(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/g)].at(-1);
  return pin && coordinates(pin[1] + ',' + pin[2], zoom);
}

function google(url: URL): MapLink {
  const params = url.searchParams;
  const path = url.pathname.replace(/^\/maps/, '');
  if (isRoute(path, params)) return { problem: routeLink };
  // "@" is only the middle of the view.
  const view = path.match(/@(-?[\d.]+),(-?[\d.]+)(?:,(\d+(?:\.\d+)?)z)?/);
  const zoom = zoomLevel(view?.[3] ?? params.get('z') ?? params.get('zoom'));
  const own = pinned(url.pathname, zoom) ?? named(params.get('q') ?? params.get('query'), zoom);
  if (own) return own;
  const { searches, words } = segmentOf(path, zoom);
  // A search is for its words; a place or a bare view is where the link was looking.
  if (words && (searches || 'point' in words)) return words;
  const seen = view ? coordinates(view[1] + ',' + view[2], zoom) : undefined;
  return seen ?? words ?? coordinates(params.get('ll') ?? params.get('center'), zoom) ?? { problem: emptyLink };
}

function apple(url: URL): MapLink {
  const params = url.searchParams;
  if (url.pathname.startsWith('/p/')) return { problem: shortLink };
  if (url.pathname.startsWith('/directions') || params.has('daddr')) return { problem: routeLink };
  const zoom = zoomLevel(params.get('z'));
  return coordinates(params.get('coordinate'), zoom) ?? coordinates(params.get('ll'), zoom)
    ?? named(params.get('address') ?? params.get('q') ?? params.get('query') ?? params.get('name'), zoom)
    ?? coordinates(params.get('center') ?? params.get('sll'), zoom) ?? { problem: emptyLink };
}

function openStreetMap(url: URL): MapLink {
  const params = url.searchParams;
  if (url.pathname.startsWith('/go/')) return { problem: shortLink };
  if (url.pathname.startsWith('/directions')) return { problem: routeLink };
  // "Query features" asks about a spot, whatever the view around it.
  const queried = url.pathname === '/query' ? coordinates(params.get('lat') + ',' + params.get('lon')) : undefined;
  if (queried) return queried;
  const view = url.hash.match(/map=(\d+(?:\.\d+)?)\/(-?[\d.]+)\/(-?[\d.]+)/);
  const zoom = zoomLevel(view?.[1] ?? params.get('zoom'));
  const marker = params.has('mlat') ? coordinates(params.get('mlat') + ',' + params.get('mlon'), zoom) : undefined;
  return marker ?? named(params.get('query'), zoom)
    // A link to one object names it only by number, so its view says nothing about where it is.
    ?? (view && !/^\/(node|way|relation)\//.test(url.pathname) ? coordinates(view[2] + ',' + view[3], zoom) : undefined)
    ?? { problem: emptyLink };
}

/**
 * The link within what was typed: a phone's "share" puts a name or an address before it, sometimes with nothing
 * between once a one-line box has dropped the line breaks.
 */
function linkIn(text: string) {
  const typed = text.trim();
  if (/^geo:/i.test(typed)) return typed;
  // Addresses are often copied without their "https://".
  const found = typed.match(/(?:https?:\/\/|geo:(?=-?\d))[^\s<>"]+|(?<![\w./-])(?:[\w-]+\.)+[a-z]{2,}\/[^\s<>"]*/i)?.[0];
  return found?.replace(/[.,;\]]+$/, '');
}

type Reader = (url: URL) => MapLink;
const short: Reader = () => ({ problem: shortLink });
const shortHosts = new Set(['maps.app.goo.gl', 'g.co', 'maps.apple']);

/** How to read a link of this site, or nothing when it isn't a link to a map. */
function readerFor({ hostname, pathname }: URL): Reader | undefined {
  const host = hostname.toLowerCase().replace(/^www\./, '');
  if (shortHosts.has(host)) return short;
  if (host === 'goo.gl') return pathname.startsWith('/maps') ? short : undefined;
  if (host === 'maps.apple.com') return apple;
  if (host === 'openstreetmap.org' || host === 'osm.org') return openStreetMap;
  if (!/^(maps\.)?google(\.com?)?\.[a-z]{2,3}$/.test(host)) return;
  return host.startsWith('maps.') || /^\/maps(\/|$)/.test(pathname) ? google : undefined;
}

/** The link in a search box, or undefined when what's there holds no link to a map. */
export function readMapLink(text: string): MapLink | undefined {
  const link = linkIn(text);
  if (!link) return;
  if (/^geo:/i.test(link)) return link.length > longestLink ? { problem: emptyLink } : geo(link);
  let url: URL;
  try {
    url = new URL(/^https?:/i.test(link) ? link : 'https://' + link);
  } catch {
    return;
  }
  const reader = readerFor(url);
  if (!reader) return;
  return link.length > longestLink ? { problem: emptyLink } : reader(url);
}

/** What a link puts in the search box in its place: coordinates or words. Nothing for one that leads nowhere. */
export function linkQuery(link: MapLink) {
  if ('search' in link) return link.search;
  if ('point' in link) return link.point[1].toFixed(6) + ', ' + link.point[0].toFixed(6);
}

/** The spot and zoom to go to, for a link that names both. */
export function linkView(link: MapLink) {
  if ('point' in link && link.zoom) return { point: link.point, zoom: link.zoom };
}
