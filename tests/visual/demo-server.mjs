// Serves the made-up demo town for the browser checks: builds its search index and place store with
// `wayline data sync`, then runs `wayline serve` with the built web app. Playwright starts it (see
// playwright.checks.config.ts). Set WAYLINE_BIN to the `wayline` program and WAYLINE_WEB to the web app built with
// WAYLINE_DATA=server WAYLINE_BASEMAP=world; the defaults suit a debug build and `npm run build` in this repository.
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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
mkdirSync(join(folder, 'fallback', 'maps', 'basemap'), { recursive: true });
copyFileSync(join(fixtures, 'blank.pmtiles'), join(folder, 'fallback', 'maps', 'basemap', archive));

const settings = join(folder, 'wayline.toml');
writeFileSync(settings, `[server]
listen = "127.0.0.1:${port}"

[server.identity]
id = "demo.wayline.test"
name = "Wayline demo"
kind = "region"
coverage = [[[-0.05, -0.05], [0.05, -0.05], [0.05, 0.05], [-0.05, 0.05], [-0.05, -0.05]]]

[data]
folder = ${JSON.stringify(join(folder, 'data'))}
extract = ${JSON.stringify(join(fixtures, 'demo.osm.pbf'))}
stages = ["places", "addresses", "admin-areas", "search-index", "place-store"]

[web]
root = ${JSON.stringify(web)}
base_path = "/"
fallback = [${JSON.stringify(join(folder, 'fallback'))}]

[modules.search]
enabled = true
index = ${JSON.stringify(join(folder, 'data', 'current', 'search'))}
photon_url = ""

[modules.places]
enabled = true
store = ${JSON.stringify(join(folder, 'data', 'current', 'places.sqlite'))}

[modules.accounts]
enabled = true
database = ${JSON.stringify(join(folder, 'accounts.db'))}
cookie_path = "/"
secure_cookies = false
`);

const sync = spawnSync(program, ['data', 'sync', '--config', settings, '--no-reload'], { stdio: 'inherit' });
if (sync.status !== 0) process.exit(sync.status ?? 1);
const server = spawn(program, ['serve', '--config', settings], { stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill(signal));
server.on('exit', (code) => process.exit(code ?? 0));
