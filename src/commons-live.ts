// Looks up current Commons photos for a place, so new uploads appear before the next photo import.
// Requests are anonymous, carry no cookies or referrer, and only run for places linked to Wikidata
// or places this browser uploaded to.
import contribute from '../config/contribute.json';
import { commonsKey, commonsPhoto, validWikidata } from './commons-file';
import { rememberedUploads } from './commons-upload';
import type { PlacePhoto } from './places';
import { apiHeaders, commonsUrl, wikidataApi } from './wikimedia-auth';

type Claim = { mainsnak?: { datavalue?: { value?: unknown } } };
type Page = { title?: string; imageinfo?: Parameters<typeof commonsPhoto>[0][] };

const imageProperties = {
  prop: 'imageinfo',
  iiprop: 'url|extmetadata',
  iiurlwidth: '960',
  iiextmetadatafilter: 'LicenseShortName|LicenseUrl|Artist|Attribution|DateTimeOriginal',
  iiextmetadatalanguage: 'en',
};
const photoFile = /\.(?:jpe?g|png|webp)$/i;
const requestOptions = { credentials: 'omit', referrerPolicy: 'no-referrer', headers: apiHeaders() } as const;

export const livePhotosEnabled = contribute.livePhotos !== false;

async function json<T>(url: URL, signal?: AbortSignal) {
  const response = await fetch(url, { ...requestOptions, signal });
  if (!response.ok) throw new Error('Commons lookup failed');
  return response.json() as Promise<T>;
}

async function wikidataLinks(id: string, signal?: AbortSignal) {
  const url = new URL(wikidataApi);
  url.search = new URLSearchParams({
    action: 'wbgetentities', ids: id, props: 'claims', format: 'json', origin: '*',
  }).toString();
  const body = await json<{ entities?: Record<string, { claims?: Record<string, Claim[]> }> }>(url, signal);
  const claims = body.entities?.[id]?.claims ?? {};
  const values = (property: string) => (claims[property] ?? [])
    .map((claim) => claim.mainsnak?.datavalue?.value).filter((value): value is string => typeof value === 'string');
  return {
    files: values('P18').map((name) => 'File:' + name.replaceAll('_', ' ')),
    category: values('P373')[0],
  };
}

/** The place's main Commons category, from Wikidata, to suggest when uploading. */
export async function wikidataCategory(id?: string) {
  const item = validWikidata(id);
  return item ? (await wikidataLinks(item)).category : undefined;
}

async function pages(parameters: Record<string, string>, signal?: AbortSignal) {
  const body = await json<{ query?: { pages?: Page[] } }>(commonsUrl({ action: 'query', ...imageProperties, ...parameters }, false), signal);
  return body.query?.pages ?? [];
}

function byTitles(titles: string[], signal?: AbortSignal) {
  return titles.length ? pages({ titles: titles.slice(0, 40).join('|') }, signal) : Promise.resolve([]);
}

/** Returns Commons photos for the place that the local photo index does not already have. */
export async function liveCommonsPhotos(place: { wikidata?: string }, reference: string | undefined, known: PlacePhoto[], signal?: AbortSignal) {
  if (!livePhotosEnabled) return [];
  const own = reference ? rememberedUploads(reference) : [];
  const wikidata = validWikidata(place.wikidata);
  if (!own.length && !wikidata) return [];
  const links = wikidata ? await wikidataLinks(wikidata, signal).catch(() => undefined) : undefined;
  const requests: Promise<Page[]>[] = [byTitles([...own, ...(links?.files ?? [])], signal)];
  if (links?.category) {
    requests.push(pages({
      generator: 'categorymembers', gcmtitle: 'Category:' + links.category, gcmtype: 'file',
      gcmsort: 'timestamp', gcmdir: 'desc', gcmlimit: '12',
    }, signal));
  }
  if (wikidata) {
    requests.push(pages({ generator: 'search', gsrsearch: 'haswbstatement:P180=' + wikidata, gsrnamespace: '6', gsrlimit: '12' }, signal));
  }
  const results = await Promise.allSettled(requests);
  const seen = new Set(known.map((photo) => commonsKey(photo.source)));
  const found = new Map<string, PlacePhoto>();
  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    for (const page of result.value) {
      if (!page.title || !photoFile.test(page.title)) continue;
      const photo = commonsPhoto(page.imageinfo?.[0]);
      if (!photo) continue;
      const key = commonsKey(photo.source);
      if (!seen.has(key) && !found.has(key)) found.set(key, photo);
    }
  }
  // Keep this browser's own uploads first, in upload order.
  const order = new Map(own.map((title, index) => [title.toLowerCase(), index]));
  return [...found.values()].sort((a, b) => (order.get(commonsKey(a.source)) ?? Infinity) - (order.get(commonsKey(b.source)) ?? Infinity))
    .slice(0, 24);
}
