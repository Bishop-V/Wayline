import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import region from './config/region.json' with { type: 'json' };
import { defineConfig } from 'vite';
import { createTransitGateway } from './scripts/transit-gateway.mjs';

const motis = process.env.MOTIS_ORIGIN || 'http://127.0.0.1:8097';
const valhalla = process.env.VALHALLA_ORIGIN || 'http://127.0.0.1:8002';
// The Wayline server (`wayline serve`): the API, accounts and the older search path. Run it beside the dev server.
const wayline = process.env.WAYLINE_SERVER || 'http://127.0.0.1:8100';
const api = {
  '/api/wayline/': { target: wayline, changeOrigin: true },
  '/api/account/': { target: wayline, changeOrigin: true },
  '/api/geocode': { target: wayline, changeOrigin: true },
  '/.well-known/wayline-server': { target: wayline, changeOrigin: true },
  '^/api/valhalla/(route|status|isochrone)$': {
    target: valhalla, changeOrigin: true, rewrite: (path) => path.replace(/^\/api\/valhalla/, ''),
  },
  '/api/v1/geocode': { target: motis, changeOrigin: true },
  '/api/v1/reverse-geocode': { target: motis, changeOrigin: true },
  '/api/v6/plan': { target: motis, changeOrigin: true },
  '/api/v6/stoptimes': { target: motis, changeOrigin: true },
  '/api/wikimedia/oauth2/access_token': {
    target: 'https://meta.wikimedia.org',
    changeOrigin: true,
    rewrite: () => '/w/rest.php/oauth2/access_token',
    headers: { 'User-Agent': 'Wayline/1.0 https://github.com/Bishop-V/Wayline' },
    configure(proxy) {
      proxy.on('proxyReq', (request) => {
        for (const name of ['cookie', 'origin', 'referer', 'x-forwarded-for']) request.removeHeader(name);
      });
    },
  },
};

let gateway;
function transitPlans(server) {
  gateway ??= createTransitGateway();
  server.middlewares.use((request, response, next) => {
    gateway(request, response, next).catch(next);
  });
}

function transitSnapshots(server) {
  server.middlewares.use(async (request, response, next) => {
    const vehicles = request.url === '/api/vehicles';
    if ((!vehicles && request.url !== '/api/transit-alerts') || request.method !== 'GET') { next(); return; }
    response.setHeader('Cache-Control', 'no-store');
    try {
      const data = await readFile(vehicles ? '.data/realtime/vehicles.geojson' : '.data/realtime/alerts.json');
      response.setHeader('Content-Type', vehicles ? 'application/geo+json' : 'application/json');
      response.end(data);
    } catch {
      response.statusCode = 404;
      response.end();
    }
  });
}

export default defineConfig(async ({ command }) => {
  // WAYLINE_BASEMAP names a file in config/basemaps: north-america, or world for every city.
  const basemapName = command === 'build' ? process.env.WAYLINE_BASEMAP : undefined;
  if (basemapName && !/^[a-z0-9-]+$/.test(basemapName)) throw new Error('WAYLINE_BASEMAP must name a file in config/basemaps.');
  const onlineBasemap = basemapName
    ? JSON.parse(await readFile(join('config', 'basemaps', basemapName + '.json'), 'utf8').catch(() => {
      throw new Error('No basemap named ' + basemapName + ' in config/basemaps.');
    }))
    : null;
  // WAYLINE_DATA=server builds the site for a Wayline server that serves its map data itself, so the build needs no
  // map files and CI or Nix can make it: the basemap comes from the server's data release (maps/basemap/<archive>, cut
  // by `wayline data sync`), as do the main roads, and anything else the app asks for under maps/ from what the server
  // has there.
  const serverData = process.env.WAYLINE_DATA === 'server';
  const onlineArchive = !serverData && onlineBasemap && join('.data', 'basemaps', onlineBasemap.archive);
  const source = join('maps', region.archive);
  let archiveName = onlineBasemap ? (serverData ? 'basemap/' : '') + onlineBasemap.archive : region.archive;
  if (command === 'build' && !serverData) {
    if (onlineArchive) {
      const file = await stat(onlineArchive).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        throw new Error('Build with WAYLINE_DATA=server to use the ' + onlineBasemap.name + ' basemap from wayline data sync.');
      });
      if (!file.isFile() || file.size < 127) throw new Error('Invalid basemap archive at ' + onlineArchive);
    } else {
      const digest = createHash('sha256');
      try {
        for await (const chunk of createReadStream(join('public', source))) digest.update(chunk);
        archiveName = region.archive.replace(/\.pmtiles$/, '.' + digest.digest('hex') + '.pmtiles');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  }
  // The zoomed-out highways built by wayline data sync. The size and time in
  // the address make browsers fetch a rebuilt archive instead of mixing it with a cached one. With
  // WAYLINE_MAIN_ROADS=server, the Wayline server's `data sync` builds them and `wayline serve` serves them from its
  // current data release, so the app asks for them whether or not this build has them.
  const mainRoads = serverData || process.env.WAYLINE_MAIN_ROADS === 'server'
    ? 'main-roads.pmtiles'
    : await stat(join('public', 'maps', 'main-roads.pmtiles')).then(
      (file) => (file.isFile() && file.size >= 127 ? 'main-roads.pmtiles?v=' + file.size.toString(36) + file.mtimeMs.toString(36).replace('.', '') : null),
      () => null,
    );
  return {
    base: './',
    appType: 'mpa',
    define: {
      'import.meta.env.WAYLINE_ARCHIVE': JSON.stringify(archiveName),
      'import.meta.env.WAYLINE_ONLINE_BASEMAP': JSON.stringify(onlineBasemap),
      'import.meta.env.WAYLINE_MAIN_ROADS': JSON.stringify(mainRoads),
      'import.meta.env.WAYLINE_SERVER_DATA': JSON.stringify(serverData),
    },
    plugins: [
      {
        name: 'wayline-versioned-archive',
        async writeBundle({ dir }) {
          if (serverData) return;
          if (onlineArchive) {
            await mkdir(join(dir, 'maps'), { recursive: true });
            await link(onlineArchive, join(dir, 'maps', archiveName));
            await rm(join(dir, source), { force: true });
          } else if (archiveName !== region.archive) {
            await rename(join(dir, source), join(dir, 'maps', archiveName));
          }
        },
      },
      { name: 'wayline-transit-plans', configureServer: transitPlans, configurePreviewServer: transitPlans },
      { name: 'wayline-transit-snapshots', configureServer: transitSnapshots, configurePreviewServer: transitSnapshots },
    ],
    build: { rolldownOptions: { input: { main: 'index.html', 'osm-login': 'osm-login.html', embed: 'embed.html' } } },
    server: { proxy: api },
    preview: {
      proxy: api,
      headers: {
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
      },
    },
  };
});
