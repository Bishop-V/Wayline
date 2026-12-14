const scope = new URL(self.registration.scope);
// Keep the existing cache namespace so previously downloaded maps remain available.
const cachePrefix = 'bowmap:' + scope.pathname;
const metadataName = cachePrefix + 'metadata';
const contentName = cachePrefix + 'content';
const packPrefix = cachePrefix + 'pack:';
const pointerUrl = new URL('offline-version', scope);
const isAsset = (file) => /^(index\.html$|manifest\.webmanifest$|LICENSE\.txt$|THIRD-PARTY-NOTICES\.txt$|assets\/|icons\/|maps\/)/.test(file);
let transfer;
let currentPack;
let archiveBlob;

self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

function activePack() {
  currentPack ??= (async () => {
    const storage = await caches.open(metadataName);
    return (await storage.match(pointerUrl))?.json();
  })().catch((error) => {
    currentPack = undefined;
    throw error;
  });
  return currentPack;
}

const digestPattern = /^[a-f0-9]{64}$/;
const archivePattern = /\.([a-f0-9]{64})\.pmtiles$/;
const contentUrl = (hash) => new URL('offline-content/' + hash, scope);

async function matchesDigest(file, hash) {
  if (file?.status !== 200) return false;
  const bytes = await crypto.subtle.digest('SHA-256', await file.clone().arrayBuffer());
  const digest = Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return digest === hash;
}

async function preparePack(report) {
  const response = await fetch(new URL('offline-assets.json', scope), { cache: 'no-store' });
  if (!response.ok) throw new Error('The offline download is unavailable.');
  const manifest = await response.json();
  if (!/^[a-f0-9]{20}$/.test(manifest.version) || !Array.isArray(manifest.files)
    || !manifest.hashes || !Number.isSafeInteger(manifest.size) || manifest.size < 0) {
    throw new Error('The offline download manifest is invalid.');
  }

  const files = Object.fromEntries(manifest.files.map((file) => {
    const url = new URL(file, scope);
    const hash = manifest.hashes[file];
    if (typeof file !== 'string' || url.origin !== scope.origin || url.search || url.hash
      || decodeURIComponent(url.pathname) !== decodeURIComponent(scope.pathname) + file
      || !(isAsset(file) || file === 'offline-worker.js') || !digestPattern.test(hash)) {
      throw new Error('The offline download includes an invalid file.');
    }
    // Preserve response headers per URL even when files share the same bytes.
    return [url.href, hash];
  }));
  const pack = { key: packPrefix + manifest.version, size: manifest.size, files };
  const previous = await activePack();
  const legacy = previous && !previous.files ? await caches.open(previous.key) : undefined;
  const cache = await caches.open(contentName);
  const keys = new Set();
  let count = 0;
  const entries = Object.entries(files);
  let cursor = 0;
  // Six files download at once. After the first failure the others finish the file they're on and stop.
  let failure;
  const downloaders = Array.from({ length: Math.min(6, entries.length) }, async () => {
    while (!failure && cursor < entries.length) {
      const [href, hash] = entries[cursor++];
      try {
        const url = new URL(href);
        const key = cachedFileUrl(url, hash);
        keys.add(key.href);
        if (!(await cache.match(key))) {
          const oldUrl = new URL(url);
          oldUrl.pathname = oldUrl.pathname.replace(archivePattern, '.pmtiles');
          let file = await legacy?.match(oldUrl);
          if (!(await matchesDigest(file, hash))) {
            file = await fetch(url, { cache: 'no-store', redirect: 'error' });
            if (!(await matchesDigest(file, hash))) throw new Error('An offline map file changed during the download. Try updating again.');
          }
          await cache.put(key, file);
        }
        if (!failure) report({ progress: ++count, total: manifest.files.length });
      } catch (error) {
        failure ??= error;
      }
    }
  });
  await Promise.all(downloaders);
  if (failure) throw failure;

  const storage = await caches.open(metadataName);
  await storage.put(pointerUrl, Response.json(pack));
  currentPack = Promise.resolve(pack);
  // A failed or interrupted update only leaves reusable content behind.
  await Promise.allSettled([
    cache.keys().then((requests) => Promise.all(requests.filter(({ url }) => !keys.has(url)).map((request) => cache.delete(request)))),
    clearLegacyPacks(),
  ]);
  return pack;
}

function cachedFileUrl(url, hash) {
  const key = contentUrl(hash);
  key.searchParams.set('path', url.pathname);
  return key;
}

async function clearLegacyPacks() {
  for (const key of await caches.keys()) {
    if (key.startsWith(packPrefix)) await caches.delete(key);
  }
}

async function removePack() {
  await caches.delete(metadataName);
  currentPack = Promise.resolve(undefined);
  await caches.delete(contentName);
  await clearLegacyPacks();
  archiveBlob = undefined;
}

self.addEventListener('message', (event) => {
  const port = event.ports[0];
  const action = event.data?.action;
  if (!port || !['status', 'download', 'remove'].includes(action)) return;
  const respond = (value) => port.postMessage(value);
  const work = async () => {
    try {
      if (action === 'status') { respond({ pack: await activePack() }); return; }
      if (transfer) throw new Error('An offline map operation is already running.');
      transfer = action === 'download' ? preparePack(respond) : removePack();
      try { respond({ pack: await transfer }); }
      finally { transfer = undefined; }
    } catch (error) {
      const description = error.name === 'QuotaExceededError'
        ? 'This browser does not have enough storage for the map.'
        : error.message || 'The offline operation failed.';
      respond({ error: description });
    }
  };
  event.waitUntil(work());
});

async function offlineResponse(request, url) {
  const pack = await activePack();
  if (!pack) return;
  const target = request.mode === 'navigate' ? new URL('index.html', scope) : url;
  const hash = pack.files?.[target.href];
  const file = pack.files
    ? hash && await caches.match(cachedFileUrl(target, hash), { cacheName: contentName })
    : await caches.match(target, { cacheName: pack.key });
  if (!file) return;
  const range = request.headers.get('range');
  if (!range) return file;

  const key = target.href.endsWith('.pmtiles') ? hash ?? pack.key + target.href : undefined;
  if (key && archiveBlob?.key !== key) {
    archiveBlob = { key, value: file.blob().catch((error) => {
      if (archiveBlob?.key === key) archiveBlob = undefined;
      throw error;
    }) };
  }
  const blob = await (key ? archiveBlob.value : file.blob());
  const match = /^bytes=(\d+)-(\d*)$/.exec(range);
  const start = match ? Number(match[1]) : -1;
  const end = match?.[2] ? Math.min(Number(match[2]), blob.size - 1) : blob.size - 1;
  if (!Number.isSafeInteger(start) || start < 0 || start > end || start >= blob.size) {
    return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + blob.size } });
  }
  const headers = new Headers(file.headers);
  headers.delete('Content-Encoding');
  headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + blob.size);
  headers.set('Content-Length', String(end - start + 1));
  headers.set('Accept-Ranges', 'bytes');
  return new Response(blob.slice(start, end + 1), { status: 206, headers });
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  const relative = url.pathname.slice(scope.pathname.length);
  if (!(relative === '' || isAsset(relative))) return;
  event.respondWith((async () => {
    if (archivePattern.test(relative)) {
      const local = await offlineResponse(event.request, url).catch(() => undefined);
      if (local) return local;
      return fetch(event.request);
    }
    const response = await fetch(event.request).catch(() => undefined);
    if (response && response.status !== 404 && response.status < 500) return response;
    return await offlineResponse(event.request, url).catch(() => undefined) || response || Response.error();
  })());
});
