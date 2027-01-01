// Sends broken requests to a server started here on the made-up demo town, never to a live site: search text,
// route requests, ids and map tile addresses. Every answer has to come in time and be a refusal or a result, not a
// server error, and the server has to be ready afterwards.
//
//   WAYLINE_BIN=server/target/debug/wayline WAYLINE_WEB=dist node tests/broken-input/server.mjs
//
// The app and server are the ones the browser checks use (see playwright.checks.config.ts).
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { join } from 'node:path';
import { damage, pick, random, seed, value, words } from './generate.mjs';

const port = Number(process.env.WAYLINE_DEMO_PORT ?? 8198);
const rounds = Number(process.env.BROKEN_INPUT_ROUNDS ?? 2000);
const api = '/api/wayline/v1';

function ask(path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((done, failed) => {
    const sent = request({ host: '127.0.0.1', port, path, method, headers, timeout: 15000, agent: false }, (answer) => {
      const parts = [];
      answer.on('data', (part) => parts.push(part));
      answer.on('end', () => done({ status: answer.statusCode, text: Buffer.concat(parts).toString() }));
      // A refused body can close the connection while the answer is on its way.
      answer.on('error', failed);
    });
    sent.on('timeout', () => sent.destroy(new Error('no answer in 15 seconds')));
    sent.on('error', failed);
    sent.end(body);
  });
}

/** A query value: usually encoded as a browser would, sometimes sent as it is. */
function queryValue() {
  const text = words();
  const raw = text.replace(/[^\x21-\x7e]|#/g, '');
  return random(10) === 0 ? raw : encodeURIComponent(text.toWellFormed());
}

function query(names) {
  const chosen = names.filter(() => random(3) > 0);
  if (random(6) === 0) chosen.push(pick(names), 'unknown');
  return chosen.map((name) => `${name}=${queryValue()}`).join('&');
}

const reads = {
  search: ['q', 'category', 'lat', 'lon', 'limit'],
  'search/suggest': ['q', 'lat', 'lon', 'limit'],
  places: ['bbox', 'kind', 'limit'],
  reverse: ['lat', 'lon'],
  weather: ['lat', 'lon'],
  'air-quality': ['lat', 'lon'],
  'transit/stops': ['q', 'lat', 'lon', 'lang', 'limit'],
  'transit/departures': ['stop', 'lat', 'lon', 'radius', 'kind', 'limit', 'window'],
  'live/vehicles': ['bbox'],
};
const byId = ['places/', 'areas/', 'transit/stops/', 'transit/trips/', 'packs/files/'];

const point = () => (random(4) ? { lat: random(100) / 10000, lon: random(100) / 10000 } : value(1, ['lat', 'lon']));
const route = () => ({ mode: pick(['car', 'bike', 'walk']), stops: [point(), point()] });
const posts = ['routes', 'routes/navigation', 'isochrones', 'trips'];
const keys = ['mode', 'stops', 'lat', 'lon', 'alternatives', 'avoid', 'depart_at', 'arrive_by', 'minutes', 'language', 'units'];

function maps() {
  const name = pick(['main-roads.pmtiles', 'region.pmtiles', `${words(2)}.pmtiles`, '../wayline.toml', '..%2f..%2fwayline.toml',
    '%2e%2e/%2e%2e/etc/passwd', '....//....//etc/passwd', '%00', `${random(30)}/${random(1e9)}/${random(1e9)}.pbf`]);
  const range = pick(['bytes=0-6', 'bytes=-1', 'bytes=10-1', 'bytes=99999999999999999999-', 'bytes=0-0,0-0,0-0,0-0', 'items=1-2', words(3).replace(/[^\x21-\x7e]/g, '')]);
  return { path: `/maps/${name.toWellFormed().replace(/[^\x21-\x7e]/gu, encodeURIComponent)}`, headers: random(2) ? { Range: range } : {} };
}

function next() {
  switch (random(5)) {
    case 0:
    case 1: {
      const name = pick(Object.keys(reads));
      return { path: `${api}/${name}?${query(reads[name])}` };
    }
    case 2: return { path: `${api}/${pick(byId)}${encodeURIComponent(words(5).toWellFormed())}${pick(['', '/departures', '/photos', `?at=${queryValue()}`])}` };
    case 3: {
      const text = random(2) ? JSON.stringify(value(0, keys)) : damage(JSON.stringify(route()));
      const headers = { 'Content-Type': pick(['application/json', 'application/json', 'text/plain']) };
      return { path: `${api}/${pick(posts)}`, method: 'POST', headers, body: text };
    }
    default: return maps();
  }
}

// What the server says it can't do with the services the demo stands in for: it has no weather or air quality,
// and its timetables answer every stop or trip with something that isn't one.
const expected = (status, sent) => status === 503 && /\/(weather\?|air-quality\?|transit\/(stops|trips)\b)/.test(sent.path);

const server = spawn(process.execPath, [join(import.meta.dirname, '..', 'visual', 'demo-server.mjs')], {
  stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, WAYLINE_DEMO_PORT: String(port), WAYLINE_DEMO_RATE: '1000000' },
});
let gone = false;
server.on('exit', () => { gone = true; });

const failures = [];
try {
  for (let tries = 0; ; tries++) {
    if (gone || tries > 600) throw new Error('The demo server did not start.');
    if (await ask('/readyz').then(({ status }) => status === 200, () => false)) break;
    await new Promise((later) => setTimeout(later, 200));
  }
  const statuses = new Map();
  for (let round = 0; round < rounds && failures.length < 10 && !gone; round++) {
    const sent = next();
    try {
      const { status, text } = await ask(sent.path, sent);
      statuses.set(status, (statuses.get(status) ?? 0) + 1);
      if (status >= 500 && !expected(status, sent)) failures.push({ round, sent, status, text: text.slice(0, 300) });
      else if (text.includes('root:x:0:0') || text.includes('[modules.')) failures.push({ round, sent, status, text: 'A file from outside the site.' });
    } catch (error) {
      failures.push({ round, sent, text: error.message });
    }
  }
  if (gone) failures.push({ text: 'The server stopped.' });
  else if ((await ask('/readyz')).status !== 200) failures.push({ text: 'The server is no longer ready.' });
  console.log(`Seed ${seed}, ${rounds} requests. Answers by status:`, Object.fromEntries([...statuses].sort()));
} finally {
  server.kill('SIGTERM');
}
for (const failure of failures) {
  const sent = failure.sent && { ...failure.sent, path: failure.sent.path.slice(0, 300), length: failure.sent.path.length, body: failure.sent.body?.slice(0, 300) };
  console.error('::error::Broken input was not refused cleanly:', JSON.stringify({ ...failure, sent }));
}
process.exitCode = failures.length ? 1 : 0;
