import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function preparePoiAssets(directory) {
  const catalog = await readFile(join(directory, 'poi-catalog.json'), 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return '[]';
  });
  const index = [];
  const details = Array.from({ length: 10 }, () => ({}));
  for (const { id, name, point: [lon, lat], kind, osm, wikidata, areaM2, campus, ...metadata } of JSON.parse(catalog)) {
    const entry = [id, name, lon, lat, kind, osm];
    if (wikidata) entry[6] = wikidata;
    if (areaM2 !== undefined) entry[7] = areaM2;
    if (Object.keys(metadata).length) {
      const shard = Number(osm.slice(-1));
      details[shard][osm] = metadata;
      entry[8] = 1;
    }
    if (campus) entry[9] = 1;
    index.push(entry);
  }

  async function write(file, data) {
    await writeFile(file + '.part', JSON.stringify(data) + '\n');
    await rename(file + '.part', file);
  }

  const detailDirectory = join(directory, 'poi-details');
  await mkdir(detailDirectory, { recursive: true });
  await Promise.all(details.map((data, shard) => write(join(detailDirectory, shard + '.json'), data)));
  await write(join(directory, 'poi-index.json'), index);
}
