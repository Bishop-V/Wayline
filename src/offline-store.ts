// The areas kept on this device: what is installed, and installing, updating and removing them. A server lists its
// areas under /packs; each is a set of files named after their contents. Everything here is in the browser's Cache
// Storage, and public/offline-worker.js reads the same caches, so the names below appear there too.
import type { components } from '../clients/typescript/schema';
import { recordCache } from './offline-menu';
import { getJson, thisSite } from './server-api';

export type PackSummary = components['schemas']['PackSummary'];
export type PackManifest = components['schemas']['PackManifest'];
type PackPart = components['schemas']['PackPart'];
type PartKind = components['schemas']['PackPartKind'];

/** The layout of the packs' files that this app reads. */
const packFormat = 1;
/** The parts this app has a use for. */
const usedParts: readonly PartKind[] = ['map', 'map-assets', 'places'];

const site = thisSite();
const prefix = 'wayline-offline:' + site.pathname + ':';
// `recordCache` holds one small entry for each installed area, and one for the saved copy of the app.
/** The files the app reads itself, by their SHA-256. */
const fileCache = prefix + 'files';
/** Each version of the app, and each set of fonts and icons, has a cache of its own, by the addresses they load from. */
const appCache = (version: string) => prefix + 'app:' + version;
const assetCache = (hash: string) => prefix + 'assets:' + hash;

const packRecord = (id: string) => new URL('offline/packs/' + encodeURIComponent(id), site).href;
const appRecord = new URL('offline/app', site).href;
const fileUrl = (hash: string) => new URL('offline/files/' + hash, site).href;

/** The server's areas, or none when it has none this app can read. */
export async function availablePacks(signal?: AbortSignal): Promise<PackSummary[]> {
  const { format, packs } = await getJson(site, '/api/wayline/v1/packs', { signal, cache: 'no-cache' });
  return format === packFormat ? packs : [];
}

let installed: Promise<PackManifest[]> | undefined;
const watchers = new Set<() => void>();

/** The areas on this device. */
export function installedPacks(): Promise<PackManifest[]> {
  installed ??= readPacks().catch(() => { installed = undefined; return []; });
  return installed;
}

/** Calls back when an area is added, updated or removed. */
export function onPacksChange(changed: () => void) {
  watchers.add(changed);
}

async function readPacks(): Promise<PackManifest[]> {
  if (!('caches' in globalThis) || !(await caches.has(recordCache))) return [];
  const records = await caches.open(recordCache);
  const found = await Promise.all((await records.keys())
    .filter(({ url }) => url.startsWith(packRecord('')))
    .map(async (request) => (await records.match(request))?.json() as Promise<PackManifest>));
  return found.filter((pack) => pack?.format === packFormat);
}

const usedIn = (pack: PackManifest) => pack.parts.filter(({ kind }) => usedParts.includes(kind));

/** The bytes an area takes, or would take, to download: the parts this app uses that aren't on the device yet. */
export async function downloadSize(pack: PackManifest) {
  const missing = await Promise.all(usedIn(pack).map(async (part) => (await stored(part) ? 0 : part.size_bytes)));
  return missing.reduce((total, size) => total + size, 0);
}

export const fetchManifest = (id: string, signal?: AbortSignal) =>
  getJson(site, '/api/wayline/v1/packs/{id}/manifest', { params: { id }, signal, cache: 'no-cache' });

/** Whether two versions of an area hold the same files, as far as this app uses them. */
export const sameFiles = (a: PackManifest, b: PackManifest) => {
  const files = (pack: PackManifest) => usedIn(pack).map(({ sha256 }) => sha256).sort().join();
  return files(a) === files(b);
};

/** A file of an installed area, read from the disk as it is needed. */
export async function packFile(pack: PackManifest, kind: PartKind): Promise<Blob | undefined> {
  const part = pack.parts.find((item) => item.kind === kind);
  return part && (await caches.match(fileUrl(part.sha256), { cacheName: fileCache }))?.blob();
}

async function stored(part: PackPart) {
  if (part.kind === 'map-assets') return !!(await caches.match(fileUrl(part.sha256), { cacheName: assetCache(part.sha256) }));
  return !!(await caches.match(fileUrl(part.sha256), { cacheName: fileCache }));
}

const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
const digest = async (bytes: BufferSource) => hex(await crypto.subtle.digest('SHA-256', bytes));

/** How often a download that breaks off goes on from where it was before it gives up. */
const retries = 4;

