// Builds src/editor-presets.json: every kind of map feature the full editor can recognise or add (points, roads,
// paths, buildings, parks and so on), with plain names, search words and the fields that fit each kind.
// The data comes from iD's tagging schema (ISC licence), the presets iD, Go Map!! and other OpenStreetMap
// editors use, cut down to English text and the field types the editor can show.
//
// Run after updating @openstreetmap/id-tagging-schema: node scripts/build-editor-presets.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { jsonLines } from './json-lines.mjs';

const schemaDir = fileURLToPath(new URL('../node_modules/@openstreetmap/id-tagging-schema/', import.meta.url));
const read = (path) => JSON.parse(readFileSync(schemaDir + path, 'utf8'));
const { version } = read('package.json');
const presets = read('dist/presets.json');
const fields = read('dist/fields.json');
const english = read('dist/translations/en.json').en.presets;
const output = fileURLToPath(new URL('../src/editor-presets.json', import.meta.url));

// The schema's field types, mapped to the few kinds of control the editor draws.
const controls = {
  text: 'text', localized: 'text', identifier: 'text', colour: 'text', date: 'text', roadheight: 'text', roadspeed: 'text',
  schedule: 'text', textarea: 'textarea', number: 'number', integer: 'number', url: 'url', email: 'email', tel: 'tel',
  check: 'check', defaultCheck: 'check', onewayCheck: 'choice', combo: 'choice', typeCombo: 'choice', radio: 'choice',
  networkCombo: 'choice', semiCombo: 'list', manyCombo: 'multi', multiCombo: 'multi', structureRadio: 'structure',
};
const maxOptions = 40;
const optionLabel = (value) => value.replace(/[_:]/g, ' ').replace(/^./, (c) => c.toUpperCase());

const worldwide = (item) => !item.locationSet?.include || item.locationSet.include.includes('001');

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

function resolveMoreFields(list, seen = new Set()) {
  const out = [];
  for (const id of list ?? []) {
    const reference = /^\{(.+)\}$/.exec(id);
    if (reference) {
      if (seen.has(reference[1])) continue;
      seen.add(reference[1]);
      out.push(...resolveMoreFields(presets[reference[1]]?.moreFields, seen));
    } else out.push(id);
  }
  return out;
}

const usedFields = {};
function editorField(id) {
  if (usedFields[id]) return id;
  const field = fields[id];
  const text = english.fields[id];
  const control = field && controls[field.type];
  if (!control || !text?.label || !worldwide(field)) return;
  // Address, access and similar fields spread over many keys; the All tags view covers those.
  const key = field.key ?? (field.type === 'radio' ? undefined : field.keys?.[0]);
  if (!key || key.endsWith(':') !== (control === 'multi')) return;
  const result = { key, type: control, label: text.label };
  if (control === 'choice' || control === 'list' || control === 'multi' || control === 'structure') {
    const labels = text.options ?? {};
    let values = field.options ?? Object.keys(field.strings?.options ?? labels);
    if (field.type === 'onewayCheck') values = ['yes', 'no', '-1'];
    values = values.filter((value) => value !== 'undefined');
    if (!values.length && control !== 'list') return;
    result.options = values.slice(0, maxOptions).map((value) => {
      const label = labels[value];
      return [value, typeof label === 'string' ? label : label?.title ?? optionLabel(value)];
    });
    if (field.type === 'onewayCheck') result.options = [['yes', 'One way'], ['no', 'Both ways'], ['-1', 'One way, against the drawing direction']];
  }
  if (control === 'structure') result.keys = field.keys;
  // Fields such as Tunnel name only show once the feature has the tag they depend on.
  if (field.prerequisiteTag) result.needs = field.prerequisiteTag;
  if (text.placeholder) result.placeholder = text.placeholder;
  if (field.type === 'check' || field.type === 'defaultCheck') result.type = 'check';
  usedFields[id] = result;
  return id;
}

// The editor's own fields, shown above the ones that depend on the kind of feature.
for (const id of ['name', 'description', 'note', 'opening_hours', 'phone', 'website', 'wheelchair']) editorField(id);

const geometries = new Set(['point', 'vertex', 'line', 'area']);
const types = [];
for (const [id, preset] of Object.entries(presets)) {
  if (!worldwide(preset)) continue;
  const text = english.presets[id];
  const geometry = (preset.geometry ?? []).filter((kind) => geometries.has(kind));
  if (!text?.name || !geometry.length) continue;
  const type = { id, name: text.name, tags: preset.tags ?? {}, geometry };
  if (preset.searchable === false) type.hidden = 1;
  if (preset.matchScore !== undefined && preset.matchScore !== 1) type.score = preset.matchScore;
  if (preset.addTags && JSON.stringify(preset.addTags) !== JSON.stringify(preset.tags)) type.add = preset.addTags;
  if (preset.removeTags && JSON.stringify(preset.removeTags) !== JSON.stringify(preset.addTags ?? preset.tags)) type.remove = preset.removeTags;
  const terms = [...(text.terms ?? []), ...(text.aliases ?? [])].map((term) => term.toLowerCase())
    .filter((term, index, all) => term && all.indexOf(term) === index);
  if (terms.length && !type.hidden) type.terms = terms;
  const main = resolveFields(preset.fields).map(editorField).filter(Boolean);
  const more = resolveMoreFields(preset.moreFields).map(editorField).filter((field) => field && !main.includes(field));
  if (main.length) type.fields = [...new Set(main)];
  if (more.length) type.more = [...new Set(more)];
  types.push(type);
}
types.sort((a, b) => a.name.localeCompare(b.name));

// Whether a closed way with a tag is an area (a park) or a loop of line (a roundabout), as iD decides it:
// a key is an area key when some kind of feature with it is drawn as an area, except for values only drawn as lines.
// Like iD, keys that are mostly lines (roads, barriers, railways) never make a loop an area unless it says area=yes.
const lineKeys = new Set(['area', 'barrier', 'highway', 'footway', 'railway', 'junction', 'type']);
const areaKeys = {};
for (const preset of Object.values(presets)) {
  const [key] = Object.keys(preset.tags ?? {});
  if (!key || lineKeys.has(key) || !preset.geometry?.includes('area')) continue;
  areaKeys[key] ??= {};
}
for (const preset of Object.values(presets)) {
  const entries = Object.entries(preset.tags ?? {});
  if (entries.length !== 1) continue;
  const [[key, value]] = entries;
  if (!areaKeys[key] || value === '*') continue;
  if (preset.geometry?.includes('line') && !preset.geometry.includes('area')) areaKeys[key][value] = 1;
}

const data = { source: `@openstreetmap/id-tagging-schema ${version} (ISC licence)`, types, fields: usedFields, areaKeys };
writeFileSync(output, jsonLines(data));
console.log(`Wrote ${types.length} feature types and ${Object.keys(usedFields).length} fields to src/editor-presets.json`);
