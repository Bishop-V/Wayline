import assert from 'node:assert/strict';
import test from 'node:test';
import { sparseProtocol } from '../src/sparse-basemap.ts';

test('MapLibre is told the basemap covers the world and which tiles it leaves out', async () => {
  const archive = 'https://maps.example/north-america.pmtiles';
  const answers: Record<string, unknown> = {
    ['pmtiles://' + archive]: { tiles: ['x'], bounds: [-170, 7, -52, 83], maxzoom: 15 },
    [`pmtiles://${archive}/2/1/1`]: new Uint8Array([1]),
    [`pmtiles://${archive}/2/3/1`]: new Uint8Array(),
    'pmtiles://https://maps.example/main-roads.pmtiles/2/3/1': new Uint8Array(),
  };
  const protocol = sparseProtocol(async ({ url }) => ({ data: answers[url] as Uint8Array<ArrayBuffer> }), archive);
  const ask = (url: string, type: 'json' | 'arrayBuffer' = 'arrayBuffer') => protocol({ url, type }, new AbortController());
  const { data } = await ask('pmtiles://' + archive, 'json') as { data: { bounds: number[]; sparse: boolean; maxzoom: number } };
  assert.deepEqual([data.bounds[0], data.bounds[2], data.sparse, data.maxzoom], [-180, 180, true, 15]);
  assert.equal(((await ask(`pmtiles://${archive}/2/1/1`)).data as Uint8Array).length, 1);
  await assert.rejects(ask(`pmtiles://${archive}/2/3/1`), { status: 404 });
  assert.equal(((await ask('pmtiles://https://maps.example/main-roads.pmtiles/2/3/1')).data as Uint8Array).length, 0, 'other archives keep their gaps');
});
