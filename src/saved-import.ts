/**
 * Reads places saved in another map app, or exported from Wayline, out of a file. It all happens on the device:
 * nothing in the file is looked up or sent anywhere, and everything in it is treated as plain text.
 */
import { osmFeature } from './place-index-fields';
import type { Place, Point } from './places';
import { maxListDescription, maxListName } from './saved-lists';
import type { SavedEntry } from './saved-lists';

export const maxImportBytes = 5 * 1024 * 1024;
export const maxImportPlaces = 2000;
/** What Google writes as the comment on a saved place it has no position for. It isn't the person's note. */
const placeholderNote = 'No location information is available for this saved place';
const maxPlaceName = 200;

export type Imported = {
  /** What the file calls its list, when it does. */
  name: string;
  entries: SavedEntry[];
  /** Rows with no position, which aren't looked up. */
  unplaced: number;
  repeats: number;
  /** Places past the most a list takes from one file. */
  dropped: number;
};
export type ImportResult = Imported | { error: string };

type Row = { name?: unknown; lat?: unknown; lon?: unknown; note?: unknown; address?: unknown; kind?: unknown; osm?: unknown; link?: unknown; saved?: unknown };

export const fileErrors = {
  large: 'That file is too large. Wayline reads files up to 5 MB.',
  kind: 'Wayline reads GeoJSON, CSV, GPX and KML files. A KMZ or ZIP file has to be unpacked first.',
  broken: 'That file couldn’t be read. It may be damaged or cut short.',
  empty: 'There are no places in that file.',
};

const clean = (value: unknown, limit: number) =>
  typeof value === 'string' ? value.replace(/\p{Cc}+|\s+/gu, ' ').trim().slice(0, limit) : '';

function number(value: unknown) {
  if (typeof value === 'number') return value;
  return typeof value === 'string' && value.trim() ? Number(value) : Number.NaN;
}

/** A position, or nothing when it is missing, out of range, or the 0,0 some exports write for "unknown". */
function position(lat: unknown, lon: unknown): Point | undefined {
  const [y, x] = [number(lat), number(lon)];
  return Math.abs(y) <= 90 && Math.abs(x) <= 180 && (y !== 0 || x !== 0) ? [x, y] : undefined;
}

/** The coordinates a link to a map carries, read without opening it. */
function linked(link: unknown): Point | undefined {
  const at = typeof link === 'string' ? link.match(/(?:\/search\/|[?&](?:q|query|ll)=(?:loc:)?|!3d)(-?\d{1,2}\.\d+)(?:,\+?|%2C\+?|!4d)(-?\d{1,3}\.\d+)/i) : undefined;
  return at ? position(at[1], at[2]) : undefined;
}

function entry(row: Row, point: Point, now: number): SavedEntry {
  const name = clean(row.name, maxPlaceName) || point[1].toFixed(5) + ', ' + point[0].toFixed(5);
  const address = clean(row.address, maxPlaceName);
  const note = clean(row.note, maxListDescription);
  const osm = osmFeature({ id: '', osm: clean(row.osm, maxPlaceName).replace(/^https?:\/\/(www\.)?openstreetmap\.org\//, '') || undefined });
  const saved = typeof row.saved === 'string' ? Date.parse(row.saved) : Number.NaN;
  return {
    place: {
      id: osm ? 'osm:' + osm : 'import:' + point.map((value) => value.toFixed(6)).join(',') + ':' + name,
      name, point, kind: clean(row.kind, 60) || 'place',
      ...(osm ? { osm } : {}),
      ...(address ? { address } : {}),
    },
    savedAt: Number.isFinite(saved) && saved > 0 ? saved : now,
    ...(note ? { note } : {}),
  };
}

function gather(name: unknown, rows: Row[], now: number): ImportResult {
  const result: Imported = { name: clean(name, maxListName), entries: [], unplaced: 0, repeats: 0, dropped: 0 };
  const seen = new Set<string>();
  for (const row of rows) {
    const point = position(row.lat, row.lon) ?? linked(row.link);
    if (!point) {
      result.unplaced++;
      continue;
    }
    const made = entry(row, point, now);
    const key = made.place.osm ?? made.place.name.toLocaleLowerCase() + '@' + point.map((value) => value.toFixed(5)).join(',');
    if (seen.has(key)) result.repeats++;
    else if (result.entries.length >= maxImportPlaces) result.dropped++;
    else result.entries.push(made);
    seen.add(key);
  }
  return rows.length ? result : { error: fileErrors.empty };
}

/** The first of these with words in it. Exports write an empty name where another spelling holds the real one. */
const first = (...values: unknown[]) => values.find((value) => typeof value === 'string' && value.trim() && value !== placeholderNote);

type Loose = Record<string, unknown>;
const object = (value: unknown): Loose => value && typeof value === 'object' && !Array.isArray(value) ? value as Loose : {};

/** GeoJSON: Wayline's own export, a Google Takeout "Saved Places.json", or any file of points. */
function geoJSON(text: string, now: number): ImportResult {
  const file = object(JSON.parse(text));
  const features = file.type === 'Feature' ? [file] : file.features;
  if (!Array.isArray(features)) return { error: fileErrors.empty };
  const rows = features.map((feature): Row => {
    const properties = object(object(feature).properties);
    const geometry = object(object(feature).geometry);
    const at = geometry.type === 'Point' && Array.isArray(geometry.coordinates) ? geometry.coordinates : [];
    // Takeout keeps a place's name and address a level down, under either of two spellings.
    const location = object(properties.location ?? properties.Location);
    return {
      name: first(location.name, location['Business Name'], properties.name, properties.Title, properties.title),
      address: first(location.address, location.Address, properties.address),
      lat: at[1], lon: at[0],
      note: first(properties.note, properties.Comment, properties.description),
      kind: properties.kind, osm: properties.osm, saved: properties.saved ?? properties.date ?? properties.Published,
      link: properties.google_maps_url ?? properties['Google Maps URL'],
    };
  });
  return gather(file.name, rows, now);
}

/** Splits comma-separated text into rows of fields, with quoted fields and doubled quotes. */
function csvRows(text: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[index + 1] === '"') field += text[++index];
      else quoted = false;
    } else if (char === '"' && !field) quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index++;
      rows.push([...row, field]);
      row = [];
      field = '';
    } else field += char;
  }
  if (quoted) throw new Error('Unclosed quote');
  if (field || row.length) rows.push([...row, field]);
  return rows.filter((fields) => fields.some((value) => value.trim()));
}

