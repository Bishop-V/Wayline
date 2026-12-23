// A stand-in server for the phone app screenshots (.github/workflows/app-screenshots.yml). It answers the endpoints
// the apps call with made-up places, trips and departures around whatever point the app asks about, so the
// screenshots work for any region and never wait on another server. The map itself is a blank archive
// (tests/visual/fixtures/blank.pmtiles), so the pictures show the app's own screens on a plain background.
//
//   node tests/apps/stub-server.mjs            # listens on 0.0.0.0:8787
//   PORT=9000 node tests/apps/stub-server.mjs
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const port = Number(process.env.PORT ?? 8787);
const blankArchive = readFileSync(new URL('../visual/fixtures/blank.pmtiles', import.meta.url));

/** Google's encoded polyline format at six digits, as MOTIS returns it. */
export function encodePolyline(points, precision = 6) {
  const factor = 10 ** precision;
  let lastLat = 0;
  let lastLon = 0;
  let text = '';
  const write = (delta) => {
    let value = delta < 0 ? ~(delta << 1) : delta << 1;
    while (value >= 0x20) {
      text += String.fromCharCode((0x20 | (value & 0x1f)) + 63);
      value >>= 5;
    }
    text += String.fromCharCode(value + 63);
  };
  for (const [lon, lat] of points) {
    const latE = Math.round(lat * factor);
    const lonE = Math.round(lon * factor);
    write(latE - lastLat);
    write(lonE - lastLon);
    lastLat = latE;
    lastLon = lonE;
  }
  return text;
}

/** "lat,lon" as the apps send it. */
function point(text) {
  const [lat, lon] = String(text ?? '').split(',').map(Number);
  return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : { lat: 0, lon: 0 };
}

const offset = ({ lat, lon }, north, east) => ({
  lat: lat + north / 111_320,
  lon: lon + east / (111_320 * Math.max(Math.cos((lat * Math.PI) / 180), 0.1)),
});

function title(text) {
  const word = String(text ?? '').trim() || 'Place';
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function geocode(params) {
  const near = point(params.get('place'));
  const name = title(params.get('text'));
  const spots = [
    ['Northside', 250, 120, '12', 'Main Street'],
    ['Riverside', -300, 260, '48', 'River Road'],
    ['Old Town', 420, -180, '7', 'Market Square'],
    ['Station', -150, -350, '301', 'Station Avenue'],
  ];
  return spots.map(([prefix, north, east, houseNumber, street], index) => {
    const at = offset(near, north, east);
    return {
      id: `stub-${index}`,
      name: `${prefix} ${name}`,
      lat: at.lat,
      lon: at.lon,
      type: 'PLACE',
      category: 'cafe',
      street,
      houseNumber,
      areas: [{ name: 'Centre' }],
    };
  });
}

function reverseGeocode(params) {
  const at = point(params.get('place'));
  return [{ name: '1 Example Street', lat: at.lat, lon: at.lon, type: 'ADDRESS', street: 'Example Street', houseNumber: '1' }];
}

function leg(mode, from, to, start, seconds, extra = {}) {
  const middle = { lat: (from.lat + to.lat) / 2 + 0.001, lon: (from.lon + to.lon) / 2 };
  return {
    mode,
    duration: seconds,
    distance: Math.round(seconds * (mode === 'WALK' ? 1.3 : 8)),
    startTime: new Date(start).toISOString(),
    endTime: new Date(start + seconds * 1000).toISOString(),
    from: { name: from.name ?? '', lat: from.lat, lon: from.lon },
    to: { name: to.name ?? '', lat: to.lat, lon: to.lon },
    legGeometry: { points: encodePolyline([[from.lon, from.lat], [middle.lon, middle.lat], [to.lon, to.lat]]), precision: 6, length: 3 },
    ...extra,
  };
}

function plan(params) {
  const from = point(params.get('fromPlace'));
  const to = point(params.get('toPlace'));
  const start = Date.now() + 5 * 60_000;
  if (params.get('transitModes') === 'TRANSIT') {
    const stopA = { ...offset(from, 120, 40), name: 'First Stop' };
    const stopB = { ...offset(to, -120, -40), name: 'Last Stop' };
    const itineraries = [0, 1].map((later) => {
      const begin = start + later * 10 * 60_000;
      const legs = [
        leg('WALK', from, stopA, begin, 180),
        leg('BUS', stopA, stopB, begin + 180_000, 540, { routeShortName: later ? '7' : '3', headsign: 'Centre', routeColor: later ? '7A3E9D' : '0055AA' }),
        leg('WALK', stopB, to, begin + 720_000, 180),
      ];
      return { duration: 900, startTime: legs[0].startTime, endTime: legs[2].endTime, transfers: 0, legs };
    });
    return { direct: [], itineraries };
  }
  const mode = params.get('directModes') || 'CAR';
  const seconds = { CAR: 600, BIKE: 840, WALK: 1500 }[mode] ?? 600;
  const only = leg(mode, from, to, start, seconds);
  return { direct: [{ duration: seconds, startTime: only.startTime, endTime: only.endTime, legs: [only] }], itineraries: [] };
}

function stopTimes() {
  const now = Date.now();
  return {
    stopTimes: [4, 11, 19].map((minutes, index) => ({
      place: { name: 'First Stop', departure: new Date(now + minutes * 60_000).toISOString() },
      mode: 'BUS',
      realTime: index === 0,
      headsign: 'Centre',
      routeShortName: index === 1 ? '7' : '3',
      routeColor: index === 1 ? '7A3E9D' : '0055AA',
      tripId: `trip-${index}`,
    })),
  };
}

const answers = {
  '/api/v1/geocode': geocode,
  '/api/v1/reverse-geocode': reverseGeocode,
  '/api/v6/plan': plan,
  '/api/v6/stoptimes': stopTimes,
};

/** The blank map archive, answering range requests as a map client makes them. */
function archive(request, response) {
  const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
  if (!range) {
    response.writeHead(200, { 'content-type': 'application/octet-stream', 'accept-ranges': 'bytes' });
    response.end(blankArchive);
    return;
  }
  const first = Number(range[1]);
  const last = Math.min(range[2] ? Number(range[2]) : blankArchive.length - 1, blankArchive.length - 1);
  response.writeHead(206, {
    'content-type': 'application/octet-stream',
    'accept-ranges': 'bytes',
    'content-range': `bytes ${first}-${last}/${blankArchive.length}`,
  });
  response.end(blankArchive.subarray(first, last + 1));
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://stub');
  const answer = answers[url.pathname];
  console.log(`${request.method} ${url.pathname}${url.search}`);
  if (answer) {
    const body = Buffer.from(JSON.stringify(answer(url.searchParams)));
    response.writeHead(200, { 'content-type': 'application/json', 'content-length': body.length, connection: 'close' });
    response.end(body);
  } else if (url.pathname.startsWith('/maps/') && url.pathname.endsWith('.pmtiles')) {
    archive(request, response);
  } else if (url.pathname.startsWith('/maps/') && url.pathname.endsWith('.geojson')) {
    const body = Buffer.from(JSON.stringify({ type: 'FeatureCollection', features: [] }));
    response.writeHead(200, { 'content-type': 'application/geo+json', 'content-length': body.length });
    response.end(body);
  } else {
    response.writeHead(404).end();
  }
});

if (import.meta.url === `file://${process.argv[1]}`) {
  server.listen(port, '0.0.0.0', () => console.log(`Stub server on port ${port}`));
}
