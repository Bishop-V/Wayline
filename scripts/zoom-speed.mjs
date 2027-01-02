// Times zooming into real places with two builds of the web app, before and after a change, on the same machine. A
// slower zoom is a warning, not a failure: a shared runner's timings are noisy.
//
//   node scripts/zoom-speed.mjs --before /tmp/before --after /tmp/after [--site https://…/wayline/] [--rounds 3]
//
// Builds and CHROMIUM_PATH are as for scripts/street-pictures.mjs.
import { appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { serveBuild } from './serve-build.mjs';
import { median, slower } from './zoom-times.mjs';

const { values: options } = parseArgs({ options: {
  before: { type: 'string' }, after: { type: 'string' }, rounds: { type: 'string', default: '3' }, steps: { type: 'string', default: '4' },
  site: { type: 'string', default: process.env.WAYLINE_URL ?? 'https://phobos-station.uk/wayline/' },
  places: { type: 'string', default: join(import.meta.dirname, 'zoom-speed.json') },
} });
if (!options.before || !options.after) throw new Error('Name the builds with --before and --after.');
const site = new URL(options.site);
const places = JSON.parse(await readFile(options.places, 'utf8'));
const steps = Number(options.steps);

const onlyMap = 'body * { visibility: hidden !important } canvas.maplibregl-canvas { visibility: visible !important }';

/** Waits until the map stops changing and gives how long ago it last changed, from `from`. */
async function settledAfter(page, from) {
  let last, changed = performance.now(), same = 0;
  while (performance.now() - from < 45_000) {
    const picture = await page.screenshot({ style: onlyMap });
    if (last?.equals(picture)) same++;
    else { same = 0; changed = performance.now(); }
    // Unchanged for four looks and over a second.
    if (same >= 4 && performance.now() - changed > 1000) break;
    last = picture;
    await page.waitForTimeout(100);
  }
  return changed - from;
}

/** Zooms in step by step, and gives the time until the map settles, summed, and the time the page was too busy to answer. */
async function zoomTimes(browser, address, map) {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 }, serviceWorkers: 'block' });
  try {
    await page.goto(address + '#map=' + map);
    await page.waitForSelector('canvas.maplibregl-canvas', { timeout: 30_000 });
    await settledAfter(page, performance.now());
    await page.evaluate(() => {
      window.busy = 0;
      new PerformanceObserver((list) => { for (const entry of list.getEntries()) window.busy += entry.duration; }).observe({ type: 'longtask' });
    });
    await page.focus('canvas.maplibregl-canvas');
    const start = await page.evaluate(() => location.hash);
    let settle = 0;
    for (let step = 0; step < steps; step++) {
      const from = performance.now();
      await page.keyboard.press('Equal');
      settle += await settledAfter(page, from);
    }
    if (await page.evaluate(() => location.hash) === start) throw new Error('The map did not zoom.');
    return { settle, busy: await page.evaluate(() => window.busy) };
  } finally {
    await page.close();
  }
}

const browser = await chromium.launch({
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
// One cache for both builds, filled by a first round that isn't counted, so the network doesn't decide the times.
const kept = new Map();
const builds = [];
for (const [name, folder] of [['before', options.before], ['after', options.after]]) builds.push({ name, ...await serveBuild(folder, site, { kept }) });
const rows = [];
try {
  for (const { name, map } of places) {
    const times = { before: [], after: [] };
    for (let round = 0; round <= Number(options.rounds); round++) {
      // Turn about, so neither build always runs on the warmer machine.
      for (const build of round % 2 ? [...builds].reverse() : builds) {
        const time = await zoomTimes(browser, build.address, map);
        if (round > 0) times[build.name].push(time);
      }
    }
    for (const [what, label] of [['settle', 'until the map settles'], ['busy', 'page busy']]) {
      const [before, after] = [times.before, times.after].map((list) => median(list.map((time) => time[what])));
      rows.push({ name, label, before, after, slow: slower(before, after) });
    }
  }
} finally {
  await browser.close();
  for (const { server } of builds) {
    server.closeAllConnections();
    server.close();
  }
}

const seconds = (value) => `${(value / 1000).toFixed(2)} s`;
const table = ['| Place | Zooming in | Before | After | |', '|---|---|---|---|---|',
  ...rows.map((row) => `| ${row.name} | ${row.label} | ${seconds(row.before)} | ${seconds(row.after)} | ${row.slow ? '**slower**' : ''} |`)].join('\n');
console.log(table);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, table + '\n');
for (const row of rows.filter((row) => row.slow)) {
  console.log(`::warning title=Zooming got slower::${row.name}, ${row.label}: ${seconds(row.before)} before, ${seconds(row.after)} after`);
}
