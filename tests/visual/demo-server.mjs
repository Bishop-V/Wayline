// Serves the made-up demo town for the browser checks: builds its search index and place store with
// `wayline data sync`, then runs `wayline serve` with the built web app. Playwright starts it (see
// playwright.checks.config.ts). Set WAYLINE_BIN to the `wayline` program and WAYLINE_WEB to the web app built with
// WAYLINE_DATA=server WAYLINE_BASEMAP=world; the defaults suit a debug build and `npm run build` in this repository.
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..', '..');
const program = resolve(process.env.WAYLINE_BIN ?? join(root, 'server', 'target', 'debug', 'wayline'));
const web = resolve(process.env.WAYLINE_WEB ?? join(root, 'dist'));
const port = process.env.WAYLINE_DEMO_PORT ?? '8199';
const fixtures = join(import.meta.dirname, 'fixtures');
const folder = mkdtempSync(join(tmpdir(), 'wayline-demo-'));

// The web app is built with WAYLINE_BASEMAP=world, so it opens anywhere, and asks the server for that basemap; the
// demo gets a blank one, so the checks need no map download.
const { archive } = JSON.parse(readFileSync(join(root, 'config', 'basemaps', 'world.json'), 'utf8'));
// Stands in for the `pmtiles` program: the maps of the areas to download are the whole blank one.
mkdirSync(join(folder, 'bin'));
writeFileSync(join(folder, 'bin', 'pmtiles'), '#!/bin/sh\nif [ "$1" = extract ]; then cp "$2" "$3"; fi\n', { mode: 0o755 });

// Stands in for MOTIS: one night train from the town's own clock to one an hour ahead.
const zones = { town: 'Etc/GMT', abroad: 'Europe/Paris' };
const stop = (name, tz, lat, lon, extra = {}) => ({ name, lat, lon, ...(tz ? { tz } : {}), ...extra });
const walk = (from, to, startTime, endTime) => ({
  mode: 'WALK', from, to, startTime, endTime, duration: 300, distance: 350, legGeometry: { points: '????', precision: 7, length: 2 },
});
const [quay, terminus] = [
  stop('Harbour Quay', zones.town, 0.001, 0.001, { stopId: 'demo_quay', stopCode: '12' }),
  stop('Terminus', zones.abroad, 0.02, 0.02, { stopId: 'demo_terminus' }),
];
const trip = {
  startTime: '2026-12-22T09:26:00Z', endTime: '2026-12-22T12:02:00Z', duration: 9360, transfers: 0,
  legs: [
    walk(stop('START', undefined, 0.0006, 0.001), quay, '2026-12-22T09:26:00Z', '2026-12-22T09:31:00Z'),
    { mode: 'LONG_DISTANCE', from: quay, to: terminus, startTime: '2026-12-22T09:31:00Z', endTime: '2026-12-22T11:57:00Z', duration: 8760,
      routeShortName: 'N1', headsign: 'Terminus', agencyName: 'Demo Rail', intermediateStops: [],
      legGeometry: { points: '????', precision: 7, length: 2 } },
    walk(terminus, stop('END', undefined, 0.021, 0.021), '2026-12-22T11:57:00Z', '2026-12-22T12:02:00Z'),
  ],
};
const motis = createServer((request, response) => {
  response.setHeader('Content-Type', 'application/json');
  response.end(JSON.stringify(request.url.startsWith('/api/v6/plan') ? { itineraries: [trip], direct: [] } : { stopTimes: [] }));
});
await new Promise((ready) => { motis.listen(0, '127.0.0.1', ready); });

