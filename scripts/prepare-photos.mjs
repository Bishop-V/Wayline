import { createHash } from 'node:crypto';
import { mkdir, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { downloadWikimedia, queryWikimedia } from './wikimedia.mjs';

const galleryLimit = 6;
const linkedPhoto = 0;
const wikidataPhoto = 1;
const categoryPhoto = 2;

function chunks(items, size) {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
}

function commonsFile(value) {
  if (!value) return;
  let title = value.trim();
  if (/^https?:\/\//i.test(title)) {
    try {
      const url = new URL(title);
      if (url.hostname === 'commons.wikimedia.org' && url.pathname.startsWith('/wiki/')) {
        title = decodeURIComponent(url.pathname.slice(6)).replace(/^Special:FilePath\//i, 'File:');
      } else if (url.hostname === 'upload.wikimedia.org') {
        const path = url.pathname.match(/^\/wikipedia\/commons\/(?:thumb\/)?[a-f]\/[a-f]{2}\/([^/]+)/);
        if (!path) return;
        title = 'File:' + decodeURIComponent(path[1]);
      }
    } catch { return; }
  }
  return /^File:[^|;#]+$/i.test(title) ? 'File:' + title.slice(5).replaceAll('_', ' ') : undefined;
}

function key(title) {
  return title.replaceAll('_', ' ').trim();
}

function commonsCategory(value) {
  const name = value?.trim();
  if (name?.startsWith('Category:')) return name;
  if (!name?.startsWith('https://commons.wikimedia.org/wiki/Category:')) return;
  try { return decodeURIComponent(new URL(name).pathname.slice('/wiki/'.length)); }
  catch { return; }
}

function text(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/<[^>]*>/g, '').replaceAll('&amp;', '&').replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'").replaceAll('&nbsp;', ' ').trim();
}

function captureDate(value) {
  const match = /^(\d{4})(?:[-:](\d{2})(?:[-:](\d{2}))?)?(?=$|[T ])/.exec(text(value));
  if (!match) return;
  const [, year, month, day] = match;
  const iso = [year, month ?? '01', day ?? '01'].join('-');
  const date = new Date(iso + 'T00:00:00Z');
  if (Number.isFinite(+date) && date.toISOString().startsWith(iso)) return [year, month, day].filter(Boolean).join('-');
}

function eligiblePhoto(page) {
  const image = page.imageinfo?.[0];
  const metadata = image?.extmetadata;
  const license = metadata?.LicenseShortName?.value ?? '';
  if (!image?.thumburl || !/^(CC0|CC BY(?:-SA)? |Public domain|PDM)/i.test(license)) return;
  const author = text(metadata?.Attribution?.value || metadata?.Artist?.value);
  if (/^CC BY/i.test(license) && !author) return;
  const source = image.descriptionurl;
  let url;
  try {
    url = new URL(image.thumburl);
    if (url.protocol !== 'https:' || !['upload.wikimedia.org', 'thumb.wikimedia.org'].includes(url.hostname)) return;
    if (!source || new URL(source).origin !== 'https://commons.wikimedia.org') return;
  } catch { return; }
  const licenseUrl = metadata?.LicenseUrl?.value;
  const taken = captureDate(metadata?.DateTimeOriginal?.value)
    ?? captureDate(image.commonmetadata?.find((item) => item.name === 'DateTimeOriginal')?.value);
  return {
    title: page.title,
    url,
    pixels: (image.thumbwidth || 0) * (image.thumbheight || 0),
    attribution: { source, author, license, taken, licenseUrl: licenseUrl?.startsWith('https://creativecommons.org/') ? licenseUrl : undefined },
  };
}

async function localPhoto({ url, attribution }, directory) {
  const id = createHash('sha256').update(url.pathname).digest('hex').slice(0, 20);
  const extensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
  let name;
  for (const extension of Object.values(extensions)) {
    const candidate = id + '.' + extension;
    if (await stat(join(directory, candidate)).then((file) => file.isFile(), () => false)) { name = candidate; break; }
  }
  if (!name) {
    const response = await downloadWikimedia(url);
    const extension = extensions[response.headers.get('content-type')?.split(';')[0]];
    if (!extension) { await response.body?.cancel(); return; }
    name = id + '.' + extension;
    const path = join(directory, name);
    await writeFile(path + '.part', new Uint8Array(await response.arrayBuffer()));
    await rename(path + '.part', path);
  }
  return { file: name, ...attribution };
}

async function listCategoryFiles(category) {
  const files = [];
  let continuation;
  do {
    const response = await queryWikimedia('https://commons.wikimedia.org', {
      action: 'query', list: 'categorymembers', cmtitle: category, cmtype: 'file', cmlimit: 'max', ...continuation,
    });
    for (const { title } of response.query?.categorymembers ?? []) {
      if (/\.(?:jpe?g|png|webp)$/i.test(title)) files.push(title);
    }
    continuation = response.continue;
  } while (continuation);
  return files;
}

function comparePhotos(a, b) {
  return a.priority - b.priority
    || (b.attribution.taken ?? '').localeCompare(a.attribution.taken ?? '')
    || b.pixels - a.pixels
    || (a.title < b.title ? -1 : Number(a.title > b.title));
}

export async function preparePlacePhotos(catalog, output, directory, source = 'local') {
  if (source === 'local') await mkdir(directory, { recursive: true });
  const savePhoto = source === 'wikimedia'
    ? async ({ url, attribution }) => ({ url: url.href, ...attribution })
    : (photo) => localPhoto(photo, directory);
  const ids = [...new Set(catalog.map((place) => place.wikidata).filter(Boolean))];
  const wikidata = new Map();
  for (const batch of chunks(ids, 40)) {
    const response = await queryWikimedia('https://www.wikidata.org', { action: 'wbgetentities', ids: batch.join('|'), props: 'claims|sitelinks', sitefilter: 'commonswiki' });
    for (const [id, entity] of Object.entries(response.entities)) {
      const files = wikidataClaims(entity.claims?.P18).flatMap(({ rank, mainsnak }) => {
        const title = commonsFile('File:' + mainsnak.datavalue.value);
        return title ? [{ title, priority: rank === 'preferred' ? linkedPhoto : wikidataPhoto }] : [];
      });
      const categories = [commonsCategory(entity.sitelinks?.commonswiki?.title),
        ...wikidataClaims(entity.claims?.P373).map(({ mainsnak }) => commonsCategory('Category:' + mainsnak.datavalue.value))];
      wikidata.set(id, { files, categories });
    }
  }
  const referenced = catalog.map((place) => {
    const entity = wikidata.get(place.wikidata);
    const direct = [commonsFile(place.commons), commonsFile(place.image)].filter(Boolean).map((title) => ({ title, priority: linkedPhoto }));
    const categories = [...new Set([commonsCategory(place.commons), ...(entity?.categories ?? [])].filter(Boolean).map(key))];
    return { osm: place.osm, files: [...direct, ...(entity?.files ?? [])], categories };
  }).filter(({ files, categories }) => files.length || categories.length);

  const categories = new Map();
  for (const batch of chunks([...new Set(referenced.flatMap((place) => place.categories))], 3)) {
    await Promise.all(batch.map(async (category) => {
      categories.set(category, await listCategoryFiles(category));
    }));
  }
  for (const place of referenced) {
    for (const category of place.categories) {
      for (const title of categories.get(category)) place.files.push({ title, priority: categoryPhoto });
    }
  }
  const files = [...new Set(referenced.flatMap((place) => place.files.map(({ title }) => key(title))))];
  console.log(`Checking ${files.length.toLocaleString()} Wikimedia Commons photos for place galleries`);
  const photos = new Map();
  const aliases = new Map();
  for (const batch of chunks(files, 30)) {
    const response = await queryWikimedia('https://commons.wikimedia.org', {
      action: 'query', titles: batch.join('|'), redirects: '1', prop: 'imageinfo',
      iiprop: 'url|extmetadata|commonmetadata', iiurlwidth: source === 'wikimedia' ? '960' : '640',
      iiextmetadatafilter: 'Attribution|Artist|LicenseShortName|LicenseUrl|DateTimeOriginal',
    });
    for (const page of response.query?.pages ?? []) {
      const photo = eligiblePhoto(page);
      if (photo) photos.set(key(page.title), photo);
    }
    for (const { from, to } of [...(response.query?.normalized ?? []), ...(response.query?.redirects ?? [])]) {
      if (key(from) !== key(to)) aliases.set(key(from), key(to));
    }
  }

  function canonicalTitle(title) {
    let canonical = key(title);
    const seen = new Set();
    while (aliases.has(canonical) && !seen.has(canonical)) {
      seen.add(canonical);
      canonical = aliases.get(canonical);
    }
    return canonical;
  }

  const savedPhotos = new Map();
  const entries = [];
  for (const batch of chunks(referenced, 3)) {
    const galleries = await Promise.all(batch.map(async ({ osm, files }) => {
      const candidates = new Map();
      for (const { title, priority } of files) {
        const canonical = canonicalTitle(title);
        const photo = photos.get(canonical);
        if (photo && priority < (candidates.get(canonical)?.priority ?? Infinity)) {
          candidates.set(canonical, { ...photo, priority });
        }
      }
      const gallery = [];
      for (const photo of [...candidates.values()].sort(comparePhotos)) {
        let savedPhoto = savedPhotos.get(photo.title);
        if (!savedPhoto) {
          savedPhoto = savePhoto(photo).catch((error) => {
            console.warn('Photo unavailable for ' + photo.title + ': ' + error.message);
          });
          savedPhotos.set(photo.title, savedPhoto);
        }
        const saved = await savedPhoto;
        if (saved) gallery.push(saved);
        if (gallery.length === galleryLimit) break;
      }
      return [osm, gallery];
    }));
    entries.push(...galleries.filter(([, gallery]) => gallery.length));
  }
  const index = Object.fromEntries(entries);
  await writeFile(output + '.part', JSON.stringify(index) + '\n');
  await rename(output + '.part', output);
  console.log(`Prepared licensed photographs for ${Object.keys(index).length} places`);
}

function wikidataClaims(claims = []) {
  return claims.filter((claim) => claim.rank !== 'deprecated' && typeof claim.mainsnak?.datavalue?.value === 'string');
}
