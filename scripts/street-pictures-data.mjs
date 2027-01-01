// Map data frozen for street pictures: what a Wayline site answered while the places were drawn, cut down to what lies
// near them and kept in one file. The map data is © OpenStreetMap contributors (ODbL).
import { readFile, writeFile } from 'node:fs/promises';
import { gunzipSync, gzipSync } from 'node:zlib';

/** The box around every place, from its `zoom/lat/lon`: about three times what its picture shows each way. */
export const boxes = (places) => places.map(({ map }) => {
  const [zoom, lat, lon] = map.split('/').map(Number);
  const east = 1000 / 2 ** zoom, north = 600 / 2 ** zoom;
  return [lon - east, lat - north, lon + east, lat + north];
});

/** The smallest box around a GeoJSON geometry. */
function bounds(geometry, box = [180, 90, -180, -90]) {
  if (!geometry) return box;
  for (const part of geometry.geometries ?? []) bounds(part, box);
  const walk = (at) => {
    if (typeof at[0] !== 'number') { at.forEach(walk); return; }
    box[0] = Math.min(box[0], at[0]); box[1] = Math.min(box[1], at[1]);
    box[2] = Math.max(box[2], at[0]); box[3] = Math.max(box[3], at[1]);
  };
  if (geometry.coordinates) walk(geometry.coordinates);
  return box;
}

/** A list of map features without those far from every place. Anything else is kept as it is. */
export function trim(body, near) {
  let data;
  try { data = JSON.parse(body.toString('utf8')); } catch { return body; }
  if (data?.type !== 'FeatureCollection') return body;
  data.features = data.features.filter(({ geometry }) => {
    const [west, south, east, north] = bounds(geometry);
    return near.some((box) => west <= box[2] && east >= box[0] && south <= box[3] && north >= box[1]);
  });
  return Buffer.from(JSON.stringify(data));
}

export async function save(file, answers, places) {
  const near = boxes(places);
  const kept = [...answers].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, { status, headers, body }]) =>
    [key, { status, headers, body: trim(body, near).toString('base64') }]);
  const frozen = { places: places.map(({ map }) => map), answers: Object.fromEntries(kept) };
  await writeFile(file, gzipSync(JSON.stringify(frozen), { level: 9 }));
}

export async function load(file) {
  const { places, answers } = JSON.parse(gunzipSync(await readFile(file)));
  return { places: new Set(places),
    answers: new Map(Object.entries(answers).map(([key, answer]) => [key, { ...answer, body: Buffer.from(answer.body, 'base64') }])) };
}
