// Loads a map overlay that the data scripts split into grid cells (a directory with cells.json and one file per
// cell), for the cells around a view. Servers without the cells, and offline packs, have one regional file instead.
import type { Feature, FeatureCollection, Geometry } from 'geojson';
import { asset } from './region';

type Cells<P> = (bounds: readonly [number, number, number, number]) => Promise<{ key: string; features: Feature<Geometry, P>[] }>;

/**
 * `firstPointCells` says the data script files each feature under the cell of its first point, so the loader looks one
 * cell further west and south; otherwise each feature is in every cell it touches. More cells than `maxCells` means the
 * view is too far out for the overlay, and it loads nothing. `key` changes only when the loaded set changes.
 */
export function cellLoader<P>({ directory, regionalFile, maxCells, firstPointCells }: {
  directory: string; regionalFile: string; maxCells: number; firstPointCells: boolean;
}): Cells<P> {
  type Collection = FeatureCollection<Geometry, P>;
  // A file the site doesn't have (a 404) is missing for good; a dropped connection or a server error is asked again.
  class Missing extends Error {}
  const read = (file: string) => fetch(asset(file)).then(async (response) => {
    if (response.status === 404) throw new Missing('Map overlay is missing');
    if (!response.ok) throw new Error('Map overlay is unavailable');
    return (await response.json() as Collection).features;
  });
  let grid: Promise<{ size: number; cells: Set<string> } | undefined> | undefined;
  let regional: Promise<Feature<Geometry, P>[]> | undefined;
  const cells = new Map<string, Promise<Feature<Geometry, P>[]>>();
  const regionalFeatures = () => {
    if (regional) return regional;
    const request: Promise<Feature<Geometry, P>[]> = read(regionalFile).catch((error: unknown) => {
      if (!(error instanceof Missing) && regional === request) regional = undefined;
      return [];
    });
    regional = request;
    return request;
  };
  const loadGrid = () => {
    if (grid) return grid;
    const request: Promise<{ size: number; cells: Set<string> } | undefined> = fetch(asset(directory + '/cells.json'))
      .then(async (response) => {
        if (response.status >= 500) throw new Error('Map overlay is unavailable just now');
        if (!response.ok) return undefined;
        const manifest = await response.json() as { size: number; cells: string[] };
        return { size: manifest.size, cells: new Set(manifest.cells) };
      })
      .catch(() => {
        if (grid === request) grid = undefined;
        return undefined;
      });
    grid = request;
    return request;
  };
  return async ([west, south, east, north]) => {
    const index = await loadGrid();
    if (!index) return { key: 'regional', features: await regionalFeatures() };
    const margin = firstPointCells ? 1 : 0;
    const [left, bottom] = [Math.floor(west / index.size) - margin, Math.floor(south / index.size) - margin];
    const [right, top] = [Math.floor(east / index.size), Math.floor(north / index.size)];
    if ((right - left + 1) * (top - bottom + 1) > maxCells) return { key: '', features: [] };
    const wanted: string[] = [];
    for (let x = left; x <= right; x++) for (let y = bottom; y <= top; y++) if (index.cells.has(x + '_' + y)) wanted.push(x + '_' + y);
    try {
      const loaded = await Promise.all(wanted.map((cell) => {
        let request = cells.get(cell);
        if (!request) {
          request = read(directory + '/' + cell + '.json');
          request.catch(() => cells.delete(cell));
          cells.set(cell, request);
        }
        return request;
      }));
      // Keep a few screens' worth of cells in memory.
      for (const cell of cells.keys()) if (cells.size > maxCells * 2 && !wanted.includes(cell)) cells.delete(cell);
      return { key: wanted.join(','), features: loaded.flat() };
    } catch {
      return { key: 'regional', features: await regionalFeatures() };
    }
  };
}
