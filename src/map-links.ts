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
  // Some links mark what follows the two numbers, as in "loc:49.2,-123.1".
  const place = text ? parseCoordinates(text.replace(/^loc:/i, '')) : undefined;
  return place && { point: place.point, ...(zoom ? { zoom } : {}) };
}

/** What a link calls a place or asks for: coordinates, or words to search for. */
function named(text: string | null | undefined, zoom?: number): MapLink | undefined {
  const words = text?.trim();
  if (!words) return;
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
  return named(asked, zoom) ?? here ?? { problem: emptyLink };
}

function google(url: URL): MapLink {
  const params = url.searchParams;
  const path = url.pathname.replace(/^\/maps/, '');
  if (path.startsWith('/dir') || params.has('daddr') || params.has('destination')) return { problem: routeLink };
  const view = path.match(/@(-?[\d.]+),(-?[\d.]+)(?:,(\d+(?:\.\d+)?)z)?/);
  const zoom = zoomLevel(view?.[3] ?? params.get('z') ?? params.get('zoom'));
  // The place's own position, where the link carries one; "@" is only the middle of the view.
  const pins = [...url.pathname.matchAll(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/g)];
  const pinned = pins.length ? coordinates(pins.at(-1)![1] + ',' + pins.at(-1)![2], zoom) : undefined;
  if (pinned) return pinned;
  const asked = named(params.get('q') ?? params.get('query'), zoom);
  if (asked) return asked;
  const segment = path.match(/^\/(place|search)\/([^/]+)/);
  const words = segment ? named(decoded(segment[2]), zoom) : undefined;
  if (words && 'point' in words) return words;
  const seen = view ? coordinates(view[1] + ',' + view[2], zoom) : undefined;
  // A search is for its words; a place or a bare view is where the link was looking.
  if (segment?.[1] === 'search' && words) return words;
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
  const view = url.hash.match(/map=(\d+(?:\.\d+)?)\/(-?[\d.]+)\/(-?[\d.]+)/);
  const zoom = zoomLevel(view?.[1] ?? params.get('zoom'));
  const marker = params.has('mlat') ? coordinates(params.get('mlat') + ',' + params.get('mlon'), zoom) : undefined;
  return marker ?? named(params.get('query'), zoom)
    // A link to one object names it only by number, so its view says nothing about where it is.
    ?? (view && !/^\/(node|way|relation)\//.test(url.pathname) ? coordinates(view[2] + ',' + view[3], zoom) : undefined)
    ?? { problem: emptyLink };
}

/** The link in a search box, or undefined when what's there is anything else. */
export function readMapLink(text: string): MapLink | undefined {
  const link = text.trim();
  if (/^geo:/i.test(link)) return link.length > longestLink ? { problem: emptyLink } : geo(link);
  // Addresses are often copied without their "https://".
  const address = /^https?:\/\//i.test(link) ? link : /^[\w-]+(\.[\w-]+)+\//.test(link) ? 'https://' + link : undefined;
  if (!address || /\s/.test(link)) return;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const googleHost = /^(maps\.)?google(\.com?)?\.[a-z]{2,3}$/.test(host);
  const reader = host === 'maps.app.goo.gl' || host === 'g.co' || host === 'maps.apple'
    || (host === 'goo.gl' && url.pathname.startsWith('/maps')) ? (): MapLink => ({ problem: shortLink })
    : googleHost && (host.startsWith('maps.') || /^\/maps(\/|$)/.test(url.pathname)) ? google
      : host === 'maps.apple.com' ? apple
        : host === 'openstreetmap.org' || host === 'osm.org' ? openStreetMap : undefined;
  if (!reader) return;
  return link.length > longestLink ? { problem: emptyLink } : reader(url);
}
