// Main roads for the zoomed-out map: motorways, trunk roads and primary roads, from an OpenStreetMap extract of any
// size, as a small PMTiles archive (public/maps/main-roads.pmtiles).
//
// The Protomaps basemap keeps only motorways below map zoom 6, so in most of Canada and in rural areas everywhere the
// trunk highways between towns vanish when the map zooms out. This archive carries motorways and trunk roads from
// zoom 3 and primary roads from 7 (where the map has always shown them), up to zoom 8, with the same layer and
// properties as the basemap ("roads" with kind and kind_detail). The map draws it in place of the basemap's main
// roads below overviewHighwayZoom in src/map-style.ts.
import { spawnSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { gzipSync } from 'node:zlib';
import Pbf from 'pbf';
import { zxyToTileId } from 'pmtiles';

/** OpenStreetMap highway values, in drawing order, with the zoom from which each appears. */
export const mainRoadClasses = { motorway: 3, trunk: 3, primary: 7 };
export const mainRoadsMinZoom = 3;
export const mainRoadsMaxZoom = 8;
const extent = 4096;
// Lines continue this far past each tile edge, in tile units, so joins and round caps don't show at the seams.
const buffer = 64;
// Douglas-Peucker tolerance in screen pixels at each zoom.
const tolerancePixels = 0.6;

function run(osmium, args) {
  const result = spawnSync(osmium, args, { stdio: 'inherit' });
  if (result.status !== 0) {
    throw new Error('Could not prepare the main roads. Install Osmium or set OSMIUM_BIN.', { cause: result.error });
  }
}

/** Web Mercator, with the world from 0 to 1 on both axes. */
export function project([lon, lat]) {
  const sin = Math.sin(Math.max(-85.0511287798, Math.min(85.0511287798, lat)) * Math.PI / 180);
  return [lon / 360 + 0.5, 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)];
}

/** A way's coordinates as one array of longitude, latitude pairs, which takes far less memory than nested arrays. Single precision is within a metre or two, far finer than zoom 8 shows. */
export const packLine = (coordinates) => Float32Array.from(coordinates.flat());

/**
 * Collects the ways of each class from GeoJSON features with OpenStreetMap tags as properties, and joins ways of one
 * class that share an end, so a highway split into hundreds of ways becomes a few long lines that simplify well.
 * Returns { class: [Float64Array of projected x, y pairs] }.
 */
export function mainRoadLines(features) {
  const ways = Object.fromEntries(Object.keys(mainRoadClasses).map((name) => [name, []]));
  for (const { geometry, properties: tags } of features) addWay(ways, geometry, tags);
  return Object.fromEntries(Object.entries(ways).map(([name, list]) => [name, joinWays(list)]));
}

function addWay(ways, geometry, tags) {
  const list = ways[tags.highway];
  if (!list || geometry?.type !== 'LineString' || geometry.coordinates.length < 2 || tags.area === 'yes') return;
  list.push(packLine(geometry.coordinates));
}

