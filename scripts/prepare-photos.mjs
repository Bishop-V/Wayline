import { createHash } from 'node:crypto';
import { mkdir, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { downloadWikimedia, queryWikimedia } from './wikimedia.mjs';

const galleryLimit = 6;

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
  return title.replaceAll('_', ' ').toLowerCase();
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

async function localPhoto(page, directory) {
  const image = page.imageinfo?.[0];
  const metadata = image?.extmetadata;
  const license = metadata?.LicenseShortName?.value ?? '';
  if (!image?.thumburl || !/^(CC0|CC BY(?:-SA)? |Public domain|PDM)/i.test(license)) return;
  const url = new URL(image.thumburl);
  if (url.protocol !== 'https:' || !['upload.wikimedia.org', 'thumb.wikimedia.org'].includes(url.hostname)) return;
  const author = text(metadata?.Attribution?.value || metadata?.Artist?.value);
  if (/^CC BY/i.test(license) && !author) return;
  const source = image.descriptionurl;
  if (!source || new URL(source).origin !== 'https://commons.wikimedia.org') return;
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
  const licenseUrl = metadata?.LicenseUrl?.value;
  const taken = captureDate(metadata?.DateTimeOriginal?.value)
    ?? captureDate(image.commonmetadata?.find((item) => item.name === 'DateTimeOriginal')?.value);
  return { file: name, source, author, license, taken, licenseUrl: licenseUrl?.startsWith('https://creativecommons.org/') ? licenseUrl : undefined };
}

export async function preparePlacePhotos(catalog, output, directory) {
  await mkdir(directory, { recursive: true });
  const ids = [...new Set(catalog.map((place) => place.wikidata).filter(Boolean))];
  const wikidata = new Map();
  for (const batch of chunks(ids, 40)) {
    const response = await queryWikimedia('https://www.wikidata.org', { action: 'wbgetentities', ids: batch.join('|'), props: 'claims|sitelinks', sitefilter: 'commonswiki' });
    for (const [id, entity] of Object.entries(response.entities)) {
      const files = wikidataValues(entity.claims?.P18).map((name) => commonsFile('File:' + name)).filter(Boolean);
      const category = commonsCategory(entity.sitelinks?.commonswiki?.title)
        ?? wikidataValues(entity.claims?.P373).map((name) => commonsCategory('Category:' + name)).find(Boolean);
      wikidata.set(id, { files, category });
    }
  }
  const referenced = catalog.map((place) => {
    const entity = wikidata.get(place.wikidata);
    const files = [commonsFile(place.commons), commonsFile(place.image), ...(entity?.files ?? [])].filter(Boolean);
    return { osm: place.osm, files, category: commonsCategory(place.commons) ?? entity?.category };
  }).filter(({ files, category }) => files.length || category);

  const categories = new Map();
  for (const batch of chunks([...new Set(referenced.map(({ category }) => category).filter(Boolean))], 3)) {
    await Promise.all(batch.map(async (category) => {
      const response = await queryWikimedia('https://commons.wikimedia.org', {
        action: 'query', list: 'categorymembers', cmtitle: category, cmtype: 'file', cmlimit: '18',
      });
      const files = (response.query?.categorymembers ?? []).map(({ title }) => title)
        .filter((title) => /\.(?:jpe?g|png|webp)$/i.test(title));
      categories.set(category, files);
    }));
  }
  for (const place of referenced) {
    const files = [...place.files, ...(categories.get(place.category) ?? [])];
    place.files = [...new Map(files.map((file) => [key(file), file])).values()].slice(0, galleryLimit);
  }
  const files = [...new Set(referenced.flatMap((place) => place.files))];
  console.log(`Checking ${files.length.toLocaleString()} Wikimedia Commons photos for place galleries`);
  const photos = new Map();
  for (const batch of chunks(files, 12)) {
    const response = await queryWikimedia('https://commons.wikimedia.org', {
      action: 'query', titles: batch.join('|'), redirects: '1', prop: 'imageinfo',
      iiprop: 'url|extmetadata|commonmetadata', iiurlwidth: '640', iiextmetadatafilter: 'Attribution|Artist|LicenseShortName|LicenseUrl|DateTimeOriginal',
    });
    for (const part of chunks(response.query?.pages ?? [], 2)) {
      await Promise.all(part.map(async (page) => {
        try {
          const photo = await localPhoto(page, directory);
          if (photo) photos.set(key(page.title), photo);
        } catch (error) {
          console.warn('Photo unavailable for ' + page.title + ': ' + error.message);
        }
      }));
    }
    for (const alias of [...(response.query?.redirects ?? []), ...(response.query?.normalized ?? [])].reverse()) {
      const photo = photos.get(key(alias.to));
      if (photo) photos.set(key(alias.from), photo);
    }
  }
  const index = Object.fromEntries(referenced.flatMap(({ osm, files }) => {
    const gallery = [...new Set(files.map((file) => photos.get(key(file))).filter(Boolean))];
    return gallery.length ? [[osm, gallery]] : [];
  }));
  await writeFile(output + '.part', JSON.stringify(index) + '\n');
  await rename(output + '.part', output);
  console.log(`Prepared licensed photographs for ${Object.keys(index).length} places`);
}

function wikidataValues(claims = []) {
  const accepted = claims.filter((claim) => claim.rank !== 'deprecated' && typeof claim.mainsnak?.datavalue?.value === 'string');
  return [...accepted.filter((claim) => claim.rank === 'preferred'), ...accepted.filter((claim) => claim.rank !== 'preferred')]
    .map((claim) => claim.mainsnak.datavalue.value);
}
