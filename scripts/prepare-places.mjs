import { spawnSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import polylabel from 'polylabel';
import { extractPracticalDetails } from '../src/good-to-know.ts';

const otherNameKeys = ['short_name', 'alt_name', 'loc_name', 'official_name', 'old_name', 'nat_name', 'reg_name', 'int_name'];

export const namedAreaKinds = ['park', 'nature_reserve', 'national_park', 'garden', 'dog_park', 'aboriginal_lands', 'college', 'university'];

function run(osmium, args) {
  const result = spawnSync(osmium, args, { stdio: 'inherit' });
  if (result.status !== 0) {
    throw new Error('Could not prepare OpenStreetMap places. Install Osmium or set OSMIUM_BIN.', { cause: result.error });
  }
}

function area(ring) {
  const [lon, lat] = ring[0];
  let sum = 0;
  for (let i = 1; i < ring.length; i++) {
    const [a, b] = ring[i - 1];
    const [c, d] = ring[i];
    sum += (a - lon) * (d - lat) - (c - lon) * (b - lat);
  }
  return Math.abs(sum);
}

function ringContains(ring, [lon, lat]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = ring[i];
    const [c, d] = ring[j];
    if ((b > lat) !== (d > lat) && lon < a + (c - a) * (lat - b) / (d - b)) inside = !inside;
  }
  return inside;
}

export function placePoint(geometry) {
  if (geometry.type === 'Point') return geometry.coordinates;
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  const main = polygons.reduce((largest, polygon) => area(polygon[0]) > area(largest[0]) ? polygon : largest);
  return polylabel(main, 0.000001);
}

const indoorKinds = ['room', 'area', 'corridor'];

const datePattern = /^\d{4}-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?$/;

// The most recent date someone confirmed the place in person, from check_date and its older spellings.
export function placeCheckDate(tags) {
  return ['check_date', 'check_date:opening_hours', 'survey:date', 'survey_date']
    .flatMap((key) => tags[key]?.split(';') ?? []).map((value) => value.trim())
    .filter((value) => datePattern.test(value)).sort().at(-1);
}

function placeEditDate(timestamp) {
  return typeof timestamp === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(timestamp) ? timestamp.slice(0, 10) : undefined;
}

function indoorLevels(value = '') {
  const levels = new Set();
  for (const token of value.split(/[;,]/)) {
    const range = /^(-?\d+(?:\.\d+)?)(?:\s*-\s*(-?\d+(?:\.\d+)?))?$/.exec(token.trim());
    if (!range) continue;
    const first = Number(range[1]);
    const last = Number(range[2] ?? range[1]);
    const start = Math.min(first, last);
    const end = Math.max(first, last);
    if (start < -1000 || end > 1000 || end - start > 100) continue;
    for (let level = start; level <= end; level++) levels.add(level);
    levels.add(end);
  }
  return [...levels].sort((a, b) => a - b);
}

function indoorSpace({ geometry, properties: tags }, [west, south, east, north]) {
  if (!indoorKinds.includes(tags.indoor) || !['Polygon', 'MultiPolygon'].includes(geometry.type)) return;
  const levels = [...new Set([...indoorLevels(tags.level), ...indoorLevels(tags.repeat_on)])];
  if (!levels.length) return;
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  const bbox = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [ring] of polygons) {
    for (const [lon, lat] of ring) {
      bbox[0] = Math.min(bbox[0], lon);
      bbox[1] = Math.min(bbox[1], lat);
      bbox[2] = Math.max(bbox[2], lon);
      bbox[3] = Math.max(bbox[3], lat);
    }
  }
  const [left, bottom, right, top] = bbox;
  if (right < west || left > east || top < south || bottom > north) return;
  const name = tags['name:en'] || tags.name || (tags.indoor === 'room' ? tags.ref : undefined);
  const osm = tags['@type'] + '/' + tags['@id'];
  return { type: 'Feature', geometry, bbox, properties: {
    osm, levels, kind: tags.indoor, name, label: name ? placePoint(geometry) : undefined,
  } };
}

