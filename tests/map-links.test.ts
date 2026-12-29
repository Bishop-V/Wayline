import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let links: typeof import('../src/map-links.ts');

before(async () => {
  (globalThis as Record<string, unknown>).document = new Window({ url: 'https://wayline.test/' }).document;
  server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  links = await server.ssrLoadModule('/src/map-links.ts') as typeof links;
});
after(() => server.close());

const at = (lat: number, lon: number, zoom?: number) => ({ point: [lon, lat], ...(zoom ? { zoom } : {}) });

test('a link to a spot on another map gives the spot, and its zoom when it has one', () => {
  const cases: [string, unknown][] = [
    ['https://www.google.com/maps/@41.40338,2.17403,17z', at(41.40338, 2.17403, 17)],
    ['https://www.google.co.uk/maps/place/Big+Ben/@51.5007,-0.1246,15.5z/data=!3m1!8m2!3d51.500729!4d-0.124625', at(51.500729, -0.124625, 15.5)],
    ['https://maps.google.com/?q=-33.8568,151.2153', at(-33.8568, 151.2153)],
    ['maps.google.com/maps?q=loc:35.6586,139.7454&z=16', at(35.6586, 139.7454, 16)],
    ['https://www.google.com/maps/search/?api=1&query=47.5951%2C-122.3316', at(47.5951, -122.3316)],
    ['https://www.google.com/maps/search/48.8584,+2.2945', at(48.8584, 2.2945)],
    // A view measured in metres has no zoom to take.
    ['https://www.google.com/maps/@41.40338,2.17403,900m/data=!3m1!1e3', at(41.40338, 2.17403)],
    ['https://maps.apple.com/?ll=40.6892,-74.0445&q=Statue&z=14', at(40.6892, -74.0445, 14)],
    ['https://maps.apple.com/place?coordinate=1.2834,103.8607&name=Marina', at(1.2834, 103.8607)],
    ['https://www.openstreetmap.org/#map=18/-22.9519/-43.2105', at(-22.9519, -43.2105, 18)],
    ['https://www.openstreetmap.org/?mlat=30.0444&mlon=31.2357#map=12/30/31', at(30.0444, 31.2357, 12)],
    ['geo:52.5163,13.3777?z=19', at(52.5163, 13.3777, 19)],
    ['geo:0,0?q=59.3293,18.0686(Old+town)', at(59.3293, 18.0686)],
    ['geo:19.4326,-99.1332;u=35', at(19.4326, -99.1332)],
    ['geo:48.8584,2.2945?q=Eiffel+Tower&z=17', at(48.8584, 2.2945, 17)],
    ['geo:0,0?q=34.99,-106.61(Cafe+(old))', at(34.99, -106.61)],
    ['https://maps.google.com/maps?q=48.8584,2.2945+(Home)', at(48.8584, 2.2945)],
    ['https://www.openstreetmap.org/query?lat=48.85837&lon=2.29448#map=15/48.87/2.33', at(48.85837, 2.29448)],
    // What a phone shares: a name before the link, sometimes glued to it.
    ['Eiffel Tower https://maps.google.com/?q=48.8584,2.2945', at(48.8584, 2.2945)],
    ['Old townhttps://maps.google.com/?q=59.3293,18.0686.', at(59.3293, 18.0686)],
    ['see maps.google.com/?q=1.5,2.5', at(1.5, 2.5)],
  ];
  for (const [link, expected] of cases) assert.deepEqual(links.readMapLink(link), expected, link);
});

test('a link that only names a place is searched for by that name', () => {
  const cases: [string, string][] = [
    ['https://www.google.com/maps/place/Caf%C3%A9+Central/', 'Café Central'],
    ['https://www.google.com/maps/search/coffee+near+the+station/@51.5,-0.1,14z', 'coffee near the station'],
    ['https://maps.apple.com/?address=1+Macquarie+St,+Sydney', '1 Macquarie St, Sydney'],
    ['https://www.openstreetmap.org/search?query=Alexanderplatz#map=12/52.5/13.4', 'Alexanderplatz'],
    ['geo:0,0?q=Union+Station', 'Union Station'],
  ];
  for (const [link, search] of cases) assert.deepEqual(links.readMapLink(link), { search }, link);
});

test('a link that gives no spot says why', () => {
  const cases: [string, string][] = [
    ['https://maps.app.goo.gl/abc123', links.shortLink],
    ['Eiffel Tower <https://maps.app.goo.gl/abc123>', links.shortLink],
    ['https://www.google.com/maps/place/?q=place_id:ChIJLU7jZClu5kcR4PcOOO6p3I0', links.emptyLink],
    ['https://goo.gl/maps/abc123', links.shortLink],
    ['https://maps.apple/p/abc123', links.shortLink],
    ['https://osm.org/go/0EEQjE', links.shortLink],
    ['https://www.google.com/maps/dir/Home/Work', links.routeLink],
    ['https://maps.apple.com/?saddr=a&daddr=b', links.routeLink],
    ['https://www.openstreetmap.org/directions?route=1,2;3,4', links.routeLink],
    ['https://www.openstreetmap.org/way/223635729#map=18/49.2/-123.1', links.emptyLink],
    ['https://www.google.com/maps', links.emptyLink],
    ['geo:0,0', links.emptyLink],
    ['https://www.google.com/maps/@91,200,17z', links.emptyLink],
    ['https://maps.google.com/?q=%E0%A4%A&x=' + 'a'.repeat(5000), links.emptyLink],
  ];
  for (const [link, problem] of cases) assert.deepEqual(links.readMapLink(link), { problem }, link);
});

test('anything else in the search box is left to the search', () => {
  for (const text of ['coffee', '41.40338, 2.17403', 'https://example.com/maps/@1,2,3z', 'https://www.google.com/search?q=maps',
    'https://google.com.evil.example/maps/@1,2,3z', 'see https://example.com/?q=1,2', 'St. John/Main', 'http://']) {
    assert.equal(links.readMapLink(text), undefined, text);
  }
});