// Stands in for a transit agency's live feeds: a tram that moves along the quay, and an alert about it. Protocol
// buffers by hand: a field is its number and wire type, then a length and bytes, a varint or a 32-bit float.
const varint = (value) => (value < 128 ? [value] : [(value % 128) + 128, ...varint(Math.floor(value / 128))]);
const bytes = (field, body) => [field * 8 + 2, ...varint(body.length), ...body];
const text = (field, value) => bytes(field, [...Buffer.from(value)]);
const number = (field, value) => [field * 8, ...varint(value)];
const float = (field, value) => [field * 8 + 5, ...new Uint8Array(new Float32Array([value]).buffer)];
const feed = createServer((request, response) => {
  const now = Math.floor(Date.now() / 1000);
  const report = request.url === '/vehicles'
    ? bytes(4, [...bytes(1, [...text(1, 'n1'), ...text(5, 'N1')]), ...bytes(2, [...float(1, 0.001), ...float(2, 0.001 + (now % 10) / 1e4)]), ...number(5, now)])
    : bytes(5, [...bytes(5, text(5, 'quay')), ...bytes(10, bytes(1, text(1, 'Lift out of order')))]);
  response.end(Buffer.from([...bytes(1, [...text(1, '2.0'), ...number(3, now)]), ...bytes(2, [...text(1, 'tram-1'), ...report])]));
});
await new Promise((ready) => { feed.listen(0, '127.0.0.1', ready); });

// Stands in for Valhalla: every trip gets the same drive over streets with lanes and speed limits, recorded from the
// real one on a made-up town.
const drives = readFileSync(join(root, 'server', 'crates', 'wayline-routing', 'tests', 'fixtures', 'navigation-lanes.json'), 'utf8');
const [drive] = JSON.parse(drives).routes;
const valhalla = createServer((request, response) => {
  response.setHeader('Content-Type', 'application/json');
  response.end(JSON.stringify(request.url.startsWith('/route') ? { code: 'Ok', routes: [drive], waypoints: [] } : { version: 'demo' }));
});
await new Promise((ready) => { valhalla.listen(0, '127.0.0.1', ready); });

const settings = join(folder, 'wayline.toml');
writeFileSync(settings, `[server]
listen = "127.0.0.1:${port}"

[server.rate_limit]
requests_per_minute = ${Number(process.env.WAYLINE_DEMO_RATE ?? 600)}

[server.identity]
id = "demo.wayline.test"
name = "Wayline demo"
kind = "region"
transit_credit = "Timetables by Demo Town Transit."
coverage = [[[-0.05, -0.05], [0.05, -0.05], [0.05, 0.05], [-0.05, 0.05], [-0.05, -0.05]]]

[data]
folder = ${JSON.stringify(join(folder, 'data'))}
extract = ${JSON.stringify(join(fixtures, 'demo.osm.pbf'))}
stages = ["places", "addresses", "admin-areas", "streets", "search-index", "place-store", "main-roads", "basemap", "packs"]

[data.basemap]
source = ${JSON.stringify(join(fixtures, 'blank.pmtiles'))}
archive = ${JSON.stringify(archive)}

[data.packs.harbour]
name = "Harbour"
bbox = [-0.05, -0.05, 0.05, 0.05]

[data.packs.far-hills]
name = "Far Hills"
bbox = [30.0, 10.0, 31.0, 11.0]

[web]
root = ${JSON.stringify(web)}
base_path = "/"

[modules.search]
enabled = true
index = ${JSON.stringify(join(folder, 'data', 'current', 'search'))}
photon_url = ""

[modules.places]
enabled = true
store = ${JSON.stringify(join(folder, 'data', 'current', 'places.sqlite'))}

[modules.packs]
enabled = true
folder = ${JSON.stringify(join(folder, 'data', 'current', 'packs'))}

[modules.accounts]
enabled = true
database = ${JSON.stringify(join(folder, 'accounts.db'))}
cookie_path = "/"
secure_cookies = false

[modules.transit]
enabled = true
motis_url = "http://127.0.0.1:${motis.address().port}"

[modules.routing]
enabled = true
valhalla_url = "http://127.0.0.1:${valhalla.address().port}"

[modules.live]
enabled = true

[modules.live.feeds.demo]
name = "Demo Rail"
website = "https://transit.example.org/data"
vehicles = "http://127.0.0.1:${feed.address().port}/vehicles"
alerts = "http://127.0.0.1:${feed.address().port}/alerts"
`);

const sync = spawnSync(program, ['data', 'sync', '--config', settings, '--no-reload'], {
  stdio: 'inherit', env: { ...process.env, PATH: join(folder, 'bin') + ':' + process.env.PATH },
});
if (sync.status !== 0) process.exit(sync.status ?? 1);
const server = spawn(program, ['serve', '--config', settings], { stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill(signal));
server.on('exit', (code) => process.exit(code ?? 0));