/** A CSV list, as Google Takeout writes for each saved list: a title, a note, a link and a comment. */
function csv(text: string, now: number): ImportResult {
  const rows = csvRows(text);
  const header = (fields: string[]) => fields.map((value) => value.trim().toLowerCase());
  // Some lists begin with a line about the list before the column names.
  const start = rows.findIndex((fields) => header(fields).some((value) => value === 'title' || value === 'name' || value === 'url'));
  if (start < 0) return { error: fileErrors.empty };
  const columns = header(rows[start]);
  // Each column is found once: a header can be as wide as the file.
  const column = (...names: string[]) => names.map((name) => columns.indexOf(name)).filter((index) => index >= 0);
  const link = column('url', 'link');
  // Takeout translates its column names with the account's language, but keeps title, note and link in that order.
  const found = (names: number[], place: number) => names.length || link[0] === undefined || link[0] <= place ? names : [place];
  const wanted = {
    name: found(column('title', 'name'), 0),
    note: found(column('note', 'comment', 'description'), 1),
    address: column('address'),
    lat: column('latitude', 'lat'),
    lon: column('longitude', 'lon', 'lng'),
    link,
  };
  return gather('', rows.slice(start + 1).map((fields): Row => Object.fromEntries(Object.entries(wanted)
    .map(([key, indexes]) => [key, indexes.map((index) => fields[index]?.trim()).find(Boolean)]))), now);
}

const children = (node: Element, name: string) => [...node.getElementsByTagName(name)];
const textOf = (node: Element, name: string) => children(node, name)[0]?.textContent ?? '';
/** A KML description is often a piece of web page. Only its words are kept. */
const words = (html: string) => html.replace(/<[^>]*>/g, ' ');

function xml(text: string, now: number): ImportResult {
  // Map files have no use for a document type, and one can be made to swell without end.
  // Only what comes before the first element counts: a place's description may hold a whole web page.
  if (/^(?:\s|<\?[\s\S]*?\?>|<!--[\s\S]*?-->)*<!DOCTYPE/i.test(text)) return { error: fileErrors.broken };
  const file = new DOMParser().parseFromString(text, 'application/xml');
  if (file.getElementsByTagName('parsererror').length) return { error: fileErrors.broken };
  const root = file.documentElement;
  if (root?.localName === 'gpx') {
    const metadata = children(root, 'metadata')[0];
    return gather(metadata ? textOf(metadata, 'name') : '', children(root, 'wpt').map((point): Row => ({
      name: textOf(point, 'name'), note: textOf(point, 'cmt') || textOf(point, 'desc'),
      lat: point.getAttribute('lat'), lon: point.getAttribute('lon'),
    })), now);
  }
  if (root?.localName !== 'kml') return { error: fileErrors.kind };
  const folder = children(root, 'Document')[0] ?? root;
  const listName = [...folder.children].find((child) => child.localName === 'name')?.textContent ?? '';
  return gather(listName, children(root, 'Placemark').map((mark): Row => {
    const point = children(mark, 'Point')[0];
    const [lon, lat] = point ? textOf(point, 'coordinates').trim().split(',') : [];
    return { name: textOf(mark, 'name'), note: words(textOf(mark, 'description')), address: textOf(mark, 'address'), lat, lon };
  }), now);
}

export function readPlacesFile(text: string, now = Date.now()): ImportResult {
  const body = text.replace(/^\uFEFF/, '').trimStart();
  if (!body) return { error: fileErrors.empty };
  if (body.startsWith('PK') || body.includes('\u0000')) return { error: fileErrors.kind };
  try {
    if (body.startsWith('{')) return geoJSON(body, now);
    if (body.startsWith('<')) return xml(body, now);
    return csv(body, now);
  } catch {
    return { error: fileErrors.broken };
  }
}
