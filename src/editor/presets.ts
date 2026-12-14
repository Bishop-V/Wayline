// What kind of feature something is ("Residential Road", "Bench", "Park") and the fields that fit it, from iD's
// tagging schema. Built by scripts/build-editor-presets.mjs and loaded only when the editor opens.
import { normalize } from '../place-index-fields';
import type { AreaKeys, Tags } from './osm-graph';

export type Geometry = 'point' | 'vertex' | 'line' | 'area';
export type FieldType = 'text' | 'textarea' | 'number' | 'url' | 'email' | 'tel' | 'check' | 'choice' | 'list' | 'multi' | 'structure';
/** A tag a field depends on, such as Tunnel name on tunnel=*. */
export type FieldNeeds = { key?: string; keyNot?: string; value?: string; valueNot?: string };
export type Field = {
  key: string; type: FieldType; label: string; options?: [value: string, label: string][]; placeholder?: string;
  /** For a structure field: the keys it chooses between, such as bridge and tunnel. */
  keys?: string[];
  needs?: FieldNeeds;
};
export type FeatureType = {
  id: string; name: string; tags: Tags; geometry: Geometry[]; add?: Tags; remove?: Tags; terms?: string[];
  fields?: string[]; more?: string[]; score?: number; hidden?: 1;
};
export type Presets = { types: FeatureType[]; fields: Record<string, Field>; areaKeys: AreaKeys };

let loading: Promise<Presets> | undefined;
export function loadPresets() {
  loading ??= import('../editor-presets.json').then((module) => (module.default ?? module) as unknown as Presets);
  return loading;
}

const fallbacks: Record<Geometry, string> = { point: 'point', vertex: 'point', line: 'line', area: 'area' };

function matchScore(type: FeatureType, tags: Tags) {
  const weight = type.score ?? 1;
  let score = 0;
  for (const [key, value] of Object.entries(type.tags)) {
    if (tags[key] === value) score += weight;
    else if (value === '*' && key in tags && tags[key] !== 'no') score += weight / 2;
    else return -1;
  }
  for (const [key, value] of Object.entries(type.add ?? {})) {
    if (!(key in type.tags) && tags[key] === value) score += weight;
  }
  return score;
}

/** The kind of feature that best fits a feature's tags, as iD picks it. */
export function matchType({ types }: Presets, tags: Tags, geometry: Geometry) {
  let best: FeatureType | undefined;
  let bestScore = 0;
  for (const type of types) {
    if (!type.geometry.includes(geometry) || !Object.keys(type.tags).length) continue;
    const score = matchScore(type, tags);
    if (score > bestScore) { best = type; bestScore = score; }
  }
  return best ?? types.find((type) => type.id === fallbacks[geometry])!;
}

// Shown before anything is typed: what people most often add or fix, by kind of drawing.
const popular: Record<Geometry, string[]> = {
  point: ['amenity/restaurant', 'amenity/cafe', 'shop/convenience', 'amenity/bench', 'amenity/waste_basket', 'natural/tree',
    'amenity/fast_food', 'amenity/toilets', 'amenity/bicycle_parking', 'amenity/drinking_water'],
  vertex: ['highway/crossing', 'highway/traffic_signals', 'highway/stop', 'barrier/gate', 'entrance', 'highway/give_way',
    'barrier/bollard', 'traffic_calming/bump'],
  line: ['highway/residential', 'highway/footway', 'highway/service', 'highway/path', 'highway/cycleway', 'barrier/fence',
    'highway/tertiary', 'waterway/stream', 'barrier/wall', 'highway/track'],
  area: ['building', 'building/house', 'leisure/park', 'amenity/parking', 'landuse/grass', 'natural/water',
    'leisure/playground', 'natural/wood', 'landuse/residential', 'leisure/pitch'],
};

