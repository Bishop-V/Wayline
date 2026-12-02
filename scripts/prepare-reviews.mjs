import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { osmFromTileId } from './prepare-places.mjs';

const licenses = new Set(['CC-BY-4.0', 'CC-BY-SA-4.0', 'CC-BY-SA-3.0']);
const osmReference = /^((?:node|way|relation)\/\d+)(?:\/\d+)?$/;
const nameKey = (name) => name.normalize('NFD').toLowerCase().replace(/[^\p{Letter}\p{Number}]/gu, '');

async function* regionalReviews(bounds) {
  const url = new URL('https://api.mangrove.reviews/reviews');
  const limit = 500;
  url.search = new URLSearchParams({ bbox: bounds.join(','), limit: String(limit) });
  for (let offset = 0; ; offset += limit) {
    url.searchParams.set('offset', String(offset));
    const response = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`Mangrove returned HTTP ${response.status}.`);
    const { reviews } = await response.json();
    if (!Array.isArray(reviews)) throw new Error('Mangrove returned an invalid review page.');
    yield* reviews;
    if (reviews.length < limit) return;
  }
}

function geoSubject(value, [west, south, east, north]) {
  if (typeof value !== 'string' || !value.startsWith('geo:') || !URL.canParse(value)) return;
  const url = new URL(value);
  const [lat, lon] = url.pathname.split(';', 1)[0].split(',').map(Number);
  if (lon >= west && lon <= east && lat >= south && lat <= north) return { lat, lon, name: url.searchParams.get('q') };
}

function distance(point, subject) {
  const latitude = subject.lat * Math.PI / 180;
  return 111195 * Math.hypot((point[0] - subject.lon) * Math.cos(latitude), point[1] - subject.lat);
}

export async function preparePlaceReviews({ baseIndex, catalogPath, bounds, output }) {
  const [base, catalog] = await Promise.all([baseIndex, catalogPath].map(async (file) => JSON.parse(await readFile(file, 'utf8'))));
  const places = new Map();
  for (const [id, name, lon, lat] of base) {
    const osm = osmFromTileId(id);
    places.set(osm ?? id, { id, osm, name, point: [lon, lat] });
  }
  for (const place of catalog) places.set(place.osm ?? place.id, place);
  const byName = new Map();
  for (const place of places.values()) {
    const name = nameKey(place.name);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(place);
  }

  const matched = new Map();
  const seen = new Set();
  for await (const { signature, payload, original_sub: originalSubject } of regionalReviews(bounds)) {
    if (!payload || typeof signature !== 'string' || !/^[\w-]{1,128}$/.test(signature) || seen.has(signature)) continue;
    if (payload.action && payload.action !== 'edit') continue;
    const metadata = payload.metadata;
    const license = metadata?.license ?? 'CC-BY-4.0';
    if (!licenses.has(license) || metadata?.is_generated === true) continue;
    const subject = geoSubject(payload.sub, bounds) ?? geoSubject(originalSubject, bounds);
    if (!subject) continue;
    const osm = typeof metadata?.osm_id === 'string' && metadata.osm_id.match(osmReference)?.[1];
    let place = osm ? places.get(osm) : undefined;
    if (!osm && subject.name) {
      const candidates = (byName.get(nameKey(subject.name)) ?? []).filter((candidate) => distance(candidate.point, subject) <= 50);
      if (candidates.length === 1) place = candidates[0];
    }
    if (!place) continue;

    const rating = Number.isInteger(payload.rating) && payload.rating >= 0 && payload.rating <= 100 ? payload.rating : undefined;
    const opinion = typeof payload.opinion === 'string' && payload.opinion.trim() ? payload.opinion : undefined;
    if (rating === undefined && !opinion) continue;
    const nickname = typeof metadata?.nickname === 'string' && metadata.nickname.trim() ? metadata.nickname : undefined;
    const issued = Number.isSafeInteger(payload.iat) && payload.iat >= 1577836800 && payload.iat <= Date.now() / 1000 ? payload.iat : undefined;
    if (!matched.has(place)) matched.set(place, []);
    matched.get(place).push({ signature, rating, opinion, nickname, issued, license });
    seen.add(signature);
  }

  const index = Object.create(null);
  for (const [place, reviews] of matched) {
    reviews.sort((a, b) => (b.issued ?? 0) - (a.issued ?? 0));
    index[place.id] = reviews;
    if (place.osm) index[place.osm] = reviews;
  }
  const temporary = output + '.' + randomUUID() + '.part';
  try {
    await writeFile(temporary, JSON.stringify(index) + '\n');
    await rename(temporary, output);
  } finally {
    await rm(temporary, { force: true });
  }
  console.log(`Prepared ${seen.size.toLocaleString()} Mangrove reviews for ${matched.size.toLocaleString()} places`);
}
