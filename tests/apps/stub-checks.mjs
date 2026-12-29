// What the stand-in server adds for the Android app checks (STUB_CHECKS=1): a map with something on it, search
// results with a place page's details, and a switch that makes the server hang up on every request.

const EXTENT = 4096;

const varint = (value) => {
  const bytes = [];
  let rest = BigInt(value);
  while (rest >= 0x80n) {
    bytes.push(Number(rest & 0x7fn) | 0x80);
    rest >>= 7n;
  }
  bytes.push(Number(rest));
  return Buffer.from(bytes);
};
const number = (field, value) => Buffer.concat([varint(field << 3), varint(value)]);
const bytes = (field, value) => Buffer.concat([varint((field << 3) | 2), varint(value.length), Buffer.from(value)]);
const packed = (field, values) => bytes(field, Buffer.concat(values.map(varint)));
const zigzag = (value) => (value < 0 ? -value * 2 - 1 : value * 2);

/** One vector tile feature's drawing commands: a line, or a closed ring when it's a polygon. */
function geometry(points, closed) {
  let x = 0;
  let y = 0;
  const step = ([toX, toY]) => {
    const moved = [zigzag(toX - x), zigzag(toY - y)];
    [x, y] = [toX, toY];
    return moved;
  };
  const commands = [9, ...step(points[0]), ((points.length - 1) << 3) | 2, ...points.slice(1).flatMap(step)];
  return closed ? [...commands, 15] : commands;
}

function layer(name, type, features) {
  const keys = [];
  const values = [];
  const index = (list, item) => (list.includes(item) ? list.indexOf(item) : list.push(item) - 1);
  const encoded = features.map(({ tags, points }) =>
    bytes(2, Buffer.concat([
      packed(2, Object.entries(tags).flatMap(([key, value]) => [index(keys, key), index(values, value)])),
      number(3, type),
      packed(4, geometry(points, type === 3)),
    ])));
  return bytes(3, Buffer.concat([
    number(15, 2),
    bytes(1, name),
    ...encoded,
    ...keys.map((key) => bytes(3, key)),
    ...values.map((value) => bytes(4, bytes(1, value))),
    number(5, EXTENT),
  ]));
}

const box = (left, top, right, bottom) => [[left, top], [right, top], [right, bottom], [left, bottom]];

/** The same streets, park and water in every tile, so there is something to see wherever the region is. */
function patternTile() {
  const cells = 4;
  const size = EXTENT / cells;
  const water = [];
  const parks = [];
  const roads = [];
  for (let row = 0; row < cells; row++) {
    for (let column = 0; column < cells; column++) {
      const x = column * size;
      const y = row * size;
      water.push({ tags: { kind: 'water' }, points: box(x, y + 80, x + size, y + 260) });
      parks.push({ tags: { kind: 'park' }, points: box(x + 100, y + 340, x + 440, y + 640) });
      const road = (kind, detail, points) => roads.push({ tags: { kind, kind_detail: detail }, points });
      road('major_road', 'secondary', [[x + 560, y], [x + 560, y + size]]);
      road('minor_road', 'residential', [[x, y + 700], [x + size, y + 700]]);
      road('path', 'cycleway', [[x, y + 820], [x + size, y + 820]]);
      road('rail', 'light_rail', [[x, y + 940], [x + size, y + 940]]);
    }
  }
  return Buffer.concat([
    layer('earth', 3, [{ tags: { kind: 'earth' }, points: box(0, 0, EXTENT, EXTENT) }]),
    layer('landuse', 3, parks),
    layer('water', 3, water),
    layer('roads', 2, roads),
  ]);
}

/** A PMTiles archive of the whole world at zooms 0 to 15, whose every tile is the one pattern. */
export function patternArchive() {
  const tile = patternTile();
  const maxZoom = 15;
  const tiles = (4 ** (maxZoom + 1) - 1) / 3;
  // One directory entry: from tile id 0, for every id there is, the tile at the start of the tile data.
  const directory = Buffer.concat([varint(1), varint(0), varint(tiles), varint(tile.length), varint(1)]);
  const metadata = Buffer.from('{}');
  const header = Buffer.alloc(127);
  header.write('PMTiles');
  header.writeUInt8(3, 7);
  const rootOffset = header.length;
  const metadataOffset = rootOffset + directory.length;
  const tileOffset = metadataOffset + metadata.length;
  const offsets = [rootOffset, directory.length, metadataOffset, metadata.length, tileOffset, 0, tileOffset, tile.length, tiles, 1, 1];
  offsets.forEach((value, index) => header.writeBigUInt64LE(BigInt(value), 8 + index * 8));
  header.writeUInt8(1, 96); // clustered
  header.writeUInt8(1, 97); // directories aren't compressed
  header.writeUInt8(1, 98); // nor are tiles
  header.writeUInt8(1, 99); // vector tiles
  header.writeUInt8(0, 100);
  header.writeUInt8(maxZoom, 101);
  [-180, -85, 180, 85].forEach((degrees, index) => header.writeInt32LE(degrees * 1e7, 102 + index * 4));
  return Buffer.concat([header, directory, metadata, tile]);
}

function results(params, places) {
  const word = params.get('q') || params.get('category') || 'place';
  const at = `${params.get('lat') ?? 0},${params.get('lon') ?? 0}`;
  return {
    results: places(new URLSearchParams({ text: word, place: at })).map((place, index) => ({
      id: `osm:node:${1001 + index}`,
      type: 'place',
      name: place.name,
      kind: 'cafe',
      lat: place.lat,
      lon: place.lon,
      areas: ['Centre'],
    })),
  };
}

/** The JSON for a Wayline search or place request, or null when this isn't one. `places` is the geocoder's answer. */
export function checksAnswer(url, places) {
  if (url.pathname === '/api/wayline/v1/search' || url.pathname === '/api/wayline/v1/search/suggest') {
    return results(url.searchParams, places);
  }
  const place = /^\/api\/wayline\/v1\/places\/([^/]+)(\/photos|\/reviews)?$/.exec(url.pathname);
  if (!place) return null;
  if (place[2] === '/photos') return { photos: [] };
  if (place[2] === '/reviews') return { reviews: [] };
  return {
    id: decodeURIComponent(place[1]),
    address: '12 Main Street',
    tags: {
      opening_hours: 'Mo-Su 00:00-24:00',
      website: 'https://example.org/cafe',
      phone: '+1 555 0100',
      wheelchair: 'yes',
      cuisine: 'coffee_shop',
    },
  };
}
