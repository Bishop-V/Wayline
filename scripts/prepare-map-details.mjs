// Small map details that the Protomaps basemap leaves out: traffic lights, parking lots, parking aisles, public
// restrooms and numbered or named station entrances.
// They come from an OpenStreetMap extract of any size: the web map loads them in grid cells around the view
// (map-details/), so a province or a continent works the same as one city. The regional file
// map-details.geojson stays for the Android app and offline packs.
import { spawnSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

// Signals that don't control an ordinary junction: fire station exits, flashing beacons and motorway ramp meters.
const skippedSignals = new Set(['emergency', 'blinker', 'ramp_meter', 'lane_control', 'level_crossing']);
// Lots underground or in a parking garage are drawn by the building, if at all.
const skippedParking = new Set(['underground', 'multi-storey', 'rooftop']);
// Restrooms that only staff or residents can use stay off the map.
const skippedToiletAccess = new Set(['private', 'no']);
// Signal nodes closer than this belong to one junction, as on each approach of a divided road.
const junctionMetres = 35;
const metresPerDegree = 111_195;

function run(osmium, args) {
  const result = spawnSync(osmium, args, { stdio: 'inherit' });
  if (result.status !== 0) {
    throw new Error('Could not prepare map details. Install Osmium or set OSMIUM_BIN.', { cause: result.error });
  }
}

const round = (value) => Math.round(value * 1e5) / 1e5;
const roundLine = (line) => line.map(([lon, lat]) => [round(lon), round(lat)]);

function inside([lon, lat], [west, south, east, north]) {
  return lon >= west && lon <= east && lat >= south && lat <= north;
}

/** Grid cells in degrees; src/map-details.ts reads the size from cells.json. */
export const detailCellSize = 0.25;
export const detailCell = ([lon, lat]) => Math.floor(lon / detailCellSize) + '_' + Math.floor(lat / detailCellSize);
const world = [-180, -90, 180, 90];

/** The first coordinate of any geometry, which decides the feature's grid cell. */
function firstPoint(geometry) {
  let value = geometry.coordinates;
  while (Array.isArray(value?.[0])) value = value[0];
  return value;
}

/** One point for each signalled junction: the middle of the signal nodes that lie within a short walk of each other. */
export function signalJunctions(points) {
  const parent = points.map((_, index) => index);
  const find = (index) => {
    while (parent[index] !== index) index = parent[index] = parent[parent[index]];
    return index;
  };
  const cell = junctionMetres / metresPerDegree;
  const grid = new Map();
  points.forEach(([lon, lat], index) => {
    const scale = Math.cos(lat * Math.PI / 180);
    const x = Math.floor(lon * scale / cell);
    const y = Math.floor(lat / cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const other of grid.get((x + dx) + ',' + (y + dy)) ?? []) {
          const [otherLon, otherLat] = points[other];
          const distance = Math.hypot((lon - otherLon) * scale, lat - otherLat) * metresPerDegree;
          if (distance <= junctionMetres) parent[find(index)] = find(other);
        }
      }
    }
    const key = x + ',' + y;
    grid.set(key, [...(grid.get(key) ?? []), index]);
  });
  const groups = new Map();
  points.forEach((point, index) => {
    const root = find(index);
    groups.set(root, [...(groups.get(root) ?? []), point]);
  });
  return [...groups.values()].map((group) => [
    round(group.reduce((sum, [lon]) => sum + lon, 0) / group.length),
    round(group.reduce((sum, [, lat]) => sum + lat, 0) / group.length),
  ]);
}

/** A point for a restroom mapped as a building or an area: the middle of its outer ring. */
function middle(geometry) {
  if (geometry.type === 'Point') return geometry.coordinates;
  const ring = geometry.type === 'Polygon' ? geometry.coordinates[0] : geometry.type === 'MultiPolygon' ? geometry.coordinates[0][0] : undefined;
  if (!ring?.length) return;
  const points = ring.length > 1 ? ring.slice(0, -1) : ring;
  return [points.reduce((sum, [lon]) => sum + lon, 0) / points.length, points.reduce((sum, [, lat]) => sum + lat, 0) / points.length];
}

