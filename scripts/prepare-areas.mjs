import { spawnSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { access, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { baseOsmReference, normalize } from '../src/place-index-fields.ts';
import { namedAreaKinds, placePoint } from './prepare-places.mjs';

const neighbourhoods = ['suburb', 'neighbourhood', 'quarter', 'macrohood'];
const localities = ['city', 'town', 'village'];
const round = (coordinate) => Number(coordinate.toFixed(6));
const polygonsOf = (shape) => shape.type === 'Polygon' ? [shape.coordinates] : shape.coordinates;

function cross([x, y], [a, b], [c, d]) {
  return (a - x) * (d - y) - (b - y) * (c - x);
}

function ringLocation(ring, [x, y]) {
  let inside = false;
  for (let i = 1; i < ring.length; i++) {
    const [a, b] = ring[i - 1];
    const [c, d] = ring[i];
    if (x >= Math.min(a, c) && x <= Math.max(a, c) && y >= Math.min(b, d) && y <= Math.max(b, d)
      && Math.abs(cross([x, y], [a, b], [c, d])) < 1e-14) return 0;
    if ((b > y) !== (d > y) && x < a + (c - a) * (y - b) / (d - b)) inside = !inside;
  }
  return inside ? 1 : -1;
}

function polygonContains([outer, ...holes], point) {
  return ringLocation(outer, point) === 1 && holes.every((ring) => ringLocation(ring, point) === -1);
}

function winding(ring, hole) {
  const origin = ring[0];
  let sum = 0;
  for (let i = 1; i < ring.length; i++) sum += cross(origin, ring[i - 1], ring[i]);
  return Math.sign(sum) * (hole ? -1 : 1);
}

function ringsOverlap(first, second, sameSide) {
  for (let i = 1; i < first.length; i++) {
    const a = first[i - 1], b = first[i];
    for (let j = 1; j < second.length; j++) {
      const c = second[j - 1], d = second[j];
      const abC = cross(a, b, c), abD = cross(a, b, d);
      if (abC * abD < 0 && cross(c, d, a) * cross(c, d, b) < 0) return true;
      if (abC !== 0 || abD !== 0) continue;
      // Coincident edges overlap only when both polygon interiors lie on the same side.
      const dx = b[0] - a[0], dy = b[1] - a[1];
      if (sameSide * (dx * (d[0] - c[0]) + dy * (d[1] - c[1])) <= 0) continue;
      const axis = Math.abs(dx) >= Math.abs(dy) ? 0 : 1;
      if (Math.max(Math.min(a[axis], b[axis]), Math.min(c[axis], d[axis]))
        < Math.min(Math.max(a[axis], b[axis]), Math.max(c[axis], d[axis]))) return true;
    }
  }
  return false;
}

function polygonsOverlap(a, b) {
  return a[0].some((point) => polygonContains(b, point)) || b[0].some((point) => polygonContains(a, point))
    || a.some((ring, i) => b.some((other, j) => ringsOverlap(ring, other, winding(ring, i > 0) * winding(other, j > 0))));
}

function run(osmium, args) {
  const result = spawnSync(osmium, args, { stdio: 'inherit' });
  if (result.status !== 0) throw new Error('Could not prepare area outlines. Install Osmium or set OSMIUM_BIN.', { cause: result.error });
}

async function matchLandmarks(osmium, extract, temp, features, places) {
  const namedAreas = new Map();
  for (const area of features) {
    const key = normalize(area.properties.place.name);
    if (!namedAreas.has(key)) namedAreas.set(key, []);
    namedAreas.get(key).push(area);
  }
  const boundaries = new Set(features.map((area) => area.properties.osm));
  const candidates = new Map(places.filter(({ name, osm, kind }) => osm && !boundaries.has(osm)
    && namedAreaKinds.includes(kind) && namedAreas.has(normalize(name)))
    .map((place) => [place.osm, place]));
  const targets = [...candidates.keys()].filter((osm) => !osm.startsWith('node/'));
  if (!targets.length) return;
  const ids = join(temp, 'landmarks.txt');
  const shapes = join(temp, 'landmarks.osm.pbf');
  const geometry = join(temp, 'landmarks.geojsonseq');
  await writeFile(ids, targets.map((osm) => osm[0] + osm.split('/')[1]).join('\n') + '\n');
  // The tile and OSM snapshots can differ. Osmium writes the matches it finds even when some IDs are missing.
  const extracted = spawnSync(osmium, ['getid', '-r', '-i', ids, extract, '-o', shapes], { stdio: 'inherit' });
  const partial = extracted.status === 1 && await access(shapes).then(() => true, () => false);
  if (extracted.status !== 0 && !partial) throw new Error('Could not extract landmark geometry.', { cause: extracted.error });
  run(osmium, ['export', shapes, '--geometry-types=polygon', '-a', 'type,id', '-f', 'geojsonseq',
    '-x', 'print_record_separator=false', '-o', geometry]);
  const pointsByName = Map.groupBy([...candidates.values()].filter(({ osm }) => osm.startsWith('node/')),
    ({ name }) => normalize(name));
  for await (const line of createInterface({ input: createReadStream(geometry), crlfDelay: Infinity })) {
    if (!line) continue;
    const { geometry: shape, properties: tags } = JSON.parse(line);
    const osm = tags['@type'] + '/' + tags['@id'];
    const landmark = candidates.get(osm);
    if (!landmark) continue;
    const key = normalize(landmark.name);
    const polygons = polygonsOf(shape);
    for (const area of namedAreas.get(key)) {
      const outlines = polygonsOf(area.geometry);
      if (!polygons.some((polygon) => outlines.some((outline) => polygonsOverlap(polygon, outline)))) continue;
      const group = new Set(area.properties.relatedLandmarks);
      group.add(osm);
      for (const point of pointsByName.get(key) ?? []) {
        if (point.kind === landmark.kind && [...polygons, ...outlines].some((polygon) => polygonContains(polygon, point.point))) {
          group.add(point.osm);
        }
      }
      area.properties.relatedLandmarks = [...group];
    }
  }
}

export async function prepareAreas({ osmium, extract, dataDir, output, baseIndex, catalogPath, bounds }) {
  const temp = await mkdtemp(join(dataDir, 'area-build-'));
  try {
    const filtered = join(temp, 'areas.osm.pbf');
    const geometry = join(temp, 'areas.geojsonseq');
    for (const args of [
      ['tags-filter', extract, 'r/boundary=administrative', 'a/place=' + [...neighbourhoods, ...localities].join(','), '-o', filtered],
      ['export', filtered, '--geometry-types=polygon', '-a', 'type,id', '-f', 'geojsonseq',
        '-x', 'print_record_separator=false', '-o', geometry],
    ]) {
      run(osmium, args);
    }

    const base = JSON.parse(await readFile(baseIndex, 'utf8'));
    const labels = base.filter(([id, , , , kind]) =>
      id.startsWith('places:') && (kind === 'locality' || neighbourhoods.includes(kind)));
    const features = [];
    for await (const line of createInterface({ input: createReadStream(geometry), crlfDelay: Infinity })) {
      if (!line) continue;
      const { geometry: shape, properties: tags } = JSON.parse(line);
      const name = (tags['name:en'] || tags.name)?.replace(/^(City|Town) of /i, '');
      if (!name) continue;
      const administrative = tags.boundary === 'administrative';
      const isNeighbourhood = neighbourhoods.includes(tags.place) || (administrative && ['10', '11'].includes(tags.admin_level));
      const isLocality = localities.includes(tags.place) || (administrative && ['6', '8'].includes(tags.admin_level));
      if (!isNeighbourhood && !isLocality) continue;
      const polygons = polygonsOf(shape);
      const bbox = [Infinity, Infinity, -Infinity, -Infinity];
      for (const polygon of polygons) for (const ring of polygon) for (const position of ring) {
        const [lon, lat] = position;
        bbox[0] = Math.min(bbox[0], lon);
        bbox[1] = Math.min(bbox[1], lat);
        bbox[2] = Math.max(bbox[2], lon);
        bbox[3] = Math.max(bbox[3], lat);
      }
      const [west, south, east, north] = bbox;
      if (west > bounds[2] || east < bounds[0] || south > bounds[3] || north < bounds[1]) continue;
      const label = labels.find(([, labelName, lon, lat, kind]) => normalize(labelName) === normalize(name)
        && (kind !== 'locality') === isNeighbourhood && lon >= west && lon <= east && lat >= south && lat <= north);
      const osm = tags['@type'] + '/' + tags['@id'];
      const place = {
        id: label?.[0] ?? 'osm:' + osm,
        name: label?.[1] ?? name,
        kind: label?.[4] ?? (isNeighbourhood ? 'neighbourhood' : 'locality'),
        point: label ? label.slice(2, 4) : placePoint(shape).map(round),
        osm: label ? undefined : osm,
        wikidata: tags.wikidata,
      };
      const labelPoint = isNeighbourhood && label ? placePoint(shape).map(round) : undefined;
      features.push({ type: 'Feature', bbox: bbox.map(round), properties: { osm, place, labelPoint }, geometry: shape });
    }
    const catalog = catalogPath ? JSON.parse(await readFile(catalogPath, 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return '[]';
      throw error;
    })) : [];
    await matchLandmarks(osmium, extract, temp, features, [
      ...base.map(([id, name, lon, lat, kind]) => ({ osm: baseOsmReference(id), name, point: [lon, lat], kind })),
      ...catalog,
    ]);
    for (const { geometry: shape } of features) for (const polygon of polygonsOf(shape)) {
      for (const ring of polygon) for (const position of ring) {
        position[0] = round(position[0]);
        position[1] = round(position[1]);
      }
    }
    await writeFile(output + '.part', JSON.stringify({ type: 'FeatureCollection', features }) + '\n');
    await rename(output + '.part', output);
    console.log(`Prepared ${features.length} area outlines from OpenStreetMap`);
  } finally {
    await rm(temp, { force: true, recursive: true });
  }
}
