// A small local server for looking at a build of the web app with a running site's map data. Only GET requests go to
// the site.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';

const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm', '.pbf': 'application/x-protobuf' };

/** Answers with what the site has at this address. With `kept`, an answer is fetched once and then given from memory. */
async function passOn({ site, kept }, request, url, response) {
  try {
    // Set part by part, so no path can lead to another host.
    const target = new URL(site);
    target.pathname = url.pathname;
    target.search = url.search;
    const { range } = request.headers;
    const ask = async () => {
      const answer = await fetch(target, { headers: range ? { range } : {}, signal: AbortSignal.timeout(30_000) });
      const headers = Object.fromEntries(['content-type', 'content-range', 'accept-ranges', 'etag'].flatMap((name) =>
        (answer.headers.has(name) ? [[name, answer.headers.get(name)]] : [])));
      return { status: answer.status, headers, body: answer.body };
    };
    if (!kept) {
      const { status, headers, body } = await ask();
      response.writeHead(status, headers);
      if (body) Readable.fromWeb(body).on('error', () => response.destroy()).pipe(response); else response.end();
      return;
    }
    const key = `${target.href} ${range ?? ''}`;
    let answer = kept.get(key);
    if (!answer) {
      const { status, headers, body } = await ask();
      answer = { status, headers, body: Buffer.from(await new Response(body).arrayBuffer()) };
      kept.set(key, answer);
    }
    response.writeHead(answer.status, answer.headers).end(answer.body);
  } catch { response.headersSent ? response.destroy() : response.writeHead(502).end(); }
}

/**
 * Serves a build under the site's own path, and the site's answer for whatever the build doesn't have. `answer` gives
 * that answer some other way, such as from frozen data.
 */
export async function serveBuild(folder, site, { kept, answer = (request, url, response) => passOn({ site, kept }, request, url, response) } = {}) {
  const root = resolve(folder);
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (request.method !== 'GET' && request.method !== 'HEAD') { response.writeHead(405).end(); return; }
    if (url.pathname.startsWith(site.pathname)) {
      const path = resolve(root, '.' + sep + normalize(decodeURIComponent(url.pathname.slice(site.pathname.length)) || 'index.html'));
      const file = path.startsWith(root + sep) ? await readFile(path).catch(() => undefined) : undefined;
      if (file) { response.writeHead(200, { 'Content-Type': types[extname(path)] ?? 'application/octet-stream' }).end(file); return; }
    }
    // The site's own street tiles would hide what the build does, so the build works streets out itself.
    if (url.pathname.startsWith(site.pathname + 'maps/streets/')) { response.writeHead(404).end(); return; }
    await answer(request, url, response);
  });
  await new Promise((ready) => { server.listen(0, '127.0.0.1', ready); });
  return { server, address: `http://127.0.0.1:${server.address().port}${site.pathname}` };
}
