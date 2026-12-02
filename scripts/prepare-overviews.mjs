import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { queryWikimedia } from './wikimedia.mjs';

const sources = [
  { site: 'enwikivoyage', project: 'Wikivoyage', host: 'https://en.wikivoyage.org' },
  { site: 'enwiki', project: 'Wikipedia', host: 'https://en.wikipedia.org' },
];
const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });
const maxLength = 280;

function excerpt(value) {
  const paragraph = value?.trim().split(/\n\s*\n/, 1)[0].replace(/\s+/g, ' ');
  if (!paragraph) return;
  const parts = [];
  for (const { segment } of sentences.segment(paragraph)) {
    const sentence = segment.trim();
    if (parts.join(' ').length + sentence.length + parts.length > maxLength) break;
    parts.push(sentence);
    if (parts.length === 2) break;
  }
  if (parts.length) return parts.join(' ');
  return paragraph.slice(0, maxLength - 1).replace(/\s+\S*$/, '') + '…';
}

export async function preparePlaceOverviews(catalog, output) {
  const ids = [...new Set(catalog.filter((place) => !place.description?.trim())
    .map((place) => place.wikidata).filter((id) => /^Q\d+$/.test(id)))];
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
      return !overviews.has(id) && title && !/[#|]/.test(title) ? [title] : [];
    }))];
    for (let i = 0; i < titles.length; i += 20) {
      const { query } = await queryWikimedia(host, {
        action: 'query', titles: titles.slice(i, i + 20).join('|'), prop: 'extracts|pageprops',
        exintro: '1', explaintext: '1', exchars: '500', exlimit: 'max',
        ppprop: 'wikibase_item|disambiguation',
      });
      for (const page of query?.pages ?? []) {
        const id = page.pageprops?.wikibase_item;
        if (page.ns !== 0 || !entities.has(id) || overviews.has(id) || 'disambiguation' in page.pageprops) continue;
        const text = excerpt(page.extract);
        if (!text) continue;
        const url = host + '/wiki/' + encodeURIComponent(page.title.replaceAll(' ', '_'));
        overviews.set(id, { text, project, url });
      }
    }
  }

  for (const [id, entity] of entities) {
    const description = entity.descriptions?.en?.value.trim();
    if (overviews.has(id) || !description) continue;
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
