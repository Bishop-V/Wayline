import assert from 'node:assert/strict';
import test from 'node:test';
import Point from '@mapbox/point-geometry';
import type { Feature } from 'protomaps-leaflet';
import { SparseSource, partOfTile } from '../src/canvas-basemap.ts';
import { sparseProtocol } from '../src/sparse-basemap.ts';

const line = (...points: [number, number][]) => {
  const xs = points.map(([x]) => x), ys = points.map(([, y]) => y);
  return {
    geomType: 2, numVertices: points.length, props: {}, geom: [points.map(([x, y]) => new Point(x, y))],
    bbox: { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) },
  } as Feature;
};

test('a missing tile is cut out of the tile above it and scaled up', () => {
  // The bottom right quarter of a 512 px tile, where the line starts, and the top left one, which it misses.
  const wide = new Map([['roads', [line([300, 300], [512, 512])]]]);
  const [part] = partOfTile(wide, { z: 3, x: 5, y: 3 }, 1, 512).get('roads')!;
  assert.deepEqual(part.geom[0].map(({ x, y }) => [x, y]), [[88, 88], [512, 512]]);
  assert.deepEqual(part.bbox, { minX: 88, minY: 88, maxX: 512, maxY: 512 });
  assert.deepEqual(partOfTile(wide, { z: 3, x: 4, y: 2 }, 1, 512).get('roads'), []);
  assert.deepEqual(wide.get('roads')![0].geom[0][0].x, 300, 'the shared tile stays as it was');
});

test('the 2D map looks upwards only for tiles the basemap leaves out', async () => {
  const asked: string[] = [];
  const archive = { getZxy: async (z: number, x: number, y: number) => { asked.push(`${z}/${x}/${y}`); return undefined; } };
  const source = new SparseSource(archive as never, 512);
  assert.equal((await source.get({ z: 2, x: 3, y: 1 }, 512)).size, 0);
  assert.deepEqual(asked, ['2/3/1', '1/1/0', '0/0/0']);
});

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