/** Downloads a part, going on from where it stopped when the connection drops, and checks it. */
async function download(part: PackPart, progress: (bytes: number) => void, signal: AbortSignal) {
  const url = new URL('api/wayline/v1/packs/files/' + encodeURIComponent(part.file), site);
  const bytes = new Uint8Array(part.size_bytes);
  let received = 0;
  for (let failures = 0; received < bytes.length;) {
    const before = received;
    try {
      const response = await fetch(url, {
        signal, credentials: 'omit', cache: 'no-store', headers: received ? { Range: 'bytes=' + received + '-' } : {},
      });
      if (response.status === 404) throw new OfflineError('This area has just changed. Try again.');
      if (!response.ok || !response.body) throw new Error('The server answered ' + response.status);
      if (response.status !== 206) received = 0;
      const reader = response.body.getReader();
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
        if (received + chunk.value.length > bytes.length) throw new OfflineError('The download was damaged. Try again.');
        bytes.set(chunk.value, received);
        received += chunk.value.length;
        progress(received);
      }
    } catch (error) {
      if (signal.aborted || error instanceof OfflineError) throw error;
      // Still getting somewhere, so keep going; otherwise wait a little longer each time.
      failures = received > before ? 1 : failures + 1;
      if (failures > retries) throw new OfflineError('The download stopped. Check your connection and try again.');
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** failures));
    }
  }
  if (await digest(bytes) !== part.sha256) throw new OfflineError('The download was damaged. Try again.');
  return bytes;
}

/** Something to tell the person, in words they can use. */
export class OfflineError extends Error {}

/** The files in an uncompressed tar archive: a 512-byte header with the name and size, then the contents. */
export function* tarFiles(bytes: Uint8Array): Generator<{ name: string; contents: Uint8Array }> {
  const text = (from: number, length: number) => {
    const field = bytes.subarray(from, from + length);
    const end = field.indexOf(0);
    return new TextDecoder().decode(end < 0 ? field : field.subarray(0, end));
  };
  for (let at = 0; at + 512 <= bytes.length && bytes[at];) {
    const folder = text(at + 345, 155);
    const size = parseInt(text(at + 124, 12).trim() || '0', 8);
    const type = text(at + 156, 1) || '0';
    if (type === '0') yield { name: (folder && folder + '/') + text(at, 100), contents: bytes.subarray(at + 512, at + 512 + size) };
    at += 512 + Math.ceil(size / 512) * 512;
  }
}

const contentTypes: Record<string, string> = { json: 'application/json', png: 'image/png', pbf: 'application/x-protobuf' };

const unpacked = (packed: Uint8Array<ArrayBuffer>) => new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'));

/** Puts the map's fonts and icons where the map asks for them, for the offline worker to answer with. */
async function unpackAssets(part: PackPart, packed: Uint8Array<ArrayBuffer>) {
  const archive = new Uint8Array(await new Response(unpacked(packed)).arrayBuffer());
  const cache = await caches.open(assetCache(part.sha256));
  for (const { name, contents } of tarFiles(archive)) {
    const type = contentTypes[name.slice(name.lastIndexOf('.') + 1)] ?? 'text/plain';
    const path = name.split('/').map(encodeURIComponent).join('/');
    await cache.put(new URL('maps/' + path, site).href, new Response(contents.slice(), { headers: { 'Content-Type': type } }));
  }
  // Written last, so an archive that was only partly unpacked is unpacked again.
  await cache.put(fileUrl(part.sha256), new Response());
}

/** Only one tab changes what is on the device at a time. */
async function alone<T>(work: () => Promise<T>): Promise<T> {
  if (!navigator.locks) return work();
  return navigator.locks.request(prefix + 'change', { ifAvailable: true }, (lock) => {
    if (!lock) throw new OfflineError('Another tab is changing your offline maps. Try again when it is done.');
    return work();
  });
}

/**
 * Downloads an area, or the parts of it that changed. The version on the device stays in use until every part of the
 * new one is here and checked, so stopping halfway loses nothing, and what did arrive isn't downloaded again.
 */
