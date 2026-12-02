import { createHash } from 'node:crypto';
import { mkdir, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

const agent = process.env.WIKIMEDIA_USER_AGENT || 'Wayline/0.1 (OpenStreetMap place photo importer)';

function chunks(items, size) {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
}

async function download(url) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(url, { headers: { 'User-Agent': agent }, signal: AbortSignal.timeout(20000), redirect: 'error' });
    if (response.ok) return response;
    if (![429, 503].includes(response.status) || attempt === 2) throw new Error('Wikimedia returned HTTP ' + response.status);
    await response.body?.cancel();
    const wait = Number(response.headers.get('retry-after')) || 2 ** attempt;
    await setTimeout(Math.min(wait, 30) * 1000);
  }
}

async function query(host, parameters) {
  const url = new URL('/w/api.php', host);
  url.search = new URLSearchParams({ format: 'json', formatversion: '2', ...parameters });
  const result = await (await download(url)).json();
  if (result.error) throw new Error(result.error.info);
  return result;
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

function text(value) {
  return (value ?? '').replace(/<[^>]*>/g, '').replaceAll('&amp;', '&').replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'").replaceAll('&nbsp;', ' ').trim();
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
    const response = await download(url);
    const extension = extensions[response.headers.get('content-type')?.split(';')[0]];
    if (!extension) { await response.body?.cancel(); return; }
    name = id + '.' + extension;
    const path = join(directory, name);
    await writeFile(path + '.part', new Uint8Array(await response.arrayBuffer()));
    await rename(path + '.part', path);
  }
  const licenseUrl = metadata?.LicenseUrl?.value;
  return { file: name, source, author, license, licenseUrl: licenseUrl?.startsWith('https://creativecommons.org/') ? licenseUrl : undefined };
}

export async function preparePlacePhotos(catalog, output, directory) {
  await mkdir(directory, { recursive: true });
  const direct = new Map(catalog.map((place) => [place.osm, commonsFile(place.commons) ?? commonsFile(place.image)]));
  const ids = [...new Set(catalog.filter((place) => !direct.get(place.osm)).map((place) => place.wikidata).filter(Boolean))];
  const wikidata = new Map();
  for (const batch of chunks(ids, 40)) {
    const response = await query('https://www.wikidata.org', { action: 'wbgetentities', ids: batch.join('|'), props: 'claims' });
    for (const [id, entity] of Object.entries(response.entities)) {
      const claims = entity.claims?.P18 ?? [];
      const filenames = claims.filter((claim) => claim.rank !== 'deprecated' && typeof claim.mainsnak?.datavalue?.value === 'string');
      const claim = filenames.find((item) => item.rank === 'preferred') ?? filenames[0];
      if (claim) wikidata.set(id, 'File:' + claim.mainsnak.datavalue.value);
    }
  }
  const referenced = catalog.map((place) => [place.osm, direct.get(place.osm) ?? wikidata.get(place.wikidata)]).filter(([, file]) => file);
  const files = [...new Set(referenced.map(([, file]) => file))];
  const photos = new Map();
  for (const batch of chunks(files, 12)) {
    const response = await query('https://commons.wikimedia.org', {
      action: 'query', titles: batch.join('|'), redirects: '1', prop: 'imageinfo',
      iiprop: 'url|extmetadata', iiurlwidth: '640', iiextmetadatafilter: 'Attribution|Artist|LicenseShortName|LicenseUrl',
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
  const index = Object.fromEntries(referenced.flatMap(([osm, file]) => {
    const photo = photos.get(key(file));
    return photo ? [[osm, photo]] : [];
  }));
  await writeFile(output + '.part', JSON.stringify(index) + '\n');
  await rename(output + '.part', output);
  console.log(`Prepared licensed photographs for ${Object.keys(index).length} places`);
}