/** Turns Osmium's exported features into the overlay. `features` holds GeoJSON features with OSM tags as properties. */
export function mapDetailFeatures(features, bounds = world) {
  const signals = [];
  const parking = [];
  const aisles = new Map();
  const toilets = new Map();
  const exits = [];
  for (const { geometry, properties: tags } of features) {
    if (tags.amenity === 'toilets') {
      const point = middle(geometry);
      if (!point || skippedToiletAccess.has(tags.access) || !inside(point, bounds)) continue;
      // Osmium writes a closed way as both a line and an area; keep one point for each restroom.
      const at = [round(point[0]), round(point[1])];
      toilets.set(tags['@id'] === undefined ? at.join() : tags['@type'] + '/' + tags['@id'], at);
      continue;
    }
    if ((tags.railway === 'subway_entrance' || tags.railway === 'train_station_entrance') && geometry.type === 'Point') {
      // An exit nobody has numbered or named can't be told to anyone.
      const key = ['ref', 'name'].find((key) => tags[key]?.trim());
      if (key && inside(geometry.coordinates, bounds)) {
        exits.push({ type: 'Feature', properties: { detail: 'station_exit', [key]: tags[key].trim() },
          geometry: { type: 'Point', coordinates: geometry.coordinates.map(round) } });
      }
      continue;
    }
    if (tags.highway === 'traffic_signals' && geometry.type === 'Point') {
      if (!skippedSignals.has(tags.traffic_signals) && inside(geometry.coordinates, bounds)) signals.push(geometry.coordinates);
      continue;
    }
    if (tags.highway === 'service' && tags.service === 'parking_aisle' && tags.area !== 'yes') {
      // Osmium writes a closed way as both a line and an area; keep one line for each way.
      const line = geometry.type === 'LineString' ? geometry.coordinates
        : geometry.type === 'Polygon' && tags['@type'] === 'way' ? geometry.coordinates[0] : undefined;
      if (!line || !line.some((point) => inside(point, bounds))) continue;
      const id = tags['@type'] + '/' + tags['@id'];
      if (!aisles.has(id) || geometry.type === 'LineString') aisles.set(id, roundLine(line));
      continue;
    }
    if (tags.amenity === 'parking' && (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon')) {
      if (skippedParking.has(tags.parking) || tags.location === 'underground') continue;
      const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
      if (!polygons.some(([outer]) => outer.some((point) => inside(point, bounds)))) continue;
      const coordinates = polygons.map((rings) => rings.map(roundLine));
      parking.push(coordinates.length === 1
        ? { type: 'Polygon', coordinates: coordinates[0] }
        : { type: 'MultiPolygon', coordinates });
    }
  }
  return {
    type: 'FeatureCollection',
    features: [
      ...parking.map((geometry) => ({ type: 'Feature', properties: { detail: 'parking' }, geometry })),
      ...[...aisles.values()].map((coordinates) => ({
        type: 'Feature', properties: { detail: 'parking_aisle' }, geometry: { type: 'LineString', coordinates },
      })),
      ...signalJunctions(signals).map((coordinates) => ({
        type: 'Feature', properties: { detail: 'traffic_signals' }, geometry: { type: 'Point', coordinates },
      })),
      ...[...toilets.values()].map((coordinates) => ({
        type: 'Feature', properties: { detail: 'toilets' }, geometry: { type: 'Point', coordinates },
      })),
      ...exits,
    ],
  };
}

/**
 * Builds the details from `extract`. `output` is the regional file, limited to `bounds`; `cellsDirectory`
 * gets one file per grid cell for everything in the extract, however large, plus cells.json.
 */
export async function prepareMapDetails({ osmium, extract, dataDir, output, bounds, cellsDirectory }) {
  const temp = await mkdtemp(join(dataDir, 'map-details-'));
  const filtered = join(temp, 'details.osm.pbf');
  const geometry = join(temp, 'details.geojsonseq');
  const buckets = join(temp, 'cells');
  try {
    run(osmium, ['tags-filter', extract, 'n/highway=traffic_signals', 'wr/amenity=parking', 'w/service=parking_aisle', 'nwr/amenity=toilets',
      'n/railway=subway_entrance,train_station_entrance', '-o', filtered]);
    run(osmium, ['export', filtered, '--geometry-types=point,linestring,polygon', '-a', 'type,id',
      '-f', 'geojsonseq', '-x', 'print_record_separator=false', '-o', geometry]);
    // Sort the raw features into cells on disk first, so a continent's worth never sits in memory at once.
    await mkdir(buckets);
    const pending = new Map();
    let buffered = 0;
    const flush = async () => {
      for (const [cell, lines] of pending) await appendFile(join(buckets, cell + '.geojsonseq'), lines.join('\n') + '\n');
      pending.clear();
      buffered = 0;
    };
    for await (const line of createInterface({ input: createReadStream(geometry), crlfDelay: Infinity })) {
      if (!line) continue;
      const point = firstPoint(JSON.parse(line).geometry);
      if (!point) continue;
      const cell = detailCell(point);
      const lines = pending.get(cell);
      if (lines) lines.push(line);
      else pending.set(cell, [line]);
      if (++buffered >= 50_000) await flush();
    }
    await flush();

    const staging = cellsDirectory && cellsDirectory + '.part';
    if (staging) {
      await rm(staging, { force: true, recursive: true });
      await mkdir(staging, { recursive: true });
    }
    const regional = [];
    const cells = [];
    for (const file of (await readdir(buckets)).sort()) {
      const features = [];
      for await (const line of createInterface({ input: createReadStream(join(buckets, file)), crlfDelay: Infinity })) {
        if (line) features.push(JSON.parse(line));
      }
      const details = mapDetailFeatures(features);
      if (!details.features.length) continue;
      const cell = file.replace(/\.geojsonseq$/, '');
      if (staging) {
        await writeFile(join(staging, cell + '.json'), JSON.stringify(details) + '\n');
        cells.push(cell);
      }
      for (const feature of details.features) if (!bounds || inside(firstPoint(feature.geometry), bounds)) regional.push(feature);
    }
    const details = { type: 'FeatureCollection', features: regional };
    await writeFile(output + '.part', JSON.stringify(details) + '\n');
    await rename(output + '.part', output);
    if (staging) {
      await writeFile(join(staging, 'cells.json'), JSON.stringify({ size: detailCellSize, cells }) + '\n');
      await rm(cellsDirectory, { force: true, recursive: true });
      await rename(staging, cellsDirectory);
      console.log(`Wrote map details for ${cells.length.toLocaleString()} grid cells`);
    }
    const count = (kind) => details.features.filter(({ properties }) => properties.detail === kind).length.toLocaleString();
    console.log(`Prepared ${count('traffic_signals')} signalled junctions, ${count('parking')} parking lots, ${count('parking_aisle')} parking aisles and ${count('toilets')} restrooms in the region`);
  } finally {
    await rm(temp, { force: true, recursive: true });
  }
}
