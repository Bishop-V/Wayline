import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { baseOsmReference, normalize, normalizeAddress, placeCell } from '../src/place-index-fields.ts';

export async function preparePoiAssets(directory) {
  const catalog = await readFile(join(directory, 'poi-catalog.json'), 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return '[]';
  });
  const base = JSON.parse(await readFile(join(directory, 'places.json'), 'utf8'));
  const index = new Map();
  for (const entry of base) {
    const [id] = entry;
    const osm = baseOsmReference(id);
    index.set(osm ?? id, [...entry, osm]);
  }
  const details = Array.from({ length: 10 }, () => ({}));
  for (const [order, { id, name, point: [lon, lat], kind, osm, wikidata, areaM2, campus, aliases, cuisine, religion, ...metadata }]
    of JSON.parse(catalog).entries()) {
    const entry = [id, name, lon, lat, kind, osm];
    if (wikidata) entry[6] = wikidata;
    if (areaM2 !== undefined) entry[7] = areaM2;
    if (Object.keys(metadata).length) {
      const shard = Number(osm.slice(-1));
      details[shard][osm] = metadata;
      entry[8] = 1;
    }
    if (campus) entry[9] = 1;
    if (aliases?.length) entry[10] = aliases;
    if (metadata.openingHours) entry[11] = metadata.openingHours;
    if (cuisine) entry[12] = cuisine;
    if (metadata.street && metadata.houseNumber) entry[13] = [metadata.houseNumber, metadata.street];
    const key = osm ?? id;
    const previous = index.get(key);
    const baseId = previous?.[15] ? previous[14] : previous?.[0];
    if (baseId && baseId !== id) entry[14] = baseId;
    entry[15] = order + 1;
    if (religion) entry[16] = religion;
    index.set(key, entry);
  }

  async function write(file, data) {
    await writeFile(file + '.part', data);
    await rename(file + '.part', file);
  }

  const detailDirectory = join(directory, 'poi-details');
  await mkdir(detailDirectory, { recursive: true });
  await Promise.all(details.map((data, shard) => write(join(detailDirectory, shard + '.json'), JSON.stringify(data) + '\n')));
  const places = [...index.values()];
  const kinds = Object.create(null);
  const cells = Object.create(null);
  const words = Object.create(null);
  const add = (lookup, key, index) => (lookup[key] ??= []).push(index);
  for (const [index, [, name, lon, lat, kind, , , , , , aliases, , , address]] of places.entries()) {
    add(kinds, kind, index);
    add(cells, placeCell(lon) + ':' + placeCell(lat), index);
    const terms = [name, ...(aliases ?? [])].map(normalize);
    if (address) terms.push(normalize(address[0]) + ' ' + normalizeAddress(address[1]));
    for (const term of new Set(terms.join(' ').split(' '))) {
      if (term) add(words, term, index);
    }
  }
  // Delta-encode the sorted row IDs to keep the dictionary small.
  for (const ids of Object.values(words)) {
    for (let i = ids.length - 1; i > 0; i--) ids[i] -= ids[i - 1];
  }
  const dictionary = JSON.stringify(words) + '\n';
  const revision = createHash('sha256').update(dictionary).digest('hex').slice(0, 20);
  const wordsFile = 'place-words.' + revision + '.json';
  await write(join(directory, wordsFile), dictionary);
  await write(join(directory, 'place-index.json'), JSON.stringify({ places, kinds, cells, wordsFile }) + '\n');
  const outdated = (await readdir(directory)).filter((file) => /^place-words\.[a-f0-9]{20}\.json$/.test(file) && file !== wordsFile);
  await Promise.all(outdated.map((file) => rm(join(directory, file), { force: true })));
}
