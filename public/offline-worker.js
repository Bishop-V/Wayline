// Opens the app without a connection. It is registered only once someone keeps an area on their device
// (src/offline-store.ts), which fills the caches read here. With a connection, pages and map files still come from the
// site; the map's tiles are read by the page itself.
const scope = new URL(self.registration.scope);
const prefix = 'wayline-offline:' + scope.pathname + ':';
const recordCache = prefix + 'records';
const appRecord = new URL('offline/app', scope).href;

self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', (event) => event.waitUntil(Promise.all([
  self.clients.claim(),
  // The one regional map that older versions could save, which the app no longer reads.
  caches.keys().then((names) => Promise.all(names.filter((name) => name.startsWith('bowmap:' + scope.pathname)).map((name) => caches.delete(name)))),
])));

/** A file of the saved app. */
async function fromApp(url) {
  const record = await caches.match(appRecord, { cacheName: recordCache });
  if (!record) return;
  const { version } = await record.json();
  return caches.match(url, { cacheName: prefix + 'app:' + version });
}

/** One of the map's fonts or icons. */
async function fromAssets(url) {
  for (const name of await caches.keys()) {
    if (!name.startsWith(prefix + 'assets:')) continue;
    const file = await caches.match(url, { cacheName: name });
    if (file) return file;
  }
}

/** The site's answer, or the saved copy when it can't be reached. */
async function siteFirst(request, saved) {
  const response = await fetch(request).catch(() => undefined);
  if (response && response.status < 500) return response;
  return await saved().catch(() => undefined) ?? response ?? Response.error();
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  const path = url.pathname.slice(scope.pathname.length);
  const address = scope.origin + url.pathname;
  if (path === '' || path === 'index.html') {
    event.respondWith(siteFirst(request, () => fromApp(new URL('index.html', scope).href)));
  } else if (path.startsWith('assets/')) {
    // These carry a hash in their name, so a saved copy is never out of date.
    event.respondWith(fromApp(address).catch(() => undefined).then((file) => file ?? fetch(request)));
  } else if (path.startsWith('icons/') || path === 'manifest.webmanifest') {
    event.respondWith(siteFirst(request, () => fromApp(address)));
  } else if (path.startsWith('maps/fonts/') || path.startsWith('maps/sprites/')) {
    event.respondWith(siteFirst(request, () => fromAssets(address)));
  }
});
