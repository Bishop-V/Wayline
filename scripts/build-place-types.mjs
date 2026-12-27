// Builds src/place-types.json: the kinds of place a newcomer can add, with plain names, search words and a few
// simple questions for each. The data comes from iD's tagging schema (ISC licence), the same presets that
// iD, Go Map!! and other OpenStreetMap editors use, cut down to points of interest and English text.
//
// Run after updating @openstreetmap/id-tagging-schema: node scripts/build-place-types.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { jsonLines } from './json-lines.mjs';

const schemaDir = fileURLToPath(new URL('../node_modules/@openstreetmap/id-tagging-schema/', import.meta.url));
const read = (path) => JSON.parse(readFileSync(schemaDir + path, 'utf8'));
const { version } = read('package.json');
const presets = read('dist/presets.json');
const fields = read('dist/fields.json');
const english = read('dist/translations/en.json').en.presets;
const output = fileURLToPath(new URL('../src/place-types.json', import.meta.url));

// Top-level keys that mark a point of interest someone might walk into or look for.
const placeKeys = new Set(['amenity', 'shop', 'craft', 'office', 'healthcare', 'tourism', 'leisure', 'club']);
// Fields the editor always shows in its own way, so they are not repeated as type questions.
const baseKeys = new Set(['name', 'opening_hours', 'phone', 'contact:phone', 'website', 'contact:website', 'wheelchair']);
// Extra questions worth asking newcomers even when iD keeps them under "more fields".
const usefulMoreFields = new Set(['takeaway', 'delivery', 'outdoor_seating', 'diet_multi', 'internet_access', 'toilets',
  'drive_through', 'reservation', 'self_service', 'second_hand']);
// Long lists of payment methods, currencies and the like are more than a newcomer should face when adding a place.
const skippedFields = new Set(['payment_multi', 'payment_multi_fee', 'currency_multi', 'fuel_multi', 'recycling_accepts', 'sport', 'vending']);
const simpleTypes = new Set(['check', 'defaultCheck', 'combo', 'typeCombo', 'semiCombo', 'multiCombo']);
const maxQuestions = 5;
// The other simple details a type can have, offered under "Add a detail" in Suggest an edit.
const maxMore = 15;
// Long lists such as cuisines keep their most common choices, in iD's order.
const maxOptions = 30;

const worldwide = (preset) => !preset.locationSet?.include || preset.locationSet.include.includes('001');

function resolveFields(list, seen = new Set()) {
  const out = [];
  for (const id of list ?? []) {
    const reference = /^\{(.+)\}$/.exec(id);
    if (reference) {
      if (seen.has(reference[1])) continue;
      seen.add(reference[1]);
      out.push(...resolveFields(presets[reference[1]]?.fields, seen));
    } else out.push(id);
  }
  return out;
}

function fieldKey(field) {
  return field.key ?? field.keys?.[0];
}

const usedFields = {};
function simpleField(id) {
  const field = fields[id];
  const text = english.fields[id];
  if (!field || !text?.label || skippedFields.has(id) || !simpleTypes.has(field.type) || field.locationSet) return;
  const key = fieldKey(field);
  if (!key || baseKeys.has(key) || key.startsWith('addr:') || key === 'building') return;
  if (field.type === 'check' || field.type === 'defaultCheck') {
    usedFields[id] ??= { key, type: 'check', label: text.label };
    return id;
  }
  const values = field.options ?? Object.keys(field.strings?.options ?? {});
  if (!values.length) return;
  if (field.type === 'multiCombo' && !key.endsWith(':')) return;
  const labels = text.options ?? {};
  const options = values.slice(0, maxOptions).map((value) => {
    const label = labels[value];
    return [value, typeof label === 'string' ? label : label?.title ?? value.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())];
  });
  usedFields[id] ??= { key, type: field.type === 'multiCombo' ? 'multi' : field.type === 'semiCombo' ? 'list' : 'choice', label: text.label, options };
  return id;
}

const types = [];
for (const [id, preset] of Object.entries(presets)) {
  if (preset.searchable === false || !worldwide(preset)) continue;
  if (!preset.geometry?.some((kind) => kind === 'point' || kind === 'vertex')) continue;
  const entries = Object.entries(preset.tags ?? {});
  if (!entries.length || !placeKeys.has(entries[0][0]) || entries.some(([, value]) => value === '*')) continue;
  const text = english.presets[id];
  if (!text?.name) continue;
  const candidates = [...resolveFields(preset.fields), ...resolveFields(preset.moreFields).filter((field) => usefulMoreFields.has(field))];
  const questions = [];
  for (const field of candidates) {
    if (questions.length >= maxQuestions) break;
    const simple = simpleField(field);
    if (simple && !questions.includes(simple)) questions.push(simple);
  }
  const more = [];
  for (const field of [...resolveFields(preset.fields), ...resolveFields(preset.moreFields)]) {
    if (more.length >= maxMore) break;
    const simple = simpleField(field);
    if (simple && !questions.includes(simple) && !more.includes(simple)) more.push(simple);
  }
  const terms = [...(text.terms ?? []), ...(text.aliases ?? [])].map((term) => term.toLowerCase())
    .filter((term, index, all) => term && all.indexOf(term) === index);
  const type = { id, name: text.name, tags: preset.tags };
  if (terms.length) type.terms = terms;
  if (preset.addTags && JSON.stringify(preset.addTags) !== JSON.stringify(preset.tags)) type.add = preset.addTags;
  if (questions.length) type.fields = questions;
  if (more.length) type.more = more;
  // Places with opening hours are ones people visit: ask for hours, phone, website and step-free entry too.
  if (candidates.includes('opening_hours')) type.visit = 1;
  types.push(type);
}
types.sort((a, b) => a.name.localeCompare(b.name));

const data = { source: `@openstreetmap/id-tagging-schema ${version} (ISC licence)`, types, fields: usedFields };
writeFileSync(output, jsonLines(data));
console.log(`Wrote ${types.length} place types and ${Object.keys(usedFields).length} questions to src/place-types.json`);