/** Joins lines (longitude, latitude pairs) that share an end point into longer lines, in either direction, and projects them. */
export function joinWays(lines) {
  const first = (line) => line[0] + ',' + line[1];
  const last = (line) => line[line.length - 2] + ',' + line[line.length - 1];
  const ends = new Map();
  const add = (key, index) => {
    const list = ends.get(key);
    if (list) list.push(index);
    else ends.set(key, [index]);
  };
  lines.forEach((line, index) => {
    add(first(line), index);
    add(last(line), index);
  });
  const used = new Uint8Array(lines.length);
  // The unused way that starts or ends at `key`, and whether it runs away from that point.
  const next = (key) => {
    const index = ends.get(key)?.find((candidate) => !used[candidate]);
    if (index === undefined) return undefined;
    used[index] = 1;
    return { index, forward: first(lines[index]) === key };
  };
  const joined = [];
  for (let start = 0; start < lines.length; start++) {
    if (used[start]) continue;
    used[start] = 1;
    const after = [];
    let tail = last(lines[start]);
    for (let step = next(tail); step; step = next(tail)) {
      after.push(step);
      tail = step.forward ? last(lines[step.index]) : first(lines[step.index]);
    }
    const before = [];
    let head = first(lines[start]);
    for (let step = next(head); step; step = next(head)) {
      // Walking backwards, so this way runs towards the head when it ends there.
      before.push({ index: step.index, forward: !step.forward });
      head = step.forward ? last(lines[step.index]) : first(lines[step.index]);
    }
    const parts = [...before.reverse(), { index: start, forward: true }, ...after];
    const count = parts.reduce((sum, { index }) => sum + lines[index].length / 2 - 1, 1);
    const projected = new Float64Array(count * 2);
    let at = 0;
    parts.forEach(({ index, forward }, part) => {
      const line = lines[index];
      const points = line.length / 2;
      for (let step = part ? 1 : 0; step < points; step++) {
        const point = forward ? step : points - 1 - step;
        const [x, y] = project([line[point * 2], line[point * 2 + 1]]);
        projected[at++] = x;
        projected[at++] = y;
      }
    });
    joined.push(projected);
  }
  return joined;
}

/** Douglas-Peucker on x, y pairs, keeping both ends. */
export function simplify(points, tolerance) {
  const count = points.length / 2;
  if (count <= 2) return points;
  const keep = new Uint8Array(count);
  keep[0] = keep[count - 1] = 1;
  const stack = [[0, count - 1]];
  const squared = tolerance * tolerance;
  while (stack.length) {
    const [first, last] = stack.pop();
    const ax = points[first * 2], ay = points[first * 2 + 1];
    const dx = points[last * 2] - ax, dy = points[last * 2 + 1] - ay;
    const length = dx * dx + dy * dy;
    let farthest = -1;
    let distance = squared;
    for (let index = first + 1; index < last; index++) {
      let px = points[index * 2] - ax, py = points[index * 2 + 1] - ay;
      if (length > 0) {
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / length));
        px -= t * dx;
        py -= t * dy;
      }
      const away = px * px + py * py;
      if (away > distance) {
        distance = away;
        farthest = index;
      }
    }
    if (farthest >= 0) {
      keep[farthest] = 1;
      stack.push([first, farthest], [farthest, last]);
    }
  }
  const result = [];
  for (let index = 0; index < count; index++) {
    if (keep[index]) result.push(points[index * 2], points[index * 2 + 1]);
  }
  return Float64Array.from(result);
}

/** Cuts a line in tile units to the square from `min` to `max`, returning the pieces inside. */
export function clipLine(points, min, max) {
  const pieces = [];
  let current = [];
  for (let index = 0; index + 3 < points.length; index += 2) {
    let x0 = points[index], y0 = points[index + 1], x1 = points[index + 2], y1 = points[index + 3];
    // Liang-Barsky.
    let t0 = 0, t1 = 1;
    const dx = x1 - x0, dy = y1 - y0;
    let inside = true;
    for (const [p, q] of [[-dx, x0 - min], [dx, max - x0], [-dy, y0 - min], [dy, max - y0]]) {
      if (p === 0) {
        if (q < 0) inside = false;
      } else {
        const r = q / p;
        if (p < 0) { if (r > t1) inside = false; else if (r > t0) t0 = r; }
        else if (r < t0) inside = false; else if (r < t1) t1 = r;
      }
      if (!inside) break;
    }
    if (!inside) {
      if (current.length) pieces.push(current);
      current = [];
      continue;
    }
    const start = [x0 + t0 * dx, y0 + t0 * dy];
    const end = [x0 + t1 * dx, y0 + t1 * dy];
    if (!current.length) current.push(start);
    current.push(end);
    if (t1 < 1) {
      pieces.push(current);
      current = [];
    }
  }
  if (current.length) pieces.push(current);
  return pieces;
}