const historicKinds = ['monument', 'memorial', 'castle', 'fort', 'ruins', 'archaeological_site', 'ship'];

function historicKind(value) {
  if (!value || value === 'no') return;
  return historicKinds.includes(value) ? value : 'historic';
}

export function placeRecord(feature, localityKind) {
  const tags = feature.properties;
  const name = tags['name:en'] || tags.name;
  if (!name) return;
  // First Nations reserves and other Indigenous lands, tagged either way OpenStreetMap allows.
  const indigenous = tags.boundary === 'aboriginal_lands' || (tags.boundary === 'protected_area' && tags.protect_class === '24');
  const kind = (indigenous ? 'aboriginal_lands' : undefined) || tags.tourism || tags.amenity || tags.shop || tags.leisure
    || (tags.highway === 'bus_stop' || tags.highway === 'trailhead' ? tags.highway : undefined) || tags.railway || tags.public_transport
    || (tags.aeroway === 'aerodrome' ? 'aerodrome' : undefined)
    // Historic places: forts, ruins, ships and the like keep their own kind; anything else historic is a historical landmark.
    || historicKind(tags.historic)
    // A named bridge is a place of its own, with a pin, the way Google Maps shows one. Matches src/osm-details.ts.
    || (tags.man_made === 'bridge' || tags.building === 'bridge' ? 'bridge' : undefined)
    || (tags.building && tags.building !== 'no' ? 'building' : undefined)
    || (tags.place && tags.wikidata ? localityKind : undefined);
  if (!kind || kind === 'no') return;
  const street = [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' ');
  const unit = tags['addr:unit'];
  const address = [
    street && unit ? street + ' #' + unit : street,
    tags['addr:city'], [tags['addr:province'], tags['addr:postcode']].filter(Boolean).join(' '),
  ].filter(Boolean).join(', ');
  const wikidata = /^Q\d+$/.test(tags.wikidata ?? '') ? tags.wikidata : undefined;
  // Every other name a place goes by, so searching any of them opens it. Brand is left out: a chain's name lists branches.
  const aliases = [...new Set([tags.name, ...otherNameKeys.flatMap((key) => [tags[key + ':en'], tags[key]])]
    .flatMap((value) => value?.split(';') ?? []).map((value) => value.trim()).filter((value) => value && value !== name))];
  const { geometry } = feature;
  const point = placePoint(geometry).map((coordinate) => +coordinate.toFixed(6));
  let areaM2;
  if (geometry.type !== 'Point' && namedAreaKinds.includes(kind)) {
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    const doubleArea = polygons.reduce((sum, [outer, ...holes]) =>
      sum + area(outer) - holes.reduce((inner, ring) => inner + area(ring), 0), 0);
    // Convert square degrees to square metres at the place's latitude.
    areaM2 = Math.round(doubleArea / 2 * 111195 ** 2 * Math.cos(point[1] * Math.PI / 180));
  }
  return {
    osm: tags['@type'] + '/' + tags['@id'],
    name,
    kind,
    religion: kind === 'place_of_worship' ? tags.religion : undefined,
    point,
    areaM2,
    address: address || undefined,
    street: street ? tags['addr:street'] : undefined,
    houseNumber: street ? tags['addr:housenumber'] : undefined,
    aliases: aliases.length ? aliases : undefined,
    cuisine: tags.cuisine,
    isShop: tags.shop && !['no', 'vacant', 'disused', 'abandoned'].includes(tags.shop) ? true : undefined,
    phone: tags['contact:phone'] || tags.phone,
    website: tags['contact:website'] || tags.website,
    description: tags['description:en'] || tags.description,
    openingHours: tags.opening_hours,
    checkDate: placeCheckDate(tags),
    lastEdited: placeEditDate(tags['@timestamp']),
    wheelchair: tags.wheelchair,
    practicalDetails: extractPracticalDetails(tags),
    operator: tags.operator,
    network: tags.network,
    commons: tags.wikimedia_commons,
    image: tags.image,
    wikidata,
  };
}

