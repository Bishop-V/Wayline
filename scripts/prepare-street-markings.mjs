// Street markings for the closest zooms: lane lines, lane arrows and crosswalks that are mapped only as a point on the
// road. They come from the same OpenStreetMap extract as the map details, of any size. Lane counts come from `lanes`,
// arrows from `turn:lanes`, and the lines stop short of every junction, so they end at the crosswalk or the cross
// street. The web map loads them in small grid cells around the view (street-markings/); the regional file
// street-markings.geojson is for the Android app and offline packs.
//
// Only roads that carry lane tags are kept in full, so a continent stays light. Junctions are found from the node ids
// those roads share with every other road (osmium getparents), with no need to hold all roads in memory.
import { spawnSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { appendFile, mkdir, mkdtemp, open, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { driveSide } from '@rapideditor/country-coder';

const metresPerDegree = 111_195;
const earthCircumference = 40_075_016.686;

/**
 * Road fill widths at MapLibre zoom 18 in CSS pixels, as in roadWidth in src/map-detail.ts (a test checks that they
 * match). From zoom 17 the map doubles them with each zoom, as the ground does, so each stands for a fixed width on
 * the ground, which arrows and crosswalks are drawn to.
 */
export const roadPixels18 = { local: 48, major: 70, highway: 72 };

/** The drawn width of a road in metres on the ground at `lat`, from zoom 17 on. */
export const drawnWidth = (road, lat) => roadPixels18[road] * earthCircumference * Math.cos(lat * Math.PI / 180) / (512 * 2 ** 18);

// The road classes that get lane lines, and the drawn width each takes. Trunk roads draw as wide as motorways.
const laneRoads = {
  motorway: 'highway', trunk: 'highway', primary: 'major', secondary: 'major', tertiary: 'major',
  residential: 'local', unclassified: 'local', living_street: 'local', road: 'local',
};
// Roads that make a junction where they meet a street. Service roads and driveways join without breaking its lines.
const junctionRoads = new Set([...Object.keys(laneRoads), 'busway',
  'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link']);
// Lines along a street end this far before a junction, at least, so they never cross the street they meet.
const junctionClearance = 2.5;
// Junction nodes closer than this along a road belong to one junction, as where it crosses a divided road.
const junctionSpan = 30;
// A crosswalk this close to a junction is where the lines stop.
const crosswalkReach = 30;
// Lane lines shorter than this, between two junctions or a junction and a crosswalk, are left out.
const shortestLine = 12;
const maxLanes = 8;

const yes = (value) => value !== undefined && value !== 'no';
const count = (value) => {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) && number > 0 && number <= 16 ? number : undefined;
};
const turnList = (value) => (typeof value === 'string' && value ? value.split('|') : undefined);
const round = (value) => Math.round(value * 1e6) / 1e6;

/**
 * How many lanes a road has in each direction, and its turn lanes, from its OpenStreetMap tags. `forward` runs the
 * way's own direction. Returns nothing for roads without lane tags, roundabouts and roads that aren't public streets.
 */
export function laneLayout(tags) {
  const road = laneRoads[tags.highway];
  if (!road || tags.area === 'yes' || tags.junction === 'roundabout' || tags.junction === 'circular') return;
  const reversed = tags.oneway === '-1';
  const oneway = reversed || ['yes', '1', 'true'].includes(tags.oneway) || (tags.highway === 'motorway' && tags.oneway !== 'no');
  if (oneway) {
    const turns = turnList(tags['turn:lanes']);
    const lanes = count(tags.lanes) ?? turns?.length;
    if (!lanes) return;
    return reversed
      ? { road, lanes, forward: 0, backward: lanes, both: 0, turns: { backward: turns } }
      : { road, lanes, forward: lanes, backward: 0, both: 0, turns: { forward: turns } };
  }
  const forwardTurns = turnList(tags['turn:lanes:forward']);
  const backwardTurns = turnList(tags['turn:lanes:backward']);
  let forward = count(tags['lanes:forward']) ?? forwardTurns?.length;
  let backward = count(tags['lanes:backward']) ?? backwardTurns?.length;
  const both = count(tags['lanes:both_ways']) ?? 0;
  const lanes = count(tags.lanes) ?? (forward && backward ? forward + backward + both : undefined);
  if (!lanes) return;
  if (forward === undefined && backward === undefined) forward = backward = Math.floor((lanes - both) / 2);
  else if (forward === undefined) forward = Math.max(0, lanes - both - backward);
  else if (backward === undefined) backward = Math.max(0, lanes - both - forward);
  if (forward + backward + both !== lanes) return { road, lanes, forward: 0, backward: 0, both: 0, turns: {} };
  return { road, lanes, forward, backward, both, turns: { forward: forwardTurns, backward: backwardTurns } };
}

/** Whether the road gets lane lines: main roads with two lanes or more, local streets only when they are wider. */
export const drawsLaneLines = ({ road, lanes }) => lanes >= (road === 'local' ? 3 : 2) && lanes <= maxLanes;

const turnParts = {
  left: 'left', slight_left: 'left', sharp_left: 'left', through: 'through',
  right: 'right', slight_right: 'right', sharp_right: 'right',
};
/** The arrow painted in one lane, from its `turn:lanes` value: some of left, through and right, or none. */
export function laneArrow(value) {
  const parts = new Set(String(value).split(';').map((part) => turnParts[part.trim()]).filter(Boolean));
  return ['left', 'through', 'right'].filter((part) => parts.has(part));
}

/**
 * Where the middle of lane `index` (counted from the left, as drivers see it) lies across the road, from -1 at the
 * road's left edge to 1 at its right edge, both as seen in the direction of travel. `others` is the number of lanes
 * the other way, `both` the shared turn lanes in the middle.
 */
export function laneCentre({ lanes, both }, others, index, side) {
  return -1 + 2 * ((side === 'left' ? 0 : others + both) + index + 0.5) / lanes;
}

// Arrow shapes, drawn here: a lane is 1 wide, and the arrow runs from y = 0 to its tip at y = 1.75.
const shaft = [[-0.08, 0], [0.08, 0], [0.08, 1.25], [-0.08, 1.25]];
const straightHead = [[-0.27, 1.2], [0.27, 1.2], [0, 1.75]];
const leftArm = [[-0.2, 0.86], [0.08, 0.86], [0.08, 1.04], [-0.2, 1.04]];
const leftHead = [[-0.2, 0.68], [-0.2, 1.22], [-0.46, 0.95]];
const mirror = (ring) => ring.map(([x, y]) => [-x, y]).reverse();
const lowShaft = [[-0.08, 0], [0.08, 0], [0.08, 1.04], [-0.08, 1.04]];
export function arrowShape(parts) {
  const rings = [parts.includes('through') ? shaft : lowShaft];
  if (parts.includes('through')) rings.push(straightHead);
  if (parts.includes('left')) rings.push(leftArm, leftHead);
  if (parts.includes('right')) rings.push(mirror(leftArm), mirror(leftHead));
  return rings;
}

/** A local flat projection in metres around `origin`, good for the length of one street. */
function projection([lon0, lat0]) {
  const scale = Math.cos(lat0 * Math.PI / 180) * metresPerDegree;
  return {
    to: ([lon, lat]) => [(lon - lon0) * scale, (lat - lat0) * metresPerDegree],
    from: ([x, y]) => [round(lon0 + x / scale), round(lat0 + y / metresPerDegree)],
  };
}

/** The point and unit direction at `distance` along a line in metres. */
function along(points, distances, distance) {
  let i = 1;
  while (i < points.length - 1 && distances[i] < distance) i++;
  const [x0, y0] = points[i - 1];
  const [x1, y1] = points[i];
  const length = distances[i] - distances[i - 1] || 1;
  const t = Math.min(1, Math.max(0, (distance - distances[i - 1]) / length));
  return { point: [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t], direction: [(x1 - x0) / length, (y1 - y0) / length] };
}

/** The part of a line between two distances along it. */
function slice(points, distances, start, end) {
  const out = [along(points, distances, start).point];
  for (let i = 0; i < points.length; i++) if (distances[i] > start && distances[i] < end) out.push(points[i]);
  out.push(along(points, distances, end).point);
  return out;
}

/** Joins overlapping [start, end] spans. */
function merge(spans) {
  const sorted = spans.filter(([start, end]) => end > start).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const span of sorted) {
    const last = out[out.length - 1];
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
    else out.push([...span]);
  }
  return out;
}