const zigzag = (value) => (value << 1) ^ (value >> 31);

/** One Mapbox Vector Tile with a "roads" layer: one multi-line feature for each class. */
export function encodeTile(classes) {
  const keys = ['kind', 'kind_detail'];
  const values = [];
  const valueIndex = (value) => {
    let index = values.indexOf(value);
    if (index < 0) index = values.push(value) - 1;
    return index;
  };
  const features = [];
  for (const [name, lines] of classes) {
    const geometry = [];
    let x = 0, y = 0;
    for (const line of lines) {
      geometry.push((1 & 7) | (1 << 3), zigzag(line[0][0] - x), zigzag(line[0][1] - y));
      [x, y] = line[0];
      geometry.push((2 & 7) | ((line.length - 1) << 3));
      for (const [px, py] of line.slice(1)) {
        geometry.push(zigzag(px - x), zigzag(py - y));
        x = px;
        y = py;
      }
    }
    features.push({ tags: [0, valueIndex(name === 'motorway' ? 'highway' : 'major_road'), 1, valueIndex(name)], geometry });
  }
  const pbf = new Pbf();
  pbf.writeMessage(3, (_, layer) => {
    layer.writeVarintField(15, 2);
    layer.writeStringField(1, 'roads');
    for (const feature of features) {
      layer.writeMessage(2, (_, message) => {
        message.writePackedVarint(2, feature.tags);
        message.writeVarintField(3, 2);
        message.writePackedVarint(4, feature.geometry);
      });
    }
    for (const key of keys) layer.writeStringField(3, key);
    for (const value of values) layer.writeMessage(4, (_, message) => message.writeStringField(1, value));
    layer.writeVarintField(5, extent);
  });
  return pbf.finish();
}

/** Tiles for one zoom: Map of "x/y" to [class, lines in tile units][]. */
export function tilesAtZoom(lines, zoom) {
  const scale = 2 ** zoom;
  const tolerance = tolerancePixels / (256 * scale);
  const margin = buffer / extent;
  const tiles = new Map();
  for (const [name, minZoom] of Object.entries(mainRoadClasses)) {
    if (zoom < minZoom) continue;
    for (const line of lines[name] ?? []) {
      const simple = simplify(line, tolerance);
      const scaled = simple.map((value) => value * scale);
      // The tiles that any segment touches, buffer included.
      const touched = new Set();
      for (let index = 0; index + 3 < scaled.length; index += 2) {
        const minX = Math.floor(Math.min(scaled[index], scaled[index + 2]) - margin);
        const maxX = Math.floor(Math.max(scaled[index], scaled[index + 2]) + margin);
        const minY = Math.floor(Math.min(scaled[index + 1], scaled[index + 3]) - margin);
        const maxY = Math.floor(Math.max(scaled[index + 1], scaled[index + 3]) + margin);
        for (let x = minX; x <= maxX; x++) {
          for (let y = Math.max(0, minY); y <= Math.min(scale - 1, maxY); y++) touched.add(x + '/' + y);
        }
      }
      for (const tile of touched) {
        const [x, y] = tile.split('/').map(Number);
        const local = scaled.map((value, index) => (value - (index % 2 ? y : x)) * extent);
        const pieces = clipLine(local, -buffer, extent + buffer)
          .map((piece) => piece.map(([px, py]) => [Math.round(px), Math.round(py)])
            .filter((point, index, all) => !index || point[0] !== all[index - 1][0] || point[1] !== all[index - 1][1]))
          .filter((piece) => piece.length >= 2);
        if (!pieces.length) continue;
        // Lines that cross the antimeridian land in the tile on the other side.
        const key = ((x % scale) + scale) % scale + '/' + y;
        let classes = tiles.get(key);
        if (!classes) tiles.set(key, classes = new Map());
        const list = classes.get(name);
        if (list) list.push(...pieces);
        else classes.set(name, pieces);
      }
    }
  }
  return tiles;
}

