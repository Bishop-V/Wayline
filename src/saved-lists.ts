import type { Feature, FeatureCollection, Point as GeoJSONPoint } from 'geojson';
import {
  Bookmark, BookOpen, Briefcase, Camera, Coffee, Dumbbell, Flag, Gift, GraduationCap, Heart, House, Luggage, Mountain,
  Music, Plane, ShoppingBag, Sparkles, Star, TreePine, Utensils, type IconNode,
} from 'lucide';
import { osmFeature, samePlace } from './place-index-fields';
import type { Place } from './places';

// Saved lists: several named lists of places, kept on this device and private. A place can be on more than one
// list. Every list has a name, an optional description, an icon (one of a few drawn icons or any emoji) and a
// colour, and can be shown on the map, where its places get the list's icon on their pins.
//
// Each entry keeps a copy of the place as it was saved, so a list still shows a place when its details can't be
// loaded. That is also the shape a home server's private sync copy needs: the place's id, its name and position,
// which lists it is on and when it was saved.

export type SavedEntry = { place: Place; savedAt: number; note?: string };
export type StarterList = 'favourites' | 'want-to-go' | 'trips' | 'saved';
export type SavedList = {
  id: string;
  name: string;
  description: string;
  /** A name from `listIcons`, or an emoji. */
  icon: string;
  color: string;
  shown: boolean;
  /** Set on the lists every person starts with. They can be renamed but not deleted. */
  starter?: StarterList;
  entries: SavedEntry[];
};
export type SavedLists = { version: 1; lists: SavedList[] };

/** What a pin on the map shows for a place on a shown list. */
export type SavedMark = { key: string; glyph: { icon: IconNode } | { character: string }; color: string; list: string };

export const listIcons: Record<string, IconNode> = {
  heart: Heart, flag: Flag, luggage: Luggage, bookmark: Bookmark, star: Star, utensils: Utensils, coffee: Coffee,
  house: House, briefcase: Briefcase, camera: Camera, music: Music, 'tree-pine': TreePine, mountain: Mountain,
  'shopping-bag': ShoppingBag, dumbbell: Dumbbell, plane: Plane, gift: Gift, 'book-open': BookOpen,
  'graduation-cap': GraduationCap, sparkles: Sparkles,
};

/** Colours for lists people make, taken in turn. Each is dark enough for a white icon on it. */
export const listColors = ['#b45309', '#0e7490', '#7c3aed', '#be123c', '#15803d', '#4338ca', '#a21caf', '#475569'];

const starters: { starter: StarterList; name: string; icon: string; color: string }[] = [
  { starter: 'favourites', name: 'Favourites', icon: 'heart', color: '#c2185b' },
  { starter: 'want-to-go', name: 'Want to go', icon: 'flag', color: '#00796b' },
  { starter: 'trips', name: 'Trips', icon: 'luggage', color: '#6a1b9a' },
  { starter: 'saved', name: 'Saved places', icon: 'bookmark', color: '#2f5fb3' },
];

export const maxListName = 60;
export const maxListDescription = 300;
/** The most places an import may leave saved in all, short of what an account's synced lists can hold. */
export const maxSavedPlaces = 15_000;

function newId() {
  return 'list-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

function starterList(entry: typeof starters[number]): SavedList {
  return { id: entry.starter, name: entry.name, description: '', icon: entry.icon, color: entry.color, shown: true, starter: entry.starter, entries: [] };
}

/** One emoji (with any skin tone, flag or joined parts), or undefined. */
export function emojiIcon(text: string) {
  const value = text.trim();
  if (!value || value.length > 16) return;
  const segments = typeof Intl.Segmenter === 'function' ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value)] : [value];
  return segments.length === 1 && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(value) ? value : undefined;
}

export function validIcon(icon: unknown): icon is string {
  return typeof icon === 'string' && (icon in listIcons || emojiIcon(icon) === icon);
}

function cleanText(value: unknown, limit: number) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, limit) : '';
}

function validPlace(value: unknown): value is Place {
  if (!value || typeof value !== 'object') return false;
  const place = value as Partial<Place>;
  return typeof place.id === 'string' && typeof place.name === 'string' && Array.isArray(place.point) && place.point.length === 2
    && place.point.every((coordinate) => typeof coordinate === 'number' && Number.isFinite(coordinate));
}

