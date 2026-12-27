// Builds src/place-subtitles.json: plain names for kinds of place and for cuisines, for the small line under a
// place's name on the map ("Convenience store", "Pizza"), as Google Maps shows from its zoom 18.
// The names come from iD's tagging schema (ISC licence), the same presets the place editor uses.
//
// Run after updating @openstreetmap/id-tagging-schema: node scripts/build-place-subtitles.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { jsonLines } from './json-lines.mjs';

const schemaDir = fileURLToPath(new URL('../node_modules/@openstreetmap/id-tagging-schema/', import.meta.url));
const read = (path) => JSON.parse(readFileSync(schemaDir + path, 'utf8'));
const { version } = read('package.json');
const presets = read('dist/presets.json');
const english = read('dist/translations/en.json').en.presets;
const output = fileURLToPath(new URL('../src/place-subtitles.json', import.meta.url));

// The keys scripts/prepare-places.mjs reads a place's kind from. Where a value means something under two keys,
// the name of the more usual named place wins: a swimming pool before a pool supply store.
const kindKeys = ['tourism', 'amenity', 'leisure', 'shop'];
// Values both a shop and an amenity or leisure place can have. A place's data keeps only the value, and a named
// place with one of these is nearly always the shop (a vacuum store, not a car wash's vacuum).
const preferShop = new Set(['bbq', 'fishing', 'kitchen', 'vacuum_cleaner']);
// Shorter everyday names where iD's preset name is written for mappers.
const overrides = {
  cafe: 'Café',
  pharmacy: 'Pharmacy',
  childcare: 'Childcare',
  fitness_centre: 'Gym',
  fast_food: 'Fast food',
  ice_cream: 'Ice cream',
};
// Cuisines that say nothing to someone reading the map.
const skippedCuisines = new Set(['regional', 'local', 'other', 'yes', 'no']);

// "Vacuum Cleaner Store" → "Vacuum cleaner store", but "Middle Eastern" and "ATM" keep their capitals.
const proper = /^(?:[A-Z]{2,}|[A-Z][a-z]{2,}(?:an|ese|ish|ern|i)|French|Czech|Dutch)$/;
export function sentenceCase(name) {
  return name.split(' ').map((word, index) => index === 0 || proper.test(word) ? word : word.toLowerCase()).join(' ');
}

const kinds = {};
for (const key of kindKeys) {
  for (const [id, preset] of Object.entries(presets)) {
    const [presetKey, value, extra] = id.split('/');
    if (presetKey !== key || !value || extra || preset.searchable === false) continue;
    const tags = Object.entries(preset.tags ?? {});
    if (tags.length !== 1 || tags[0][0] !== key || tags[0][1] !== value) continue;
    const name = english.presets[id]?.name;
    if (!name || (kinds[value] && !(key === 'shop' && preferShop.has(value)))) continue;
    kinds[value] = overrides[value] ?? sentenceCase(name);
  }
}
const shops = Object.keys(kinds).filter((value) => presets['shop/' + value]
  && (preferShop.has(value) || !kindKeys.slice(0, 3).some((key) => presets[`${key}/${value}`]))).sort();

const cuisines = {};
for (const [value, name] of Object.entries(english.fields.cuisine.options)) {
  if (!skippedCuisines.has(value)) cuisines[value] = sentenceCase(typeof name === 'string' ? name : name.title);
}

const data = { source: `@openstreetmap/id-tagging-schema ${version} (ISC licence)`, kinds, shops, cuisines };
writeFileSync(output, jsonLines(data));
console.log(`Wrote ${Object.keys(kinds).length} kinds (${shops.length} shops) and ${Object.keys(cuisines).length} cuisines to src/place-subtitles.json`);