function writeVarint(bytes, value) {
  while (value >= 0x80) {
    bytes.push((value % 0x80) | 0x80);
    value = Math.floor(value / 0x80);
  }
  bytes.push(value);
}

/** A PMTiles v3 directory: tile ids, run lengths, lengths and offsets, gzip-compressed. */
function directory(entries) {
  const bytes = [];
  writeVarint(bytes, entries.length);
  let last = 0;
  for (const { tileId } of entries) {
    writeVarint(bytes, tileId - last);
    last = tileId;
  }
  for (const { runLength } of entries) writeVarint(bytes, runLength);
  for (const { length } of entries) writeVarint(bytes, length);
  entries.forEach(({ offset }, index) => {
    const previous = entries[index - 1];
    writeVarint(bytes, previous && offset === previous.offset + previous.length ? 0 : offset + 1);
  });
  return gzipSync(Uint8Array.from(bytes));
}

/** The root directory, and leaf directories when the root alone would not fit in the first 16 KiB. */
function directories(entries) {
  const root = directory(entries);
  if (root.length <= 16384 - 127) return { root, leaves: Buffer.alloc(0) };
  for (let size = 4096; ; size *= 2) {
    const leafEntries = [];
    const leaves = [];
    let offset = 0;
    for (let index = 0; index < entries.length; index += size) {
      const leaf = directory(entries.slice(index, index + size));
      leafEntries.push({ tileId: entries[index].tileId, offset, length: leaf.length, runLength: 0 });
      leaves.push(leaf);
      offset += leaf.length;
    }
    const top = directory(leafEntries);
    if (top.length <= 16384 - 127) return { root: top, leaves: Buffer.concat(leaves) };
  }
}

/** Writes tiles ({ z, x, y, data } with gzip-compressed vector tiles) as a PMTiles v3 archive. */
export async function writePmtiles(path, tiles, { minZoom, maxZoom, bounds, metadata }) {
  const sorted = tiles.map((tile) => ({ ...tile, tileId: zxyToTileId(tile.z, tile.x, tile.y) }))
    .sort((a, b) => a.tileId - b.tileId);
  const entries = [];
  const contents = new Map();
  const chunks = [];
  let dataLength = 0;
  for (const { tileId, data } of sorted) {
    // Identical tiles, such as open prairie with one straight highway, share their bytes.
    const hash = Buffer.from(data).toString('base64');
    let offset = contents.get(hash);
    if (offset === undefined) {
      offset = dataLength;
      contents.set(hash, offset);
      chunks.push(data);
      dataLength += data.length;
    }
    const previous = entries[entries.length - 1];
    if (previous && previous.tileId + previous.runLength === tileId && previous.offset === offset) previous.runLength++;
    else entries.push({ tileId, offset, length: data.length, runLength: 1 });
  }
  const { root, leaves } = directories(entries);
  const meta = gzipSync(Buffer.from(JSON.stringify(metadata)));
  const header = Buffer.alloc(127);
  header.write('PMTiles', 0, 'ascii');
  header.writeUInt8(3, 7);
  const rootOffset = 127;
  const metaOffset = rootOffset + root.length;
  const leafOffset = metaOffset + meta.length;
  const dataOffset = leafOffset + leaves.length;
  [[rootOffset, root.length], [metaOffset, meta.length], [leafOffset, leaves.length], [dataOffset, dataLength]]
    .forEach(([offset, length], index) => {
      header.writeBigUInt64LE(BigInt(offset), 8 + index * 16);
      header.writeBigUInt64LE(BigInt(length), 16 + index * 16);
    });
  header.writeBigUInt64LE(BigInt(sorted.length), 72);
  header.writeBigUInt64LE(BigInt(entries.length), 80);
  header.writeBigUInt64LE(BigInt(chunks.length), 88);
  header.writeUInt8(1, 96); // clustered
  header.writeUInt8(2, 97); // gzip directories
  header.writeUInt8(2, 98); // gzip tiles
  header.writeUInt8(1, 99); // vector tiles
  header.writeUInt8(minZoom, 100);
  header.writeUInt8(maxZoom, 101);
  const [west, south, east, north] = bounds;
  [west, south, east, north].forEach((value, index) => header.writeInt32LE(Math.round(value * 1e7), 102 + index * 4));
  header.writeUInt8(minZoom, 118);
  header.writeInt32LE(Math.round((west + east) / 2 * 1e7), 119);
  header.writeInt32LE(Math.round((south + north) / 2 * 1e7), 123);
  const partial = path + '.part';
  const file = await open(partial, 'w');
  try {
    for (const part of [header, root, meta, leaves, ...chunks]) await file.write(part);
  } finally {
    await file.close();
  }
  await rename(partial, path);
  return { tiles: sorted.length, bytes: dataOffset + dataLength };
}

