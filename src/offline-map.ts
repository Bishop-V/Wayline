// The basemap when the site can't be reached: tiles come from the areas kept on this device.
import { FileSource, PMTiles, SharedPromiseCache } from 'pmtiles';
import type { Header, RangeResponse } from 'pmtiles';
import { installedPacks, onPacksChange, packFile } from './offline-store';

let archives: Promise<{ bounds: number[]; map: PMTiles }[]> | undefined;
onPacksChange(() => { archives = undefined; });

/** The maps of the installed areas. */
function savedMaps() {
  archives ??= installedPacks().then(async (packs) => (await Promise.all(packs.map(async (pack) => {
    const file = await packFile(pack, 'map');
    return file && { bounds: pack.bounds, map: new PMTiles(new FileSource(new File([file], pack.id + ':' + pack.version))) };
  }))).filter((found) => found !== undefined));
  return archives;
}

/** West, south, east and north edges of a tile, in degrees. */
export function tileBounds(z: number, x: number, y: number) {
  const size = 2 ** z;
  const latitude = (row: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * row / size))) * 180 / Math.PI;
  return [x / size * 360 - 180, latitude(y + 1), (x + 1) / size * 360 - 180, latitude(y)];
}

/** The tile from an area on this device, or nothing when no area reaches it. */
export async function savedTile(z: number, x: number, y: number): Promise<RangeResponse | undefined> {
  const [west, south, east, north] = tileBounds(z, x, y);
  for (const { bounds, map } of await savedMaps()) {
    if (bounds[0] > east || bounds[2] < west || bounds[1] > north || bounds[3] < south) continue;
    const tile = await map.getZxy(z, x, y).catch(() => undefined);
    if (tile) return tile;
  }
  return undefined;
}

/** The site's basemap, with the areas on this device behind it. */
export class Basemap extends PMTiles {
  constructor(url: string) {
    super(url, new SharedPromiseCache());
  }

  /** Runs `online`, or `saved` when it can't be done. Without either, the reason it couldn't. */
  private async orSaved<T>(online: () => Promise<T>, saved: () => Promise<T | undefined>, signal?: AbortSignal): Promise<T> {
    // Asking first would only wait for the answer that there is no connection.
    const offline = navigator.onLine === false;
    if (offline) {
      const found = await saved();
      if (found !== undefined) return found;
    }
    try {
      return await online();
    } catch (error) {
      if (signal?.aborted) throw error;
      // The cache keeps failed answers too, and would go on giving them once the connection is back.
      (this.cache as SharedPromiseCache).cache.clear();
      const found = offline ? undefined : await saved();
      if (found === undefined) throw error;
      return found;
    }
  }

  override getHeader(): Promise<Header> {
    return this.orSaved(() => super.getHeader(), async () => {
      const [first, ...others] = await savedMaps();
      if (!first) return undefined;
      const headers = await Promise.all([first, ...others].map(({ map }) => map.getHeader()));
      // The areas together, so the map asks for tiles in each of them.
      return {
        ...headers[0],
        minZoom: Math.min(...headers.map(({ minZoom }) => minZoom)),
        maxZoom: Math.max(...headers.map(({ maxZoom }) => maxZoom)),
        minLon: Math.min(...headers.map(({ minLon }) => minLon)),
        minLat: Math.min(...headers.map(({ minLat }) => minLat)),
        maxLon: Math.max(...headers.map(({ maxLon }) => maxLon)),
        maxLat: Math.max(...headers.map(({ maxLat }) => maxLat)),
      };
    });
  }

  override getZxy(z: number, x: number, y: number, signal?: AbortSignal): Promise<RangeResponse | undefined> {
    return this.orSaved(() => super.getZxy(z, x, y, signal), () => savedTile(z, x, y), signal);
  }
}
