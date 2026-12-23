// Asks the web app's own search ranking what `cargo xtask compare search` asked the server, and prints where the two
// put a different place first. Reads the server's side as JSON from standard input.
import { Window } from 'happy-dom';
import { createServer } from 'vite';

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const { searches, places } = JSON.parse(Buffer.concat(chunks).toString('utf8'));

// The app's modules expect a page. Nothing is fetched: the places below are all there is to search.
const win = new Window({ url: 'http://127.0.0.1/' });
for (const key of ['window', 'document', 'location', 'localStorage']) {
  Object.defineProperty(globalThis, key, { value: win[key], configurable: true, writable: true });
}
globalThis.fetch = async () => new Response('', { status: 404 });
const vite = await createServer({
  root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error', server: { middlewareMode: true },
});
try {
  const { searchPlaces } = await vite.ssrLoadModule('/src/place-search.ts');
  const known = places.map(({ id, name, aliases, kind, point, street, houseNumber, areaM2 }) => {
    const osm = id.replace('osm:', '').replace(':', '/');
    return { id: 'osm:' + osm, osm, name, aliases, kind, point, street, houseNumber, ...(areaM2 ? { areaM2 } : {}) };
  });
  const names = new Map(known.map(({ osm, name, aliases, kind }) => [osm, `${aliases?.length ? `${name} (${aliases[0]})` : name}, ${kind}`]));
  const label = (osm) => osm ? names.get(osm) ?? osm : 'nothing';
  const different = [];
  const right = { server: 0, web: 0 };
  for (const { city, q, at, expected, server } of searches) {
    const web = (await searchPlaces(q, at, known, 5)).map(({ osm }) => osm);
    if (server[0] === expected[0]) right.server++;
    if (web[0] === expected[0]) right.web++;
    if (server[0] !== web[0]) different.push({ city, q, expected: expected[0], server: server[0], web: web[0] });
  }
  console.log(`${searches.length} searches in ${new Set(searches.map(({ city }) => city)).size} cities.`);
  console.log(`The expected place came first ${right.server} times on the server and ${right.web} times in the web app's own ranking.`);
  console.log(different.length ? `\nA different place came first in ${different.length}:` : '\nThe same place came first in every one.');
  for (const { city, q, expected, server, web } of different) {
    console.log(`\n${city}: “${q}”\n  expected  ${label(expected)}\n  server    ${label(server)}\n  web app   ${label(web)}`);
  }
} finally {
  await vite.close();
  await win.happyDOM.close();
}
