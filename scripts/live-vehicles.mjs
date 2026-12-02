import { mkdir, rename, writeFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import bindings from 'gtfs-realtime-bindings';

const feedUrl = 'https://data.calgary.ca/download/am7c-qe3u/application%2Foctet-stream';
const output = '.data/realtime/vehicles.geojson';
const once = process.argv.includes('--once');
const lifetime = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => lifetime.abort());

async function update() {
  const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(15000)]);
  const response = await fetch(feedUrl, { signal, headers: { 'User-Agent': 'Wayline/0.1 (Calgary transit map)' } });
  if (!response.ok) throw new Error('Calgary Transit feed returned HTTP ' + response.status);
  const data = new Uint8Array(await response.arrayBuffer());
  const feed = bindings.transit_realtime.FeedMessage.decode(data);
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
  await mkdir('.data/realtime', { recursive: true });
  const temp = output + '.' + process.pid + '.part';
  await writeFile(temp, JSON.stringify({ type: 'FeatureCollection', timestamp, features }) + '\n');
  await rename(temp, output);
  console.log(`Calgary Transit reported ${features.length} fresh vehicles at ${new Date(timestamp * 1000).toISOString()}`);
}

while (!lifetime.signal.aborted) {
  try {
    await update();
  } catch (error) {
    if (lifetime.signal.aborted) break;
    if (once) throw error;
    console.error(error.message);
  }
  if (once) break;
  await setTimeout(60000, undefined, { signal: lifetime.signal }).catch(() => {});
}
