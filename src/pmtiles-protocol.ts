import { addProtocol, setWorkerUrl } from 'maplibre-gl';
import type { AddProtocolAction } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { Protocol } from 'pmtiles';
import { Basemap } from './offline-map';
import { basemapArchive, onlineBasemap } from './region';
import { sparseProtocol } from './sparse-basemap';

let registered = false;
let site: Basemap | undefined;

/** The basemap, whose tiles come from an area on this device when the site can't be reached. */
export const basemap = () => (site ??= new Basemap(basemapArchive));

/** Registers MapLibre's worker URL and PMTiles protocol once for both the main map and the photo inset. */
export function ensurePmtilesProtocol() {
  if (registered) return;
  registered = true;
  setWorkerUrl(workerUrl);
  const protocol = new Protocol();
  protocol.add(basemap());
  addProtocol('pmtiles', onlineBasemap?.wrap ? sparseProtocol(protocol.tilev4 as AddProtocolAction, basemapArchive) : protocol.tile);
}
