import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import bindings from 'gtfs-realtime-bindings';

const outputDirectory = '.data/realtime';
const once = process.argv.includes('--once');
const lifetime = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => lifetime.abort());

async function readFeed(dataset) {
  const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(15000)]);
  const response = await fetch('https://data.calgary.ca/download/' + dataset + '/application%2Foctet-stream', {
    signal, headers: { 'User-Agent': 'Wayline/0.1 (Calgary transit map)' },
  });
  if (!response.ok) throw new Error('Calgary Transit feed returned HTTP ' + response.status);
  return bindings.transit_realtime.FeedMessage.decode(new Uint8Array(await response.arrayBuffer()));
}

async function writeSnapshot(filename, data) {
  await mkdir(outputDirectory, { recursive: true });
  const output = join(outputDirectory, filename);
  const temp = output + '.' + process.pid + '.part';
  await writeFile(temp, JSON.stringify(data) + '\n');
  await rename(temp, output);
}

async function updateVehicles() {
  const feed = await readFeed('am7c-qe3u');
  const timestamp = Number(feed.header.timestamp);
  if (!timestamp) throw new Error('The vehicle feed has no timestamp');

  const features = [];
  for (const item of feed.entity) {
    const vehicle = item.vehicle;
    const position = vehicle?.position;
    if (!position || item.isDeleted || !Number.isFinite(position.longitude) || !Number.isFinite(position.latitude)) continue;
    const observed = Number(vehicle.timestamp) || timestamp;
    if (timestamp - observed > 90) continue;
    features.push({
      type: 'Feature', id: item.id,
      geometry: { type: 'Point', coordinates: [position.longitude, position.latitude] },
      properties: { route: vehicle.trip?.routeId?.split('-')[0] || '', observed },
    });
  }
  await writeSnapshot('vehicles.geojson', { type: 'FeatureCollection', timestamp, features });
  console.log(`Calgary Transit reported ${features.length} fresh vehicles at ${new Date(timestamp * 1000).toISOString()}`);
}

function englishText(value) {
  const translations = value?.translation ?? [];
  return (translations.find(({ language }) => /^en(?:-|$)/i.test(language ?? ''))
    ?? translations.find(({ language }) => !language))?.text?.trim();
}

const htmlEntities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’' };

function alertText(html = '') {
  return html.replace(/<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)\s*>/gi, '')
    .replace(/<\/?(?:br|p|div|li|h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code) => {
      if (Object.hasOwn(htmlEntities, code)) return htmlEntities[code];
      const point = code.startsWith('#') ? Number(code.slice(1).replace(/^x/i, '0x')) : NaN;
      return Number.isInteger(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
    })
    .split(/\n+/).map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

async function updateAlerts() {
  const feed = await readFeed('jhgn-ynqj');
  const alerts = feed.entity.flatMap(({ alert, isDeleted }) => {
    const lines = alertText(englishText(alert?.descriptionText));
    const title = alertText(englishText(alert?.headerText)).join(' ') || lines.shift();
    if (isDeleted || !title) return [];
    const entities = alert.informedEntity.map((selector) => {
      const { stopId, routeId, directionId, trip, routeType } = selector;
      return {
        stopId: stopId || undefined,
        routeId: routeId || trip?.routeId || undefined,
        directionId: Object.hasOwn(selector, 'directionId') ? directionId
          : trip && Object.hasOwn(trip, 'directionId') ? trip.directionId : undefined,
        tripId: trip?.tripId || undefined,
        routeType: Object.hasOwn(selector, 'routeType') ? routeType : undefined,
      };
    });
    const periods = alert.activePeriod.map(({ start, end }) => ({ start: Number(start) || 0, end: Number(end) || 0 }));
    return [{ title, description: lines.join('\n\n'), periods, entities }];
  });
  await writeSnapshot('alerts.json', { fetchedAt: Date.now(), alerts });
  console.log('Calgary Transit published ' + alerts.length + ' service alerts');
}

while (!lifetime.signal.aborted) {
  for (const result of await Promise.allSettled([updateVehicles(), updateAlerts()])) {
    if (result.status === 'rejected' && !lifetime.signal.aborted) {
      if (once) throw result.reason;
      console.error(result.reason.message);
    }
  }
  if (once) break;
  await setTimeout(60000, undefined, { signal: lifetime.signal }).catch(() => {});
}