export function osmFromTileId(id) {
  if (!/^(pois|places):\d+$/.test(id)) return;
  const encoded = Number(id.slice(id.indexOf(':') + 1));
  const type = Math.floor(encoded / 2 ** 44);
  if (Number.isSafeInteger(encoded) && [1, 2, 3].includes(type)) {
    return ['', 'node', 'way', 'relation'][type] + '/' + (encoded % 2 ** 44);
  }
}

export async function preparePlaceCatalog({ osmium, extract, dataDir, output, baseIndex, bounds, indoorOutput }) {
  const temp = await mkdtemp(join(dataDir, 'place-build-'));
  const filtered = join(temp, 'named.osm.pbf');
  const geometry = join(temp, 'named.geojsonseq');
  try {
    const indoorFilter = indoorOutput ? ['wr/indoor=' + indoorKinds.join(',')] : [];
    run(osmium, ['tags-filter', extract, 'nwr/name', 'nwr/name:en', ...indoorFilter, '-o', filtered]);
    run(osmium, ['export', filtered, '--geometry-types=point,polygon', '-a', 'type,id,timestamp',
      '-f', 'geojsonseq', '-x', 'print_record_separator=false', '-o', geometry]);
    const known = new Map();
    for (const [id, , , , kind] of JSON.parse(await readFile(baseIndex, 'utf8'))) {
      const osm = osmFromTileId(id);
      if (osm && (!known.has(osm) || id.startsWith('pois:'))) known.set(osm, { id, kind });
    }
    const places = new Map();
    const rooms = [];
    const campuses = [];
    const [west, south, east, north] = bounds;
    for await (const line of createInterface({ input: createReadStream(geometry), crlfDelay: Infinity })) {
      if (!line) continue;
      const feature = JSON.parse(line);
      const tags = feature.properties;
      if (indoorOutput) {
        const room = indoorSpace(feature, bounds);
        if (room) rooms.push(room);
      }
      const base = known.get(tags['@type'] + '/' + tags['@id']);
      const localityKind = base?.id.startsWith('places:') ? base.kind : undefined;
      const place = placeRecord(feature, localityKind);
      if (!place) continue;
      const [lon, lat] = place.point;
      if (lon < west || lon > east || lat < south || lat > north) continue;
      place.id = base?.id ?? 'osm:' + place.osm;
      if (base && ['building', 'platform', 'stop_position'].includes(place.kind)) place.kind = base.kind;
      if (['college', 'university'].includes(place.kind) && place.areaM2 >= 10_000) {
        const { type, coordinates } = feature.geometry;
        campuses.push(...(type === 'Polygon' ? [coordinates] : coordinates));
      }
      places.set(place.osm, place);
    }
    const catalog = [...places.values()];
    for (const place of catalog) {
      if (!['building', 'parking'].includes(place.kind)) continue;
      if (campuses.some(([outer, ...holes]) => ringContains(outer, place.point)
        && !holes.some((ring) => ringContains(ring, place.point)))) place.campus = true;
    }
    await writeFile(output + '.part', JSON.stringify(catalog) + '\n');
    await rename(output + '.part', output);
    if (indoorOutput) {
      await writeFile(indoorOutput + '.part', JSON.stringify({ type: 'FeatureCollection', features: rooms }) + '\n');
      await rename(indoorOutput + '.part', indoorOutput);
      console.log(`Prepared ${rooms.length.toLocaleString()} mapped indoor spaces`);
    }
    console.log(`Prepared ${catalog.length.toLocaleString()} OpenStreetMap place records from points and areas`);
    return catalog;
  } finally {
    await rm(temp, { force: true, recursive: true });
  }
}
