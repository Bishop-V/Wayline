import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { zxyToTileId } from 'pmtiles';
import type { PackManifest } from '../../src/offline-store.ts';

// A stand-in for the browser's Cache Storage and for a site with areas to download, for the offline tests.

export const site = 'https://maps.example/';
export const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

type Name = Request | string | URL;
const href = (name: Name) => (typeof name === 'object' && 'url' in name ? name.url : new URL(String(name), site).href);

class FakeCache {
  entries = new Map<string, Response>();
  async match(name: Name) { return this.entries.get(href(name))?.clone(); }
  async put(name: Name, response: Response) {
    const body = await response.arrayBuffer();
    this.entries.set(href(name), new Response(body, { headers: response.headers }));
  }
  async delete(name: Name) { return this.entries.delete(href(name)); }
  async keys() { return [...this.entries.keys()].map((url) => new Request(url)); }
}

export class FakeCaches {
  all = new Map<string, FakeCache>();
  async open(name: string) {
    let cache = this.all.get(name);
    if (!cache) this.all.set(name, cache = new FakeCache());
    return cache;
  }
  async has(name: string) { return this.all.has(name); }
  async keys() { return [...this.all.keys()]; }
  async delete(name: string) { return this.all.delete(name); }
  async match(name: Name, { cacheName }: { cacheName: string }) { return this.all.get(cacheName)?.match(name); }
}

const varint = (value: number): number[] => (value < 128 ? [value] : [(value % 128) + 128, ...varint(Math.floor(value / 128))]);

/** A small map archive that holds the given tiles, each with a text in place of a drawing. */
export function pmtiles(bounds: readonly number[], tiles: Record<string, string>, maxZoom = 14) {
  const sorted = Object.entries(tiles).map(([name, text]) => {
    const [z, x, y] = name.split('/').map(Number);
    return { id: zxyToTileId(z, x, y), data: new TextEncoder().encode(text) };
  }).sort((a, b) => a.id - b.id);
  let last = 0;
  let offset = 0;
  const directory = new Uint8Array([
    ...varint(sorted.length),
    ...sorted.flatMap(({ id }) => { const step = id - last; last = id; return varint(step); }),
    ...sorted.flatMap(() => varint(1)),
    ...sorted.flatMap(({ data }) => varint(data.length)),
    ...sorted.flatMap(({ data }) => { const at = offset; offset += data.length; return varint(at + 1); }),
  ]);
  const metadata = new TextEncoder().encode('{}');
  const header = new DataView(new ArrayBuffer(127));
  new Uint8Array(header.buffer).set(new TextEncoder().encode('PMTiles'));
  header.setUint8(7, 3);
  const parts = [directory.length, metadata.length, 0, offset];
  let at = 127;
  parts.forEach((length, index) => {
    header.setBigUint64(8 + index * 16, BigInt(at), true);
    header.setBigUint64(16 + index * 16, BigInt(length), true);
    at += length;
  });
  // Clustered, nothing compressed, vector tiles.
  [1, 1, 1, 1, 0, maxZoom].forEach((value, index) => header.setUint8(96 + index, value));
  bounds.forEach((value, index) => header.setInt32(102 + index * 4, Math.round(value * 1e7), true));
  return new Uint8Array(Buffer.concat([new Uint8Array(header.buffer), directory, metadata, ...sorted.map(({ data }) => data)]));
}

/** A tar archive, compressed. */
export function tarGz(files: Record<string, string>) {
  const blocks = Object.entries(files).flatMap(([name, text]) => {
    const header = Buffer.alloc(512);
    header.write(name, 0);
    header.write(Buffer.byteLength(text).toString(8).padStart(11, '0'), 124);
    header.write('0', 156);
    header.write('ustar\0', 257);
    const contents = Buffer.alloc(Math.ceil(Buffer.byteLength(text) / 512) * 512);
    contents.write(text);
    return [header, contents];
  });
  return new Uint8Array(gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)])));
}

type Files = { map: Uint8Array; assets: Uint8Array; places?: Uint8Array };

/** A site whose server offers areas. `asked` lists what was fetched, by path, with the range for a part of a file. */
export class Site {
  packs = new Map<string, PackManifest>();
  files = new Map<string, Uint8Array>();
  asked: string[] = [];
  online = true;
  /** Called for each request, to answer in the site's place. */
  answer?: (path: string, range: string | null) => Response | undefined;

  constructor() { this.setApp('one'); }

  setApp(version: string) {
    const files: Record<string, string> = { 'index.html': '<p>' + version, 'assets/same-abc.js': 'same', ['assets/' + version + '.js']: version };
    const hashes = Object.fromEntries(Object.entries(files).map(([name, text]) => [name, sha256(text)]));
    for (const [name, text] of Object.entries(files)) this.files.set(name, new TextEncoder().encode(text));
    this.files.set('offline-assets.json', new TextEncoder().encode(JSON.stringify({ version, files: [...Object.keys(files), 'maps/old.pmtiles'], hashes })));
  }

  offer(id: string, name: string, bounds: [number, number, number, number], { map, assets, places }: Files) {
    const part = (kind: 'map' | 'map-assets' | 'places', bytes: Uint8Array, extension: string) => {
      const file = sha256(bytes) + '.' + extension;
      this.files.set('api/wayline/v1/packs/files/' + file, bytes);
      return { kind, file, sha256: sha256(bytes), size_bytes: bytes.length };
    };
    const parts = [part('map', map, 'pmtiles'), part('map-assets', assets, 'tar.gz')];
    if (places) parts.push(part('places', places, 'sqlite.gz'));
    this.packs.set(id, {
      format: 1, id, name, version: sha256(parts.map(({ file }) => file).join()).slice(0, 12), bounds, offers: ['map', 'map-assets'],
      size_bytes: parts.reduce((total, { size_bytes: size }) => total + size, 0), parts,
      coverage: { type: 'MultiPolygon', coordinates: [] }, attribution: [],
    } as unknown as PackManifest);
  }

  fetch = async (input: Name, init: RequestInit = {}): Promise<Response> => {
    const path = new URL(href(input)).pathname.slice(1);
    const range = new Headers(init.headers).get('range');
    init.signal?.throwIfAborted();
    this.asked.push(path.replace('api/wayline/v1/', '') + (range ? ' ' + range : ''));
    if (!this.online) throw new TypeError('Failed to fetch');
    const own = this.answer?.(path, range);
    if (own) return own;
    init.signal?.throwIfAborted();
    if (path === 'api/wayline/v1/packs') return Response.json({ format: 1, packs: [...this.packs.values()] });
    const manifest = /^api\/wayline\/v1\/packs\/([^/]+)\/manifest$/.exec(path);
    if (manifest && this.packs.has(manifest[1])) return Response.json(this.packs.get(manifest[1]));
    const file = this.files.get(path);
    if (!file) return Response.json({ type: 'x', title: 'Not found', status: 404 }, { status: 404 });
    const from = range && /^bytes=(\d+)-(\d*)$/.exec(range);
    if (!from) return new Response(file.slice());
    return new Response(file.slice(Number(from[1]), from[2] ? Number(from[2]) + 1 : undefined), { status: 206 });
  };
}