/** Builds the archive from projected lines ({ class: [Float64Array] }). */
export async function writeMainRoads(lines, output) {
  const tiles = [];
  let west = 1, east = 0, north = 1, south = 0;
  for (const list of Object.values(lines)) {
    for (const line of list) {
      for (let index = 0; index < line.length; index += 2) {
        west = Math.min(west, line[index]);
        east = Math.max(east, line[index]);
        north = Math.min(north, line[index + 1]);
        south = Math.max(south, line[index + 1]);
      }
    }
  }
  for (let zoom = mainRoadsMinZoom; zoom <= mainRoadsMaxZoom; zoom++) {
    for (const [key, classes] of tilesAtZoom(lines, zoom)) {
      const [x, y] = key.split('/').map(Number);
      tiles.push({ z: zoom, x, y, data: gzipSync(encodeTile(classes)) });
    }
  }
  const lon = (x) => (x - 0.5) * 360;
  const lat = (y) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI;
  const bounds = west <= east ? [lon(west), lat(south), lon(east), lat(north)] : [-180, -85, 180, 85];
  return writePmtiles(output, tiles, {
    minZoom: mainRoadsMinZoom,
    maxZoom: mainRoadsMaxZoom,
    bounds,
    metadata: {
      name: 'Wayline main roads',
      attribution: '© OpenStreetMap contributors',
      vector_layers: [{
        id: 'roads', minzoom: mainRoadsMinZoom, maxzoom: mainRoadsMaxZoom, fields: { kind: 'String', kind_detail: 'String' },
      }],
    },
  });
}

/** Builds public/maps/main-roads.pmtiles (`output`) from `extract` with Osmium. */
export async function prepareMainRoads({ osmium, extract, dataDir, output }) {
  const temp = await mkdtemp(join(dataDir, 'main-roads-'));
  const filtered = join(temp, 'roads.osm.pbf');
  const geometry = join(temp, 'roads.geojsonseq');
  try {
    run(osmium, ['tags-filter', extract, 'w/highway=' + Object.keys(mainRoadClasses).join(','), '-o', filtered]);
    run(osmium, ['export', filtered, '--geometry-types=linestring', '-f', 'geojsonseq', '-x', 'print_record_separator=false', '-o', geometry]);
    const ways = Object.fromEntries(Object.keys(mainRoadClasses).map((name) => [name, []]));
    for await (const line of createInterface({ input: createReadStream(geometry), crlfDelay: Infinity })) {
      if (!line) continue;
      const { geometry: shape, properties: tags } = JSON.parse(line);
      addWay(ways, shape, tags);
    }
    const lines = {};
    for (const [name, list] of Object.entries(ways)) {
      lines[name] = joinWays(list);
      console.log(name + ': ' + list.length + ' ways joined into ' + lines[name].length + ' lines');
      ways[name] = undefined;
    }
    const { tiles, bytes } = await writeMainRoads(lines, output);
    console.log('Wrote ' + tiles + ' main road tiles (' + Math.round(bytes / 1024) + ' KiB) to ' + output);
  } finally {
    await rm(temp, { force: true, recursive: true });
  }
}