export function installPack(id: string, progress: (received: number, total: number) => void, signal: AbortSignal) {
  return alone(async () => {
    const pack = await fetchManifest(id, signal);
    if (pack.format !== packFormat) throw new OfflineError('Reload the page to download this area.');
    const total = await downloadSize(pack);
    const space = await navigator.storage?.estimate?.().catch(() => undefined);
    if (space?.quota !== undefined && space.quota - (space.usage ?? 0) < total) {
      throw new OfflineError('There isn’t enough space on this device for this area.');
    }
    let done = 0;
    progress(0, total);
    try {
      for (const part of usedIn(pack)) {
        if (await stored(part)) continue;
        const bytes = await download(part, (received) => progress(done + received, total), signal);
        if (part.kind === 'map-assets') await unpackAssets(part, bytes);
        else await (await caches.open(fileCache)).put(fileUrl(part.sha256), new Response(part.file.endsWith('.gz') ? unpacked(bytes) : bytes));
        done += part.size_bytes;
      }
      await saveApp(signal);
      signal.throwIfAborted();
      await navigator.serviceWorker.register(new URL('offline-worker.js', site), { scope: site.pathname });
      // One entry changes, so the device has the old version or the new one, never a mix.
      await (await caches.open(recordCache)).put(packRecord(id), Response.json(pack));
    } catch (error) {
      if (error instanceof DOMException && error.name === 'QuotaExceededError') {
        throw new OfflineError('There isn’t enough space on this device for this area.');
      }
      throw error;
    }
    changed();
    await tidy();
    // Asks the browser not to clear the maps when the device runs low on space. Some browsers put that to the
    // person, so the finished download doesn't wait for an answer.
    void navigator.storage?.persist?.().catch(() => false);
  });
}

export function removePack(id: string) {
  return alone(async () => {
    await (await caches.open(recordCache)).delete(packRecord(id));
    changed();
    await tidy();
  });
}

function changed() {
  installed = undefined;
  for (const watcher of watchers) watcher();
}

/** Deletes files that no installed area needs, and everything once there is none. */
async function tidy() {
  const packs = await readPacks();
  const parts = packs.flatMap(usedIn);
  const app = packs.length ? await savedApp() : undefined;
  const keep = new Set(packs.length
    ? [recordCache, fileCache, ...(app ? [appCache(app)] : []), ...parts.map(({ sha256 }) => assetCache(sha256))]
    : []);
  for (const name of await caches.keys()) {
    if (name.startsWith(prefix) && !keep.has(name)) await caches.delete(name);
  }
  if (!packs.length) {
    await (await navigator.serviceWorker.getRegistration(site))?.unregister();
    return;
  }
  const wanted = new Set(parts.map(({ sha256 }) => fileUrl(sha256)));
  const files = await caches.open(fileCache);
  for (const request of await files.keys()) {
    if (!wanted.has(request.url)) await files.delete(request);
  }
}

async function savedApp(): Promise<string | undefined> {
  const record = await caches.match(appRecord, { cacheName: recordCache });
  return record && ((await record.json()) as { version: string }).version;
}

/** Saves the app itself, so the page opens without a connection. A new version replaces the old one once it is whole. */
async function saveApp(signal?: AbortSignal) {
  const response = await fetch(new URL('offline-assets.json', site), { cache: 'no-store', signal });
  if (!response.ok) throw new OfflineError('This site can’t be saved for use offline.');
  const { version, files, hashes } = await response.json() as { version: string; files: string[]; hashes: Record<string, string> };
  const previous = await savedApp();
  if (previous === version) return;
  const old = previous === undefined ? undefined : await caches.open(appCache(previous));
  const cache = await caches.open(appCache(version));
  const waiting = files.filter((file) => !file.startsWith('maps/'));
  // Six at once, as browsers do for a page.
  let failure: unknown;
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let file = waiting.pop(); file !== undefined; file = waiting.pop()) {
      const url = new URL(file, site).href;
      if (await cache.match(url)) continue;
      // Files in assets/ carry a hash in their name, so the same name is the same file.
      let copy = file.startsWith('assets/') ? await old?.match(url) : undefined;
      if (!copy) {
        copy = await fetch(url, { cache: 'no-cache', signal });
        if (!copy.ok || await digest(await copy.clone().arrayBuffer()) !== hashes[file]) {
          throw new OfflineError('The app changed during the download. Reload the page and try again.');
        }
      }
      await cache.put(url, copy);
    }
  }).map((worker) => worker.catch((error: unknown) => {
    // One failure ends the save: start no more files, and let those under way finish before giving up the lock.
    failure ??= error;
    waiting.length = 0;
  })));
  if (failure !== undefined) throw failure;
  await (await caches.open(recordCache)).put(appRecord, Response.json({ version }));
  if (previous !== undefined) await caches.delete(appCache(previous));
}

/** Keeps the saved app the same as the one the site serves, for people with an area on their device. */
export async function refreshSavedApp() {
  if (navigator.onLine === false || !(await installedPacks()).length) return;
  await alone(() => saveApp());
}