/** Remembers places as they go by, to tell a repeat (as `samePlace` does) without reading the whole list again. */
function placesSeen() {
  const keys = new Set<string>();
  return (place: Place) => {
    const feature = osmFeature(place);
    const own = [place.id, ...(feature ? ['feature ' + feature] : [])];
    const seen = own.some((key) => keys.has(key));
    if (!seen) for (const key of own) keys.add(key);
    return seen;
  };
}

function cleanEntries(value: unknown, now: number): SavedEntry[] {
  const entries: SavedEntry[] = [];
  const seen = placesSeen();
  for (const item of Array.isArray(value) ? value : []) {
    const entry = item && typeof item === 'object' && 'place' in item ? item as Partial<SavedEntry> : { place: item as Place };
    if (!validPlace(entry.place) || seen(entry.place)) continue;
    const note = cleanText(entry.note, maxListDescription);
    entries.push({ place: entry.place, savedAt: typeof entry.savedAt === 'number' ? entry.savedAt : now, ...(note ? { note } : {}) });
  }
  return entries;
}

/**
 * Reads the lists kept in the browser. With none kept yet, it starts the four starter lists and moves the places
 * saved before lists existed into Saved places, so nothing saved earlier is lost.
 */
export function readSavedLists(stored: unknown, legacy: unknown, now = Date.now()): SavedLists {
  const lists: SavedList[] = [];
  const kept = stored && typeof stored === 'object' && Array.isArray((stored as SavedLists).lists) ? (stored as SavedLists).lists : undefined;
  for (const item of kept ?? []) {
    if (!item || typeof item !== 'object') continue;
    const starter = starters.find((entry) => entry.starter === item.starter);
    if (starter && lists.some((list) => list.starter === starter.starter)) continue;
    const id = typeof item.id === 'string' && item.id ? item.id : newId();
    if (lists.some((list) => list.id === id)) continue;
    const name = cleanText(item.name, maxListName) || starter?.name;
    if (!name) continue;
    lists.push({
      id, name,
      description: cleanText(item.description, maxListDescription),
      icon: validIcon(item.icon) ? item.icon : starter?.icon ?? 'bookmark',
      color: typeof item.color === 'string' && /^#[0-9a-f]{6}$/i.test(item.color) ? item.color : starter?.color ?? listColors[0],
      shown: item.shown !== false,
      ...(starter ? { starter: starter.starter } : {}),
      entries: cleanEntries(item.entries, now),
    });
  }
  // A starter list missing from what was kept comes back empty, in its usual place.
  starters.forEach((entry, index) => {
    if (!lists.some((list) => list.starter === entry.starter)) lists.splice(Math.min(index, lists.length), 0, starterList(entry));
  });
  if (!kept) {
    const saved = lists.find((list) => list.starter === 'saved')!;
    saved.entries = cleanEntries(legacy, now);
  }
  return { version: 1, lists };
}

const update = (state: SavedLists, id: string, change: (list: SavedList) => SavedList): SavedLists =>
  ({ ...state, lists: state.lists.map((list) => list.id === id ? change(list) : list) });

export const listById = (state: SavedLists, id: string) => state.lists.find((list) => list.id === id);
export const inList = (list: SavedList, place: Place) => list.entries.some((entry) => samePlace(entry.place, place));
export const listsWith = (state: SavedLists, place: Place) => state.lists.filter((list) => inList(list, place));

/** Adds a place to a list, or takes it off when it's already there. New places go to the top, as most recent. */
export function togglePlace(state: SavedLists, id: string, place: Place, now = Date.now()) {
  return update(state, id, (list) => ({
    ...list,
    entries: inList(list, place) ? list.entries.filter((entry) => !samePlace(entry.place, place)) : [{ place, savedAt: now }, ...list.entries],
  }));
}

export function removePlace(state: SavedLists, id: string, place: Place) {
  return update(state, id, (list) => ({ ...list, entries: list.entries.filter((entry) => !samePlace(entry.place, place)) }));
}

/** Moves a place up (-1) or down (+1) its list. */
export function movePlace(state: SavedLists, id: string, place: Place, step: -1 | 1) {
  return update(state, id, (list) => {
    const from = list.entries.findIndex((entry) => samePlace(entry.place, place));
    const to = from + step;
    if (from < 0 || to < 0 || to >= list.entries.length) return list;
    const entries = [...list.entries];
    [entries[from], entries[to]] = [entries[to], entries[from]];
    return { ...list, entries };
  });
}

