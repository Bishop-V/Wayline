import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadedTiles } from '../src/editor/loaded-tiles.ts';

test('a tile asked for before the data was reset is dropped, and can be asked for again', async () => {
  const tiles = loadedTiles();
  const taken: string[] = [];
  let answer = (_data: string) => {};
  const old = tiles.load('1/2', () => new Promise<string>((resolve) => { answer = resolve; }), (data) => taken.push(data));
  assert.equal(tiles.wanted('1/2'), false);
  tiles.reset();
  assert.equal(tiles.wanted('1/2'), true);
  assert.equal(tiles.busy, false);
  await tiles.load('1/2', async () => 'after saving', (data) => taken.push(data));
  answer('before saving');
  await old;
  assert.deepEqual(taken, ['after saving']);
  assert.equal(tiles.wanted('1/2'), false);
});

test('a failed download can be asked for again, and says nothing once reset', async () => {
  const tiles = loadedTiles();
  await assert.rejects(tiles.load('1/2', () => Promise.reject(new Error('offline')), () => {}), /offline/);
  assert.equal(tiles.wanted('1/2'), true);
  let fail = (_error: Error) => {};
  const old = tiles.load('1/2', () => new Promise<never>((_resolve, reject) => { fail = reject; }), () => {});
  tiles.reset();
  fail(new Error('offline'));
  await old;
});
