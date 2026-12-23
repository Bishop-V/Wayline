// The 2D map's version of sparse-basemap.ts: where a continent's basemap holds no tile, it draws that part of the nearest
// tile above it, as MapLibre does by itself.
import { PmtilesSource, TileCache, View } from 'protomaps-leaflet';
import type { Feature, Zxy } from 'protomaps-leaflet';

type Archive = PmtilesSource['p'];

/** How many zoom levels up to look, the same as MapLibre. */
const maxLevelsUp = 10;

/** The part of a tile's shapes that falls in the tile `levels` below it, scaled up to fill that tile. */
export function partOfTile(layers: Map<string, Feature[]>, { x, y }: Zxy, levels: number, tileSize: number) {
  const scale = 2 ** levels;
  const left = (x % scale) * tileSize;
  const top = (y % scale) * tileSize;
  // Shapes just outside stay, so outlines and lines run on into the next tile.
  const edge = tileSize / 16;
  const part = new Map<string, Feature[]>();
  for (const [name, features] of layers) {
    part.set(name, features.flatMap((feature) => {
      const bbox = {
        minX: feature.bbox.minX * scale - left, maxX: feature.bbox.maxX * scale - left,
        minY: feature.bbox.minY * scale - top, maxY: feature.bbox.maxY * scale - top,
      };
      if (bbox.maxX < -edge || bbox.minX > tileSize + edge || bbox.maxY < -edge || bbox.minY > tileSize + edge) return [];
      const geom = feature.geom.map((line) => line.map((point) => {
        const moved = point.clone();
        moved.x = point.x * scale - left;
        moved.y = point.y * scale - top;
        return moved;
      }));
      return [{ ...feature, geom, bbox }];
    }));
  }
  return part;
}

/** The 2D map's basemap tiles, with missing ones filled in from the nearest tile above. */
export class SparseSource extends PmtilesSource {
  // Shared by every tile below, so one wide tile is only read once.
  private wide: TileCache;

  constructor(archive: Archive, tileSize: number) {
    super(archive, true);
    this.wide = new TileCache(new PmtilesSource(archive, false), tileSize);
  }

  async get(tile: Zxy, tileSize: number) {
    const own = await super.get(tile, tileSize);
    for (let levels = 1; !own.size && levels <= Math.min(maxLevelsUp, tile.z); levels++) {
      const wide = await this.wide.get({ z: tile.z - levels, x: tile.x >> levels, y: tile.y >> levels });
      if (wide.size) return partOfTile(wide, tile, levels, tileSize);
    }
    return own;
  }
}

/** The 2D map's view of a basemap that may leave tiles out. */
export function sparseView(archive: Archive, maxDataZoom: number) {
  const tileSize = 512;
  return new View(new TileCache(new SparseSource(archive, tileSize), tileSize), maxDataZoom, 1);
}
