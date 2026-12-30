import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error A script without types.
import { load, save } from '../scripts/street-pictures-data.mjs';

test('frozen map data keeps what is near a place and replays it', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'frozen-'));
  const point = (lon: number, lat: number) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: {} });
  const body = Buffer.from(JSON.stringify({ type: 'FeatureCollection', features: [point(10, 20), point(11, 20)] }));
  const places = [{ map: '18/20/10' }];
  try {
    await save(join(folder, 'data.gz'), new Map([['/cell.json ', { status: 200, headers: {}, body }],
      ['/tiles.pmtiles bytes=0-1', { status: 206, headers: {}, body: Buffer.from([0, 255]) }]]), places);
    const { places: covered, answers: kept } = await load(join(folder, 'data.gz'));
    assert.ok(covered.has('18/20/10'));
    assert.equal(JSON.parse(kept.get('/cell.json ').body).features.length, 1);
    assert.deepEqual([...kept.get('/tiles.pmtiles bytes=0-1').body], [0, 255]);
  } finally { await rm(folder, { recursive: true }); }
});
