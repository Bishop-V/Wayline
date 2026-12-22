// The kinds of place a newcomer can add, searched by everyday words ("coffee", "teeth", "haircut").
// The list is built from iD's tagging schema by scripts/build-place-types.mjs and loaded only when someone adds a place.
import { normalize } from './place-index-fields';

export type QuestionType = 'check' | 'choice' | 'list' | 'multi';
export type TypeQuestion = { key: string; type: QuestionType; label: string; options?: [value: string, label: string][] };
export type PlaceType = {
  id: string; name: string; tags: Record<string, string>; add?: Record<string, string>;
  terms?: string[]; fields?: string[]; visit?: 1;
  /** Other details that fit the type, offered under "Add a detail" when editing a place. */
  more?: string[];
};
export type PlaceTypes = { types: PlaceType[]; fields: Record<string, TypeQuestion> };

// Shown before anything is typed: the kinds of place people most often find missing.
const popular = ['amenity/restaurant', 'amenity/cafe', 'amenity/fast_food', 'shop/convenience', 'shop/hairdresser',
  'amenity/bar', 'shop/clothes', 'amenity/pharmacy', 'amenity/dentist', 'shop/supermarket', 'amenity/bench', 'amenity/toilets'];

let loading: Promise<PlaceTypes> | undefined;
export function loadPlaceTypes() {
  loading ??= import('./place-types.json').then((module) => (module.default ?? module) as unknown as PlaceTypes);
  return loading;
}

function score(type: PlaceType, query: string) {
  const name = normalize(type.name);
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  if (name.split(' ').some((word) => word.startsWith(query))) return 2;
  const terms = (type.terms ?? []).map(normalize);
  if (terms.some((term) => term === query)) return 3;
  if (terms.some((term) => term.startsWith(query) || term.split(' ').some((word) => word.startsWith(query)))) return 4;
  if (query.length >= 3 && (name.includes(query) || terms.some((term) => term.includes(query)))) return 5;
}

/** Best matches first: names before search words, then popular kinds of place, then shorter names. */
export function searchPlaceTypes({ types }: PlaceTypes, text: string, limit = 8) {
  const query = normalize(text);
  if (!query) return popular.map((id) => types.find((type) => type.id === id)).filter((type) => type !== undefined).slice(0, limit);
  const words = query.split(' ');
  const scored: [PlaceType, number][] = [];
  for (const type of types) {
    let total = 0;
    for (const word of words) {
      const value = score(type, word);
      if (value === undefined) { total = -1; break; }
      total += value;
    }
    if (total < 0) continue;
    // A whole-phrase match beats word-by-word matches.
    const phrase = score(type, query);
    scored.push([type, phrase === undefined ? total + 0.5 : Math.min(total, phrase)]);
  }
  const rank = (type: PlaceType) => {
    const index = popular.indexOf(type.id);
    return index < 0 ? popular.length : index;
  };
  return scored.sort(([a, x], [b, y]) => x - y || rank(a) - rank(b) || a.name.length - b.name.length || a.name.localeCompare(b.name))
    .slice(0, limit).map(([type]) => type);
}

export type Answers = Record<string, string | string[] | undefined>;

/** Turns a type question's answer into OpenStreetMap tags. Unanswered questions add nothing. */
export function answerTags(question: TypeQuestion, answer: string | string[] | undefined): Record<string, string> {
  if (answer === undefined || answer === '' || (Array.isArray(answer) && !answer.length)) return {};
  if (question.type === 'multi') {
    const values = Array.isArray(answer) ? answer : [answer];
    return Object.fromEntries(values.map((value) => [question.key + value, 'yes']));
  }
  return { [question.key]: Array.isArray(answer) ? answer.join(';') : answer };
}

/** All the tags for a new place of this type: what makes it that type, its name and the answers given. */
export function newPlaceTags(types: PlaceTypes, type: PlaceType, name: string, answers: Answers, extra: Record<string, string> = {}) {
  const tags: Record<string, string> = { ...type.tags, ...type.add };
  if (name.trim()) tags.name = name.trim();
  for (const id of type.fields ?? []) {
    const question = types.fields[id];
    if (question) Object.assign(tags, answerTags(question, answers[id]));
  }
  for (const [key, value] of Object.entries(extra)) if (value.trim()) tags[key] = value.trim();
  return tags;
}

/** The plain-language label for one of a type question's answers. */
export function answerLabel(question: TypeQuestion, value: string) {
  if (question.type === 'check') return value === 'yes' ? 'Yes' : value === 'no' ? 'No' : value;
  return question.options?.find(([option]) => option === value)?.[1] ?? value;
}

/** Gentle checks on a new place's name, in the spirit of iD's validator. */
export function nameWarnings(name: string, type: PlaceType) {
  const value = name.trim();
  const warnings: string[] = [];
  if (!value) {
    if (type.visit) warnings.push('Add the name from its sign, so people can find it.');
    return warnings;
  }
  if (value.length > 3 && value === value.toUpperCase() && /\p{Letter}/u.test(value)) {
    warnings.push('Names are usually written as they appear in normal text, not all in capital letters.');
  }
  if (normalize(value) === normalize(type.name)) warnings.push('Use the name on its sign. Leave the name empty if it has none.');
  if (/https?:|www\.|\.com\b/i.test(value)) warnings.push('Put the website in the website box, not in the name.');
  return warnings;
}

/** The most specific type whose tags a feature has, to name what is already on the map in plain words. */
export function typeForTags({ types }: PlaceTypes, tags: Record<string, string>) {
  let best: PlaceType | undefined;
  for (const type of types) {
    const entries = Object.entries(type.tags);
    if (!entries.every(([key, value]) => tags[key] === value)) continue;
    if (!best || entries.length > Object.keys(best.tags).length) best = type;
  }
  return best;
}

const placeKeys = ['amenity', 'shop', 'craft', 'office', 'healthcare', 'tourism', 'leisure', 'club'];

/** The tag that says what a place is, such as amenity=cafe. */
export function mainTag(tags: Record<string, string>) {
  const key = placeKeys.find((candidate) => tags[candidate]);
  return key ? `${key}=${tags[key]}` : undefined;
}

/** Whether a nearby feature could be the place someone is about to add. */
export function looksLikeDuplicate(tags: Record<string, string>, type: PlaceType, name: string) {
  const theirs = normalize(tags.name ?? '');
  const ours = normalize(name);
  if (theirs && ours && (theirs === ours || theirs.includes(ours) || ours.includes(theirs))) return true;
  const kind = mainTag(type.tags);
  return kind !== undefined && kind === mainTag(tags);
}