function score(type: FeatureType, query: string) {
  const name = normalize(type.name);
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  if (name.split(' ').some((word) => word.startsWith(query))) return 2;
  const terms = (type.terms ?? []).map(normalize);
  if (terms.some((term) => term === query)) return 3;
  if (terms.some((term) => term.startsWith(query) || term.split(' ').some((word) => word.startsWith(query)))) return 4;
  if (query.length >= 3 && (name.includes(query) || terms.some((term) => term.includes(query)))) return 5;
}

/** Kinds of feature that can be drawn this way, best matches first, by everyday words ("road", "bench", "lawn"). */
export function searchTypes({ types }: Presets, text: string, geometry: Geometry, limit = 10) {
  const usable = types.filter((type) => !type.hidden && type.geometry.includes(geometry) && type.id !== fallbacks[geometry]);
  const query = normalize(text);
  const favourites = popular[geometry];
  if (!query) return favourites.map((id) => usable.find((type) => type.id === id)).filter((type) => type !== undefined).slice(0, limit);
  const words = query.split(' ');
  const scored: [FeatureType, number][] = [];
  for (const type of usable) {
    let total = 0;
    for (const word of words) {
      const value = score(type, word);
      if (value === undefined) { total = -1; break; }
      total += value;
    }
    if (total < 0) continue;
    const phrase = score(type, query);
    scored.push([type, phrase === undefined ? total + 0.5 : Math.min(total, phrase)]);
  }
  const rank = (type: FeatureType) => {
    const index = favourites.indexOf(type.id);
    return index < 0 ? favourites.length : index;
  };
  return scored.sort(([a, x], [b, y]) => x - y || rank(a) - rank(b) || a.name.length - b.name.length || a.name.localeCompare(b.name))
    .slice(0, limit).map(([type]) => type);
}

/**
 * Changes what a feature is: takes off the tags that made it the old kind and puts on the new kind's, keeping
 * everything else (its name, hours, address).
 */
export function changeType(tags: Tags, from: FeatureType | undefined, to: FeatureType, areaKeys: AreaKeys): Tags {
  const next = { ...tags };
  for (const [key, value] of Object.entries(from?.remove ?? from?.add ?? from?.tags ?? {})) {
    if (value === '*' || next[key] === value) delete next[key];
  }
  for (const [key, value] of Object.entries(to.add ?? to.tags)) {
    if (value === '*') next[key] ??= 'yes';
    else next[key] = value;
  }
  // A drawn area no longer needs area=yes once its kind already says it is an area.
  if (next.area === 'yes' && Object.keys(next).some((key) => key !== 'area' && areaKeys[key] && !areaKeys[key][next[key]])) delete next.area;
  return next;
}

/** The fields to show for a kind of feature: its own fields, then any extra field that already has a value. */
/** Whether the tag a field depends on is there, so Tunnel name only shows on a tunnel. */
export function fieldApplies(field: Field, tags: Tags) {
  const needs = field.needs;
  if (!needs) return true;
  if (needs.keyNot && needs.keyNot in tags) return false;
  if (!needs.key) return true;
  const value = tags[needs.key];
  if (value === undefined) return false;
  if (needs.value !== undefined) return value === needs.value;
  if (needs.valueNot !== undefined) return value !== needs.valueNot;
  return true;
}

export function typeFields(presets: Presets, type: FeatureType, tags: Tags) {
  const usable = (id: string) => presets.fields[id] && fieldApplies(presets.fields[id], tags);
  const shown = ['name', ...(type.fields ?? [])].filter((id, index, all) => all.indexOf(id) === index && usable(id));
  const extra = [...(type.more ?? []), 'description', 'note', 'opening_hours', 'phone', 'website', 'wheelchair']
    .filter((id, index, all) => all.indexOf(id) === index && usable(id) && !shown.includes(id));
  const filled = (id: string) => {
    const field = presets.fields[id];
    if (field.type === 'structure') return (field.keys ?? []).some((key) => key in tags);
    return field.type === 'multi' ? Object.keys(tags).some((key) => key.startsWith(field.key)) : field.key in tags;
  };
  return { shown: [...shown, ...extra.filter(filled)], more: extra.filter((id) => !filled(id)) };
}
