// Works street tiles out on this device, with the server's own code (server/crates/wayline-streets-wasm), from the
// basemap tiles and street markings that the map has anyway.
import type { FromWorker, ToWorker } from './device-streets.worker';
import { tileBounds } from './offline-map';
import { basemap } from './pmtiles-protocol';
import { streetMarkingsAround } from './street-markings';

/** Street tiles are one zoom closer than the basemap's closest. */
const zoom = 16;
/** Metres around a tile that its shapes depend on. The crate reaches 70 (`Frame::sources`). */
const margin = 75;

type Drawing = { worker: Worker; busy: boolean };
const workers: Drawing[] = [];
const waiting: ((drawing: Drawing) => void)[] = [];
/** A tile keeps a core busy for a moment, and the map needs one too. */
const most = Math.min(4, Math.max(1, Math.floor((navigator.hardwareConcurrency || 2) / 2)));

/** The next worker that has nothing to do. */
async function idle(): Promise<Drawing> {
  let drawing = workers.find(({ busy }) => !busy);
  if (!drawing && workers.length < most) {
    drawing = { worker: new Worker(new URL('./device-streets.worker.ts', import.meta.url), { type: 'module' }), busy: false };
    workers.push(drawing);
  }
  if (!drawing) return new Promise((resolve) => { waiting.push(resolve); });
  drawing.busy = true;
  return drawing;
}

function done(drawing: Drawing) {
  const next = waiting.shift();
  if (next) next(drawing);
  else drawing.busy = false;
}

/** The basemap tiles that a street tile's shapes come from, and the place around it: west, south, east, north. */
export function streetSources(x: number, y: number): { tiles: [number, number][]; bounds: [number, number, number, number] } {
  const [west, south, east, north] = tileBounds(zoom, x, y);
  const height = margin / 111_000;
  const width = height / Math.cos(north * Math.PI / 180);
  const reach = width / (east - west);
  const tiles: [number, number][] = [];
  for (let tx = Math.floor((x - reach) / 2); tx <= Math.floor((x + 1 + reach) / 2); tx++) {
    for (let ty = Math.floor((y - reach) / 2); ty <= Math.floor((y + 1 + reach) / 2); ty++) tiles.push([tx, ty]);
  }
  return { tiles, bounds: [west - width, south - height, east + width, north + height] };
}

export async function deviceStreets(x: number, y: number, signal: AbortSignal): Promise<ArrayBuffer> {
  const { tiles, bounds } = streetSources(x, y);
  const [found, { features }] = await Promise.all([
    Promise.all(tiles.map(async ([tx, ty]) => ({ x: tx, y: ty, data: (await basemap().getZxy(zoom - 1, tx, ty, signal))?.data }))),
    streetMarkingsAround(bounds),
  ]);
  const drawing = await idle();
  try {
    // The view may have moved on while this waited its turn.
    signal.throwIfAborted();
    // Parking spots shape no street, and there are many.
    const near = features.filter(({ geometry, properties }) => properties.marking !== 'spot' && touches(geometry, bounds));
    return await new Promise((resolve, reject) => {
      drawing.worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
        if (data.tile) resolve(data.tile);
        else reject(new Error('Could not work out a street tile: ' + data.failure));
      };
      drawing.worker.onerror = () => { reject(new Error('Street tiles can’t be worked out in this browser.')); };
      drawing.worker.postMessage({
        x, y, basemap: found.flatMap(({ data, ...at }) => (data?.byteLength ? { ...at, data } : [])),
        markings: near.length ? JSON.stringify({ features: near }) : undefined,
      } satisfies ToWorker);
    });
  } finally {
    done(drawing);
  }
}

/** Whether a line, point or outline may be in the box. A site without grid cells gives the markings of its whole area. */
function touches(geometry: GeoJSON.Geometry, [west, south, east, north]: readonly number[]): boolean {
  if (geometry.type !== 'LineString' && geometry.type !== 'Point' && geometry.type !== 'Polygon') return false;
  const points = geometry.type === 'Point' ? [geometry.coordinates] : geometry.type === 'Polygon' ? geometry.coordinates[0] : geometry.coordinates;
  const within = (axis: 0 | 1, low: number, high: number) =>
    points.some((point) => point[axis] <= high) && points.some((point) => point[axis] >= low);
  return within(0, west, east) && within(1, south, north);
}