export function createList(state: SavedLists, name: string, icon = 'bookmark'): { state: SavedLists; list?: SavedList } {
  const clean = cleanText(name, maxListName);
  if (!clean) return { state };
  const custom = state.lists.filter((list) => !list.starter).length;
  const list: SavedList = {
    id: newId(), name: clean, description: '', icon: validIcon(icon) ? icon : 'bookmark',
    color: listColors[custom % listColors.length], shown: true, entries: [],
  };
  return { state: { ...state, lists: [...state.lists, list] }, list };
}

export function editList(state: SavedLists, id: string, change: { name?: string; description?: string; icon?: string; shown?: boolean }) {
  return update(state, id, (list) => ({
    ...list,
    ...(change.name !== undefined && cleanText(change.name, maxListName) ? { name: cleanText(change.name, maxListName) } : {}),
    ...(change.description !== undefined ? { description: cleanText(change.description, maxListDescription) } : {}),
    ...(change.icon !== undefined && validIcon(change.icon) ? { icon: change.icon } : {}),
    ...(change.shown !== undefined ? { shown: change.shown } : {}),
  }));
}

/** Deletes a list people made. Starter lists stay, as they come back anyway. */
export function deleteList(state: SavedLists, id: string) {
  return { ...state, lists: state.lists.filter((list) => list.id !== id || Boolean(list.starter)) };
}

/** A new list holding places read from a file. The lists already kept are left as they are. */
export function importList(state: SavedLists, name: string, entries: SavedEntry[]): { state: SavedLists; list?: SavedList } {
  const held = state.lists.reduce((count, list) => count + list.entries.length, 0);
  if (held + entries.length > maxSavedPlaces) return { state };
  const made = createList(state, name);
  if (!made.list) return made;
  const list = { ...made.list, entries };
  return { state: update(made.state, list.id, () => list), list };
}

/** Every saved place once, in list order. */
export function allSavedPlaces(state: SavedLists) {
  const places: Place[] = [];
  const seen = placesSeen();
  for (const list of state.lists) {
    for (const { place } of list.entries) if (!seen(place)) places.push(place);
  }
  return places;
}

export function listGlyph(icon: string): SavedMark['glyph'] {
  return icon in listIcons ? { icon: listIcons[icon] } : { character: icon };
}

/** The key the map uses for a place, matching its pins: the OpenStreetMap feature, or the place's own id. */
export const savedPlaceKey = (place: Pick<Place, 'id' | 'osm'>) => osmFeature(place) ?? place.id;

/**
 * Places on lists shown on the map, each with the icon and colour of the first shown list it is on, in the order
 * the lists are kept. The key matches the map's own key for the place, so its pin takes the list's look.
 */
export function shownSavedPlaces(state: SavedLists) {
  const marks: { place: Place; mark: SavedMark }[] = [];
  const seen = new Set<string>();
  for (const list of state.lists) {
    if (!list.shown) continue;
    for (const { place } of list.entries) {
      const key = savedPlaceKey(place);
      if (seen.has(key)) continue;
      seen.add(key);
      marks.push({ place, mark: { key: list.icon + ':' + list.color, glyph: listGlyph(list.icon), color: list.color, list: list.name } });
    }
  }
  return marks;
}

/** A list as GeoJSON, to keep or open in other map tools. */
export function listGeoJSON(list: SavedList): FeatureCollection<GeoJSONPoint> & { name: string; description?: string } {
  return {
    type: 'FeatureCollection',
    name: list.name,
    ...(list.description ? { description: list.description } : {}),
    features: list.entries.map(({ place, savedAt, note }): Feature<GeoJSONPoint> => {
      const osm = osmFeature(place);
      return {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [place.point[0], place.point[1]] },
        properties: {
          name: place.name,
          kind: place.kind,
          ...(place.address ? { address: place.address } : {}),
          ...(osm ? { osm: 'https://www.openstreetmap.org/' + osm } : {}),
          ...(note ? { note } : {}),
          saved: new Date(savedAt).toISOString(),
        },
      };
    }),
  };
}

export function listFileName(list: SavedList) {
  const slug = list.name.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[^\p{Letter}\p{Number}]+/gu, '-').replace(/^-|-$/g, '');
  return (slug || 'list') + '.geojson';
}
