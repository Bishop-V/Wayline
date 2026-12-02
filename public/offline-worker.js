const scope = new URL(self.registration.scope);
// Keep the existing cache namespace so previously downloaded maps remain available.
const cachePrefix = 'bowmap:' + scope.pathname;
const metadataName = cachePrefix + 'metadata';
const packPrefix = cachePrefix + 'pack:';
const pointerUrl = new URL('offline-version', scope);
const isAsset = (file) => /^(index\.html$|manifest\.webmanifest$|LICENSE\.txt$|THIRD-PARTY-NOTICES\.txt$|assets\/|icons\/|maps\/)/.test(file);
let transfer;

self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

async function activePack() {
  const storage = await caches.open(metadataName);
  const response = await storage.match(pointerUrl);
  return response ? response.json() : undefined;
}

async function preparePack(report) {
  const response = await fetch(new URL('offline-assets.json', scope), { cache: 'no-store' });
  if (!response.ok) throw new Error('The offline download is unavailable.');
  const manifest = await response.json();
  if (!/^[a-f0-9]{20}$/.test(manifest.version) || !Array.isArray(manifest.files)) {
    throw new Error('The offline download manifest is invalid.');
  }
  const pack = { key: packPrefix + manifest.version, size: manifest.size };
  if ((await activePack())?.key === pack.key) return pack;

  const entries = manifest.files.map((file) => {
    const url = new URL(file, scope);
    if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)
      || !(isAsset(file) || file === 'offline-worker.js')) {
      throw new Error('The offline download includes an invalid path.');
    }
    return url;
  });
  await caches.delete(pack.key);
  const cache = await caches.open(pack.key);
  try {
    let count = 0;
    for (const url of entries) {
      const file = await fetch(url, { cache: 'no-store', redirect: 'error' });
      if (file.status !== 200) throw new Error('An offline map file could not be downloaded.');
      await cache.put(url, file);
      report({ progress: ++count, total: entries.length });
    }
    const storage = await caches.open(metadataName);
    await storage.put(pointerUrl, Response.json(pack));
  } catch (error) {
    await caches.delete(pack.key);
    throw error;
  }
  for (const key of await caches.keys()) {
    if (key.startsWith(packPrefix) && key !== pack.key) await caches.delete(key);
  }
  return pack;
}

async function removePack() {
  await caches.delete(metadataName);
  for (const key of await caches.keys()) {
    if (key.startsWith(packPrefix)) await caches.delete(key);
  }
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
  const cache = await caches.open(pack.key);
  const file = await cache.match(request.mode === 'navigate' ? new URL('index.html', scope) : url);
  if (!file) return;
  const range = request.headers.get('range');
  if (!range) return file;

  const blob = await file.blob();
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
  event.respondWith(fetch(event.request).catch(async () => {
    const file = await offlineResponse(event.request, url);
    return file || Response.error();
  }));
});
