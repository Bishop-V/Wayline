import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fontStacks, glyphRanges, prepareFonts } from './prepare-fonts.mjs';

test('prepareFonts fetches every range of every font and leaves ranges missing upstream empty', async () => {
  const requests = [];
  const server = createServer((request, response) => {
    requests.push(decodeURIComponent(request.url));
    if (request.url.endsWith('/7680-7935.pbf') || request.url.endsWith('/0-255.pbf')) response.end('glyphs');
    else { response.statusCode = 404; response.end(); }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const directory = await mkdtemp(join(tmpdir(), 'wayline-fonts-'));
  try {
    const assetBase = `http://127.0.0.1:${server.address().port}`;
    const kept = join(directory, 'fonts', fontStacks[0], '256-511.pbf');
    await prepareFonts(directory, { assetBase, concurrency: 4 });
    assert.equal(requests.length, fontStacks.length * glyphRanges.length);
    for (const stack of fontStacks) {
      assert.equal(await readFile(join(directory, 'fonts', stack, '7680-7935.pbf'), 'utf8'), 'glyphs');
      assert.equal((await stat(join(directory, 'fonts', stack, '65280-65535.pbf'))).size, 0);
    }
    assert.ok(requests.includes('/fonts/Noto Sans Regular/7680-7935.pbf'));
    // A second run keeps what is there and asks for nothing.
    await writeFile(kept, 'local');
    requests.length = 0;
    await prepareFonts(directory, { assetBase });
    assert.equal(requests.length, 0);
    assert.equal(await readFile(kept, 'utf8'), 'local');
  } finally {
    server.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('prepareFonts stops on a server error instead of writing an empty range', async () => {
  const server = createServer((request, response) => { response.statusCode = 500; response.end(); });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const directory = await mkdtemp(join(tmpdir(), 'wayline-fonts-'));
  try {
    await assert.rejects(prepareFonts(directory, { assetBase: `http://127.0.0.1:${server.address().port}`, concurrency: 1 }));
    await assert.rejects(stat(join(directory, 'fonts', fontStacks[0], '0-255.pbf')));
  } finally {
    server.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('the server build downloads the same font stacks', async () => {
  const stage = await readFile(new URL('../server/crates/wayline-build/src/stages/map_assets.rs', import.meta.url), 'utf8');
  const listed = stage.match(/FONT_STACKS: \[&str; \d+\] = \[([^\]]*)\]/)?.[1];
  assert.ok(listed, 'FONT_STACKS in map_assets.rs');
  assert.deepEqual([...listed.matchAll(/"([^"]+)"/g)].map(([, name]) => name), fontStacks);
});
