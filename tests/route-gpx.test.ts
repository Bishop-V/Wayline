import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let win: Window;
let gpx: typeof import('../src/route-gpx.ts');

before(async () => {
  win = new Window({ url: 'https://wayline.test/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node']) globals[key] = (win as unknown as Record<string, unknown>)[key];
  server = await createServer({
    root: new URL('..', import.meta.url).pathname,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true },
  });
  gpx = await server.ssrLoadModule('/src/route-gpx.ts') as typeof gpx;
});

after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

// The encoded polyline example from the format's documentation: (38.5, -120.2), (40.7, -120.95), (43.252, -126.453).
const example = { points: '_p~iF~ps|U_ulLnnqC_mqNvxq`@', precision: 5, length: 3 };
const leg = (legGeometry: typeof example) => ({ legGeometry }) as unknown as import('../src/motis.ts').Journey['legs'][number];

test('a route becomes a GPX track with a segment for each leg that has a line', () => {
  const text = gpx.journeyGpx({ legs: [leg(example), leg({ points: '', precision: 5, length: 0 })] })!;
  assert.match(text, /^<\?xml version="1.0" encoding="UTF-8"\?><gpx version="1.1" creator="Wayline"/);
  assert.equal(text.match(/<trkseg>/g)?.length, 1);
  assert.deepEqual([...text.matchAll(/<trkpt lat="([^"]+)" lon="([^"]+)"\/>/g)].map((m) => [Number(m[1]), Number(m[2])]),
    [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
  assert.match(text, /<desc>Map data from OpenStreetMap contributors\.<\/desc>/);
});

test('a transit route credits the timetable, with no markup let through', () => {
  const text = gpx.journeyGpx({ legs: [leg(example)] }, 'Timetable <b>from</b> Example & Co')!;
  assert.match(text, /<desc>Map data from OpenStreetMap contributors\. Timetable bfrom\/b Example  Co<\/desc>/);
});

test('a route with no line has nothing to save', () => {
  assert.equal(gpx.journeyGpx({ legs: [] }), undefined);
});
