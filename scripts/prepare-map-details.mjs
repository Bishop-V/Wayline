// Small map details that the Protomaps basemap leaves out: traffic lights, parking lots and parking aisles.
// They come from the same OpenStreetMap extract as the place catalog and draw as one GeoJSON overlay.
import { spawnSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

// Signals that don't control an ordinary junction: fire station exits, flashing beacons and motorway ramp meters.
const skippedSignals = new Set(['emergency', 'blinker', 'ramp_meter', 'lane_control', 'level_crossing']);
// Lots underground or in a parking garage are drawn by the building, if at all.
const skippedParking = new Set(['underground', 'multi-storey', 'rooftop']);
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

/** Turns Osmium's exported features into the overlay. `features` holds GeoJSON features with OSM tags as properties. */
export function mapDetailFeatures(features, bounds) {
  const signals = [];
  const parking = [];
  const aisles = new Map();
  for (const { geometry, properties: tags } of features) {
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
    ],
  };
}

export async function prepareMapDetails({ osmium, extract, dataDir, output, bounds }) {
  const temp = await mkdtemp(join(dataDir, 'map-details-'));
  const filtered = join(temp, 'details.osm.pbf');
  const geometry = join(temp, 'details.geojsonseq');
  try {
    run(osmium, ['tags-filter', extract, 'n/highway=traffic_signals', 'wr/amenity=parking', 'w/service=parking_aisle', '-o', filtered]);
    run(osmium, ['export', filtered, '--geometry-types=point,linestring,polygon', '-a', 'type,id',
      '-f', 'geojsonseq', '-x', 'print_record_separator=false', '-o', geometry]);
    const features = [];
    for await (const line of createInterface({ input: createReadStream(geometry), crlfDelay: Infinity })) {
      if (line) features.push(JSON.parse(line));
    }
    const details = mapDetailFeatures(features, bounds);
    await writeFile(output + '.part', JSON.stringify(details) + '\n');
    await rename(output + '.part', output);
    const count = (kind) => details.features.filter(({ properties }) => properties.detail === kind).length.toLocaleString();
    console.log(`Prepared ${count('traffic_signals')} signalled junctions, ${count('parking')} parking lots and ${count('parking_aisle')} parking aisles`);
  } finally {
    await rm(temp, { force: true, recursive: true });
  }
}
