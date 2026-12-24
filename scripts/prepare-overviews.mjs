import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { queryWikimedia } from './wikimedia.mjs';

const sources = [
  { site: 'enwikivoyage', project: 'Wikivoyage', host: 'https://en.wikivoyage.org' },
  { site: 'enwiki', project: 'Wikipedia', host: 'https://en.wikipedia.org' },
];
// Countries, regions, cities and other named areas are described by Wikipedia only, never by their OpenStreetMap
// description, Wikivoyage or Wikidata (matches src/place-description.ts).
export const areaKinds = new Set(['country', 'region', 'state', 'province', 'county', 'macroregion', 'district',
  'administrative', 'locality', 'city', 'town', 'village', 'hamlet', 'borough', 'suburb', 'neighbourhood', 'quarter',
  'macrohood', 'island', 'islet', 'aboriginal_lands']);

export async function preparePlaceOverviews(catalog, output) {
  const described = catalog.filter((place) => areaKinds.has(place.kind) || !place.description?.trim());
  const ids = [...new Set(described.map((place) => place.wikidata).filter((id) => /^Q\d+$/.test(id)))];
  const areaIds = new Set(described.filter((place) => areaKinds.has(place.kind)).map((place) => place.wikidata));
  const entities = new Map();
  for (let i = 0; i < ids.length; i += 40) {
    const { entities: batch } = await queryWikimedia('https://www.wikidata.org', {
      action: 'wbgetentities', ids: ids.slice(i, i + 40).join('|'), props: 'descriptions|sitelinks',
      languages: 'en', sitefilter: sources.map(({ site }) => site).join('|'),
    });
    for (const [id, entity] of Object.entries(batch)) entities.set(id, entity);
  }

  const overviews = new Map();
  for (const { site, project, host } of sources) {
    const titles = [...new Set([...entities].flatMap(([id, entity]) => {
      const title = entity.sitelinks?.[site]?.title;
      return !overviews.has(id) && (project === 'Wikipedia' || !areaIds.has(id)) && title && !/[#|]/.test(title) ? [title] : [];
    }))];
    for (let i = 0; i < titles.length; i += 20) {
      const { query } = await queryWikimedia(host, {
        action: 'query', titles: titles.slice(i, i + 20).join('|'), prop: 'extracts|pageprops',
        exintro: '1', explaintext: '1', exchars: '1200', exlimit: 'max',
        ppprop: 'wikibase_item|disambiguation',
      });
      for (const page of query?.pages ?? []) {
        const id = page.pageprops?.wikibase_item;
        if (page.ns !== 0 || !entities.has(id) || overviews.has(id) || (project !== 'Wikipedia' && areaIds.has(id)) || 'disambiguation' in page.pageprops) continue;
        const text = page.extract?.trim();
        if (!text) continue;
        const url = host + '/wiki/' + encodeURIComponent(page.title.replaceAll(' ', '_'));
        overviews.set(id, { text, project, url });
      }
    }
  }

  for (const [id, entity] of entities) {
    const description = entity.descriptions?.en?.value.trim();
    if (overviews.has(id) || areaIds.has(id) || !description) continue;
    const text = description[0].toUpperCase() + description.slice(1);
    overviews.set(id, { text, project: 'Wikidata', url: 'https://www.wikidata.org/wiki/' + id });
  }

  const temp = await mkdtemp(join(dirname(output), '.place-overviews-'));
  try {
    const file = join(temp, 'place-overviews.json');
    await writeFile(file, JSON.stringify(Object.fromEntries(overviews)) + '\n');
    await rename(file, output);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  const counts = [...overviews.values()].reduce((counts, { project }) => counts.set(project, (counts.get(project) ?? 0) + 1), new Map());
  console.log('Prepared ' + overviews.size + ' place overviews (' +
    [...counts].map(([project, count]) => project + ' ' + count).join(', ') + ')');
}
