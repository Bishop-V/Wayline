// The server's answers about places, worked out from the areas saved on this device: search, the places in a view, a
// place's page and an area's. The tables are described in server/crates/wayline-packs/README.md, and what is found and
// in which order follows server/crates/wayline-search and wayline-places.
import type { components } from '../clients/typescript/schema';
import type { Database, Row } from './offline-db';

type Schemas = components['schemas'];
type SearchResult = Schemas['SearchResult'];
type Point = readonly [number, number];
/** A saved area: its edges and its place database. */
export type SavedArea = { bounds: readonly number[]; rows: Database };
export type Question = { path: string; params?: Record<string, string>; query?: Record<string, string | readonly string[]> };

const source = { server: 'this-device', name: 'This device' };
const attribution = [{ name: 'OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright', licence: 'ODbL-1.0' }];

const list = (value: Row[string]) => JSON.parse(String(value ?? '[]')) as string[];
const text = (value: Row[string] | undefined) => (value === null || value === undefined || value === '' ? undefined : String(value));
/** Leaves out what a place doesn't have, as the server does. */
const known = <T extends object>(values: T) => Object.fromEntries(Object.entries(values).filter(([, value]) =>
  value !== undefined && !(Array.isArray(value) && !value.length))) as Partial<T>;
const split = (value?: string) => (value ?? '').split(';').map((item) => item.trim()).filter(Boolean);

/** The words of a name or a search, in small letters and without accents, as the text index splits them. */
export const words = (value: string) =>
  value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

function kilometres([lon1, lat1]: Point, [lon2, lat2]: Point) {
  const radians = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * radians / 2) ** 2
    + Math.cos(lat1 * radians) * Math.cos(lat2 * radians) * Math.sin((lon2 - lon1) * radians / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
}
/** From 1.5 at the middle of the map down towards 0.5 far away. */
const closeness = (near: Point | undefined, point: Point) => (near ? 0.5 + 1 / (1 + kilometres(near, point) / 10) : 1);

/** The areas with these ids, by name, in the order given. */
function areasNamed({ rows }: SavedArea, ids: string[]) {
  if (!ids.length) return [];
  const found = new Map(rows(`SELECT id, name, level FROM areas WHERE id IN (${ids.map(() => '?').join()})`, ids)
    .map(({ id, name, level }) => [String(id), { id: String(id), name: String(name), level: Number(level) }]));
  return ids.flatMap((id) => found.get(id) ?? []);
}

/** How many matches are read to be ranked by importance and distance. */
const ranked = 200;

type Found = { result: SearchResult; words: number; score: number; whole: boolean };

function searchArea(area: SavedArea, typed: string[], near: Point | undefined, unfinished: boolean): Found[] {
  const match = typed.map((word, index) => `"${word}"${unfinished && index === typed.length - 1 ? '*' : ''}`).join(' ');
  const hits = area.rows(
    `SELECT kind, item, importance, -bm25(search_text, 3.0, 3.0, 1.5, 1.0) AS words
     FROM search_text JOIN search_items ON search_items.id = search_text.rowid
     WHERE search_text MATCH ? ORDER BY words * (1 + importance) DESC LIMIT ${ranked}`, [match],
  );
  /** Whether what was typed is the whole of a name, not some of its words. */
  const whole = (names: string[]) => names.some((name) => {
    const meant = words(name);
    return meant.length === typed.length && meant.every((word, index) =>
      word === typed[index] || (unfinished && index === typed.length - 1 && word.startsWith(typed[index])));
  });
  return hits.flatMap(({ kind, item, importance, words: matched }) => {
    const [row] = kind === 'address'
      ? area.rows('SELECT id, house_number, street, place, unit, lon, lat, areas FROM addresses WHERE rowid = ?', [Number(item)])
      : kind === 'area'
        ? area.rows('SELECT id, name, aliases, lon, lat, parents AS areas FROM areas WHERE rowid = ?', [Number(item)])
        : area.rows('SELECT id, name, aliases, kind, lon, lat, areas FROM places WHERE rowid = ?', [Number(item)]);
    if (!row) return [];
    const id = String(row.id);
    const street = `${row.house_number} ${text(row.street) ?? text(row.place) ?? ''}`.trim();
    const name = kind === 'address' ? (text(row.unit) ? `${row.unit}, ${street}` : street) : String(row.name);
    const point: Point = [Number(row.lon), Number(row.lat)];
    const count = Number(matched);
    return [{
      result: {
        id, type: kind as SearchResult['type'], name, lat: point[1], lon: point[0], areas: areasNamed(area, list(row.areas)).map((parent) => parent.name),
        found_in: 'index' as const, ...known({ kind: text(row.kind) }), ...(id.startsWith('estimated:') ? { estimated: true } : {}),
      },
      words: count, score: count * (1 + Number(importance)) * closeness(near, point),
      whole: whole([name, ...(row.aliases ? list(row.aliases) : [])]),
    }];
  });
}