/**
 * The markings of one road: lane lines that stop short of each junction, an arrow in each turn lane before the
 * junction it leads to, and a crosswalk across the road wherever one is mapped only as a point on it.
 * `way` has the road's coordinates, node ids and tags. `junction(id)` says whether a node is a junction of public
 * roads; `crossing(id)` is 1 for a crosswalk mapped as a point and 2 for one mapped as a footway across the road.
 * `drawnCrossings` holds crosswalk nodes already drawn, so a node shared by two roads gets one.
 */
export function wayMarkings({ coordinates, nodes, tags }, { junction, crossing, side = () => 'right', drawnCrossings = new Set() }) {
  const layout = laneLayout(tags);
  if (!layout || coordinates.length < 2 || yes(tags.bridge) || yes(tags.tunnel) || yes(tags.covered)) return [];
  const { to, from } = projection(coordinates[0]);
  const points = coordinates.map(to);
  const distances = [0];
  for (let i = 1; i < points.length; i++) {
    distances.push(distances[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  }
  const length = distances[distances.length - 1];
  if (!length) return [];
  const width = drawnWidth(layout.road, coordinates[0][1]);
  const features = [];

  // Crosswalks mapped only as a point: a short line across the road, as wide as the road is drawn.
  for (let i = 1; i < nodes.length - 1; i++) {
    if (crossing(nodes[i]) !== 1 || drawnCrossings.has(nodes[i])) continue;
    drawnCrossings.add(nodes[i]);
    const [dx, dy] = [points[i + 1][0] - points[i - 1][0], points[i + 1][1] - points[i - 1][1]];
    const norm = Math.hypot(dx, dy) || 1;
    const [nx, ny] = [dy / norm * width * 0.55, -dx / norm * width * 0.55];
    const [x, y] = points[i];
    features.push({
      type: 'Feature', properties: { marking: 'crossing' },
      geometry: { type: 'LineString', coordinates: [from([x - nx, y - ny]), from([x + nx, y + ny])] },
    });
  }

  // Each junction keeps the lines clear for the cross street's half width and a little more, or up to its crosswalk.
  const reach = Math.max(5, drawnWidth('major', coordinates[0][1]) / 2 + junctionClearance);
  const junctions = [];
  nodes.forEach((id, i) => { if (junction(id)) junctions.push(distances[i]); });
  const crosswalks = [];
  nodes.forEach((id, i) => { if (crossing(id)) crosswalks.push(distances[i]); });
  const clusters = [];
  for (const at of junctions.sort((a, b) => a - b)) {
    const last = clusters[clusters.length - 1];
    if (last && at - last[1] <= junctionSpan) last[1] = at;
    else clusters.push([at, at]);
  }
  const cuts = merge(clusters.map(([first, last]) => {
    let start = first - reach;
    let end = last + reach;
    for (const at of crosswalks) {
      if (at < first && at >= first - crosswalkReach) start = Math.min(start, at - 2);
      if (at > last && at <= last + crosswalkReach) end = Math.max(end, at + 2);
    }
    return [Math.max(0, start), Math.min(length, end)];
  }));
  const open = [];
  let from0 = 0;
  for (const [start, end] of cuts) {
    if (start > from0) open.push([from0, start]);
    from0 = Math.max(from0, end);
  }
  if (from0 < length) open.push([from0, length]);

  if (drawsLaneLines(layout)) {
    for (const [start, end] of open) {
      if (end - start < shortestLine) continue;
      features.push({
        type: 'Feature', properties: { marking: 'lanes', lanes: layout.lanes, road: layout.road },
        geometry: { type: 'LineString', coordinates: slice(points, distances, start, end).map(from) },
      });
    }
  }

  // Arrows sit in each turn lane just before the junction at the end of the road it leads to.
  const laneWidth = width / layout.lanes;
  const arrowLength = Math.min(6, Math.max(2.5, laneWidth * 2.4));
  for (const direction of ['forward', 'backward']) {
    const turns = layout.turns[direction];
    const lanes = layout[direction];
    if (!turns || turns.length !== lanes) continue;
    const endNode = direction === 'forward' ? nodes[nodes.length - 1] : nodes[0];
    if (!junction(endNode)) continue;
    // The clear stretch next to that end of the road, and where in it the arrows end, a little short of the cut.
    const stretch = direction === 'forward' ? open[open.length - 1] : open[0];
    if (!stretch) continue;
    const tip = direction === 'forward' ? stretch[1] - 1.5 : stretch[0] + 1.5;
    const base = direction === 'forward' ? tip - arrowLength : tip + arrowLength;
    if (base < stretch[0] || base > stretch[1]) continue;
    const { point, direction: wayDirection } = along(points, distances, base);
    const travel = direction === 'forward' ? wayDirection : [-wayDirection[0], -wayDirection[1]];
    const right = [travel[1], -travel[0]];
    const others = direction === 'forward' ? layout.backward : layout.forward;
    const drivingSide = side(coordinates[0]);
    turns.forEach((value, index) => {
      const parts = laneArrow(value);
      if (!parts.length) return;
      const offset = laneCentre(layout, others, index, drivingSide) * width / 2;
      const place = ([x, y]) => from([
        point[0] + right[0] * (offset + x * laneWidth) + travel[0] * y * arrowLength / 1.75,
        point[1] + right[1] * (offset + x * laneWidth) + travel[1] * y * arrowLength / 1.75,
      ]);
      features.push({
        type: 'Feature', properties: { marking: 'arrow', road: layout.road },
        geometry: { type: 'MultiPolygon', coordinates: arrowShape(parts).map((ring) => [[...ring, ring[0]].map(place)]) },
      });
    });
  }
  return features;
}

/** A sorted list of OSM node ids with a byte of data for each, for the millions a continent has. */
export class NodeTable {
  #ids = new Float64Array(1024);
  #size = 0;
  add(id) {
    if (this.#size === this.#ids.length) {
      const grown = new Float64Array(this.#ids.length * 2);
      grown.set(this.#ids);
      this.#ids = grown;
    }
    this.#ids[this.#size++] = id;
  }
  /** Sorts the ids and drops repeats; call once, after the last add. */
  seal() {
    const sorted = this.#ids.subarray(0, this.#size).sort();
    let size = 0;
    for (let i = 0; i < sorted.length; i++) if (i === 0 || sorted[i] !== sorted[i - 1]) sorted[size++] = sorted[i];
    this.#ids = sorted.slice(0, size);
    this.#size = size;
    this.arms = new Uint8Array(size);
    this.crossing = new Uint8Array(size);
    return this;
  }
  get size() { return this.#size; }
  ids() { return this.#ids.subarray(0, this.#size); }
  index(id) {
    let low = 0;
    let high = this.#size - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const value = this.#ids[middle];
      if (value === id) return middle;
      if (value < id) low = middle + 1;
      else high = middle - 1;
    }
    return -1;
  }
}

/**
 * Counts, for each node in `table`, how many road ends meet there: a road through a node counts two, a road that
 * starts or ends there one. Three or more make a junction. `ways` are [highway, node ids] pairs.
 */
export function countArms(table, ways) {
  for (const [highway, ids] of ways) {
    if (!junctionRoads.has(highway)) continue;
    const closed = ids.length > 2 && ids[0] === ids[ids.length - 1];
    ids.forEach((id, i) => {
      const index = table.index(id);
      if (index < 0) return;
      const ends = !closed && (i === 0 || i === ids.length - 1) ? 1 : 2;
      if (closed && i === ids.length - 1) return;
      table.arms[index] = Math.min(255, table.arms[index] + ends);
    });
  }
}

/** Reads a highway tag and the node ids from one line of osmium's OPL text. */
export function oplWay(line) {
  if (!line.startsWith('w')) return;
  const tagsAt = line.indexOf(' T');
  const nodesAt = line.indexOf(' N', tagsAt);
  if (tagsAt < 0 || nodesAt < 0) return;
  const tags = line.slice(tagsAt + 2, nodesAt).split(',');
  const highway = tags.find((tag) => tag.startsWith('highway='))?.slice('highway='.length);
  if (!highway) return;
  const nodes = line.slice(nodesAt + 2).trim();
  return [highway, nodes ? nodes.split(',').map((id) => Number(id.slice(1))) : []];
}

function run(osmium, args, stdout = 'inherit') {
  const result = spawnSync(osmium, args, { stdio: ['ignore', stdout, 'inherit'] });
  if (result.status !== 0) {
    throw new Error('Could not prepare street markings. Install Osmium or set OSMIUM_BIN.', { cause: result.error });
  }
}

async function* lines(file) {
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) if (line) yield line;
}

/** Small grid cells in degrees: markings show only at street level, where a view covers a few of them. */
export const markingCellSize = 0.05;

/** Every cell that a feature's bounding box touches, so a long road shows in each cell it crosses. */
export function markingCells(geometry) {
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  const visit = (value) => {
    if (typeof value[0] === 'number') {
      west = Math.min(west, value[0]); east = Math.max(east, value[0]);
      south = Math.min(south, value[1]); north = Math.max(north, value[1]);
    } else value.forEach(visit);
  };
  visit(geometry.coordinates);
  const cells = [];
  for (let x = Math.floor(west / markingCellSize); x <= Math.floor(east / markingCellSize); x++) {
    for (let y = Math.floor(south / markingCellSize); y <= Math.floor(north / markingCellSize); y++) cells.push(x + '_' + y);
  }
  return cells;
}

/**
 * Writes one `n<id>` line per node for `osmium getparents`, a block at a time: across a continent the list is longer
 * than the longest string JavaScript can hold.
 */
export async function writeNodeIds(path, ids, block = 65536) {
  const file = await open(path, 'w');
  try {
    for (let start = 0; start < ids.length; start += block) {
      const lines = Array.from(ids.subarray(start, start + block), (id) => 'n' + id);
      await file.write(lines.join('\n') + '\n');
    }
    if (ids.length === 0) await file.write('\n');
  } finally {
    await file.close();
  }
}

/**
 * Builds the markings from `extract`: one file per grid cell in `cellsDirectory`, plus cells.json, for the whole
 * extract, and the regional file `output`, limited to `bounds`.
 */
export async function prepareStreetMarkings({ osmium, extract, dataDir, output, bounds, cellsDirectory }) {
  const temp = await mkdtemp(join(dataDir, 'street-markings-'));
  const filtered = join(temp, 'markings.osm.pbf');
  const geometry = join(temp, 'markings.geojsonseq');
  const idFile = join(temp, 'nodes.txt');
  const parents = join(temp, 'parents.opl');
  const buckets = join(temp, 'cells');
  try {
    run(osmium, ['tags-filter', extract, 'w/lanes', 'w/turn:lanes', 'w/turn:lanes:forward', 'w/turn:lanes:backward',
      'n/highway=crossing', 'w/footway=crossing', 'w/cycleway=crossing', '-o', filtered]);
    run(osmium, ['export', filtered, '--geometry-types=point,linestring', '-a', 'type,id,way_nodes',
      '-f', 'geojsonseq', '-x', 'print_record_separator=false', '-o', geometry]);

    // The nodes of every road with lanes, then how many road ends meet at each of them across the whole extract.
    const table = new NodeTable();
    for await (const line of lines(geometry)) {
      const { properties } = JSON.parse(line);
      if (properties['@type'] === 'way' && laneLayout(properties)) for (const id of properties['@way_nodes']) table.add(id);
    }
    table.seal();
    await writeNodeIds(idFile, table.ids());
    run(osmium, ['getparents', extract, '-i', idFile, '-f', 'opl', '-o', parents, '-O']);
    const ways = async function* () { for await (const line of lines(parents)) { const way = oplWay(line); if (way) yield way; } };
    for await (const way of ways()) countArms(table, [way]);

    // Crosswalks on those roads: footways across them, and points on them.
    for await (const line of lines(geometry)) {
      const { properties: tags } = JSON.parse(line);
      if (tags['@type'] === 'node' && tags.highway === 'crossing' && tags.crossing !== 'no') {
        const index = table.index(tags['@id']);
        if (index >= 0 && !table.crossing[index]) table.crossing[index] = 1;
      } else if (tags['@type'] === 'way' && (tags.footway === 'crossing' || tags.cycleway === 'crossing')) {
        for (const id of tags['@way_nodes']) {
          const index = table.index(id);
          if (index >= 0) table.crossing[index] = 2;
        }
      }
    }

    const lookups = {
      junction: (id) => table.arms[table.index(id)] >= 3,
      crossing: (id) => table.crossing[table.index(id)] ?? 0,
      side: (() => {
        const sides = new Map();
        return ([lon, lat]) => {
          const key = Math.round(lon * 4) + ',' + Math.round(lat * 4);
          if (!sides.has(key)) sides.set(key, driveSide([lon, lat]) ?? 'right');
          return sides.get(key);
        };
      })(),
      drawnCrossings: new Set(),
    };
    await mkdir(buckets);
    const pending = new Map();
    let buffered = 0;
    const flush = async () => {
      for (const [cell, list] of pending) await appendFile(join(buckets, cell + '.geojsonseq'), list.join('\n') + '\n');
      pending.clear();
      buffered = 0;
    };
    const regional = [];
    const totals = { lanes: 0, arrow: 0, crossing: 0 };
    for await (const line of lines(geometry)) {
      const { geometry: shape, properties: tags } = JSON.parse(line);
      if (tags['@type'] !== 'way' || shape.type !== 'LineString') continue;
      for (const feature of wayMarkings({ coordinates: shape.coordinates, nodes: tags['@way_nodes'], tags }, lookups)) {
        totals[feature.properties.marking]++;
        const text = JSON.stringify(feature);
        for (const cell of markingCells(feature.geometry)) {
          const list = pending.get(cell);
          if (list) list.push(text);
          else pending.set(cell, [text]);
          buffered++;
        }
        const [lon, lat] = feature.geometry.type === 'LineString' ? feature.geometry.coordinates[0] : feature.geometry.coordinates[0][0][0];
        if (!bounds || (lon >= bounds[0] && lon <= bounds[2] && lat >= bounds[1] && lat <= bounds[3])) regional.push(feature);
      }
      if (buffered >= 50_000) await flush();
    }
    await flush();

    const staging = cellsDirectory && cellsDirectory + '.part';
    if (staging) {
      await rm(staging, { force: true, recursive: true });
      await mkdir(staging, { recursive: true });
      const cells = [];
      for (const file of (await readdir(buckets)).sort()) {
        const features = [];
        for await (const line of lines(join(buckets, file))) features.push(line);
        const cell = file.replace(/\.geojsonseq$/, '');
        await writeFile(join(staging, cell + '.json'), '{"type":"FeatureCollection","features":[' + features.join(',') + ']}\n');
        cells.push(cell);
      }
      await writeFile(join(staging, 'cells.json'), JSON.stringify({ size: markingCellSize, cells }) + '\n');
      await rm(cellsDirectory, { force: true, recursive: true });
      await rename(staging, cellsDirectory);
      console.log(`Wrote street markings for ${cells.length.toLocaleString()} grid cells`);
    }
    await writeFile(output + '.part', JSON.stringify({ type: 'FeatureCollection', features: regional }) + '\n');
    await rename(output + '.part', output);
    console.log(`Prepared ${totals.lanes.toLocaleString()} stretches of lane lines, ${totals.arrow.toLocaleString()} lane arrows and ${totals.crossing.toLocaleString()} crosswalks drawn from points`);
  } finally {
    await rm(temp, { force: true, recursive: true });
  }
}
