import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';
import { PMTiles } from 'pmtiles';
import { clipLine, joinWays, mainRoadLines, packLine, simplify, tilesAtZoom, writeMainRoads, writePmtiles } from './prepare-main-roads.mjs';

const way = (highway, coordinates) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates }, properties: { highway } });

/** Reads an archive written to disk, the way the map does. */
async function archive(path) {
  const bytes = await readFile(path);
  return new PMTiles({
    getKey: () => path,
    getBytes: async (offset, length) => ({ data: bytes.buffer.slice(bytes.byteOffset + offset, bytes.byteOffset + offset + length) }),
  });
}

async function roadsAt(file, z, lon, lat) {
  const x = Math.floor((lon + 180) / 360 * 2 ** z);
  const sin = Math.sin(lat * Math.PI / 180);
  const y = Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * 2 ** z);
  const tile = await file.getZxy(z, x, y);
  if (!tile) return [];
  const layer = new VectorTile(new Pbf(new Uint8Array(tile.data))).layers.roads;
  return Array.from({ length: layer?.length ?? 0 }, (_, index) => layer.feature(index).properties);
}

test('ways of one highway that share ends join into one line, in either direction', () => {
  const lines = joinWays([
    [[-109, 50], [-108, 50]],
    [[-107, 50], [-108, 50]],
    [[-110, 50], [-109, 50]],
    [[-111, 50], [-110, 50]],
    [[-100, 40], [-99, 40]],
  ].map(packLine));
  assert.equal(lines.length, 2);
  const [long] = lines.filter((line) => line.length === 10);
  // West to east or east to west, with each shared point once.
  const xs = Array.from({ length: 5 }, (_, index) => Math.round((long[index * 2] - 0.5) * 360));
  assert.ok(xs.join() === '-111,-110,-109,-108,-107' || xs.join() === '-107,-108,-109,-110,-111', xs.join());
});

test('only motorways, trunk roads and primary roads are kept, and not areas', () => {
  const lines = mainRoadLines([
    way('trunk', [[-110, 50], [-109, 50]]),
    way('primary', [[-110, 51], [-109, 51]]),
    way('motorway', [[-110, 52], [-109, 52]]),
    way('secondary', [[-110, 53], [-109, 53]]),
    way('motorway_link', [[-110, 54], [-109, 54]]),
    { ...way('primary', [[-110, 55], [-109, 55], [-109, 56], [-110, 55]]), properties: { highway: 'primary', area: 'yes' } },
  ]);
  assert.deepEqual(Object.fromEntries(Object.entries(lines).map(([name, list]) => [name, list.length])), { motorway: 1, trunk: 1, primary: 1 });
});

test('simplifying keeps the ends and drops points that sit on the line', () => {
  const line = Float64Array.from([0, 0, 1, 0.0001, 2, 0, 3, 1]);
  assert.deepEqual([...simplify(line, 0.01)], [0, 0, 2, 0, 3, 1]);
});

test('a line through a tile is cut at the edges, and a line that leaves and comes back becomes two pieces', () => {
  const across = clipLine(Float64Array.from([-100, 50, 200, 50]), 0, 100);
  assert.deepEqual(across, [[[0, 50], [100, 50]]]);
  const twice = clipLine(Float64Array.from([10, 10, 150, 10, 150, 90, 10, 90]), 0, 100);
  assert.deepEqual(twice, [[[10, 10], [100, 10]], [[100, 90], [10, 90]]]);
});

test('trunk roads show from the widest zoom and primary roads from zoom 7', () => {
  const lines = mainRoadLines([
    way('trunk', [[-106.6, 52.1], [-104.6, 50.4]]),
    way('primary', [[-105, 53.2], [-104, 52.6]]),
  ]);
  const classes = (zoom) => [...new Set([...tilesAtZoom(lines, zoom).values()].flatMap((tile) => [...tile.keys()]))].sort();
  assert.deepEqual(classes(3), ['trunk']);
  assert.deepEqual(classes(6), ['trunk']);
  assert.deepEqual(classes(7), ['primary', 'trunk']);
});

test('the archive reads back as vector tiles with the basemap road properties at every zoom', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'main-roads-'));
  try {
    const path = join(directory, 'main-roads.pmtiles');
    // A highway between two cities far from any other, in a place the basemap's own zoomed-out roads leave out.
    const lines = mainRoadLines([
      way('trunk', [[-106.67, 52.13], [-105.5, 51.4], [-104.6, 50.45]]),
      way('motorway', [[-114.07, 51.05], [-113.49, 53.55]]),
    ]);
    await writeMainRoads(lines, path);
    const file = await archive(path);
    const header = await file.getHeader();
    assert.equal(header.minZoom, 3);
    assert.equal(header.maxZoom, 8);
    for (let zoom = 3; zoom <= 8; zoom++) {
      const roads = await roadsAt(file, zoom, -105.5, 51.4);
      assert.ok(roads.some((road) => road.kind === 'major_road' && road.kind_detail === 'trunk'), 'zoom ' + zoom);
    }
    assert.deepEqual(await roadsAt(file, 7, -113.8, 52.3), [{ kind: 'highway', kind_detail: 'motorway' }]);
    const metadata = await file.getMetadata();
    assert.equal(metadata.vector_layers[0].id, 'roads');
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('archives with many tiles put their directory in leaves the reader can follow', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'main-roads-'));
  try {
    const path = join(directory, 'many.pmtiles');
    // Scattered tiles of different sizes, so the directory doesn't compress into the first 16 KiB.
    const tiles = [];
    const ids = new Set();
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    while (tiles.length < 30000) {
      const x = Math.floor(random() * 1024), y = Math.floor(random() * 1024);
      if (ids.has(x + '/' + y)) continue;
      ids.add(x + '/' + y);
      tiles.push({ z: 10, x, y, data: gzipSync(x + '/' + y + ' '.repeat(Math.floor(random() * 300))) });
    }
    await writePmtiles(path, tiles, { minZoom: 10, maxZoom: 10, bounds: [-180, -85, 180, 85], metadata: {} });
    const raw = await readFile(path);
    const rootLength = Number(raw.readBigUInt64LE(16));
    assert.ok(rootLength <= 16384 - 127);
    assert.ok(Number(raw.readBigUInt64LE(48)) > 0, 'leaf directories');
    const file = await archive(path);
    for (const { x, y } of [tiles[0], tiles[12345], tiles[29999]]) {
      const tile = await file.getZxy(10, x, y);
      assert.equal(Buffer.from(tile.data).toString().trim(), x + '/' + y);
    }
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('tiles are stored compressed', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'main-roads-'));
  try {
    const path = join(directory, 'one.pmtiles');
    const lines = mainRoadLines([way('motorway', [[-114.07, 51.05], [-113.49, 53.55]])]);
    await writeMainRoads(lines, path);
    const raw = await readFile(path);
    assert.equal(raw.readUInt8(98), 2);
    const dataOffset = Number(raw.readBigUInt64LE(56));
    assert.ok(gunzipSync(raw.subarray(dataOffset)).length > 0);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});