function search(areas: SavedArea[], query: NonNullable<Question['query']>, unfinished: boolean): Schemas['SearchResults'] {
  const typed = words(String(query.q ?? ''));
  const near: Point | undefined = query.lat && query.lon ? [Number(query.lon), Number(query.lat)] : undefined;
  const found = typed.length ? areas.flatMap((area) => searchArea(area, typed, near, unfinished)) : [];
  // Among names that are just what was typed, importance and distance decide, not how many other names each has.
  const best = Math.max(0, ...found.filter(({ whole }) => whole).map(({ words: count }) => count));
  for (const item of found) if (item.whole && item.words > 0) item.score *= best / item.words;
  found.sort((a, b) => b.score - a.score);
  // Two saved areas can both hold a city or a province.
  const seen = new Set<string>();
  const results = found.map(({ result }) => result).filter(({ id }) => !seen.has(id) && seen.add(id));
  return { source, results: results.slice(0, Number(query.limit ?? 10)), attribution };
}

function placesIn(areas: SavedArea[], query: NonNullable<Question['query']>): Schemas['PlacesInArea'] | undefined {
  const [west, south, east, north] = String(query.bbox ?? '').split(',').map(Number);
  const inside = areas.filter(({ bounds }) => bounds[0] <= east && bounds[2] >= west && bounds[1] <= north && bounds[3] >= south);
  // Nothing is known here, which isn't the same as no places.
  if (!inside.length) return;
  const limit = Number(query.limit ?? 200);
  const kinds = String(query.kind ?? '').split(',').filter(Boolean);
  const [lon, lat] = [(west + east) / 2, (south + north) / 2];
  const scale = Math.cos(lat * Math.PI / 180) ** 2;
  const away = (row: Row) => (Number(row.lon) - lon) ** 2 * scale + (Number(row.lat) - lat) ** 2;
  const rows = inside.flatMap((area) => area.rows(
    `SELECT places.id, name, kind, lon, lat, wikidata, tags FROM places_rtree JOIN places ON places.rowid = places_rtree.id
     WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? AND places_rtree.west <= ? AND places_rtree.east >= ?
       AND places_rtree.south <= ? AND places_rtree.north >= ?${kinds.length ? ` AND kind IN (${kinds.map(() => '?').join()})` : ''}
     ORDER BY (lon - ?) * (lon - ?) * ? + (lat - ?) * (lat - ?), places.id LIMIT ?`,
    [south, north, west, east, east, west, north, south, ...kinds, lon, lon, scale, lat, lat, limit + 1],
  ));
  const unique = [...new Map(rows.map((row) => [row.id, row])).values()].sort((a, b) => away(a) - away(b));
  return {
    source, attribution, more: unique.length > limit,
    places: unique.slice(0, limit).map((row) => {
      const tags = JSON.parse(String(row.tags)) as Record<string, string>;
      return {
        id: String(row.id), name: String(row.name), kind: String(row.kind), lat: Number(row.lat), lon: Number(row.lon),
        ...known({ opening_hours: text(tags.opening_hours), cuisine: split(tags.cuisine), wikidata: text(row.wikidata) }),
      };
    }),
  };
}

function place(areas: SavedArea[], id: string): Schemas['PlaceDetails'] | undefined {
  for (const area of areas) {
    const [row] = area.rows('SELECT * FROM places WHERE id = ?', [id]);
    if (!row) continue;
    const tags = JSON.parse(String(row.tags)) as Record<string, string>;
    const tag = (...keys: string[]) => keys.map((key) => text(tags[key]?.trim())).find((value) => value !== undefined);
    return {
      source, attribution, id, name: String(row.name), kind: String(row.kind), lat: Number(row.lat), lon: Number(row.lon),
      other_names: list(row.aliases), areas: areasNamed(area, list(row.areas)), tags,
      contact: known({ website: tag('website', 'contact:website', 'url'), phones: split(tag('phone', 'contact:phone')), email: tag('email', 'contact:email') }),
      ...known({
        address: text(row.address), opening_hours: tag('opening_hours'), time_zone: text(row.time_zone), wheelchair: tag('wheelchair'),
        cuisine: split(tag('cuisine')), religion: text(row.religion), check_date: text(row.check_date), last_edited: text(row.last_edited),
        wikidata: text(row.wikidata),
      }),
    };
  }
  return undefined;
}

function areaDetails(areas: SavedArea[], id: string, outline: boolean): Schemas['AreaDetails'] | undefined {
  const held = areas.flatMap((area) => area.rows('SELECT * FROM areas WHERE id = ?', [id]).map((row) => ({ area, row })));
  // An area that reaches past one saved area may lie whole inside another, which has its outline.
  const found = held.find(({ row }) => row.polygons !== '[]') ?? held[0];
  if (!found) return;
  const { area, row } = found;
  const coordinates = JSON.parse(String(row.polygons)) as Schemas['Coverage']['coordinates'];
  return {
    source, attribution, id, name: String(row.name), other_names: list(row.aliases), level: Number(row.level), lat: Number(row.lat),
    lon: Number(row.lon), parents: areasNamed(area, list(row.parents)), ...known({ wikidata: text(row.wikidata) }),
    ...(outline && coordinates.length ? { outline: { type: 'MultiPolygon' as const, coordinates } } : {}),
  };
}

const base = '/api/wayline/v1/';
/** The server's answer to a question, or nothing when the saved areas can't tell. */
export function answer(areas: SavedArea[], { path, params, query = {} }: Question): unknown {
  switch (path.slice(base.length)) {
    case 'search': return search(areas, query, false);
    case 'search/suggest': return search(areas, query, true);
    case 'places': return placesIn(areas, query);
    case 'places/{id}': return place(areas, params?.id ?? '');
    case 'areas/{id}': return areaDetails(areas, params?.id ?? '', query.outline !== 'false');
    default: return undefined;
  }
}
