// Takes pictures of real streets with one or two builds of the web app, so a change to how streets draw can be looked at
// before it merges. A small local server hands out the build, and fetches the map data it lacks from a running Wayline
// site, so the pictures show what that site would draw after an update. Only GET requests go to the site.
// With --data, the map data comes from a frozen file instead, so only the build differs from one run to the next.
// --record writes that file (see scripts/frozen-map.md).
//
//   WAYLINE_DATA=server WAYLINE_BASEMAP=north-america npx vite build --outDir /tmp/after
//   node scripts/street-pictures.mjs --after /tmp/after [--before /tmp/before] [--site https://…/wayline/] [--out folder]
//     [--data file | --record file]
//
// Needs Playwright's Chromium (`npx playwright install chromium`), or CHROMIUM_PATH. With both builds, each picture has
// the build before on the left and the one after on the right.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { serveBuild } from './serve-build.mjs';
import { load, save } from './street-pictures-data.mjs';

const { values: options } = parseArgs({ options: {
  before: { type: 'string' }, after: { type: 'string' }, out: { type: 'string', default: 'street-pictures' },
  site: { type: 'string', default: process.env.WAYLINE_URL ?? 'https://phobos-station.uk/wayline/' },
  places: { type: 'string', default: join(import.meta.dirname, 'street-pictures.json') },
  data: { type: 'string' }, record: { type: 'string' },
} });
if (!options.after) throw new Error('Name the build to look at with --after.');
const site = new URL(options.site);

const frozen = options.data ? await load(options.data) : undefined;
const recorded = new Map();
const missing = new Set();
/** Whether the place being drawn has its data frozen. One added since it was recorded is drawn from the site. */
let offline = false;

/** Answers with what the frozen data, or else the site, has at this address. */
async function passOn(request, url, response) {
  const { range } = request.headers;
  const key = `${url.pathname}${url.search} ${range ?? ''}`;
  if (offline) {
    const kept = frozen.answers.get(key);
    if (!kept) missing.add(key);
    response.writeHead(kept?.status ?? 404, kept?.headers).end(kept?.body);
    return;
  }
  try {
    // Set part by part, so no path can lead to another host.
    const target = new URL(site);
    target.pathname = url.pathname;
    target.search = url.search;
    const answer = await fetch(target, { headers: range ? { range } : {}, signal: AbortSignal.timeout(30_000) });
    const headers = Object.fromEntries(['content-type', 'content-range', 'accept-ranges', 'etag'].flatMap((name) =>
      (answer.headers.has(name) ? [[name, answer.headers.get(name)]] : [])));
    if (options.record) {
      const body = Buffer.from(await answer.arrayBuffer());
      recorded.set(key, { status: answer.status, headers, body });
      response.writeHead(answer.status, headers).end(body);
      return;
    }
    response.writeHead(answer.status, headers);
    if (answer.body) Readable.fromWeb(answer.body).on('error', () => response.destroy()).pipe(response); else response.end();
  } catch { response.headersSent ? response.destroy() : response.writeHead(502).end(); }
}

const size = { width: 900, height: 700 };
const onlyMap = 'body * { visibility: hidden !important } canvas.maplibregl-canvas { visibility: visible !important }';

/** The map once it has stopped changing: three pictures in a row, a second apart, are the same. */
async function settled(page) {
  await page.waitForSelector('canvas.maplibregl-canvas', { timeout: 30_000 });
  let last, same = 0;
  for (let tries = 0; tries < 30; tries++) {
    await page.waitForTimeout(1000);
    const picture = await page.screenshot({ style: onlyMap });
    same = last?.equals(picture) ? same + 1 : 0;
    if (tries > 3 && same >= 2) return picture;
    last = picture;
  }
  console.warn('The map kept changing; this is how it looked after 30 seconds.');
  return last;
}

const places = JSON.parse(await readFile(options.places, 'utf8'));
await mkdir(options.out, { recursive: true });
const browser = await chromium.launch({
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const builds = [];
for (const [name, folder] of [['before', options.before], ['after', options.after]]) if (folder) builds.push({ name, ...await serveBuild(folder, site, { answer: passOn }) });
try {
  for (const { name, map, dark } of places) {
    const pictures = [];
    offline = frozen?.places.has(map) ?? false;
    if (frozen && !offline) console.warn(`${name} is not in the frozen data, so it is drawn from the site.`);
    for (const { address } of builds) {
      // A new page each time, so nothing carries over from the last place.
      const page = await browser.newPage({ viewport: size, colorScheme: dark ? 'dark' : 'light', serviceWorkers: 'block' });
      await page.goto(address + '#map=' + map);
      pictures.push(await settled(page));
      await page.close();
    }
    const sheet = await browser.newPage({ viewport: { width: size.width * pictures.length + 10 * (pictures.length - 1), height: size.height } });
    await sheet.setContent('<body style="margin:0;display:flex;gap:10px;background:#d33">'
      + pictures.map((picture) => `<img src="data:image/png;base64,${picture.toString('base64')}">`).join(''));
    await writeFile(join(options.out, name + '.png'), await sheet.screenshot());
    await sheet.close();
    console.log(name, builds.length > 1 && pictures[0].equals(pictures[1]) ? '(no change)' : '');
  }
} finally {
  await browser.close();
  for (const { server } of builds) {
    server.closeAllConnections();
    server.close();
  }
}
if (options.record) await save(options.record, recorded, places);
if (missing.size) console.warn(`The frozen data lacks ${missing.size} of what was asked for, such as ${[...missing][0]}. Record it again.`);
