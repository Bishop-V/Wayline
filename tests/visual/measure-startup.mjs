// Measures how soon the map starts on a slow phone, against the made-up demo town: a 390 × 844 screen at device pixel
// ratio 2, a 4× slower processor, 80 ms of network delay and 10 Mbps, as docs/rendering-performance.md did. Each run is
// a fresh browser; the median of the runs is printed. Start the demo server first (tests/visual/demo-server.mjs) and
// give its address as the first argument.
// appRan is when the app's own code has run, so the search box and buttons work; created is when the map exists.
import { chromium } from '@playwright/test';

const address = process.argv[2] ?? 'http://127.0.0.1:8199/';
const runs = Number(process.argv[3] ?? 3);
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

const results = [];
for (let run = 0; run < runs; run++) {
  const browser = await chromium.launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort());
  const session = await context.newCDPSession(page);
  await session.send('Network.enable');
  await session.send('Network.emulateNetworkConditions', {
    offline: false, latency: 80, downloadThroughput: 10_000_000 / 8, uploadThroughput: 10_000_000 / 8,
  });
  await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.goto(address + '#map=17/0.0006/0.001');
  // The app's own code has run once it marks the page with its theme; the time is taken on the frame it happens.
  await page.waitForFunction(() => document.documentElement.dataset.theme !== undefined && (window.__waylineAppAt ??= performance.now()),
    undefined, { timeout: 120_000, polling: 'raf' });
  // The map is made once the app names its renderer; the time is taken in the page, on the frame it happens.
  await page.waitForFunction(() => window.__waylineRenderer !== undefined && (window.__waylineMapAt ??= performance.now()),
    undefined, { timeout: 120_000, polling: 'raf' });
  await page.waitForFunction(() => typeof window.__waylineReady === 'function');
  await page.evaluate(() => window.__waylineReady?.());
  const timing = await page.evaluate(() => {
    const created = window.__waylineMapAt;
    const resources = performance.getEntriesByType('resource');
    const start = (pattern) => resources.find((entry) => pattern.test(entry.name))?.startTime;
    return { appRan: window.__waylineAppAt, created, ready: performance.now(), mapCodeStarted: start(/\/map-view-[^/]+\.js$/), workerStarted: start(/maplibre-gl-worker/) };
  });
  results.push(timing);
  await browser.close();
}
const summary = Object.fromEntries(['appRan', 'mapCodeStarted', 'workerStarted', 'created', 'ready'].map((key) => [
  key, Math.round(median(results.map((result) => result[key] ?? NaN))),
]));
console.log(JSON.stringify({ runs: results.length, medianMs: summary, all: results.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Math.round(v ?? NaN)]))) }));
