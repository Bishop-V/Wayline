// Looks up current Commons photos for a place, so new uploads appear before the next photo import.
// This site's Wayline server is asked first; until it runs the places module, or for places outside
// its data, the browser asks Wikidata and Commons itself. Those requests are anonymous, carry no
// cookies or referrer, and only run for places linked to Wikidata or places this browser uploaded to.
import contribute from '../config/contribute.json';
import { commonsKey, commonsPhoto, validWikidata } from './commons-file';
import { rememberedUploads } from './uploaded-photos';
import { isNamedArea } from './place-description';
import { placePhotos, serverPlaceId } from './places';
import type { Place, PlacePhoto, Point } from './places';
import { serverHolds } from './server-area';
import { serverPlacePhotos, thisSite } from './server-api';
import type { PlacePhotos } from './server-api';
import { apiHeaders, commonsUrl, wikidataApi } from './wikimedia-auth';
import { visitorLanguage } from './language';

type Claim = { mainsnak?: { datavalue?: { value?: unknown } } };
type Page = { title?: string; imageinfo?: Parameters<typeof commonsPhoto>[0][] };

const imageProperties = {
  prop: 'imageinfo',
  iiprop: 'url|extmetadata',
  iiurlwidth: '960',
  iiextmetadatafilter: 'LicenseShortName|LicenseUrl|Artist|Attribution|DateTimeOriginal',
  iiextmetadatalanguage: visitorLanguage(),
};
const photoFile = /\.(?:jpe?g|png|webp)$/i;
// A named area's files include charts, maps and flags, so only JPEGs not named as one of those are shown for it
// (matches the server's `is_area_photo`).
const areaPhotoFile = /\.jpe?g$/i;
const notPhotoName = /(?<![\p{L}\p{N}])(?:charts?|diagrams?|graph|maps?|locator|flags?|logos?|emblem|coat[ _]of[ _]arms)(?![\p{L}\p{N}])/iu;
const isAreaPhoto = (title: string) => areaPhotoFile.test(title) && !notPhotoName.test(title);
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

function photosOn(found: Page[]) {
  return found.flatMap((page) => {
    const photo = page.title && photoFile.test(page.title) ? commonsPhoto(page.imageinfo?.[0]) : undefined;
    return photo ? [photo] : [];
  });
}

/** The photos in a Wayline server's answer, in the form the place page shows. */
export function photosFromServer(answer: PlacePhotos): PlacePhoto[] {
  return answer.photos.map((photo) => ({
    url: photo.url,
    source: photo.page,
    author: photo.author ?? '',
    license: photo.license,
    licenseUrl: photo.license_url ?? undefined,
    taken: photo.taken ?? undefined,
  }));
}

/** The place's photos from this site's Wayline server, or undefined when it can't say. */
async function serverPhotos(place: PhotoPlace, signal?: AbortSignal, send?: typeof fetch) {
  const id = place.id === undefined ? undefined : serverPlaceId({ id: place.id, osm: place.osm });
  if (!id || !await serverHolds(place.point, send)) return;
  try {
    const timeout = AbortSignal.timeout(8000);
    const answer = await serverPlacePhotos(thisSite(), id, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, fetch: send });
    return photosFromServer(answer);
  } catch {
    return;
  }
}

type PhotoPlace = { id?: string; osm?: string; wikidata?: string; point?: Point; kind?: string };

/** Returns Commons photos for the place that the local photo index does not already have. */
export async function liveCommonsPhotos(place: PhotoPlace, reference: string | undefined, known: PlacePhoto[], signal?: AbortSignal, send?: typeof fetch) {
  if (!livePhotosEnabled) return [];
  const own = reference ? rememberedUploads(reference) : [];
  const area = Boolean(place.kind) && isNamedArea({ kind: place.kind! });
  // Enough files that the strip still fills after leaving out what isn't a photo.
  const perSearch = area ? '40' : '12';
  const wikidata = validWikidata(place.wikidata);
  const fromServer = await serverPhotos(place, signal, send);
  if (!own.length && !wikidata && !fromServer?.length) return [];
  // This browser's own uploads may be too new for the server's lists, so they're always looked up here.
  const requests: Promise<PlacePhoto[]>[] = [];
  if (fromServer) {
    if (own.length) requests.push(byTitles(own, signal).then(photosOn));
    requests.push(Promise.resolve(fromServer));
  } else {
    const links = wikidata ? await wikidataLinks(wikidata, signal).catch(() => undefined) : undefined;
    requests.push(byTitles([...own, ...(links?.files ?? [])], signal).then(photosOn));
    if (links?.category) {
      requests.push(pages({
        generator: 'categorymembers', gcmtitle: 'Category:' + links.category, gcmtype: 'file',
        gcmsort: 'timestamp', gcmdir: 'desc', gcmlimit: perSearch,
      }, signal).then(photosOn));
    }
    if (wikidata) {
      requests.push(pages({ generator: 'search', gsrsearch: 'haswbstatement:P180=' + wikidata, gsrnamespace: '6', gsrlimit: perSearch }, signal).then(photosOn));
    }
  }
  const results = await Promise.allSettled(requests);
  const seen = new Set(known.map((photo) => commonsKey(photo.source)));
  const found = new Map<string, PlacePhoto>();
  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    for (const photo of result.value) {
      const key = commonsKey(photo.source);
      // The server's list is checked too, as an older server may still send charts.
      if (area && !isAreaPhoto(decodeURIComponent(photo.source.split('/').pop() ?? ''))) continue;
      if (!seen.has(key) && !found.has(key)) found.set(key, photo);
    }
  }
  // Keep this browser's own uploads first, in upload order.
  const order = new Map(own.map((title, index) => [title.toLowerCase(), index]));
  return [...found.values()].sort((a, b) => (order.get(commonsKey(a.source)) ?? Infinity) - (order.get(commonsKey(b.source)) ?? Infinity))
    .slice(0, 24);
}

const coverLookups = new Map<string, Promise<PlacePhoto[]>>();

/**
 * The place's current Commons photos: from this site's Wayline server, or found through its Wikidata item. One lookup
 * per place is shared by the place page, its hover card and Recents, so they lead with the same photo as the strip.
 */
export function liveCoverPhotos(place: PhotoPlace): Promise<PlacePhoto[]> {
  const wikidata = validWikidata(place.wikidata);
  const serverId = place.id === undefined ? undefined : serverPlaceId({ id: place.id, osm: place.osm });
  const key = serverId ?? wikidata;
  if (!livePhotosEnabled || !key) return Promise.resolve([]);
  let lookup = coverLookups.get(key);
  if (!lookup) {
    lookup = liveCommonsPhotos({ ...place, wikidata }, undefined, []).catch(() => {
      coverLookups.delete(key);
      return [];
    });
    coverLookups.set(key, lookup);
  }
  return lookup;
}

/**
 * The photos to lead with wherever a place is shown with a picture: the photo index first, and for places it doesn't
 * cover (any city outside the imported area), the place's own Commons photos.
 */
export async function coverPhotos(place: Place): Promise<PlacePhoto[]> {
  const indexed = await placePhotos(place).catch(() => []);
  return indexed.length ? indexed : liveCoverPhotos(place);
}
