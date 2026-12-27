import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { jsonLines } from './json-lines.mjs';

test('one line for each entry, and the same data', () => {
  const data = { source: 'a "b"', list: [{ id: 1 }, { id: 2 }], table: { a: [1, 2], b: null }, none: [] };
  assert.equal(jsonLines(data), '{\n"source":"a \\"b\\"",\n"list":[\n{"id":1},\n{"id":2}\n],\n"table":{\n"a":[1,2],\n"b":null\n},\n"none":[\n\n]\n}\n');
  assert.deepEqual(JSON.parse(jsonLines(data)), data);
});

for (const file of ['editor-presets.json', 'place-types.json', 'place-subtitles.json']) {
  test(`${file} is kept in that form`, () => {
    const text = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
    assert.ok(text === jsonLines(JSON.parse(text)), `Run the script in scripts/ that builds src/${file}`);
  });
}
